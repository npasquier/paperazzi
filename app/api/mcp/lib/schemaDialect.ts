// JSON Schema dialect hygiene for the tools we advertise.
//
// Why this file exists
// ────────────────────
// We describe tool inputs/outputs with Zod v3 shapes. The MCP TypeScript
// SDK converts those with `zod-to-json-schema`, which stamps every
// generated schema with
//
//     "$schema": "http://json-schema.org/draft-07/schema#"
//
// `outputSchema` (MCP 2025-06-18) is compiled by clients so they can
// validate `structuredContent`. Clients that use an Ajv instance built
// for JSON Schema 2020-12 refuse to compile a schema that *declares* the
// draft-07 dialect, and reject the tool outright at registration time —
// before any handler runs. Symptom: every Paperazzi tool fails with
// "invalid outputSchema: JSON Schema declares an unsupported dialect".
//
// The schema *bodies* we emit are dialect-neutral (plain
// type/properties/enum/items — no `definitions`, `additionalItems`,
// tuple-form `items`, or `dependencies`; the regression test in
// tests/mcpToolSchemas.test.ts enforces that they compile under a strict
// 2020-12 validator). So the fix is to drop the `$schema` declaration
// and let each client apply its own default dialect, which is the most
// portable behaviour and what MCP clients expect. Keeping `outputSchema`
// itself matters: it is what makes `structuredContent` typed for callers.
//
// `zod-to-json-schema` has no 2020-12 target and the SDK gives no hook to
// configure the conversion, so we sanitise on the way out instead — at
// the transport, on the JSON-RPC `tools/list` result. That surface is
// defined by the MCP spec rather than by SDK internals, so an SDK bump
// cannot silently move it.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

/** Keywords whose value is a *map* of name → subschema. Their keys are
 *  user-chosen names, so a key called `$schema` there is a property
 *  named "$schema", not a dialect declaration, and must survive. */
const SCHEMA_MAP_KEYWORDS = new Set([
  'properties',
  'patternProperties',
  '$defs',
  'definitions',
  'dependentSchemas',
]);

function strip(node: unknown, insideSchemaMap: boolean): unknown {
  if (Array.isArray(node)) return node.map((item) => strip(item, false));
  if (node === null || typeof node !== 'object') return node;

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (!insideSchemaMap && key === '$schema') continue;
    out[key] = strip(value, !insideSchemaMap && SCHEMA_MAP_KEYWORDS.has(key));
  }
  return out;
}

/**
 * Deep-copy a JSON Schema with every `$schema` dialect declaration
 * removed. The input is never mutated.
 */
export function stripSchemaDialect<T>(schema: T): T {
  return strip(schema, false) as T;
}

type ToolDefinition = Record<string, unknown> & {
  inputSchema?: unknown;
  outputSchema?: unknown;
};

function sanitizeTool(tool: ToolDefinition): ToolDefinition {
  const sanitized: ToolDefinition = { ...tool };
  if (sanitized.inputSchema !== undefined)
    sanitized.inputSchema = stripSchemaDialect(sanitized.inputSchema);
  if (sanitized.outputSchema !== undefined)
    sanitized.outputSchema = stripSchemaDialect(sanitized.outputSchema);
  return sanitized;
}

/**
 * Sanitise a `tools/list` result in place-free fashion: any JSON-RPC
 * response carrying a `tools` array gets dialect-free input/output
 * schemas. Other messages pass through untouched.
 */
export function sanitizeToolListMessage(message: JSONRPCMessage): JSONRPCMessage {
  const result = (message as { result?: { tools?: unknown } }).result;
  if (!result || !Array.isArray(result.tools)) return message;

  return {
    ...message,
    result: {
      ...result,
      tools: (result.tools as ToolDefinition[]).map(sanitizeTool),
    },
  } as JSONRPCMessage;
}

const PATCHED = Symbol.for('paperazzi.dialectAgnosticSchemas');

/**
 * Make `server` advertise dialect-agnostic tool schemas. Call once, after
 * all tools are registered (order does not actually matter — the patch
 * takes effect when the server is connected to a transport).
 */
export function serveDialectAgnosticSchemas(server: McpServer): void {
  const core = server.server as unknown as {
    connect: (transport: Transport) => Promise<void>;
    [PATCHED]?: boolean;
  };
  if (core[PATCHED]) return;
  core[PATCHED] = true;

  const connect = core.connect.bind(core);
  core.connect = (transport: Transport) => {
    const send = transport.send.bind(transport);
    transport.send = (message, options) =>
      send(sanitizeToolListMessage(message), options);
    return connect(transport);
  };
}

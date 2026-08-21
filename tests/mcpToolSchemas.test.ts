// Guards the JSON Schema dialect of everything the MCP endpoint
// advertises.
//
// Zod v3 + the SDK's `zod-to-json-schema` conversion stamp generated
// schemas with the draft-07 dialect. MCP clients that compile
// `outputSchema` with a JSON-Schema-2020-12 validator (Ajv 2020) refuse
// such a schema and reject the tool before any handler runs — which once
// made every Paperazzi tool unusable from Claude. app/api/mcp/lib/
// schemaDialect.ts strips the declaration; these tests fail loudly if a
// dependency bump reintroduces it, or if a new schema starts using a
// construct that a strict 2020-12 validator cannot compile.

import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import Ajv2020 from 'ajv/dist/2020';
import { POST } from '@/app/api/mcp/route';
import { stripSchemaDialect } from '@/app/api/mcp/lib/schemaDialect';

const DRAFT_07 = 'http://json-schema.org/draft-07/schema#';

const EXPECTED_TOOLS = [
  'paperazzi_search',
  'paperazzi_list_journals',
  'paperazzi_resolve_entity',
  'paperazzi_citations',
  'paperazzi_get_paper',
];

type JsonSchema = Record<string, unknown>;
type ToolDefinition = {
  name: string;
  inputSchema?: JsonSchema;
  outputSchema?: JsonSchema;
};

/** Drive the real route handler the way a client would: one stateless
 *  Streamable-HTTP POST carrying a `tools/list` JSON-RPC request. */
async function listTools(): Promise<ToolDefinition[]> {
  const request = new Request('http://localhost/api/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    }),
  });

  const response = await (POST as (req: Request) => Promise<Response>)(request);
  expect(response.status).toBe(200);

  const body = await response.text();
  // Streamable HTTP answers with an SSE frame: `event: message\ndata: {…}`.
  const dataLine = body
    .split('\n')
    .find((line) => line.startsWith('data: '));
  expect(dataLine, `no SSE data frame in response: ${body.slice(0, 200)}`).
    toBeDefined();

  const payload = JSON.parse(dataLine!.slice('data: '.length));
  expect(payload.error).toBeUndefined();
  return payload.result.tools as ToolDefinition[];
}

async function callTool(name: string, args: Record<string, unknown>) {
  const request = new Request('http://localhost/api/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });

  const response = await (POST as (req: Request) => Promise<Response>)(request);
  const body = await response.text();
  const dataLine = body.split('\n').find((line) => line.startsWith('data: '));
  expect(dataLine, `no SSE data frame in response: ${body.slice(0, 200)}`).
    toBeDefined();
  return JSON.parse(dataLine!.slice('data: '.length)).result;
}

/** Every `$schema` found anywhere in the schema tree. */
function collectDialects(node: unknown, found: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const item of node) collectDialects(item, found);
  } else if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === '$schema' && typeof value === 'string') found.push(value);
      collectDialects(value, found);
    }
  }
  return found;
}

describe('MCP tool schemas', () => {
  let tools: ToolDefinition[];

  beforeAll(async () => {
    tools = await listTools();
  }, 30_000);

  it('advertises every tool, each with an outputSchema', () => {
    expect(tools.map((t) => t.name).sort()).toEqual([...EXPECTED_TOOLS].sort());
    for (const tool of tools) {
      // Dropping outputSchema would also silence the client error, but it
      // would throw away the typed `structuredContent` callers rely on.
      expect(tool.outputSchema, `${tool.name} lost its outputSchema`).
        toBeDefined();
      expect(tool.inputSchema).toBeDefined();
    }
  });

  it('declares no draft-07 dialect', () => {
    for (const tool of tools) {
      for (const kind of ['inputSchema', 'outputSchema'] as const) {
        const dialects = collectDialects(tool[kind]);
        expect(dialects, `${tool.name}.${kind}`).not.toContain(DRAFT_07);
        for (const dialect of dialects) {
          expect(dialect, `${tool.name}.${kind}`).toBe(
            'https://json-schema.org/draft/2020-12/schema',
          );
        }
      }
    }
  });

  it('compiles under a strict 2020-12 validator', () => {
    for (const tool of tools) {
      for (const kind of ['inputSchema', 'outputSchema'] as const) {
        const schema = tool[kind];
        if (!schema) continue;
        // Fresh instance per schema: Ajv refuses duplicate anonymous
        // schemas and we do not want cross-tool interference.
        const ajv = new Ajv2020({ strict: true });
        expect(
          () => ajv.compile(schema),
          `${tool.name}.${kind} does not compile under Ajv2020`,
        ).not.toThrow();
      }
    }
  });
});

describe('paperazzi_search results', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // The schema is only useful if the payload actually satisfies it — a
  // dialect fix that quietly desynced schema and handler would be no
  // better than the bug. Upstream OpenAlex is mocked at the fetch level.
  it('returns structuredContent valid against the advertised outputSchema', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            meta: { count: 1 },
            results: [
              {
                id: 'https://openalex.org/W123',
                title: 'A Test Paper',
                publication_year: 2024,
                doi: 'https://doi.org/10.1000/test',
                cited_by_count: 7,
                referenced_works_count: 0,
                referenced_works: [],
                authorships: [{ author: { display_name: 'A. Author' } }],
                primary_location: {
                  pdf_url: null,
                  source: {
                    display_name: 'American Economic Review',
                    issn: ['0002-8282'],
                  },
                },
                abstract_inverted_index: { Test: [0], abstract: [1] },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    const tools = await listTools();
    const schema = tools.find((t) => t.name === 'paperazzi_search')!
      .outputSchema!;

    const result = await callTool('paperazzi_search', {
      query: 'digital agriculture adoption',
      limit: 3,
    });
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();

    const validate = new Ajv2020({ strict: true }).compile(schema);
    expect(
      validate(result.structuredContent),
      JSON.stringify(validate.errors),
    ).toBe(true);
    expect(result.structuredContent.results[0].openalex_id).toBe(
      'https://openalex.org/W123',
    );
  }, 30_000);
});

describe('stripSchemaDialect', () => {
  it('removes $schema at every depth without mutating the input', () => {
    const input = {
      $schema: DRAFT_07,
      type: 'object',
      properties: {
        nested: { $schema: DRAFT_07, type: 'string' },
      },
      anyOf: [{ $schema: DRAFT_07, type: 'number' }],
    };
    const snapshot = JSON.parse(JSON.stringify(input));

    expect(stripSchemaDialect(input)).toEqual({
      type: 'object',
      properties: { nested: { type: 'string' } },
      anyOf: [{ type: 'number' }],
    });
    expect(input).toEqual(snapshot);
  });

  it('keeps a property that is literally named $schema', () => {
    const input = {
      $schema: DRAFT_07,
      type: 'object',
      properties: {
        // A field called "$schema" is data, not a dialect declaration.
        $schema: { type: 'string' },
      },
    };

    expect(stripSchemaDialect(input)).toEqual({
      type: 'object',
      properties: { $schema: { type: 'string' } },
    });
  });
});

// Can clients of every kind connect to the MCP endpoint? Each test sends
// what a given sort of client sends on the wire.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET, OPTIONS, POST } from '@/app/api/mcp/route';

const URL_ = 'http://localhost/api/mcp';
const BOTH = 'application/json, text/event-stream';
const MODERN = '2026-07-28';

const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  },
};

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request(URL_, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: BOTH, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );
}

function postModern(
  method: string,
  params: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) {
  return post(
    {
      jsonrpc: '2.0',
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': MODERN,
          'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    },
    { 'mcp-protocol-version': MODERN, 'mcp-method': method, ...headers },
  );
}

describe('MCP protocol versions', () => {
  it('serves initialize-based clients over SSE', async () => {
    const res = await post(INITIALIZE);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const body = await res.text();
    expect(body).toContain('"protocolVersion":"2025-06-18"');
    expect(body).toContain('"name":"paperazzi"');
  });

  it('serves 2026-07-28 clients, which never initialize', async () => {
    const discover = await postModern('server/discover');
    expect(discover.status).toBe(200);
    expect((await discover.json()).result.supportedVersions).toContain(MODERN);

    const call = await postModern(
      'tools/call',
      { name: 'paperazzi_list_journals', arguments: { limit: 1 } },
      { 'mcp-name': 'paperazzi_list_journals' },
    );
    expect(call.status).toBe(200);
    expect((await call.json()).result.structuredContent.count).toBe(1);
  });
});

describe('MCP HTTP compatibility', () => {
  it.each(['application/json', '*/*', ''])(
    'answers plain JSON to Accept "%s"',
    async (accept) => {
      const res = await post(INITIALIZE, { accept });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/json');
      expect((await res.json()).result.serverInfo.name).toBe('paperazzi');
    },
  );

  it('acknowledges notifications without a body', async () => {
    const res = await post(
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { accept: 'application/json' },
    );
    expect(res.status).toBe(202);
    expect(await res.text()).toBe('');
  });

  it('allows cross-origin browser clients', async () => {
    expect(OPTIONS().status).toBe(204);
    for (const res of [
      OPTIONS(),
      await post(INITIALIZE),
      await post('{bad'),
      await GET(new Request(URL_)),
    ]) {
      expect(res.headers.get('access-control-allow-origin')).toBe('*');
      expect(res.headers.get('access-control-allow-headers')).toBe('*');
    }
  });

  it.each(['', '{bad'])('rejects malformed body "%s" at once', async (body) => {
    expect((await post(body)).status).toBe(400);
  });
});

describe('MCP search results', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const search = async (args: Record<string, unknown>) => {
    const res = await post(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'paperazzi_search', arguments: args },
      },
      { accept: 'application/json' },
    );
    return (await res.json()).result;
  };

  it('keeps every required field when no journal matches', async () => {
    const result = await search({ query: 'x', journal_names: ['zzzz'] });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      total_count: 0,
      share_url: '',
      unmatched_journal_names: ['zzzz'],
    });
  });

  it('links to the production site, not to one deployment', async () => {
    vi.stubEnv('NEXT_PUBLIC_BASE_URL', '');
    vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', '');
    vi.stubEnv('VERCEL_URL', 'paperazzi-abc123.vercel.app');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ meta: { count: 0 }, results: [] })),
    );
    const result = await search({ query: 'x' });
    expect(result.structuredContent.share_url).toMatch(
      /^https:\/\/paperazzi\.vercel\.app\/search/,
    );
  });
});

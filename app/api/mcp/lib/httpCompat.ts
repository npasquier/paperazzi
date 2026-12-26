// HTTP-level compatibility for the MCP endpoint.
//
// mcp-handler implements the protocol but leaves two things to the host
// that decide whether some clients can connect at all:
//
//   • CORS. Browser-based clients send a preflight and need
//     Access-Control-* headers. The endpoint is public, read-only and
//     cookie-free, so any origin may call it.
//   • Accept. The SDK answers 406 unless the client lists BOTH
//     application/json and text/event-stream. Simple HTTP clients send
//     only `application/json` or `*/*`; we let them in, and give them a
//     plain JSON body because they never said they can read SSE.

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  // Wildcard: MCP keeps adding request headers (Mcp-Method, Mcp-Name, …).
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Max-Age': '86400',
};

type Handler = (request: Request) => Promise<Response>;

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(CORS_HEADERS)) {
    headers.set(name, value);
  }
  return new Response(response.body, { status: response.status, headers });
}

/** Turn a finished SSE response into the JSON-RPC body it carries. */
async function sseToJson(response: Response): Promise<Response> {
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    return response;
  }
  const replies = (await response.text())
    .split(/\r?\n\r?\n/)
    .map((event) =>
      event
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice('data:'.length).trimStart())
        .join('\n'),
    )
    .filter(Boolean)
    .map((data) => JSON.parse(data) as Record<string, unknown>)
    // Keep replies only: progress/log notifications carry a `method`.
    .filter((message) => !('method' in message));

  const headers = new Headers(response.headers);
  headers.set('content-type', 'application/json');
  return new Response(
    JSON.stringify(replies.length === 1 ? replies[0] : replies),
    { status: response.status, headers },
  );
}

/** Wrap an MCP handler with CORS headers and lenient Accept handling. */
export function withHttpCompat(handler: Handler): Handler {
  return async (request) => {
    if (request.method !== 'POST') return withCors(await handler(request));

    const accept = request.headers.get('accept') ?? '';
    const headers = new Headers(request.headers);
    headers.set('accept', 'application/json, text/event-stream');
    const response = await handler(new Request(request, { headers }));

    return withCors(
      accept.includes('text/event-stream')
        ? response
        : await sseToJson(response),
    );
  };
}

/** CORS preflight. */
export function preflight(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

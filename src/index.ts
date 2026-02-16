/**
 * Todoist MCP Proxy
 *
 * Auth-injecting reverse proxy for Todoist's hosted MCP server.
 * Receives unauthenticated MCP requests on the internal Docker network
 * and forwards them to https://ai.todoist.net/mcp with the Bearer token.
 *
 * This keeps TODOIST_API_KEY out of agent containers entirely.
 */

import { createServer, IncomingMessage, ServerResponse } from 'http';
import { Readable } from 'stream';

const TARGET = 'https://ai.todoist.net/mcp';
const PORT = 8001;

const API_KEY = process.env.TODOIST_API_KEY;
if (!API_KEY) {
  console.error('TODOIST_API_KEY environment variable is required');
  process.exit(1);
}

/** Headers to forward from the client request to Todoist. */
const FORWARDED_HEADERS = [
  'content-type',
  'accept',
  'mcp-session-id',
  'last-event-id',
];

async function collectBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

async function handleMcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = req.method ?? 'POST';

  // Build headers for upstream request
  const headers: Record<string, string> = {
    authorization: `Bearer ${API_KEY}`,
  };
  for (const name of FORWARDED_HEADERS) {
    const value = req.headers[name];
    if (typeof value === 'string') headers[name] = value;
  }

  // Collect body for non-GET/HEAD methods
  const hasBody = !['GET', 'HEAD', 'DELETE'].includes(method);
  const body = hasBody ? new Uint8Array(await collectBody(req)) : undefined;

  let upstream: Response;
  try {
    upstream = await fetch(TARGET, { method, headers, body });
  } catch (err) {
    console.error('Upstream request failed:', err);
    res.writeHead(502, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Failed to reach Todoist MCP server' }));
    return;
  }

  // Forward status and headers
  const responseHeaders: Record<string, string> = {};
  upstream.headers.forEach((value, key) => {
    // Skip hop-by-hop headers
    if (['transfer-encoding', 'connection', 'keep-alive'].includes(key)) return;
    responseHeaders[key] = value;
  });
  res.writeHead(upstream.status, responseHeaders);

  // Pipe response body (supports both JSON and SSE streaming)
  if (upstream.body) {
    const nodeStream = Readable.fromWeb(upstream.body as import('stream/web').ReadableStream);
    nodeStream.pipe(res);
  } else {
    res.end();
  }
}

const server = createServer(async (req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"status":"healthy"}');
    return;
  }

  if (req.url === '/mcp') {
    try {
      await handleMcp(req, res);
    } catch (err) {
      console.error('Proxy error:', err);
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json' });
      }
      res.end(JSON.stringify({ error: 'Internal proxy error' }));
    }
    return;
  }

  res.writeHead(404);
  res.end();
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Todoist MCP proxy listening on :${PORT}`);
  console.log(`Forwarding to ${TARGET}`);
});

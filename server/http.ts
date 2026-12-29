import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { extname, join, resolve, sep } from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { handle } from '../core/api.ts';
import type { Desk } from '../core/desk.ts';
import { DeskError } from '../core/types.ts';
import { mcpServer } from './mcp.ts';

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png' };
const MAX_BODY = 64 * 1024;

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += (part as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, 'That is too long.');
    parts.push(part as Buffer);
  }
  if (size === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    throw new HttpError(400, 'That is not valid JSON.');
  }
}

const bearer = (req: IncomingMessage) => /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export interface HttpOptions {
  staticDir?: string;
  /** MCP over HTTP is off unless a token is set. */
  mcpToken?: string;
}

export function createHttp(desk: Desk, options: HttpOptions = {}): Server {
  const json = (res: ServerResponse, status: number, body: unknown) => {
    if (res.headersSent) return res.end();
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
  };

  const events = (req: IncomingMessage, res: ServerResponse, token: string | undefined) => {
    const actor = desk.who(token);
    if (actor.kind === 'customer') throw new DeskError('forbidden', 'Only the desk can watch for changes.');
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    const off = desk.on((e) => {
      // A reader that cannot keep up is dropped; it reconnects and reads the current state.
      if (res.writableLength > 1_000_000) return void res.destroy();
      res.write(`data: ${JSON.stringify(e)}\n\n`);
    });
    const beat = setInterval(() => res.write(': still here\n\n'), 15_000);
    req.on('close', () => {
      clearInterval(beat);
      off();
    });
  };

  const mcp = async (req: IncomingMessage, res: ServerResponse) => {
    if (!options.mcpToken) throw new HttpError(404, 'There is nothing at this address.');
    if (!same(bearer(req) ?? '', options.mcpToken)) throw new HttpError(401, 'A valid token is needed.');
    if (req.method !== 'POST') throw new HttpError(405, 'Use POST.');
    // Stateless: each request gets its own transport, and the desk holds the state.
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const server = mcpServer(desk, 'MCP client over HTTP');
    res.on('close', () => void server.close());
    await server.connect(transport as Parameters<typeof server.connect>[0]);
    await transport.handleRequest(req, res, await readJson(req));
  };

  const files = (path: string, res: ServerResponse) => {
    const root = options.staticDir && resolve(options.staticDir);
    if (!root || !existsSync(root)) throw new HttpError(404, 'Build the page first with npm run build.');
    let file = resolve(join(root, decodeURIComponent(path)));
    if (!(file === root || file.startsWith(root + sep)) || !existsSync(file) || !statSync(file).isFile()) file = join(root, 'index.html');
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' });
    createReadStream(file).pipe(res);
  };

  return createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname === '/healthz') return json(res, 200, { ok: true });
      if (url.pathname === '/mcp') return mcp(req, res);
      if (!url.pathname.startsWith('/api/')) return files(url.pathname, res);
      const path = url.pathname.slice(4);
      if (path === '/events') return events(req, res, bearer(req));
      const token = bearer(req);
      const r = await handle(desk, { method: req.method ?? 'GET', path, body: await readJson(req), ...(token ? { token } : {}) });
      json(res, r.status, r.body);
    })().catch((e: unknown) => {
      if (e instanceof HttpError) return json(res, e.status, { error: 'http', message: e.message });
      if (e instanceof DeskError) return json(res, e.code === 'unauthenticated' ? 401 : 403, { error: e.code, message: e.message });
      if (e instanceof URIError) return json(res, 400, { error: 'invalid', message: 'That address is not valid.' });
      console.error(e);
      json(res, 500, { error: 'internal', message: 'Something went wrong on our side.' });
    });
  });
}

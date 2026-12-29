import { DeskError } from './types.ts';
import type { Actor, RetrievalConfig, Role } from './types.ts';
import type { Desk } from './desk.ts';
import { PRESETS } from './retrieval.ts';
import { TOOLS } from './tools.ts';
import { EVAL_SET } from './eval-set.ts';

/**
 * One API, two ways in. The Node server calls this from HTTP, and the browser
 * demo calls it from a worker. Paths, bodies and status codes are the same.
 */
export interface ApiRequest {
  method: string;
  path: string;
  body?: unknown;
  token?: string;
}
export interface ApiResponse {
  status: number;
  body: unknown;
}

const STATUS: Record<DeskError['code'], number> = { conflict: 409, forbidden: 403, 'not-found': 404, invalid: 400, blocked: 422, unauthenticated: 401 };

type Body = Record<string, unknown>;
type Handler = (desk: Desk, actor: Actor, p: string[], body: Body) => unknown;

const version = (b: Body) => {
  if (!Number.isSafeInteger(b['version'])) throw new DeskError('invalid', 'Say which version you are changing.');
  return b['version'] as number;
};

const ROUTES: [method: string, pattern: string, fn: Handler][] = [
  ['GET', '/me', (d, a) => ({ actor: a, writers: d.writers.map((w) => ({ id: w.id, label: w.label, model: w.model, description: w.description })), config: d.config(), presets: PRESETS })],
  ['GET', '/letters', (d, a) => (a.kind === 'customer' ? d.customerList(a) : d.list(a))],
  ['POST', '/letters', (d, a, _, b) => d.createLetter(a, b as { text: string })],
  ['GET', '/letters/:id', (d, a, [id]) => d.view(a, id!)],
  ['POST', '/letters/:id/messages', (d, a, [id], b) => d.addMessage(a, id!, b['text'])],
  ['POST', '/letters/:id/draft', (d, a, [id], b) => d.draft(a, id!, b['writer'] as string | undefined)],
  ['PUT', '/letters/:id/draft', (d, a, [id], b) => d.editDraft(a, id!, b['text'], version(b))],
  ['POST', '/letters/:id/send', (d, a, [id], b) => d.send(a, id!, version(b), b['acceptUnsupported'] === true)],
  ['POST', '/letters/:id/actions/:action', (d, a, [id, action], b) => d.decide(a, id!, action!, b['decision'] as 'approve', version(b))],
  ['POST', '/letters/:id/handover', (d, a, [id], b) => d.handOver(a, id!, b['reason'])],
  ['POST', '/letters/:id/claim', (d, a, [id], b) => d.claim(a, id!, b['release'] === true)],
  ['POST', '/letters/:id/hold', (d, a, [id], b) => d.hold(a, id!, b['on'] === true)],
  ['POST', '/letters/:id/colleague', (d, a, [id]) => d.colleagueEdits(a, id!)],
  ['POST', '/presence', (d, a, _, b) => d.heartbeat(a, (b['letter'] as string | null) ?? null, b['editing'] === true)],
  ['GET', '/policies', (d, a) => ({ docs: d.docs(a), rules: a.kind === 'customer' ? null : d.rules() })],
  ['PUT', '/policies/:id', (d, a, [id], b) => d.saveDoc(a, id!, b['body'], version(b))],
  ['POST', '/search', (d, a, _, b) => d.search(a, String(b['query'] ?? ''))],
  ['GET', '/runs', (d, a) => d.runs(a)],
  ['GET', '/runs/:id', (d, a, [id]) => d.run(a, id!)],
  ['GET', '/audit', (d, a) => d.audit(a)],
  ['GET', '/tools', () => TOOLS.map(({ run: _run, ...t }) => t)],
  ['GET', '/eval/set', () => EVAL_SET],
  ['POST', '/eval', (d, a, _, b) => d.evaluate(a, b['a'] as RetrievalConfig, b['b'] as RetrievalConfig)],
  ['PUT', '/config', (d, a, _, b) => d.setConfig(a, b as unknown as RetrievalConfig)],
  ['POST', '/reset', (d, a) => d.reset(a.name)],
];

function match(pattern: string, path: string): string[] | null {
  const a = pattern.split('/');
  const b = path.split('/');
  if (a.length !== b.length) return null;
  const params: string[] = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.startsWith(':')) params.push(decodeURIComponent(b[i]!));
    else if (a[i] !== b[i]) return null;
  }
  return params;
}

export async function handle(desk: Desk, req: ApiRequest): Promise<ApiResponse> {
  try {
    const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Body;
    if (req.method === 'POST' && req.path === '/session') return { status: 200, body: desk.signIn(body['role'] as Role) };
    const actor = desk.who(req.token);
    if (req.method === 'DELETE' && req.path === '/session') {
      desk.signOut(req.token!);
      return { status: 200, body: null };
    }
    let known = false;
    for (const [method, pattern, fn] of ROUTES) {
      const params = match(pattern, req.path);
      if (!params) continue;
      known = true;
      if (method !== req.method) continue;
      return { status: 200, body: (await fn(desk, actor, params, body)) ?? null };
    }
    return { status: known ? 405 : 404, body: { error: 'not-found', message: 'There is nothing at this address.' } };
  } catch (e) {
    if (e instanceof DeskError) return { status: STATUS[e.code], body: { error: e.code, message: e.message, data: e.data ?? null } };
    if (e instanceof URIError) return { status: 400, body: { error: 'invalid', message: 'That address is not valid.' } };
    console.error(e);
    return { status: 500, body: { error: 'internal', message: 'Something went wrong on our side. Nothing was changed.' } };
  }
}

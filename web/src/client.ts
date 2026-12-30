import { useCallback, useEffect, useRef, useState } from 'react';
import type { Actor, RetrievalConfig, Role } from '../../core/types.ts';
import type { DeskEvent } from '../../core/desk.ts';
import type { ApiResponse } from '../../core/api.ts';
import type { FromHost, ToHost } from './backend/host.ts';
import { workerName } from '../../core/region.ts';

export class ApiError extends Error {
  status: number;
  code: string;
  data: unknown;
  constructor(r: ApiResponse) {
    const b = (r.body ?? {}) as { error?: string; message?: string; data?: unknown };
    super(b.message ?? 'Something went wrong.');
    this.status = r.status;
    this.code = b.error ?? 'unknown';
    this.data = b.data;
  }
}

type Send = (method: string, path: string, body: unknown, token: string | undefined) => Promise<ApiResponse>;
export interface Health {
  /** False when the browser would not let the demo store anything. */
  kept: boolean;
  shared: boolean;
  online: boolean;
}

const listeners = new Set<(e: DeskEvent) => void>();
const tell = (e: DeskEvent) => listeners.forEach((fn) => fn(e));
export const health: Health = { kept: true, shared: false, online: true };
const healthWatchers = new Set<() => void>();
const setHealth = (h: Partial<Health>) => {
  Object.assign(health, h);
  healthWatchers.forEach((fn) => fn());
};

function workerSend(): Send {
  let post: (m: ToHost) => void;
  const waiting = new Map<number, { ok: (r: ApiResponse) => void; no: (e: Error) => void }>();
  const receive = ({ data }: MessageEvent<FromHost>) => {
    if ('event' in data) tell(data.event);
    else if ('ready' in data) setHealth({ kept: data.kept, shared: data.shared });
    else {
      waiting.get(data.id)?.ok(data.res);
      waiting.delete(data.id);
    }
  };
  const failed = () => {
    setHealth({ online: false });
    waiting.forEach((w) => w.no(new Error('The desk’s backend stopped. Reload the page to start it again.')));
    waiting.clear();
  };
  if (typeof SharedWorker !== 'undefined') {
    const w = new SharedWorker(new URL('./backend/shared.worker.ts', import.meta.url), { type: 'module', name: workerName('answerdesk') });
    w.onerror = failed;
    w.port.onmessage = receive;
    post = (m) => w.port.postMessage(m);
  } else {
    const w = new Worker(new URL('./backend/solo.worker.ts', import.meta.url), { type: 'module', name: workerName('answerdesk') });
    w.onerror = failed;
    w.onmessage = receive;
    post = (m) => w.postMessage(m);
  }
  let n = 0;
  return (method, path, body, token) =>
    new Promise((ok, no) => {
      const id = ++n;
      waiting.set(id, { ok, no });
      post({ id, req: { method, path, body, ...(token ? { token } : {}) } });
    });
}

function httpSend(): Send {
  return async (method, path, body, token) => {
    try {
      const r = await fetch(`/api${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      setHealth({ online: true });
      return { status: r.status, body: await r.json().catch(() => null) };
    } catch {
      setHealth({ online: false });
      throw new Error('The desk’s server cannot be reached.');
    }
  };
}

const send: Send = __DEMO__ ? workerSend() : httpSend();

/** Server events arrive as a stream read with fetch, so the token stays out of the address. */
async function follow(token: string, stop: AbortSignal) {
  while (!stop.aborted) {
    try {
      const r = await fetch('/api/events', { headers: { authorization: `Bearer ${token}` }, signal: stop });
      if (!r.ok || !r.body) throw new Error();
      setHealth({ online: true });
      tell({ type: 'reset' }); // Anything may have changed while we were away.
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        const parts = buffer.split('\n\n');
        buffer = parts.pop()!;
        for (const p of parts) if (p.startsWith('data: ')) tell(JSON.parse(p.slice(6)) as DeskEvent);
      }
    } catch {
      if (stop.aborted) return;
      setHealth({ online: false });
    }
    await new Promise((ok) => setTimeout(ok, 2000));
  }
}

export interface Me {
  actor: Actor;
  writers: { id: string; label: string; model: string; description: string }[];
  config: RetrievalConfig;
  presets: RetrievalConfig[];
}

const KEY = 'answerdesk-role';
let token: string | undefined;
let following: AbortController | undefined;

export const savedRole = (): Role | null => {
  const r = sessionStorage.getItem(KEY);
  return r === 'support' || r === 'lead' || r === 'customer' ? r : null;
};

export async function signIn(role: Role): Promise<Me> {
  const old = token;
  const r = await send('POST', '/session', { role }, undefined);
  if (r.status !== 200) throw new ApiError(r);
  token = (r.body as { token: string }).token;
  if (old) void send('DELETE', '/session', undefined, old).catch(() => undefined);
  sessionStorage.setItem(KEY, role);
  if (!__DEMO__) {
    following?.abort();
    following = new AbortController();
    if (role !== 'customer') void follow(token, following.signal);
  }
  return api<Me>('GET', '/me');
}

export function signOut() {
  if (token) void send('DELETE', '/session', undefined, token).catch(() => undefined);
  token = undefined;
  following?.abort();
  sessionStorage.removeItem(KEY);
}

let again: Promise<unknown> | null = null;

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  let r = await send(method, path, body, token);
  // Sessions live in memory, so a restarted backend has forgotten this one.
  if (r.status === 401 && savedRole()) {
    again ??= signIn(savedRole()!).finally(() => (again = null));
    await again;
    r = await send(method, path, body, token);
  }
  if (r.status >= 400) throw new ApiError(r);
  return r.body as T;
}

export function onDesk(fn: (e: DeskEvent) => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export function useHealth(): Health {
  const [h, set] = useState({ ...health });
  useEffect(() => {
    const fn = () => set({ ...health });
    healthWatchers.add(fn);
    fn();
    return () => void healthWatchers.delete(fn);
  }, []);
  return h;
}

/** Reads one address and reads it again whenever a matching event arrives. */
export function useDesk<T>(path: string | null, when: (e: DeskEvent) => boolean = () => true): { data: T | null; error: Error | null; reload: () => Promise<void> } {
  const [state, set] = useState<{ path: string | null; data: T | null; error: Error | null }>({ path, data: null, error: null });
  const latest = useRef(0);
  const matcher = useRef(when);
  matcher.current = when;
  const reload = useCallback(async () => {
    if (!path) return;
    const n = ++latest.current;
    try {
      const data = await api<T>('GET', path);
      if (n === latest.current) set({ path, data, error: null });
    } catch (e) {
      if (n === latest.current) set((s) => ({ path, data: s.path === path ? s.data : null, error: e as Error }));
    }
  }, [path]);
  useEffect(() => {
    void reload();
    return onDesk((e) => {
      if (e.type === 'reset' || matcher.current(e)) void reload();
    });
  }, [reload]);
  return { data: state.path === path ? state.data : null, error: state.path === path ? state.error : null, reload };
}

export function useNow(everyMs = 20_000): number {
  const [now, set] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => set(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

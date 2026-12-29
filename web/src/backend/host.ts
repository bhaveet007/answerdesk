import { handle, type ApiRequest, type ApiResponse } from '../../../core/api.ts';
import { Desk, type DeskEvent } from '../../../core/desk.ts';
import { MemoryStore, type Store } from '../../../core/store.ts';
import { IdbStore } from './idb.ts';

export type ToHost = { id: number; req: ApiRequest };
export type FromHost = { id: number; res: ApiResponse } | { event: DeskEvent } | { ready: true; kept: boolean; shared: boolean };

interface Port {
  postMessage(m: FromHost): void;
  onmessage: ((e: MessageEvent<ToHost>) => void) | null;
}

let kept = true;
const opening: Promise<Desk> = (async () => {
  let store: Store;
  try {
    store = await IdbStore.open();
  } catch {
    store = new MemoryStore();
    kept = false;
  }
  return Desk.open({ store, now: () => Date.now(), perf: () => performance.now(), random: () => crypto.randomUUID().replaceAll('-', '') });
})();

/** Serves the API to one page. A shared worker calls this once for every open tab. */
export function serve(port: Port, shared: boolean) {
  port.onmessage = async ({ data }) => {
    const desk = await opening.catch(() => null);
    if (!desk) return port.postMessage({ id: data.id, res: { status: 503, body: { error: 'storage', message: 'The desk could not open its storage in this browser.' } } });
    port.postMessage({ id: data.id, res: await handle(desk, data.req) });
  };
  void opening.then(
    (desk) => {
      desk.on((event) => port.postMessage({ event }));
      port.postMessage({ ready: true, kept, shared });
    },
    () => undefined,
  );
}

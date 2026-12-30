import type { Put, Store } from '../../../core/store.ts';
import { nameFor } from '../../../core/region.ts';

const wait = <T>(r: IDBRequest<T>) =>
  new Promise<T>((ok, no) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error ?? new Error('Storage failed'));
  });

/** The desk's rows in IndexedDB. Each commit is one transaction. */
export class IdbStore implements Store {
  private db: IDBDatabase;
  private constructor(db: IDBDatabase) {
    this.db = db;
  }
  static async open(name = nameFor('answerdesk')): Promise<IdbStore> {
    const r = indexedDB.open(name, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('rows');
    const db = await wait(r);
    db.onversionchange = () => db.close();
    return new IdbStore(db);
  }
  async load(): Promise<Put[]> {
    return (await wait(this.db.transaction('rows').objectStore('rows').getAll())) as Put[];
  }
  commit(puts: Put[], replace = false): Promise<void> {
    return new Promise((ok, no) => {
      const tx = this.db.transaction('rows', 'readwrite', { durability: 'strict' });
      const rows = tx.objectStore('rows');
      if (replace) rows.clear();
      for (const p of puts) rows.put(p, `${p.c}/${p.id}`);
      tx.oncomplete = () => ok();
      tx.onabort = tx.onerror = () => no(tx.error ?? new Error('Storage failed'));
    });
  }
}

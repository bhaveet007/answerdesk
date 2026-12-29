/** Where the desk keeps things. Each commit is all or nothing. */
export type Collection = 'customers' | 'orders' | 'docs' | 'tickets' | 'runs' | 'audit' | 'meta';
export const COLLECTIONS: Collection[] = ['customers', 'orders', 'docs', 'tickets', 'runs', 'audit', 'meta'];

export interface Put {
  c: Collection;
  id: string;
  v: unknown;
}

export interface Store {
  load(): Promise<Put[]>;
  /** Writes every row in one transaction. With `replace`, everything else is removed in that transaction. */
  commit(puts: Put[], replace?: boolean): Promise<void>;
}

export class MemoryStore implements Store {
  rows = new Map<string, Put>();
  async load() {
    return [...this.rows.values()].map((p) => structuredClone(p));
  }
  async commit(puts: Put[], replace = false) {
    if (replace) this.rows.clear();
    for (const p of puts) this.rows.set(`${p.c}/${p.id}`, structuredClone(p));
  }
}

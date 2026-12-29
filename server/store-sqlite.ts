import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Collection, Put, Store } from '../core/store.ts';

/** Rows in one SQLite file. Every commit is one transaction. */
export class SqliteStore implements Store {
  private db: DatabaseSync;
  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS rows (c TEXT NOT NULL, id TEXT NOT NULL, v TEXT NOT NULL, PRIMARY KEY (c, id)) WITHOUT ROWID;`);
  }
  async load(): Promise<Put[]> {
    return this.db.prepare('SELECT c, id, v FROM rows ORDER BY c, id').all().map((r) => ({ c: r['c'] as Collection, id: r['id'] as string, v: JSON.parse(r['v'] as string) }));
  }
  async commit(puts: Put[], replace = false): Promise<void> {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (replace) this.db.exec('DELETE FROM rows');
      const stmt = this.db.prepare('INSERT INTO rows (c, id, v) VALUES (?, ?, ?) ON CONFLICT (c, id) DO UPDATE SET v = excluded.v');
      for (const p of puts) stmt.run(p.c, p.id, JSON.stringify(p.v));
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  close() {
    this.db.close();
  }
}

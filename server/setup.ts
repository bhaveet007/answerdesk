import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { Desk } from '../core/desk.ts';
import type { Store } from '../core/store.ts';
import { builtInWriter, gullibleWriter, type Writer } from '../core/writer.ts';
import { SqliteStore } from './store-sqlite.ts';
import { anthropicWriter } from './writer-anthropic.ts';

export async function openDesk(env: NodeJS.ProcessEnv = process.env, store?: Store): Promise<Desk> {
  const writers: Writer[] = [builtInWriter, gullibleWriter];
  let defaultWriter = 'built-in';
  if (env['ANTHROPIC_API_KEY']) {
    writers.unshift(anthropicWriter({
      apiKey: env['ANTHROPIC_API_KEY'], model: env['ANSWERDESK_MODEL'] ?? 'claude-opus-5-6',
      inputPrice: Number(env['ANSWERDESK_INPUT_PRICE'] ?? 4), outputPrice: Number(env['ANSWERDESK_OUTPUT_PRICE'] ?? 20), ...(env['ANTHROPIC_BASE_URL'] ? { baseURL: env['ANTHROPIC_BASE_URL'] } : {}),
    }));
    defaultWriter = 'hosted';
  }
  return Desk.open({
    store: store ?? new SqliteStore(env['ANSWERDESK_DB'] ?? join(import.meta.dirname, '..', 'data', 'answerdesk.db')),
    now: () => Date.now(), perf: () => performance.now(), random: () => randomBytes(18).toString('hex'), writers, defaultWriter,
  });
}

import { Desk } from '../core/desk.ts';
import { MemoryStore, type Store } from '../core/store.ts';
import type { Actor, StaffTicketLike } from './types.ts';
import { DAY } from '../core/text.ts';

export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

export async function setup(store: Store = new MemoryStore(), seed = 1) {
  const clock = { t: Date.UTC(2026, 4, 20, 10), add(ms: number) { this.t += ms; } };
  const r = rng(seed);
  const desk = await Desk.open({ store, now: () => clock.t, perf: () => clock.t, random: () => Array.from({ length: 24 }, () => Math.floor(r() * 16).toString(16)).join('') });
  const support = desk.signIn('support').actor as Actor;
  const lead = desk.signIn('lead').actor as Actor;
  const customer = desk.signIn('customer').actor as Actor;
  const see = (id: string) => desk.view(lead, id) as StaffTicketLike;
  return { desk, clock, store, support, lead, customer, see, DAY };
}

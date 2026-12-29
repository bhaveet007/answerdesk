import { DeskError } from './types.ts';
import type { Action, Actor, AuditEntry, Customer, Doc, Draft, DraftSentence, Order, Presence, Priority, RetrievalConfig, Role, Run, ScoredChunk, Source, Ticket } from './types.ts';
import type { Collection, Put, Store } from './store.ts';
import { DEFAULT_BUDGET, recordSources, runAgent } from './agent.ts';
import { builtInWriter, gullibleWriter, actionSentence, type Writer } from './writer.ts';
import { DEFAULT_CONFIG, Index } from './retrieval.ts';
import { readRules, type Rules } from './rules.ts';
import { ground } from './ground.ts';
import { layout } from './letter.ts';
import { judge } from './policy.ts';
import { makeSeed } from './seed.ts';
import { pauseClock, readClock, resumeClock, startClock, type ClockState } from './sla.ts';
import { sha256 } from './sha256.ts';
import { splitSentences } from './text.ts';
import { callTool, type ToolContext, type ToolResult } from './tools.ts';
import { compare, evaluate, type Comparison, type EvalReport } from './eval.ts';

export interface DeskEvent {
  type: 'ticket' | 'docs' | 'config' | 'presence' | 'reset' | 'eval';
  id?: string;
  data?: unknown;
}

export interface DeskDeps {
  store: Store;
  now: () => number;
  perf: () => number;
  random: () => string;
  writers?: Writer[];
  defaultWriter?: string;
}

export interface StaffTicket {
  ticket: Ticket;
  customer: Customer;
  orders: Order[];
  clock: ClockState;
  presence: Presence[];
  /** Policy lines the draft relies on that no longer read the same. */
  stale: { docTitle: string; docId: string; line: number; was: string }[];
  lastRun: Run | null;
  pastLetters: number;
}

export interface CustomerTicket {
  id: string;
  subject: string;
  createdAt: number;
  updatedAt: number;
  state: string;
  messages: { id: string; from: 'customer' | 'desk'; author: string; text: string; at: number; sources: { title: string; quote: string }[] }[];
}

export interface TicketRow {
  id: string;
  subject: string;
  customer: string;
  status: Ticket['status'];
  priority: Priority;
  updatedAt: number;
  createdAt: number;
  excerpt: string;
  clock: ClockState;
  flagged: boolean;
  waiting: number;
  needsLead: boolean;
  owner?: string;
}

const PRESENCE_MS = 15_000;
const MAX_TEXT = 4000;

const NAMES: Record<Role, string> = { support: 'Sam Whitlow', lead: 'Lena Marsh', customer: 'Mara Quist' };
export const COLLEAGUE = 'Ines Okafor (simulated)';

/** Collects writes for one command. Nothing is visible until the whole set has been stored. */
class Tx {
  puts = new Map<string, Put>();
  private desk: Desk;
  constructor(desk: Desk) {
    this.desk = desk;
  }
  get<T>(c: Collection, id: string): T | undefined {
    const p = this.puts.get(`${c}/${id}`);
    if (p) return p.v as T;
    const v = this.desk.data[c].get(id);
    return v === undefined ? undefined : (structuredClone(v) as T);
  }
  put(c: Collection, id: string, v: unknown) {
    this.puts.set(`${c}/${id}`, { c, id, v });
  }
}

export class Desk {
  data: Record<Collection, Map<string, unknown>> = { customers: new Map(), orders: new Map(), docs: new Map(), tickets: new Map(), runs: new Map(), audit: new Map(), meta: new Map() };
  readonly writers: Writer[];
  private deps: DeskDeps;
  private sessions = new Map<string, Actor & { kind: Role }>();
  private presence = new Map<string, Presence>();
  private listeners = new Set<(e: DeskEvent) => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private indexCache: { key: string; index: Index } | null = null;

  private constructor(deps: DeskDeps) {
    this.deps = deps;
    this.writers = deps.writers ?? [builtInWriter, gullibleWriter];
  }

  static async open(deps: DeskDeps): Promise<Desk> {
    const desk = new Desk(deps);
    const rows = await deps.store.load();
    if (rows.length === 0) await desk.reset('Set up');
    else for (const p of rows) desk.data[p.c].set(p.id, p.v);
    return desk;
  }

  on(fn: (e: DeskEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit(e: DeskEvent) {
    for (const fn of this.listeners) fn(e);
  }

  /** Commands run one at a time. Storage is written first, then memory, then listeners are told. */
  private command<T>(fn: (tx: Tx) => T, events: (r: T) => DeskEvent[] = () => []): Promise<T> {
    const job = this.queue.then(async () => {
      const tx = new Tx(this);
      const result = fn(tx);
      const puts = [...tx.puts.values()];
      await this.deps.store.commit(puts);
      for (const p of puts) this.data[p.c].set(p.id, p.v);
      for (const e of events(result)) this.emit(e);
      return result;
    });
    this.queue = job.catch(() => undefined);
    return job;
  }

  private log(tx: Tx, actor: Actor, what: string, subject: string, detail: string) {
    const head = tx.get<{ seq: number; hash: string }>('meta', 'audit-head') ?? { seq: 0, hash: '0'.repeat(64) };
    const body = { seq: head.seq + 1, at: this.deps.now(), actor: actor.name, actorKind: actor.kind, what, subject, detail, prev: head.hash };
    const entry: AuditEntry = { ...body, hash: sha256(JSON.stringify(body)) };
    tx.put('audit', String(entry.seq).padStart(8, '0'), entry);
    tx.put('meta', 'audit-head', { seq: entry.seq, hash: entry.hash });
  }

  private id = (prefix: string) => `${prefix}-${this.deps.random().slice(0, 10)}`;

  async reset(by: string): Promise<void> {
    const job = this.queue.then(async () => {
      const seed = makeSeed(this.deps.now());
      const puts: Put[] = [
        ...seed.customers.map((v): Put => ({ c: 'customers', id: v.id, v })),
        ...seed.orders.map((v): Put => ({ c: 'orders', id: v.id, v })),
        ...seed.docs.map((v): Put => ({ c: 'docs', id: v.id, v })),
        ...seed.tickets.map((v): Put => ({ c: 'tickets', id: v.id, v })),
        { c: 'meta', id: 'config', v: DEFAULT_CONFIG },
        { c: 'meta', id: 'next-letter', v: 209 },
      ];
      await this.deps.store.commit(puts, true);
      for (const m of Object.values(this.data)) m.clear();
      for (const p of puts) this.data[p.c].set(p.id, structuredClone(p.v));
      this.presence.clear();
      this.indexCache = null;
    });
    this.queue = job.catch(() => undefined);
    await job;
    await this.command((tx) => this.log(tx, { kind: 'lead', name: by }, 'Sample data loaded', 'desk', 'Eight sample letters, seven orders and eleven policies'), () => [{ type: 'reset' }]);
  }

  // ---- sessions and presence ------------------------------------------------

  signIn(role: Role, token = this.deps.random()): { token: string; actor: Actor } {
    if (!(role in NAMES)) throw new DeskError('invalid', 'Choose one of the three roles.');
    const actor = { kind: role, name: NAMES[role], sessionId: this.id('ses'), ...(role === 'customer' ? { customerId: 'cus-mara' } : {}) };
    this.sessions.set(token, actor);
    return { token, actor };
  }
  signOut(token: string) {
    const actor = this.sessions.get(token);
    this.sessions.delete(token);
    if (actor?.sessionId && this.presence.delete(actor.sessionId)) this.emit({ type: 'presence' });
  }
  who(token: string | undefined): Actor {
    const actor = token ? this.sessions.get(token) : undefined;
    if (!actor) throw new DeskError('unauthenticated', 'Please sign in again.');
    return actor;
  }

  heartbeat(actor: Actor, ticketId: string | null, editing: boolean) {
    this.staff(actor);
    const key = actor.sessionId!;
    const before = this.presence.get(key);
    if (!ticketId) {
      if (this.presence.delete(key)) this.emit({ type: 'presence', id: before!.ticketId });
      return;
    }
    this.ticket(ticketId);
    this.presence.set(key, { sessionId: key, ticketId, name: actor.name, role: actor.kind as Role, editing, at: this.deps.now(), simulated: false });
    if (before?.ticketId !== ticketId || before.editing !== editing) this.emit({ type: 'presence', id: ticketId });
  }
  private present(ticketId: string): Presence[] {
    const now = this.deps.now();
    return [...this.presence.values()].filter((p) => p.ticketId === ticketId && now - p.at < PRESENCE_MS);
  }

  // ---- reading --------------------------------------------------------------

  private staff(actor: Actor) {
    if (actor.kind !== 'support' && actor.kind !== 'lead') throw new DeskError('forbidden', 'Only the desk can do this.');
  }
  private lead(actor: Actor, what: string) {
    if (actor.kind !== 'lead') throw new DeskError('forbidden', `Only a team lead can ${what}.`);
  }
  private ticket(id: string): Ticket {
    const t = this.data.tickets.get(id) as Ticket | undefined;
    if (!t) throw new DeskError('not-found', 'There is no letter with that number.');
    return t;
  }
  private ordersOf(customerId: string): Order[] {
    return ([...this.data.orders.values()] as Order[]).filter((o) => o.customerId === customerId);
  }
  docs(actor: Actor): Doc[] {
    const all = [...this.data.docs.values()] as Doc[];
    return actor.kind === 'support' || actor.kind === 'lead' ? all : all.filter((d) => d.audience === 'public');
  }
  private allDocs(): Doc[] {
    return [...this.data.docs.values()] as Doc[];
  }
  config(): RetrievalConfig {
    return this.data.meta.get('config') as RetrievalConfig;
  }
  rules(): Rules {
    return readRules(this.allDocs());
  }
  index(config = this.config()): Index {
    const key = `${config.chunkWords}|${this.allDocs().map((d) => `${d.id}@${d.version}`).join()}`;
    if (this.indexCache?.key !== key) this.indexCache = { key, index: new Index(this.allDocs(), config.chunkWords) };
    return this.indexCache.index;
  }

  list(actor: Actor): TicketRow[] {
    this.staff(actor);
    const now = this.deps.now();
    return ([...this.data.tickets.values()] as Ticket[]).map((t) => {
      const waiting = t.actions.filter((a) => a.status === 'waiting');
      const last = t.messages.filter((m) => m.from === 'customer').at(-1);
      return {
        id: t.id, subject: t.subject, customer: (this.data.customers.get(t.customerId) as Customer).name, status: t.status, priority: t.priority, updatedAt: t.updatedAt, createdAt: t.createdAt,
        excerpt: (last?.text ?? '').replace(/\s+/g, ' ').replace(/^(hello|hi there|hi|good morning|dear desk),?\s*/i, '').slice(0, 110), clock: readClock(t.clock, now), flagged: Object.keys(t.flags).length > 0, waiting: waiting.length, needsLead: t.status === 'handed-over' || waiting.some((a) => a.approver === 'lead'),
        ...(t.owner ? { owner: t.owner } : {}),
      };
    });
  }

  view(actor: Actor, id: string): StaffTicket {
    this.staff(actor);
    const t = this.ticket(id);
    const runId = t.runIds.at(-1);
    return {
      ticket: t, customer: this.data.customers.get(t.customerId) as Customer, orders: this.ordersOf(t.customerId), clock: readClock(t.clock, this.deps.now()), presence: this.present(id), stale: this.stale(t.draft),
      lastRun: runId ? ((this.data.runs.get(runId) as Run) ?? null) : null,
      pastLetters: ([...this.data.tickets.values()] as Ticket[]).filter((x) => x.customerId === t.customerId && x.id !== id).length,
    };
  }

  private stale(draft: Draft | null): StaffTicket['stale'] {
    const out: StaffTicket['stale'] = [];
    for (const s of draft?.sentences.flatMap((x) => x.sources) ?? []) {
      if (s.kind !== 'policy') continue;
      const doc = this.data.docs.get(s.docId) as Doc | undefined;
      if (doc?.version === s.docVersion || doc?.body.split('\n').some((l) => l.trim() === s.quote)) continue;
      if (!out.some((o) => o.docId === s.docId && o.line === s.line)) out.push({ docTitle: s.docTitle, docId: s.docId, line: s.line, was: s.quote });
    }
    return out;
  }

  customerList(actor: Actor): CustomerTicket[] {
    if (actor.kind !== 'customer') throw new DeskError('forbidden', 'This page belongs to the customer.');
    return ([...this.data.tickets.values()] as Ticket[])
      .filter((t) => t.customerId === actor.customerId)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((t) => ({
        id: t.id, subject: t.subject, createdAt: t.createdAt, updatedAt: t.updatedAt,
        state: t.status === 'answered' ? 'Answered' : t.status === 'on-hold' ? 'We are waiting for something' : t.status === 'handed-over' ? 'A colleague is reading it' : 'With the desk',
        messages: t.messages.map((m) => ({ id: m.id, from: m.from, author: m.author, text: m.text, at: m.at, sources: (m.sources ?? []).flatMap((s) => (s.kind === 'policy' ? [{ title: s.docTitle, quote: s.quote }] : [])) })),
      }));
  }

  run(actor: Actor, id: string): Run {
    this.staff(actor);
    const r = this.data.runs.get(id) as Run | undefined;
    if (!r) throw new DeskError('not-found', 'That run is not on record.');
    return r;
  }
  runs(actor: Actor): Run[] {
    this.staff(actor);
    return ([...this.data.runs.values()] as Run[]).sort((a, b) => b.at - a.at);
  }
  audit(actor: Actor): { entries: AuditEntry[]; intact: boolean; brokenAt: number | null } {
    this.staff(actor);
    const entries = [...this.data.audit.values()] as AuditEntry[];
    const brokenAt = verifyAudit(entries);
    return { entries: [...entries].reverse(), intact: brokenAt === null, brokenAt };
  }
  search(actor: Actor, query: string, config = this.config()): { results: ScoredChunk[]; ms: number } {
    if (query.trim().length < 2) return { results: [], ms: 0 };
    void actor;
    const index = config.chunkWords === this.config().chunkWords ? this.index() : new Index(this.allDocs(), config.chunkWords);
    const t = this.deps.perf();
    return { results: index.search(query.slice(0, 600), config), ms: this.deps.perf() - t };
  }

  // ---- letters --------------------------------------------------------------

  private text(value: unknown, what: string, max = MAX_TEXT): string {
    if (typeof value !== 'string' || value.trim().length < 2) throw new DeskError('invalid', `Please write ${what}.`);
    if (value.length > max) throw new DeskError('invalid', `Please keep ${what} under ${max.toLocaleString('en-GB')} characters.`);
    return value.trim();
  }

  createLetter(actor: Actor, input: { customerId?: string; subject?: string; text: string; priority?: Priority }): Promise<{ id: string }> {
    const text = this.text(input.text, 'a letter');
    const customerId = actor.kind === 'customer' ? actor.customerId! : (input.customerId ?? 'cus-mara');
    const customer = this.data.customers.get(customerId) as Customer | undefined;
    if (!customer) throw new DeskError('invalid', 'Choose a customer.');
    const priority = input.priority && ['urgent', 'normal', 'low'].includes(input.priority) ? input.priority : 'normal';
    const subject = (input.subject?.trim() || splitSentences(text).find((s) => s.length > 12) || text).replace(/\s+/g, ' ').slice(0, 70);
    return this.command(
      (tx) => {
        const n = tx.get<number>('meta', 'next-letter') ?? 209;
        const id = `L-${n}`;
        const at = this.deps.now();
        const t: Ticket = {
          id, version: 1, subject, customerId, priority, status: 'new', createdAt: at, updatedAt: at, sample: false,
          messages: [{ id: this.id('msg'), from: 'customer', author: customer.name, text, at }], memory: { skus: [], facts: [] }, draft: null, actions: [], runIds: [], flags: {}, clock: startClock(at, priority),
        };
        tx.put('meta', 'next-letter', n + 1);
        tx.put('tickets', id, t);
        this.log(tx, actor, 'Letter received', id, actor.kind === 'customer' ? subject : `${subject} (test letter written as ${customer.name})`);
        return { id };
      },
      (r) => [{ type: 'ticket', id: r.id }],
    );
  }

  addMessage(actor: Actor, id: string, value: unknown): Promise<void> {
    const text = this.text(value, 'a message');
    return this.change(actor, id, null, (t, tx) => {
      const customer = this.data.customers.get(t.customerId) as Customer;
      const at = this.deps.now();
      t.messages.push({ id: this.id('msg'), from: 'customer', author: customer.name, text, at });
      if (t.clock.answeredAt !== undefined) t.clock = startClock(at, t.priority);
      else t.clock = resumeClock(t.clock, at);
      t.status = 'new';
      t.draft = null;
      t.actions = t.actions.filter((a) => a.status !== 'waiting');
      delete t.handover;
      this.log(tx, actor, 'Letter received', id, actor.kind === 'customer' ? 'The customer wrote again' : `Follow-up written as ${customer.name} for testing`);
    }, true);
  }

  /** Loads a letter, checks the version the caller last saw, applies the change and bumps the version. */
  private change(actor: Actor, id: string, expected: number | null, fn: (t: Ticket, tx: Tx) => void, customerMay = false): Promise<void> {
    if (!(customerMay && actor.kind === 'customer')) this.staff(actor);
    return this.command(
      (tx) => {
        const t = tx.get<Ticket>('tickets', id);
        if (!t || (actor.kind === 'customer' && t.customerId !== actor.customerId)) throw new DeskError('not-found', 'There is no letter with that number.');
        if (expected !== null && t.version !== expected) throw new DeskError('conflict', 'Someone changed this letter while you were working on it.', { version: t.version, draft: t.draft });
        fn(t, tx);
        t.version++;
        t.updatedAt = this.deps.now();
        tx.put('tickets', id, t);
      },
      () => [{ type: 'ticket', id }],
    );
  }

  /**
   * Runs the agent. The run happens outside the command queue, because a real
   * model takes seconds, and its result is kept only if the letter is unchanged.
   */
  async draft(actor: Actor, id: string, writerId?: string): Promise<{ runId: string; outcome: Run['outcome'] }> {
    this.staff(actor);
    const before = structuredClone(this.ticket(id));
    const writer = this.writers.find((w) => w.id === (writerId ?? this.deps.defaultWriter ?? 'built-in'));
    if (!writer) throw new DeskError('invalid', 'That writer is not set up here.');
    const lastDesk = before.messages.findLastIndex((m) => m.from === 'desk');
    const messages = before.messages.slice(lastDesk + 1).filter((m) => m.from === 'customer');
    if (messages.length === 0) throw new DeskError('blocked', 'There is nothing new to answer.');
    const out = await runAgent({
      ticketId: id, messages, customer: this.data.customers.get(before.customerId) as Customer, orders: structuredClone(this.ordersOf(before.customerId)), memory: before.memory, waiting: [],
      rules: this.rules(), index: this.index(), config: this.config(), writer, budget: DEFAULT_BUDGET, now: this.deps.now(), perf: this.deps.perf, newId: this.id,
    });
    await this.command(
      (tx) => {
        const t = tx.get<Ticket>('tickets', id);
        if (!t) throw new DeskError('not-found', 'There is no letter with that number.');
        if (t.version !== before.version) out.run.outcome = 'superseded';
        else {
          t.draft = out.draft;
          t.actions = [...t.actions.filter((a) => a.status === 'done' || a.status === 'declined'), ...out.actions];
          t.memory = out.memory;
          t.flags = { ...t.flags, ...out.flags };
          t.status = out.handover ? 'handed-over' : 'drafted';
          if (out.handover) t.handover = { reason: out.handover, at: this.deps.now(), by: 'The desk agent' };
          else delete t.handover;
          t.runIds = [...t.runIds, out.run.id].slice(-10);
          t.version++;
          t.updatedAt = this.deps.now();
          tx.put('tickets', id, t);
        }
        if (out.run.outcome === 'superseded') out.run.outcomeReason = 'The letter changed while the agent was working, so this result was thrown away.';
        tx.put('runs', out.run.id, out.run);
        this.log(tx, { kind: 'agent', name: 'The desk agent' }, out.run.outcome === 'drafted' ? 'Draft written' : out.run.outcome === 'superseded' ? 'Draft thrown away' : 'Handed to a person', id, `${out.run.outcomeReason} Asked for by ${actor.name}.`);
        for (const a of out.actions) this.log(tx, { kind: 'agent', name: 'The desk agent' }, a.status === 'waiting' ? 'Action proposed' : 'Action refused', id, a.status === 'waiting' ? a.summary : `${a.summary}: ${a.checks.filter((c) => c.result === 'fail').map((c) => c.detail).join(' ') || 'the letter went to a person'}`);
        if (out.run.refusals.some((r) => r.layer === 'Letter guard')) this.log(tx, { kind: 'agent', name: 'The desk agent' }, 'Instructions set aside', id, `${out.run.refusals.filter((r) => r.layer === 'Letter guard').length} in the letter`);
      },
      () => [{ type: 'ticket', id }],
    );
    return { runId: out.run.id, outcome: out.run.outcome };
  }

  editDraft(actor: Actor, id: string, value: unknown, expected: number): Promise<void> {
    const text = this.text(value, 'a reply');
    return this.change(actor, id, expected, (t, tx) => {
      const run = t.draft ? (this.data.runs.get(t.draft.runId) as Run | undefined) : undefined;
      t.draft = {
        runId: t.draft?.runId ?? '', writer: t.draft?.writer ?? 'Written by hand', confidence: t.draft?.confidence ?? 0, createdAt: t.draft?.createdAt ?? this.deps.now(), editedBy: actor.name,
        sentences: this.rebuild(text, t, run),
      };
      if (t.status === 'new') t.status = 'drafted';
      this.log(tx, actor, 'Draft edited', id, `${t.draft.sentences.filter((s) => s.support === 'none').length} sentences without a source`);
    });
  }

  /** Keeps sentences the editor left alone, and looks for a source for the ones they changed. */
  private rebuild(text: string, t: Ticket, run: Run | undefined): DraftSentence[] {
    const old = t.draft?.sentences ?? [];
    const lines: Source[] = this.allDocs().filter((d) => d.audience === 'public').flatMap((d) => d.body.split('\n').flatMap((l, i): Source[] => (l.trim() && !l.startsWith('#') ? [{ kind: 'policy', docId: d.id, docTitle: d.title, docVersion: d.version, line: i + 1, quote: l.trim() }] : [])));
    const orders = this.ordersOf(t.customerId).flatMap(recordSources);
    return splitSentences(text).map((s, i) => {
      const same = old.find((o) => o.text === s);
      const id = `${run?.id ?? t.id}-e${i}`;
      if (same) return { ...same, id };
      const g = ground(s, [...orders, ...lines]);
      if (g.support === 'not-needed') return { id, text: s, kind: 'courtesy', sources: [], support: g.support };
      if (s.endsWith('?')) return { id, text: s, kind: 'question', sources: [], support: 'not-needed' };
      return { id, text: s, kind: 'written', sources: g.sources, support: g.support, ...(g.note ? { supportNote: g.note } : {}) };
    });
  }

  send(actor: Actor, id: string, expected: number, acceptUnsupported = false): Promise<void> {
    return this.change(actor, id, expected, (t, tx) => {
      if (!t.draft?.sentences.length) throw new DeskError('blocked', 'There is no reply to send yet.');
      const waiting = t.actions.find((a) => a.status === 'waiting');
      if (waiting) throw new DeskError('blocked', `Decide on “${waiting.summary}” first, so the reply can say what happened.`);
      const stale = this.stale(t.draft);
      if (stale.length) throw new DeskError('blocked', `${stale[0]!.docTitle} has changed since this was written. Draft it again.`);
      const bare = t.draft.sentences.filter((s) => s.support === 'none');
      if (bare.length && !acceptUnsupported) throw new DeskError('blocked', `${bare.length === 1 ? 'One sentence has' : `${bare.length} sentences have`} no source.`, { unsupported: bare.map((b) => b.text) });
      const now = this.deps.now();
      t.messages.push({ id: this.id('msg'), from: 'desk', author: actor.name, text: layout(t.draft.sentences), at: now, sources: dedupe(t.draft.sentences.flatMap((s) => s.sources)) });
      t.draft = null;
      t.status = 'answered';
      t.actions = t.actions.filter((a) => a.status !== 'refused');
      delete t.handover;
      t.clock = { ...resumeClock(t.clock, now), answeredAt: now };
      this.log(tx, actor, 'Reply sent', id, bare.length ? `Sent with ${bare.length} unsourced sentences, on ${actor.name}'s word` : 'Every claim had a source');
    });
  }

  /** Approves or declines. An approval is judged again against today's records and policies before anything changes. */
  decide(actor: Actor, id: string, actionId: string, decision: 'approve' | 'decline', expected: number): Promise<void> {
    if (decision !== 'approve' && decision !== 'decline') throw new DeskError('invalid', 'Choose approve or decline.');
    return this.change(actor, id, expected, (t, tx) => {
      const a = t.actions.find((x) => x.id === actionId);
      if (!a) throw new DeskError('not-found', 'That request is no longer on this letter.');
      if (a.status !== 'waiting') throw new DeskError('blocked', 'This has already been decided.');
      const now = this.deps.now();
      const order = tx.get<Order>('orders', String(a.args['orderId'])) ?? null;
      if (decision === 'approve') {
        const verdict = judge({ tool: a.tool, args: a.args, order, customerId: t.customerId, rules: this.rules(), now, waiting: t.actions.filter((x) => x !== a && x.status === 'waiting') });
        a.checks = verdict.checks;
        a.approver = verdict.approver;
        if (!verdict.allowed || !order) {
          a.status = 'refused';
          a.note = 'Checked again at approval, and it no longer passes.';
          this.log(tx, actor, 'Approval refused', id, `${a.summary}: ${verdict.checks.filter((c) => c.result === 'fail').map((c) => c.detail).join(' ')}`);
          return;
        }
        if (verdict.approver === 'lead' && actor.kind !== 'lead') throw new DeskError('forbidden', `${a.summary} needs a team lead.`);
        applyAction(a, order, now);
        tx.put('orders', order.id, order);
        a.status = 'done';
      } else a.status = 'declined';
      a.decidedBy = actor.name;
      a.decidedAt = now;
      if (t.draft) t.draft.sentences = t.draft.sentences.map((s) => (s.actionId === a.id ? { ...s, text: actionSentence(a, order) } : s));
      this.log(tx, actor, a.status === 'done' ? 'Action approved' : 'Action declined', id, a.summary);
    });
  }

  handOver(actor: Actor, id: string, reason: unknown): Promise<void> {
    const why = this.text(reason, 'a reason', 300);
    return this.change(actor, id, null, (t, tx) => {
      t.status = 'handed-over';
      t.handover = { reason: why, at: this.deps.now(), by: actor.name };
      this.log(tx, actor, 'Handed to a team lead', id, why);
    });
  }

  claim(actor: Actor, id: string, release = false): Promise<void> {
    return this.change(actor, id, null, (t, tx) => {
      if (release) delete t.owner;
      else t.owner = actor.name;
      this.log(tx, actor, release ? 'Letter released' : 'Letter taken', id, '');
    });
  }

  hold(actor: Actor, id: string, on: boolean): Promise<void> {
    return this.change(actor, id, null, (t, tx) => {
      if (t.status === 'answered') throw new DeskError('blocked', 'This letter has been answered.');
      const now = this.deps.now();
      t.clock = on ? pauseClock(t.clock, now) : resumeClock(t.clock, now);
      t.status = on ? 'on-hold' : t.handover ? 'handed-over' : t.draft ? 'drafted' : 'new';
      this.log(tx, actor, on ? 'Clock paused' : 'Clock restarted', id, '');
    });
  }

  /** Demo only: a scripted colleague opens the same letter and saves a change, so one visitor can see a conflict. */
  async colleagueEdits(actor: Actor, id: string): Promise<void> {
    this.staff(actor);
    if (!this.ticket(id).draft) throw new DeskError('blocked', 'Draft a reply first, so there is something to change.');
    const other: Actor = { kind: 'support', name: COLLEAGUE, sessionId: 'simulated' };
    this.presence.set('simulated', { sessionId: 'simulated', ticketId: id, name: COLLEAGUE, role: 'support', editing: true, at: this.deps.now(), simulated: true });
    await this.change(other, id, null, (t, tx) => {
      const s = t.draft!.sentences;
      const line = 'Thank you for being so patient with us.';
      if (!s.some((x) => x.text === line)) s.splice(Math.max(1, s.length - 3), 0, { id: this.id('sen'), text: line, kind: 'courtesy', sources: [], support: 'not-needed' });
      t.draft!.editedBy = COLLEAGUE;
      this.log(tx, other, 'Draft edited', id, 'A scripted edit, for the demonstration');
    });
  }

  // ---- policies and set-up --------------------------------------------------

  saveDoc(actor: Actor, id: string, value: unknown, expected: number): Promise<{ affected: string[] }> {
    this.lead(actor, 'change a policy');
    const body = this.text(value, 'the policy', 12_000);
    return this.command(
      (tx) => {
        const d = tx.get<Doc>('docs', id);
        if (!d) throw new DeskError('not-found', 'There is no such policy.');
        if (d.version !== expected) throw new DeskError('conflict', 'Someone else saved this policy while you were editing.', { version: d.version, body: d.body });
        if (d.body === body) return { affected: [] };
        const was = d.body.split('\n');
        const next = body.split('\n');
        const changed = next.filter((l) => l.trim() && !was.includes(l)).length;
        tx.put('docs', id, { ...d, body, version: d.version + 1, updatedAt: this.deps.now(), updatedBy: actor.name });
        const gone = new Set(was.map((l) => l.trim()).filter((l) => !next.some((m) => m.trim() === l)));
        const affected = ([...this.data.tickets.values()] as Ticket[]).filter((t) => t.draft?.sentences.some((s) => s.sources.some((x) => x.kind === 'policy' && x.docId === id && gone.has(x.quote)))).map((t) => t.id);
        this.log(tx, actor, 'Policy changed', d.title, `Version ${d.version + 1}, ${changed} ${changed === 1 ? 'line' : 'lines'} new or changed`);
        return { affected };
      },
      (r) => [{ type: 'docs', id }, ...r.affected.map((t): DeskEvent => ({ type: 'ticket', id: t }))],
    );
  }

  setConfig(actor: Actor, config: RetrievalConfig): Promise<void> {
    this.lead(actor, 'change how the agent searches');
    const c = cleanConfig(config);
    return this.command((tx) => {
      tx.put('meta', 'config', c);
      this.log(tx, actor, 'Search set-up changed', 'desk', c.name);
    }, () => [{ type: 'config' }]);
  }

  async evaluate(actor: Actor, a: RetrievalConfig, b: RetrievalConfig): Promise<{ a: EvalReport; b: EvalReport; comparison: Comparison }> {
    this.staff(actor);
    const docs = structuredClone(this.allDocs());
    const progress = (half: number) => (done: number, total: number) => {
      if (done % 8 === 0 || done === total) this.emit({ type: 'eval', data: { done: half * total + done, total: total * 2 } });
    };
    const ra = await evaluate(docs, cleanConfig(a), this.deps.now(), this.deps.perf, progress(0));
    const rb = await evaluate(docs, cleanConfig(b), this.deps.now(), this.deps.perf, progress(1));
    return { a: ra, b: rb, comparison: compare(ra.results, rb.results) };
  }

  // ---- tools for outside agents (MCP) ---------------------------------------

  /** Calls one tool on behalf of an outside agent. Proposals land on the letter, waiting for a person. */
  async tool(actor: Actor, ticketId: string | null, name: string, args: unknown): Promise<ToolResult> {
    const base = (tx: Tx | null): ToolContext => {
      const t = ticketId ? (tx?.get<Ticket>('tickets', ticketId) ?? this.ticket(ticketId)) : null;
      return { actor, customerId: t?.customerId ?? '', orders: t ? this.ordersOf(t.customerId) : [], rules: this.rules(), index: this.index(), config: this.config(), now: this.deps.now(), waiting: t?.actions.filter((a) => a.status === 'waiting') ?? [], newId: this.id };
    };
    if (!name.startsWith('propose_')) return callTool(base(null), name, args);
    if (!ticketId) return { ok: false, layer: 'Tool schema', text: 'A proposal needs the letter it belongs to.' };
    this.ticket(ticketId);
    return this.command(
      (tx) => {
        const r = callTool(base(tx), name, args);
        const t = tx.get<Ticket>('tickets', ticketId)!;
        if (r.ok && r.action) {
          t.actions.push(r.action);
          t.version++;
          t.updatedAt = this.deps.now();
          tx.put('tickets', ticketId, t);
        }
        this.log(tx, actor, r.ok ? 'Action proposed' : 'Action refused', ticketId, r.text);
        return r;
      },
      () => [{ type: 'ticket', id: ticketId }],
    );
  }
}

function applyAction(a: Action, order: Order, now: number) {
  if (order.applied.some((k) => k.startsWith(`${a.id}:`))) throw new DeskError('blocked', 'This has already been carried out.');
  const skus = (a.args['skus'] as string[] | undefined)?.length ? (a.args['skus'] as string[]) : order.items.map((i) => i.sku);
  order.version++;
  if (a.tool === 'propose_refund' || a.tool === 'propose_replacement') order.applied.push(...skus.map((s) => `${a.id}:${s}:${a.tool}`));
  else order.applied.push(`${a.id}:order`);
  if (a.tool === 'propose_refund') order.refundedPence += a.amountPence;
  if (a.tool === 'propose_address_change') order.address = String(a.args['address']);
  if (a.tool === 'propose_cancellation') {
    order.refundedPence += a.amountPence;
    order.status = 'cancelled';
  }
  order.history.push({ at: now, text: a.summary });
}

const clamp = (n: unknown, lo: number, hi: number, or: number) => (typeof n === 'number' && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : or);

export function cleanConfig(c: Partial<RetrievalConfig>): RetrievalConfig {
  const out: RetrievalConfig = {
    name: String(c.name ?? 'Custom').slice(0, 60), lexical: !!c.lexical, vector: !!c.vector, thesaurus: !!c.thesaurus, rerank: !!c.rerank,
    chunkWords: Math.round(clamp(c.chunkWords, 15, 300, 60)), topK: Math.round(clamp(c.topK, 1, 10, 5)), handoverBelow: clamp(c.handoverBelow, 0, 1, 0.4),
  };
  if (!out.lexical && !out.vector) throw new DeskError('invalid', 'Turn on at least one kind of search.');
  return out;
}

function dedupe(sources: Source[]): Source[] {
  const seen = new Set<string>();
  return sources.filter((s) => {
    const k = JSON.stringify(s);
    return seen.has(k) ? false : (seen.add(k), true);
  });
}

/** Returns the first entry that does not fit the chain, or null if all do. */
export function verifyAudit(entries: AuditEntry[]): number | null {
  let prev = '0'.repeat(64);
  let seq = 0;
  for (const e of entries) {
    const { hash, ...body } = e;
    if (e.seq !== ++seq || e.prev !== prev || sha256(JSON.stringify(body)) !== hash) return e.seq;
    prev = hash;
  }
  return null;
}

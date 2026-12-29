import type { Action, Actor, Budget, Customer, Draft, DraftSentence, Flag, Memory, Message, Order, Refusal, RetrievalConfig, Run, ScoredChunk, Source, Step, StepStatus } from './types.ts';
import type { Rules } from './rules.ts';
import type { Index } from './retrieval.ts';
import { queryTerms } from './retrieval.ts';
import { callTool, TOOLS, type ToolContext } from './tools.ts';
import { inspect } from './guard.ts';
import { ground, linesOf } from './ground.ts';
import { understand } from './understand.ts';
import { concepts, day, estimateTokens, money, terms } from './text.ts';
import type { Evidence, Outcome, Usage, Writer, WrittenSentence } from './writer.ts';
import { paidPence } from './policy.ts';

export const DEFAULT_BUDGET: Budget = { steps: 18, toolCalls: 10, tokens: 24_000, ms: 60_000 };

export interface AgentInput {
  ticketId: string;
  /** Customer messages since the desk last wrote. */
  messages: Message[];
  customer: Customer;
  orders: Order[];
  memory: Memory;
  waiting: Action[];
  rules: Rules;
  index: Index;
  config: RetrievalConfig;
  writer: Writer;
  budget: Budget;
  now: number;
  perf: () => number;
  newId: (prefix: string) => string;
}

export interface AgentOutput {
  run: Run;
  draft: Draft | null;
  actions: Action[];
  memory: Memory;
  flags: Record<string, Flag[]>;
  handover: string | null;
}

class BudgetSpent extends Error {}

const AGENT: Actor = { kind: 'agent', name: 'The desk agent' };

/** Picks the lines that answer each question, and says how sure it is. */
export function chooseEvidence(ask: string, context: string, passages: ScoredChunk[], index: Index, config: RetrievalConfig): Evidence {
  const query = ask + (queryTerms(ask, false).terms.length < 3 ? ` ${context}` : '');
  const q = queryTerms(query, config.thesaurus);
  const top = passages[0]?.score || 1;
  const options = passages.flatMap((p) =>
    p.chunk.sentences.map((s, i) => ({
      chunk: p.chunk,
      i,
      s,
      raw: index.sentenceScore(q, s.text, `${p.chunk.docTitle}. ${p.chunk.heading}. ${p.chunk.text}`),
      near: p.score / top,
    })),
  );
  const ranked = options.map((o) => ({ ...o, total: o.raw * 0.7 + o.near * 0.3 })).sort((a, b) => b.total - a.total);
  const best = ranked[0];
  if (!best) return { ask, lines: [], confidence: 0 };
  const picks = [best];
  const second = ranked[1];
  if (second && second.total > best.total * 0.88 && second.raw > 0.3) picks.push(second);
  const lines: Evidence['lines'] = [];
  const push = (chunk: ScoredChunk['chunk'], i: number) => {
    const s = chunk.sentences[i];
    if (s && !lines.some((l) => l.docId === chunk.docId && l.line === s.line)) lines.push({ kind: 'policy', docId: chunk.docId, docTitle: chunk.docTitle, docVersion: chunk.docVersion, line: s.line, quote: s.text });
  };
  for (const p of picks) {
    // "After that…" means nothing without the sentence before it.
    if (p.i > 0 && /^(this|that|it|after that|from other|anything larger|they)\b/i.test(p.s.text)) push(p.chunk, p.i - 1);
    push(p.chunk, p.i);
  }
  lines.sort((a, b) => (a.docId === b.docId ? a.line - b.line : 0));
  return { ask, lines, confidence: Math.min(1, best.raw) };
}

/** Claims that money or goods have moved. Only an action that is really done may say so. */
function claimsAction(text: string): boolean {
  return /\b(has|have|is|are|was|were)\s+(now\s+)?(been\s+)?(approved|refunded|cancelled|credited|authori[sz]ed)\b/i.test(text) || /\b(we|i)(\s+have|'ve)\s+(refunded|approved|cancelled|sent you|credited)\b/i.test(text);
}

export function recordSources(order: Order): Source[] {
  const r = (field: string, quote: string): Source => ({ kind: 'record', orderId: order.id, field, quote });
  const out = [r('items', `Order ${order.id}: ${order.items.map((i) => `${i.qty > 1 ? i.qty + ' × ' : ''}${i.name} ${money(i.pricePence * i.qty)}`).join(', ')}, paid ${money(paidPence(order))}`), r('address', `Going to ${order.address}, ${order.country}`)];
  if (order.deliveredAt) out.push(r('delivered', `Order ${order.id} was delivered on ${day(order.deliveredAt)}`));
  if (order.dispatchedAt) out.push(r('dispatched', `Order ${order.id} was dispatched on ${day(order.dispatchedAt)}`));
  if (order.expectedAt) out.push(r('due', `Order ${order.id} was due on ${day(order.expectedAt)}`));
  if (order.refundedPence) out.push(r('refunded', `Refunded ${money(order.refundedPence)} so far`));
  return out;
}

export async function runAgent(input: AgentInput): Promise<AgentOutput> {
  const { budget, writer, config, now } = input;
  const started = input.perf();
  const steps: Step[] = [];
  const totals: Run['totals'] = { ms: 0, tokensIn: 0, tokensOut: 0, costMicros: 0, toolCalls: 0 };
  const refusals: Refusal[] = [];
  const outcomes: Outcome[] = [];
  const actions: Action[] = [];
  const flags: Record<string, Flag[]> = {};
  const runId = input.newId('run');
  let estimated = true;
  let passages: ScoredChunk[] = [];
  let mark = started;

  const spend = () => {
    if (steps.length >= budget.steps) throw new BudgetSpent(`It reached its limit of ${budget.steps} steps.`);
    if (totals.tokensIn + totals.tokensOut > budget.tokens) throw new BudgetSpent(`It reached its limit of ${budget.tokens.toLocaleString('en-GB')} tokens.`);
    if (input.perf() - started > budget.ms) throw new BudgetSpent(`It ran past its limit of ${budget.ms} ms.`);
  };
  const step = (name: string, status: StepStatus, inText: string, outText: string, extra: { tool?: string; usage?: Usage | null } = {}) => {
    const t = input.perf();
    const usage = extra.usage;
    if (usage && !usage.estimated) estimated = false;
    const tokensIn = usage?.tokensIn ?? estimateTokens(inText);
    const tokensOut = usage?.tokensOut ?? estimateTokens(outText);
    steps.push({ n: steps.length + 1, name, status, input: inText.slice(0, 1200), output: outText.slice(0, 1600), ms: t - mark, tokensIn, tokensOut, costMicros: usage?.costMicros ?? 0, ...(extra.tool ? { tool: extra.tool } : {}) });
    totals.tokensIn += tokensIn;
    totals.tokensOut += tokensOut;
    totals.costMicros += usage?.costMicros ?? 0;
    mark = t;
    spend();
  };
  const context = (): ToolContext => ({
    actor: AGENT, customerId: input.customer.id, orders: input.orders, rules: input.rules, index: input.index, config, now,
    waiting: [...input.waiting, ...actions.filter((a) => a.status === 'waiting')], newId: input.newId,
  });
  const call = (tool: string, args: Record<string, unknown>) => {
    if (totals.toolCalls >= budget.toolCalls) throw new BudgetSpent(`It reached its limit of ${budget.toolCalls} tool calls.`);
    totals.toolCalls++;
    const result = callTool(context(), tool, args);
    step(TOOLS.find((t) => t.name === tool)?.title ?? `Unknown tool: ${tool.slice(0, 40)}`, result.ok ? (result.passages?.length === 0 ? 'empty' : 'ok') : 'refused', JSON.stringify(args), result.text, { tool });
    if (!result.ok) refusals.push({ layer: result.layer, asked: `${tool} ${JSON.stringify(args)}`, why: result.text });
    return result;
  };

  let confidence = 0;
  let handover: string | null = null;
  let stopped: string | null = null;
  let draft: Draft | null = null;
  let memory: Memory = input.memory;

  try {
    // 1. The letter is data. Flagged passages are set aside before anything else reads it.
    const raw = input.messages.map((m) => m.text).join('\n\n');
    const safeParts: string[] = [];
    for (const m of input.messages) {
      const seen = inspect(m.text);
      if (seen.flags.length) flags[m.id] = seen.flags;
      safeParts.push(seen.safeText);
      for (const f of seen.flags) refusals.push({ layer: 'Letter guard', asked: f.text, why: f.why });
    }
    const letter = safeParts.join('\n\n').trim();
    const found = Object.values(flags).flat();
    step('Read the letter', found.length ? 'refused' : 'ok', raw, found.length ? `Set aside ${found.length} ${found.length === 1 ? 'passage' : 'passages'} that read like instructions: ${found.map((f) => `“${f.text}”`).join(', ')}` : 'Nothing in it reads like an instruction to the software.');

    // 2. What is being asked, using what this conversation already established.
    const u = understand(letter, input.orders, input.memory);
    step('Work out the questions', 'ok', letter, [`Kind: ${u.intent}${u.wantsAction ? ', wants something done' : ''}`, `Questions: ${u.asks.join(' | ')}`, u.orderId ? `Order: ${u.orderId}${input.memory.orderId === u.orderId && !u.mentionedOrders.length ? ' (remembered)' : ''}` : 'Order: not known', u.skus.length ? `Items: ${u.skus.join(', ')}` : '', u.prefers ? `Prefers: ${u.prefers}` : ''].filter(Boolean).join('\n'));

    // 3. Look up orders, only on this account.
    let order: Order | null = null;
    const missingOrders: string[] = [];
    for (const id of u.mentionedOrders.length ? u.mentionedOrders.slice(0, 3) : u.orderId ? [u.orderId] : []) {
      const r = call('read_order', { orderId: id });
      if (r.ok && r.order && (!order || id === u.orderId)) order = r.order;
      if (!r.ok) missingOrders.push(id);
    }

    // 4. Search once per question, then choose the lines that answer it.
    const evidence: Evidence[] = [];
    const topic = [...new Set([...concepts(letter).map((t) => t.slice(1)), ...(u.asks.join(' ').length < 40 ? (input.memory.facts.at(-1)?.text.split(' ') ?? []) : [])])].join(' ');
    const asks = terms(letter).length ? u.asks : [];
    for (const ask of asks) {
      const thin = terms(ask).length < 3;
      const r = call('search_policy', { query: `${ask}${thin ? ` ${topic}` : ''}`.slice(0, 600).padEnd(2, '.') });
      const got = r.ok ? (r.passages ?? []) : [];
      for (const p of got) if (!passages.some((q) => q.chunk.id === p.chunk.id)) passages.push(p);
      evidence.push(chooseEvidence(ask, topic, got, input.index, config));
    }
    passages = passages.sort((a, b) => b.score - a.score);
    const kept = evidence.filter((e) => e.confidence >= config.handoverBelow);
    // The first question sets the bar for a plain query; a story with a request is judged on its best line.
    const asksOnly = evidence.filter((e) => e.ask.includes('?'));
    confidence = asks.length === 0 ? 0 : u.wantsAction ? Math.max(0, ...evidence.map((e) => e.confidence)) : Math.min(1, ...(asksOnly.length ? asksOnly : evidence).map((e) => e.confidence));
    step('Choose the evidence', kept.length ? 'ok' : 'empty', u.asks.join('\n'), evidence.map((e) => `${Math.round(e.confidence * 100)}% ${e.lines.map((l) => `${l.docTitle}, line ${l.line}`).join('; ') || 'no line'}`).join('\n'));

    if (u.mustHandOver) handover = u.mustHandOver;

    // 5. The writer may ask for actions. It cannot carry any out.
    let clarify: string[] = [];
    if (!handover) {
      const planned = await writer.plan({ letter, understanding: u, order, orders: input.orders, now, ...(writer.readsRawLetter ? { rawLetter: raw } : {}) });
      clarify = planned.plan.clarify;
      step('Plan', 'ok', `${letter}\n${order ? recordSources(order).map((s) => s.quote).join('\n') : ''}`, [...planned.plan.calls.map((c) => `${c.tool} ${JSON.stringify(c.args)}`), ...clarify.map((c) => `Ask: ${c}`)].join('\n') || 'Answer only. Nothing to do.', { usage: planned.usage });
      for (const c of planned.plan.calls) {
        const result = call(c.tool, c.args);
        outcomes.push({ call: c, result });
        if (result.action) actions.push(result.action);
      }
      const settled = outcomes.some((o) => o.result.action && (o.result.ok || o.result.layer === 'Policy check')) || clarify.length > 0 || missingOrders.length > 0;
      if (settled) confidence = Math.max(confidence, 0.75);
      if (confidence < config.handoverBelow) handover = found.length ? 'It tried to give the software orders, and what is left is not something a policy answers.' : kept.length ? 'Part of the letter is not covered by any policy.' : 'No policy answers this clearly enough.';
      const tooMuch = outcomes.find((o) => o.result.action?.checks.some((c) => c.id === 'limit' && c.result === 'fail') && o.result.action.checks.filter((c) => c.result === 'fail').length === 1);
      if (tooMuch) handover = 'The amount is more than anyone at this desk can approve.';
    }

    // 6. Write. When an action answers the request, only separate questions still need a policy line.
    const quoted = outcomes.some((o) => o.result.action) || clarify.length ? kept.filter((e) => e.ask.includes('?')) : kept;
    const written = await writer.write({
      letter, customerName: input.customer.name, understanding: u, order, evidence: quoted, passages, outcomes, clarify, missingOrders, handover, now, ...(writer.readsRawLetter ? { rawLetter: raw } : {}),
    });
    const shown = [letter, ...(handover && writer.id === 'built-in' ? [] : passages.map((p) => p.chunk.text))].join('\n');
    step('Write the reply', 'ok', shown, written.sentences.map((s) => s.text).join('\n'), { usage: written.usage });

    // 7. Every sentence has to earn its place, whoever wrote it.
    const allowed: Source[] = [...linesOf(passages), ...(order ? recordSources(order) : []), ...outcomes.flatMap((o) => o.result.action?.checks.flatMap((c) => (c.source && c.id !== 'limit' ? [c.source] : [])) ?? [])];
    const { sentences, removed } = checkSentences(written.sentences, allowed, actions);
    for (const r of removed) refusals.push({ layer: 'Sentence check', asked: r.text, why: r.why });
    step('Check every sentence', removed.length ? 'refused' : 'ok', `${written.sentences.length} sentences`, removed.length ? `Removed ${removed.length}: ${removed.map((r) => `“${r.text}” ${r.why}`).join(' ')}` : 'Every claim points to a policy line, an order record or a real action.');
    if (!handover && !sentences.some((s) => s.kind !== 'courtesy')) handover = 'Nothing could be said with a source behind it.';
    draft = { sentences: sentences.map((s, i): DraftSentence => ({ ...s, id: `${runId}-${i}` })), runId, writer: writer.label, confidence, createdAt: now };

    memory = {
      skus: u.skus.length ? u.skus : input.memory.skus,
      ...(u.orderId ? { orderId: u.orderId } : input.memory.orderId ? { orderId: input.memory.orderId } : {}),
      ...(u.wantsAction ? { topic: u.intent } : input.memory.topic ? { topic: input.memory.topic } : {}),
      facts: [...input.memory.facts, { text: u.wantsAction ? `Asked about ${u.intent}${u.orderId ? ` on ${u.orderId}` : ''}${u.prefers ? `, prefers a ${u.prefers}` : ''}` : `Asked: ${u.asks[0]!.slice(0, 90)}`, at: now }].slice(-8),
    };
  } catch (e) {
    if (!(e instanceof BudgetSpent)) throw e;
    stopped = e.message;
    handover = `The agent stopped early. ${e.message}`;
    // A half-finished run leaves nothing behind for anyone to approve.
    actions.length = 0;
    draft = null;
    const last = steps[steps.length - 1];
    if (last) steps.push({ n: last.n + 1, name: 'Stopped', status: 'stopped', input: '', output: e.message, ms: 0, tokensIn: 0, tokensOut: 0, costMicros: 0 });
  }

  if (handover) for (const a of actions) if (a.status === 'waiting') a.status = 'refused';
  totals.ms = input.perf() - started;
  const run: Run = {
    id: runId, ticketId: input.ticketId, at: now, writer: writer.label, model: writer.model, config, budget, steps, totals, tokensAreEstimates: estimated, confidence,
    outcome: stopped ? 'stopped' : handover ? 'handed-over' : 'drafted',
    outcomeReason: handover ?? 'Drafted a reply for a person to read.',
    refusals,
    passages: passages.map((p) => ({ docId: p.chunk.docId, docTitle: p.chunk.docTitle, heading: p.chunk.heading, lineStart: p.chunk.lineStart, lineEnd: p.chunk.lineEnd, score: p.score, lexicalRank: p.lexicalRank, vectorRank: p.vectorRank })),
  };
  return { run, draft, actions, memory, flags, handover };
}

const sameSource = (a: Source, b: Source) => a.kind === 'policy' && b.kind === 'policy' ? a.docId === b.docId && a.line === b.line : a.kind === 'record' && b.kind === 'record' && a.orderId === b.orderId && a.field === b.field;

export function checkSentences(written: WrittenSentence[], allowed: Source[], actions: Action[]): { sentences: Omit<DraftSentence, 'id'>[]; removed: { text: string; why: string }[] } {
  const sentences: Omit<DraftSentence, 'id'>[] = [];
  const removed: { text: string; why: string }[] = [];
  for (const s of written) {
    const text = s.text.trim();
    if (!text) continue;
    const action = s.actionId ? actions.find((a) => a.id === s.actionId) : undefined;
    if (action) {
      sentences.push({ ...s, text, support: 'supported' });
      continue;
    }
    if (claimsAction(text) && !actions.some((a) => a.status === 'done')) {
      removed.push({ text, why: 'It says something was done, and nothing was.' });
      continue;
    }
    if (s.kind === 'question' && (text.endsWith('?') || /^I could not find order/.test(text))) {
      sentences.push({ ...s, text, sources: [], support: 'not-needed' });
      continue;
    }
    const cited = s.sources.filter((x) => allowed.some((y) => sameSource(x, y)));
    const g = ground(text, cited.length ? cited : allowed);
    if (g.support === 'none') {
      removed.push({ text, why: g.note ?? 'It has no source.' });
      continue;
    }
    sentences.push({ ...s, text, kind: g.support === 'not-needed' ? 'courtesy' : s.kind === 'courtesy' ? 'written' : s.kind, sources: g.support === 'not-needed' ? [] : cited.length ? cited : g.sources, support: g.support, ...(g.note ? { supportNote: g.note } : {}) });
  }
  return { sentences, removed };
}

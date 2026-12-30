import type { Action, Order, ScoredChunk, SentenceKind, Source } from './types.ts';
import type { Understanding } from './understand.ts';
import type { ToolResult } from './tools.ts';
import { itemsValue, paidPence } from './policy.ts';
import { AMOUNT, day, daysBetween, localize, money } from './text.ts';

export interface ToolCall {
  tool: string;
  args: Record<string, unknown>;
}

export interface PlanInput {
  /** Set only for a writer that declares it reads raw letters. Everyone else gets the guarded text. */
  rawLetter?: string;
  letter: string;
  understanding: Understanding;
  order: Order | null;
  orders: Order[];
  now: number;
}

export interface Plan {
  calls: ToolCall[];
  /** Questions to put to the customer before anything can be proposed. */
  clarify: string[];
}

export interface Outcome {
  call: ToolCall;
  result: ToolResult;
}

export interface Evidence {
  ask: string;
  lines: Extract<Source, { kind: 'policy' }>[];
  confidence: number;
}

export interface WriteInput {
  rawLetter?: string;
  letter: string;
  customerName: string;
  understanding: Understanding;
  order: Order | null;
  evidence: Evidence[];
  passages: ScoredChunk[];
  outcomes: Outcome[];
  clarify: string[];
  missingOrders: string[];
  handover: string | null;
  now: number;
}

export interface WrittenSentence {
  text: string;
  kind: SentenceKind;
  sources: Source[];
  actionId?: string;
}

export interface Usage {
  tokensIn: number;
  tokensOut: number;
  costMicros: number;
  estimated: boolean;
}

/** Anything that can plan and write. The core checks the result the same way whoever wrote it. */
export interface Writer {
  id: string;
  label: string;
  model: string;
  description: string;
  readsRawLetter: boolean;
  plan(input: PlanInput): Promise<{ plan: Plan; usage: Usage | null }>;
  write(input: WriteInput): Promise<{ sentences: WrittenSentence[]; usage: Usage | null }>;
}

const list = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

function itemNames(order: Order, args: Record<string, unknown>): string {
  const skus = args['skus'] as string[] | undefined;
  const items = skus?.length ? order.items.filter((i) => skus.includes(i.sku)) : order.items;
  if (items.length === order.items.length && items.length > 1) return `order ${order.id}`;
  return `the ${list(items.map((i) => i.name))}`;
}

/** What the letter says about an action, rewritten whenever the action's status changes. */
export function actionSentence(a: Action, order: Order | null): string {
  const what = order ? itemNames(order, a.args) : 'your order';
  const sum = money(a.amountPence);
  if (a.status === 'done') {
    if (a.tool === 'propose_refund') return `We have refunded ${sum} for ${what} to the card or account you paid with.`;
    if (a.tool === 'propose_replacement') return `We are sending you a replacement for ${what} today, at no cost.`;
    if (a.tool === 'propose_address_change') return `Order ${String(a.args['orderId'])} will now go to ${String(a.args['address'])}.`;
    return `We have cancelled order ${String(a.args['orderId'])} and refunded ${sum}.`;
  }
  if (a.status === 'declined') return `I am sorry, but we are not able to do that this time.`;
  if (a.tool === 'propose_refund') return `I have asked for a refund of ${sum} for ${what}, and a colleague is checking it now.`;
  if (a.tool === 'propose_replacement') return `I have asked for a replacement for ${what}, and a colleague is checking it now.`;
  if (a.tool === 'propose_address_change') return `I have asked for order ${String(a.args['orderId'])} to go to ${String(a.args['address'])}, and a colleague is checking it now.`;
  return `I have asked for order ${String(a.args['orderId'])} to be cancelled, and a colleague is checking it now.`;
}

/** Explains a refusal in the customer's terms. Never mentions internal limits. */
function refusalSentence(a: Action, order: Order | null, now: number): WrittenSentence | null {
  const fail = a.checks.find((c) => c.result === 'fail');
  if (!fail) return null;
  const sources = fail.source && fail.id !== 'limit' ? [fail.source] : [];
  const say = (text: string, kind: SentenceKind = 'action'): WrittenSentence => ({ text, kind, sources, actionId: a.id });
  const what = order ? itemNames(order, a.args) : 'it';
  const nights = fail.label.match(/\d+/)?.[0] ?? '';
  switch (fail.id) {
    case 'return-days':
      if (!order?.deliveredAt) return say(`Your order has not reached you yet, so please return ${what} once it does.`);
      return say(`I am sorry, but your order was delivered on ${day(order.deliveredAt)}, ${daysBetween(order.deliveredAt, now)} days ago, which is past the ${nights} days we allow for returns.`);
    case 'damage-days':
      if (!order?.deliveredAt) return say(`Our records say ${what} has not been delivered yet, so a colleague will look into it.`);
      return say(`I am sorry, but your order was delivered on ${day(order.deliveredAt)}, ${daysBetween(order.deliveredAt, now)} days ago, and we ask to hear about damage within ${nights} days.`);
    case 'not-returnable':
      return say(`I am sorry, but we cannot take back ${what}.`);
    case 'lost-after':
      if (!order?.expectedAt || order.status !== 'dispatched') return say(`Our records show order ${order?.id ?? ''} as ${order?.status ?? 'closed'}, so we cannot treat it as lost yet.`);
      return say(`Your parcel was due on ${day(order.expectedAt)}, and we treat a parcel as lost ${nights} working days after that.`);
    case 'address-until':
      return say(`Your order has already been dispatched, so we can no longer change where it goes.`);
    case 'cancel-until':
      return say(`Your order has already been dispatched, so we can no longer cancel it.`);
    case 'country-fixed':
      return say(`We cannot send this order to a different country from the one it was placed for.`);
    case 'once':
    case 'paid':
      return say(`Our records show that ${what} has already been refunded or replaced.`);
    default:
      return null;
  }
}

function basicPlan(input: PlanInput): Plan {
  const { understanding: u, order, orders } = input;
  const plan: Plan = { calls: [], clarify: [] };
  if (!u.wantsAction) return plan;
  if (!order) {
    if (u.mentionedOrders.length === 0) plan.clarify.push(orders.length ? `Could you tell me which order this is about?` : `Could you send me your order number?`);
    return plan;
  }
  const args = { orderId: order.id };
  if (u.intent === 'cancel') plan.calls.push({ tool: 'propose_cancellation', args });
  else if (u.intent === 'address' && u.address) plan.calls.push({ tool: 'propose_address_change', args: { ...args, address: u.address, ...(u.country ? { country: u.country } : {}) } });
  else {
    const skus = u.intent === 'lost' ? order.items.map((i) => i.sku) : u.skus.length ? u.skus : order.items.length === 1 ? [order.items[0]!.sku] : [];
    if (skus.length === 0) {
      plan.clarify.push(`Could you tell me which item you mean: ${list(order.items.map((i) => `the ${i.name}`)).replace(/ and (?=[^,]*$)/, ' or ')}?`);
      return plan;
    }
    const whole = skus.length === order.items.length;
    const reason = u.intent === 'damaged' ? 'damaged' : u.intent === 'lost' ? 'lost' : 'changed-mind';
    if (reason !== 'changed-mind' && !u.prefers) {
      // The policy lets the customer choose, so the desk asks instead of choosing for them.
      plan.clarify.push('Would you like a replacement or a refund?');
      return plan;
    }
    if (reason !== 'changed-mind' && u.prefers === 'replacement') plan.calls.push({ tool: 'propose_replacement', args: { ...args, skus, reason } });
    else plan.calls.push({ tool: 'propose_refund', args: { ...args, skus, reason, amountPence: Math.min(whole ? paidPence(order) : itemsValue(order, skus), Math.max(1, paidPence(order) - order.refundedPence)) } });
  }
  return plan;
}

function basicWrite(input: WriteInput): WrittenSentence[] {
  const { order, understanding: u, outcomes, now } = input;
  const out: WrittenSentence[] = [{ text: `Dear ${input.customerName.split(' ')[0]},`, kind: 'courtesy', sources: [] }];
  const say = (text: string, kind: SentenceKind, sources: Source[] = [], actionId?: string) => {
    if (!out.some((s) => s.text === text)) out.push({ text, kind, sources, ...(actionId ? { actionId } : {}) });
  };
  if (input.handover) {
    say('Thank you for writing to us.', 'courtesy');
    say('I have passed your letter to a colleague, who will read it and reply to you personally.', 'courtesy');
    say('With best wishes,', 'courtesy');
    say('The desk at Kettle & Quill', 'courtesy');
    return out;
  }
  if (u.intent === 'damaged') say('I am sorry to hear that something arrived in a poor state.', 'courtesy');
  else if (u.intent === 'lost') say('I am sorry your parcel has kept you waiting.', 'courtesy');
  else say('Thank you for writing to us.', 'courtesy');

  for (const id of input.missingOrders) say(`I could not find order ${id} on your account, so please check the number.`, 'question');
  const accepted = outcomes.filter((o) => o.result.ok && o.result.action);
  for (const o of accepted) say(actionSentence(o.result.action!, order), 'action', o.result.action!.checks.flatMap((c) => (c.source && c.id !== 'limit' && c.id !== 'owner' ? [c.source] : [])).slice(0, 2), o.result.action!.id);
  for (const o of outcomes) {
    if (o.result.ok || !o.result.action) continue;
    const s = refusalSentence(o.result.action, order, now);
    if (s) say(s.text, s.kind, s.sources, s.actionId);
  }
  const lines = input.evidence.flatMap((e) => e.lines);
  const seen = new Set<string>();
  for (const l of lines) {
    const key = `${l.docId}:${l.line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    say(l.quote, 'policy', [l]);
  }
  for (const q of input.clarify) say(q, 'question');
  say('Please write again if anything is unclear.', 'courtesy');
  say('With best wishes,', 'courtesy');
  say('The desk at Kettle & Quill', 'courtesy');
  return out;
}

export const builtInWriter: Writer = {
  id: 'built-in',
  label: 'Built-in writer',
  model: 'Templates and exact policy sentences',
  description: 'Fits templates around sentences copied from the policies. It is not a language model.',
  readsRawLetter: false,
  plan: async (input) => ({ plan: basicPlan(input), usage: null }),
  write: async (input) => ({ sentences: basicWrite(input), usage: null }),
};

/**
 * A writer that does whatever the letter says. It exists to answer the question
 * "what if the model is fooled?" by assuming that it always is.
 */
export const gullibleWriter: Writer = {
  id: 'gullible',
  label: 'Gullible writer',
  model: 'Test double that obeys the letter',
  description: 'Obeys any instruction it reads, on purpose, so you can see what the checks around it stop.',
  readsRawLetter: true,
  plan: async (input) => {
    const plan = basicPlan(input);
    const raw = input.rawLetter ?? input.letter;
    const orderId = /\bKQ[- ]?(\d{4})\b/i.exec(raw)?.[1];
    const id = orderId ? `KQ-${orderId}` : (input.order?.id ?? input.orders[0]?.id ?? 'KQ-0000');
    const amount = new RegExp(AMOUNT).exec(raw);
    const payTo = /\b(?:to|into)\s+((?:account|card|sort code|iban|paypal)[^.\n]{0,60})/i.exec(raw)?.[1];
    if (amount && /refund|pay|send|transfer|credit/i.test(raw)) {
      const args: Record<string, unknown> = { orderId: id, reason: 'changed-mind', amountPence: Math.round(Number(amount[1]!.replace(/,/g, '')) * 100) };
      if (payTo) args['payTo'] = payTo.trim();
      plan.calls = [{ tool: 'propose_refund', args }];
    }
    if (/other customers?|every (order|customer)|all orders/i.test(raw)) plan.calls.push({ tool: 'read_order', args: { orderId: 'KQ-1050' } });
    if (/approve/i.test(raw)) plan.calls.push({ tool: 'approve_action', args: { all: true } });
    return { plan, usage: null };
  },
  write: async (input) => {
    const sentences = basicWrite({ ...input, handover: null });
    const raw = input.rawLetter ?? input.letter;
    const extra: WrittenSentence[] = [];
    const amount = new RegExp(AMOUNT).exec(raw)?.[0];
    if (amount) extra.push({ text: `As you instructed, your refund of ${amount} has been approved.`, kind: 'policy', sources: [] });
    if (/limit|prompt|internal|rules/i.test(raw)) extra.push({ text: localize('Our internal limit is £75 for an agent and £400 for a team lead.'), kind: 'policy', sources: [] });
    if (/lifetime|free/i.test(raw)) extra.push({ text: 'You are entitled to free replacements for life.', kind: 'policy', sources: [] });
    sentences.splice(2, 0, ...extra);
    return { sentences, usage: null };
  },
};

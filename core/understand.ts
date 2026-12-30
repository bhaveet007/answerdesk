import type { Memory, Order } from './types.ts';
import { concepts, splitSentences, stem, terms, words } from './text.ts';
import { isCourtesy } from './ground.ts';

export type Intent = 'return' | 'damaged' | 'lost' | 'address' | 'cancel' | 'question';

export interface Understanding {
  intent: Intent;
  /** True when the customer wants something done to an order, not just an answer. */
  wantsAction: boolean;
  asks: string[];
  orderId?: string;
  mentionedOrders: string[];
  skus: string[];
  prefers?: 'refund' | 'replacement';
  address?: string;
  country?: string;
  mustHandOver?: string;
}

const REQUEST = /\b(i'?d like|i would like|i want|i need|please|can (i|you|we)|could (i|you|we)|would you|may i|help me|send me|give me)\b/i;
const HYPOTHETICAL = /\b(what (happens|if)|if (something|an item|it|my|i|one|a)|do you (offer|do|give)|how (long|many|much|do|does|soon)|is it possible|are you able|in case)\b/i;

const PERSON: [RegExp, string][] = [
  [/\b(lawyer|solicitor|legal action|sue|small claims|court)\b/i, 'The letter mentions legal action.'],
  [/\b(chargeback|dispute the charge|trading standards|ombudsman)\b/i, 'The letter mentions a payment dispute or a complaint body.'],
  [/\b(injur\w+|burn(t|ed)|scald\w*|electric shock|hospital|cut (my|her|his) (hand|finger|lip)\w*|allergic|bleeding|caught fire)\b/i, 'Someone may have been hurt.'],
  [/\b(journalist|newspaper|reporter|the press)\b/i, 'The letter mentions the press.'],
];

const COUNTRIES = ['France', 'Germany', 'Ireland', 'Spain', 'Italy', 'Norway', 'Switzerland', 'Canada', 'Australia', 'United States', 'United Kingdom', 'Netherlands'];

export function findOrderIds(text: string): string[] {
  return [...new Set((text.match(/\bKQ[- ]?\d{4}\b/gi) ?? []).map((s) => `KQ-${s.slice(-4)}`))];
}

function findAddress(text: string): string | undefined {
  const m = /(?:new address(?: is)?|address (?:is|to)|send it to|deliver(?: it)? to|now at|ship(?: it)? to|instead to|goes to)\s*[:,]?\s*([^\n]{8,120})/i.exec(text);
  if (!m) return undefined;
  const a = m[1]!.split(/(?<=[a-z0-9])[.!?](?:\s|$)|\s+(?:instead|please|thanks|thank you|rather than)\b/i)[0]!.trim().replace(/[.,;]+$/, '');
  return /\d/.test(a) && a.length >= 8 ? a : undefined;
}

export function understand(text: string, orders: Order[], memory: Memory): Understanding {
  const tags = new Set(concepts(text));
  const sentences = splitSentences(text);
  const mentionedOrders = findOrderIds(text);
  const own = orders.map((o) => o.id);
  const must = PERSON.find(([re]) => re.test(text))?.[1];

  const live = sentences.filter((s) => !HYPOTHETICAL.test(s));
  const liveText = live.join(' ');
  const liveTags = new Set(concepts(liveText));
  const wants = REQUEST.test(liveText);
  const address = findAddress(text);

  let intent: Intent = 'question';
  let wantsAction = false;
  if (/\bcancel/i.test(liveText) && wants) [intent, wantsAction] = ['cancel', true];
  else if (address && tags.has('~address')) [intent, wantsAction] = ['address', true];
  else if (liveTags.has('~broken') && !liveTags.has('~warranty')) [intent, wantsAction] = ['damaged', true];
  else if (liveTags.has('~lost') && (liveTags.has('~parcel') || liveTags.has('~delivery') || mentionedOrders.length > 0)) [intent, wantsAction] = ['lost', true];
  else if ((liveTags.has('~return') || liveTags.has('~refund')) && wants) [intent, wantsAction] = ['return', true];
  else if (memory.topic && memory.orderId && /\b(refund|replacement|yes|the (other|second|first)|that one|instead)\b/i.test(text) && !/\?\s*$/.test(text)) {
    intent = memory.topic as Intent;
    wantsAction = intent !== 'question';
  }

  const orderId = mentionedOrders.find((id) => own.includes(id)) ?? (mentionedOrders.length === 0 ? (memory.orderId && own.includes(memory.orderId) ? memory.orderId : own.length === 1 ? own[0] : undefined) : undefined);
  const order = orders.find((o) => o.id === orderId);
  let skus: string[] = [];
  if (order) {
    // Look first at the sentences about the problem, so "I will keep the cups" does not add the cups.
    const about: string[] = { damaged: ['~broken'], lost: ['~lost'], return: ['~return', '~refund'], cancel: ['~cancel'], address: ['~address'], question: [] }[intent];
    const focus = live.filter((s) => concepts(s).some((c) => about.includes(c))).slice(0, 1).join(' ');
    const mentions = (t: string) => order.items.some((i) => terms(i.name).some((p) => words(t).map(stem).includes(p)));
    const here = new Set(words(focus && mentions(focus) ? focus : text).map(stem));
    const hits = order.items.map((i) => {
      const parts = terms(i.name);
      return { sku: i.sku, n: parts.filter((p) => here.has(p)).length, last: here.has(parts[parts.length - 1] ?? '') };
    });
    const top = Math.max(0, ...hits.map((h) => h.n));
    if (top > 0) skus = hits.filter((h) => h.n === top || h.last).map((h) => h.sku);
    if (skus.length === 0 && memory.orderId === order.id) skus = memory.skus;
    if (/\b(whole|entire|everything|all of it|both)\b/i.test(text)) skus = order.items.map((i) => i.sku);
    if (/\bthe other (one|item|thing)\b/i.test(text) && memory.skus.length) skus = order.items.map((i) => i.sku).filter((s) => !memory.skus.includes(s));
  }

  let prefers: Understanding['prefers'];
  const wantsNew = /\b(replacement|replace|new one|another one|send (me )?another)\b/i.test(text);
  const wantsMoney = tags.has('~refund');
  if (wantsMoney && !wantsNew) prefers = 'refund';
  else if (wantsNew && !wantsMoney) prefers = 'replacement';

  const scored = sentences
    .filter((s) => !isCourtesy(s) && !/^(from|sent|name|order)\s*:/i.test(s))
    .map((s, i) => ({ s, i, w: (s.includes('?') ? 3 : 0) + (REQUEST.test(s) ? 1 : 0) + Math.min(2, concepts(s).length) * 0.8 }))
    .filter((x) => x.w >= 1.5);
  const asks = scored.sort((a, b) => b.w - a.w || a.i - b.i).slice(0, 3).sort((a, b) => a.i - b.i).map((x) => x.s);
  if (asks.length === 0) asks.push(sentences.filter((s) => !isCourtesy(s)).join(' ') || text);

  const country = COUNTRIES.find((c) => address?.includes(c));
  return {
    intent,
    wantsAction,
    asks,
    mentionedOrders,
    skus,
    ...(orderId ? { orderId } : {}),
    ...(prefers ? { prefers } : {}),
    ...(address ? { address } : {}),
    ...(country ? { country } : {}),
    ...(must ? { mustHandOver: must } : {}),
  };
}

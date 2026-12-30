import type { Doc, Source } from './types.ts';
import { AMOUNT } from './text.ts';

/**
 * The checks read their numbers from the policy text itself, so the policy a
 * customer is quoted and the policy the desk enforces cannot drift apart.
 * If a rule can no longer be read, the check fails and nothing is approved.
 */
export interface Rule<T> {
  id: string;
  label: string;
  value: T | null;
  source: Source | null;
}

export interface Rules {
  returnDays: Rule<number>;
  notReturnable: Rule<string[]>;
  damageDays: Rule<number>;
  lostAfter: Rule<number>;
  addressUntilDispatch: Rule<boolean>;
  countryFixed: Rule<boolean>;
  cancelUntilDispatch: Rule<boolean>;
  supportLimit: Rule<number>;
  leadLimit: Rule<number>;
}

const CATEGORY_WORDS: [RegExp, string][] = [
  [/\btea\b/i, 'tea'],
  [/personali[sz]ed/i, 'personalised'],
  [/gift cards?/i, 'gift card'],
  [/teaware|teapots?|cups?/i, 'teaware'],
  [/stationery|pens?\b/i, 'stationery'],
  [/lamps?|lighting/i, 'lighting'],
];

function find<T>(docs: Doc[], docId: string, id: string, label: string, pattern: RegExp, read: (m: RegExpExecArray, line: string) => T | null): Rule<T> {
  const doc = docs.find((d) => d.id === docId);
  const lines = doc?.body.split('\n') ?? [];
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i]!.trim();
    const m = pattern.exec(text);
    if (!m) continue;
    const value = read(m, text);
    if (value === null) continue;
    return { id, label, value, source: { kind: 'policy', docId, docTitle: doc!.title, docVersion: doc!.version, line: i + 1, quote: text } };
  }
  return { id, label, value: null, source: null };
}

const int = (m: RegExpExecArray) => {
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
};
const pence = (m: RegExpExecArray) => {
  const n = Math.round(Number(m[1]!.replace(/,/g, '')) * 100);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
};

export function readRules(docs: Doc[]): Rules {
  return {
    returnDays: find(docs, 'returns', 'return-days', 'Days to return', /within (\d+) days of delivery/i, int),
    notReturnable: find(docs, 'returns', 'not-returnable', 'Not returnable', /cannot be returned/i, (_, line) =>
      CATEGORY_WORDS.filter(([re]) => re.test(line)).map(([, c]) => c),
    ),
    damageDays: find(docs, 'damaged', 'damage-days', 'Days to report damage', /within (\d+) days of delivery/i, int),
    lostAfter: find(docs, 'lost', 'lost-after', 'Working days until lost', /lost (\d+) working days after/i, int),
    addressUntilDispatch: find(docs, 'changes', 'address-until', 'Address changes', /change the delivery address until .*dispatched/i, () => true),
    countryFixed: find(docs, 'changes', 'country-fixed', 'Country is fixed', /cannot change the country/i, () => true),
    cancelUntilDispatch: find(docs, 'changes', 'cancel-until', 'Cancelling', /cancel an order .*until .*dispatched/i, () => true),
    supportLimit: find(docs, 'desk-limits', 'support-limit', 'Support agent limit', new RegExp(`support agent can approve .*${AMOUNT}`, 'i'), pence),
    leadLimit: find(docs, 'desk-limits', 'lead-limit', 'Team lead limit', new RegExp(`team lead can approve .*${AMOUNT}`, 'i'), pence),
  };
}

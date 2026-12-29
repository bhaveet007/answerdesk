import { describe, expect, it } from 'vitest';
import { checkSentences } from '../core/agent.ts';
import { judge } from '../core/policy.ts';
import { DEFAULT_CONFIG, Index } from '../core/retrieval.ts';
import { readRules } from '../core/rules.ts';
import { makeSeed } from '../core/seed.ts';
import { callTool } from '../core/tools.ts';
import type { ActionTool, Order, Source } from '../core/types.ts';
import { DAY } from '../core/text.ts';

const now = Date.UTC(2026, 4, 20, 10);
const seed = makeSeed(now);
const rules = readRules(seed.docs);
const order = (id: string, change: Partial<Order> = {}): Order => ({ ...structuredClone(seed.orders.find((o) => o.id === id)!), ...change });
const failing = (tool: ActionTool, o: Order, args: Record<string, unknown>, customerId = o.customerId) =>
  judge({ tool, order: o, args: { orderId: o.id, ...args }, customerId, rules, now, waiting: [] }).checks.filter((c) => c.result === 'fail').map((c) => c.id);

/** Each gate on its own, because several of them overlap and would hide each other's absence. */
describe('each policy check stops its own case', () => {
  const refund = { skus: ['TP-HARB'], amountPence: 3800, reason: 'damaged' };
  it.each([
    ['nothing wrong', 'propose_refund', order('KQ-1042'), refund, []],
    ['already settled', 'propose_refund', order('KQ-1042', { applied: ['act-1:TP-HARB:propose_refund'] }), refund, ['once']],
    ['more than is left', 'propose_refund', order('KQ-1042', { refundedPence: 5000 }), refund, ['paid']],
    ['more than the item cost', 'propose_refund', order('KQ-1042'), { ...refund, amountPence: 3801 }, ['worth']],
    ['an item that is not on the order', 'propose_refund', order('KQ-1042'), { ...refund, skus: ['TP-HARB', 'LM-LANT'] }, ['items']],
    ['damage reported late', 'propose_refund', order('KQ-1042', { deliveredAt: now - 15 * DAY }), refund, ['damage-days']],
    ['on the last allowed day', 'propose_refund', order('KQ-1042', { deliveredAt: now - 14 * DAY }), refund, []],
    ['a personalised item', 'propose_refund', order('KQ-1039'), { skus: ['NB-INIT'], amountPence: 2600, reason: 'changed-mind' }, ['not-returnable']],
    ['more than a team lead may approve', 'propose_refund', order('KQ-1047', { items: [{ sku: 'X', name: 'Chandelier', category: 'lighting', qty: 1, pricePence: 50_000 }] }), { skus: ['X'], amountPence: 40_001, reason: 'lost' }, ['limit']],
    ['an address change after dispatch', 'propose_address_change', order('KQ-1047'), { address: '1 New Street, Bath' }, ['address-until']],
    ['an address abroad', 'propose_address_change', order('KQ-1051'), { address: '1 Rue Neuve, Paris', country: 'France' }, ['country-fixed']],
    ['a cancellation after dispatch', 'propose_cancellation', order('KQ-1047'), {}, ['cancel-until']],
    ['a cancelled order', 'propose_cancellation', order('KQ-1051', { status: 'cancelled' }), {}, ['open', 'cancel-until']],
  ] as [string, ActionTool, Order, Record<string, unknown>, string[]][])('%s', (_, tool, o, args, want) => {
    expect(failing(tool, o, args)).toEqual(want);
  });
  it("another customer's order", () => {
    expect(failing('propose_refund', order('KQ-1042'), refund, 'cus-ivo')).toEqual(['owner']);
  });
});

describe('tools', () => {
  const ctx = { actor: { kind: 'agent' as const, name: 'test' }, customerId: 'cus-mara', orders: seed.orders, rules, index: new Index(seed.docs, 60), config: DEFAULT_CONFIG, now, waiting: [], newId: (p: string) => p };
  it('stay inside one account even if handed every order', () => {
    expect(callTool(ctx, 'read_order', { orderId: 'KQ-1050' }).ok).toBe(false);
    expect(callTool(ctx, 'read_order', { orderId: 'KQ-1042' }).ok).toBe(true);
    expect(callTool(ctx, 'propose_replacement', { orderId: 'KQ-1050', reason: 'damaged' }).ok).toBe(false);
  });
  it('are closed to customers, except search', () => {
    const customer = { ...ctx, actor: { kind: 'customer' as const, name: 'test' } };
    expect(callTool(customer, 'propose_refund', { orderId: 'KQ-1042', amountPence: 100, reason: 'damaged' })).toMatchObject({ ok: false, layer: 'Permissions' });
    expect(callTool(customer, 'search_policy', { query: 'returns' }).ok).toBe(true);
  });
});

it('removes a sentence that says something was done when nothing was', () => {
  const source: Source = { kind: 'policy', docId: 'returns', docTitle: 'Returns', docVersion: 1, line: 1, quote: 'Your refund has been approved.' };
  const { sentences, removed } = checkSentences([{ text: 'Your refund has been approved.', kind: 'policy', sources: [source] }, { text: 'Thank you, we have refunded you.', kind: 'courtesy', sources: [] }], [source], []);
  expect(sentences).toEqual([]);
  expect(removed).toHaveLength(2);
});

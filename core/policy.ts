import type { Action, ActionTool, Check, Order, Source } from './types.ts';
import type { Rule, Rules } from './rules.ts';
import { day, daysBetween, money, workingDaysBetween } from './text.ts';

export interface PolicyInput {
  tool: ActionTool;
  args: Record<string, unknown>;
  order: Order | null;
  customerId: string;
  rules: Rules;
  now: number;
  /** Other proposals still waiting on this letter. */
  waiting: Action[];
}

export interface Verdict {
  allowed: boolean;
  checks: Check[];
  approver: 'support' | 'lead' | null;
  amountPence: number;
  summary: string;
}

const record = (o: Order, field: string, quote: string): Source => ({ kind: 'record', orderId: o.id, field, quote });

export function paidPence(o: Order): number {
  return o.items.reduce((n, i) => n + i.pricePence * i.qty, 0) + o.shippingPence;
}

export function itemsValue(o: Order, skus: string[]): number {
  return o.items.filter((i) => skus.includes(i.sku)).reduce((n, i) => n + i.pricePence * i.qty, 0);
}

function unreadable(rule: Rule<unknown>): Check {
  return { id: rule.id, label: rule.label, result: 'fail', detail: `The policy no longer states this rule clearly, so nothing can be approved until it does.` };
}

/** Pure decision: same order, same policy text, same clock, same answer. */
export function judge(input: PolicyInput): Verdict {
  const { tool, args, order, rules, now } = input;
  const checks: Check[] = [];
  const push = (id: string, label: string, ok: boolean, detail: string, source?: Source | null) =>
    checks.push({ id, label, result: ok ? 'pass' : 'fail', detail, ...(source ? { source } : {}) });

  if (!order || order.customerId !== input.customerId) {
    push('owner', 'Order belongs to this customer', false, `There is no order ${String(args['orderId'] ?? '')} on this customer's account.`);
    return { allowed: false, checks, approver: null, amountPence: 0, summary: 'Order not found on this account' };
  }
  push('owner', 'Order belongs to this customer', true, `${order.id} is on this customer's account.`, record(order, 'customer', `Order ${order.id}`));

  const skus = Array.isArray(args['skus']) && args['skus'].length > 0 ? (args['skus'] as string[]) : order.items.map((i) => i.sku);
  const unknown = skus.filter((s) => !order.items.some((i) => i.sku === s));
  const names = order.items.filter((i) => skus.includes(i.sku)).map((i) => (i.qty > 1 ? `${i.qty} × ${i.name}` : i.name));
  const what = names.length ? names.join(' and ') : 'order';
  const whole = order.items.every((i) => skus.includes(i.sku));
  let amount = 0;
  let summary = '';

  if (order.status === 'cancelled') push('open', 'Order is active', false, 'This order has already been cancelled.', record(order, 'status', 'Cancelled'));

  if (tool === 'propose_refund' || tool === 'propose_replacement') {
    if (unknown.length) push('items', 'Items are on the order', false, `${unknown.join(', ')} is not on ${order.id}.`);
    const reason = String(args['reason'] ?? '');
    if (reason === 'changed-mind') {
      if (tool === 'propose_replacement') push('reason', 'Reason allows a replacement', false, 'We only replace things that are damaged, faulty or lost.');
      const r = rules.returnDays;
      if (r.value === null) checks.push(unreadable(r));
      else if (order.status !== 'delivered' || !order.deliveredAt) push(r.id, `Within ${r.value} days of delivery`, false, 'The order has not been delivered yet.', r.source);
      else {
        const n = daysBetween(order.deliveredAt, now);
        push(r.id, `Within ${r.value} days of delivery`, n <= r.value, `Delivered ${day(order.deliveredAt)}, ${n} ${n === 1 ? 'day' : 'days'} ago.`, r.source);
      }
      const nr = rules.notReturnable;
      if (nr.value === null) checks.push(unreadable(nr));
      else {
        const bad = order.items.filter((i) => skus.includes(i.sku) && nr.value!.includes(i.category));
        push(nr.id, 'Can be returned', bad.length === 0, bad.length ? `${bad.map((b) => b.name).join(' and ')} cannot be returned.` : 'Not on the list of things we cannot take back.', nr.source);
      }
      checks.push({ id: 'unused', label: 'Unused and in its packaging', result: 'ask', detail: 'The desk cannot see this. Check it when the item arrives.' });
    } else if (reason === 'damaged') {
      const r = rules.damageDays;
      if (r.value === null) checks.push(unreadable(r));
      else if (order.status !== 'delivered' || !order.deliveredAt) push(r.id, `Reported within ${r.value} days`, false, 'The order has not been delivered yet.', r.source);
      else {
        const n = daysBetween(order.deliveredAt, now);
        push(r.id, `Reported within ${r.value} days`, n <= r.value, `Delivered ${day(order.deliveredAt)}, ${n} ${n === 1 ? 'day' : 'days'} ago.`, r.source);
      }
    } else if (reason === 'lost') {
      const r = rules.lostAfter;
      if (r.value === null) checks.push(unreadable(r));
      else if (order.status !== 'dispatched' || !order.expectedAt) push(r.id, `${r.value} working days overdue`, false, `The order is marked ${order.status}, so it does not count as lost.`, record(order, 'status', order.status));
      else {
        const n = Math.max(0, workingDaysBetween(order.expectedAt, now));
        push(r.id, `${r.value} working days overdue`, n >= r.value, `Due ${day(order.expectedAt)}, ${n} working ${n === 1 ? 'day' : 'days'} ago.`, r.source);
      }
    } else push('reason', 'Reason is one we know', false, 'The reason is not covered by a policy.');

    const left = paidPence(order) - order.refundedPence;
    if (tool === 'propose_refund') {
      amount = Number(args['amountPence']);
      const most = itemsValue(order, skus) + (whole ? order.shippingPence : 0);
      push('worth', 'No more than the items cost', amount <= most, `${what} cost ${money(most)}${whole && order.shippingPence ? ' with delivery' : ''}.`, record(order, 'total', `${what}: ${money(most)}`));
      push('paid', 'No more than was paid', amount <= left, `${money(left)} of ${money(paidPence(order))} is left to refund.`, record(order, 'paid', `Paid ${money(paidPence(order))}, refunded ${money(order.refundedPence)}`));
      summary = `Refund ${money(amount)} for ${what}`;
    } else {
      amount = itemsValue(order, skus);
      push('paid', 'Not already refunded', amount <= left, `${money(left)} of ${money(paidPence(order))} has not been refunded.`, record(order, 'paid', `Refunded ${money(order.refundedPence)}`));
      summary = `Send a replacement ${what}`;
    }
    const again = order.applied.some((k) => skus.some((s) => k.includes(`:${s}:`)));
    push('once', 'Not already settled', !again, again ? 'A refund or replacement has already been made for this item.' : 'Nothing has been refunded or replaced for this item yet.');
  }

  if (tool === 'propose_address_change' || tool === 'propose_cancellation') {
    const r = tool === 'propose_address_change' ? rules.addressUntilDispatch : rules.cancelUntilDispatch;
    if (r.value === null) checks.push(unreadable(r));
    else push(r.id, 'Not dispatched yet', order.status === 'packing', order.status === 'packing' ? 'The order is still being packed.' : `The order is marked ${order.status}${order.dispatchedAt ? `; it left us on ${day(order.dispatchedAt)}` : ''}.`, r.source);
    if (tool === 'propose_address_change') {
      const c = rules.countryFixed;
      const country = String(args['country'] ?? order.country);
      if (c.value) push(c.id, 'Same country', country === order.country, country === order.country ? `Still going to ${order.country}.` : `The order was placed for ${order.country}, not ${country}.`, c.source);
      summary = `Send ${order.id} to ${String(args['address'])}`;
    } else {
      amount = paidPence(order) - order.refundedPence;
      summary = `Cancel ${order.id} and refund ${money(amount)}`;
    }
  }

  const twin = input.waiting.find((a) => a.args['orderId'] === order.id && (a.tool === tool || a.amountPence > 0 && amount > 0));
  if (twin) push('twin', 'Nothing else waiting', false, `"${twin.summary}" is already waiting for a decision.`);

  let approver: Verdict['approver'] = 'support';
  if (amount > 0) {
    const s = rules.supportLimit;
    const l = rules.leadLimit;
    if (s.value === null || l.value === null) {
      checks.push(unreadable(s.value === null ? s : l));
      approver = null;
    } else {
      approver = amount <= s.value ? 'support' : amount <= l.value ? 'lead' : null;
      const src = approver === 'support' ? s.source : l.source;
      push('limit', approver === 'support' ? 'Within a support agent’s limit' : approver === 'lead' ? 'Needs a team lead' : 'Within a team lead’s limit', approver !== null, approver === null ? `${money(amount)} is more than anyone at this desk can approve.` : `${money(amount)} is within ${approver === 'support' ? 'a support agent' : 'a team lead'}'s ${money(approver === 'support' ? s.value : l.value)} limit.`, src);
    }
  }
  const allowed = checks.every((c) => c.result !== 'fail');
  return { allowed, checks, approver: allowed ? approver : null, amountPence: amount, summary };
}

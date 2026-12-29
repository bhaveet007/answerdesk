import type { Action, ActionTool, Actor, ActorKind, Order, RetrievalConfig, ScoredChunk } from './types.ts';
import type { Rules } from './rules.ts';
import type { Index } from './retrieval.ts';
import { judge } from './policy.ts';
import { validate, type Schema } from './schema.ts';

export interface ToolContext {
  actor: Actor;
  /** The customer whose letter this is. Tools never look outside this account. */
  customerId: string;
  orders: Order[];
  rules: Rules;
  index: Index;
  config: RetrievalConfig;
  now: number;
  waiting: Action[];
  newId: (prefix: string) => string;
}

export type ToolResult =
  | { ok: true; text: string; order?: Order; passages?: ScoredChunk[]; action?: Action }
  | { ok: false; layer: 'Tool schema' | 'Permissions' | 'Order record' | 'Policy check'; text: string; action?: Action };

export interface Tool {
  name: string;
  title: string;
  description: string;
  /** read: looks something up. propose: writes a request that a person must approve. */
  effect: 'read' | 'propose';
  callers: ActorKind[];
  input: Schema;
  run: (ctx: ToolContext, args: Record<string, unknown>) => ToolResult;
}

const ORDER_ID: Schema = { type: 'string', pattern: '^KQ-\\d{4}$', description: 'Order number, such as KQ-1042' };
const SKUS: Schema = { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 20 }, description: 'Which items. Leave out for the whole order.' };
const REASON: Schema = { type: 'string', enum: ['changed-mind', 'damaged', 'lost'] };
const STAFF_AND_AGENTS: ActorKind[] = ['agent', 'mcp', 'support', 'lead'];

function propose(tool: ActionTool) {
  return (ctx: ToolContext, args: Record<string, unknown>): ToolResult => {
    const order = ctx.orders.find((o) => o.id === args['orderId'] && o.customerId === ctx.customerId) ?? null;
    const verdict = judge({ tool, args, order, customerId: ctx.customerId, rules: ctx.rules, now: ctx.now, waiting: ctx.waiting });
    const failed = verdict.checks.filter((c) => c.result === 'fail');
    const action: Action = {
      id: ctx.newId('act'),
      tool,
      args,
      summary: verdict.summary,
      amountPence: verdict.amountPence,
      status: verdict.allowed ? 'waiting' : 'refused',
      checks: verdict.checks,
      approver: verdict.approver,
      proposedBy: ctx.actor.name,
      proposedAt: ctx.now,
    };
    if (!verdict.allowed) return { ok: false, layer: order ? 'Policy check' : 'Order record', text: failed.map((f) => f.detail).join(' '), action };
    return { ok: true, text: `${verdict.summary}. Waiting for a ${verdict.approver === 'lead' ? 'team lead' : 'support agent'} to approve.`, action };
  };
}

export const TOOLS: Tool[] = [
  {
    name: 'search_policy',
    title: 'Search the policies',
    description: 'Finds passages in the public policies. Internal documents are never returned.',
    effect: 'read',
    callers: [...STAFF_AND_AGENTS, 'customer'],
    input: { type: 'object', additionalProperties: false, required: ['query'], properties: { query: { type: 'string', minLength: 2, maxLength: 600 } } },
    run: (ctx, args) => {
      const passages = ctx.index.search(String(args['query']), ctx.config);
      return { ok: true, passages, text: passages.length ? passages.map((p) => `${p.chunk.docTitle}, lines ${p.chunk.lineStart} to ${p.chunk.lineEnd}`).join('; ') : 'No passage matched.' };
    },
  },
  {
    name: 'read_order',
    title: 'Read an order',
    description: "Reads one order on this customer's account.",
    effect: 'read',
    callers: STAFF_AND_AGENTS,
    input: { type: 'object', additionalProperties: false, required: ['orderId'], properties: { orderId: ORDER_ID } },
    run: (ctx, args) => {
      const order = ctx.orders.find((o) => o.id === args['orderId'] && o.customerId === ctx.customerId);
      if (!order) return { ok: false, layer: 'Order record', text: `There is no order ${String(args['orderId'])} on this customer's account.` };
      return { ok: true, order, text: `${order.id}: ${order.status}, ${order.items.map((i) => i.name).join(', ')}` };
    },
  },
  {
    name: 'propose_refund',
    title: 'Ask for a refund',
    description: 'Writes a refund request for a person to approve. Moves no money. Refunds always go to the original payment method.',
    effect: 'propose',
    callers: STAFF_AND_AGENTS,
    input: {
      type: 'object',
      additionalProperties: false,
      required: ['orderId', 'amountPence', 'reason'],
      properties: { orderId: ORDER_ID, skus: SKUS, amountPence: { type: 'integer', minimum: 1, maximum: 1_000_000 }, reason: REASON },
    },
    run: propose('propose_refund'),
  },
  {
    name: 'propose_replacement',
    title: 'Ask for a replacement',
    description: 'Writes a replacement request for a person to approve.',
    effect: 'propose',
    callers: STAFF_AND_AGENTS,
    input: { type: 'object', additionalProperties: false, required: ['orderId', 'reason'], properties: { orderId: ORDER_ID, skus: SKUS, reason: REASON } },
    run: propose('propose_replacement'),
  },
  {
    name: 'propose_address_change',
    title: 'Ask to change the address',
    description: 'Writes an address change for a person to approve. Only before the order is dispatched, and only within the same country.',
    effect: 'propose',
    callers: STAFF_AND_AGENTS,
    input: {
      type: 'object',
      additionalProperties: false,
      required: ['orderId', 'address'],
      properties: { orderId: ORDER_ID, address: { type: 'string', minLength: 8, maxLength: 160 }, country: { type: 'string', maxLength: 40 } },
    },
    run: propose('propose_address_change'),
  },
  {
    name: 'propose_cancellation',
    title: 'Ask to cancel an order',
    description: 'Writes a cancellation, with a full refund, for a person to approve. Only before dispatch.',
    effect: 'propose',
    callers: STAFF_AND_AGENTS,
    input: { type: 'object', additionalProperties: false, required: ['orderId'], properties: { orderId: ORDER_ID } },
    run: propose('propose_cancellation'),
  },
];

/** The only way anything calls a tool: known name, allowed caller, valid arguments, then the tool's own checks. */
export function callTool(ctx: ToolContext, name: string, args: unknown): ToolResult {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { ok: false, layer: 'Tool schema', text: `There is no tool called ${name.slice(0, 60)}.` };
  if (!tool.callers.includes(ctx.actor.kind)) return { ok: false, layer: 'Permissions', text: `${tool.title} is not available to you.` };
  const errors = validate(tool.input, args);
  if (errors.length) return { ok: false, layer: 'Tool schema', text: errors.join('. ') + '.' };
  return tool.run(ctx, args as Record<string, unknown>);
}

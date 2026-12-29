export type Role = 'support' | 'lead' | 'customer';
/** Who is asking the core to do something. The AI agent and MCP clients are actors too. */
export type ActorKind = Role | 'agent' | 'mcp';

export interface Actor {
  kind: ActorKind;
  name: string;
  customerId?: string;
  sessionId?: string;
}

export type OrderStatus = 'packing' | 'dispatched' | 'delivered' | 'cancelled';

export interface OrderItem {
  sku: string;
  name: string;
  category: 'teaware' | 'tea' | 'stationery' | 'personalised' | 'lighting' | 'gift card';
  qty: number;
  pricePence: number;
}

export interface Order {
  id: string;
  version: number;
  customerId: string;
  placedAt: number;
  status: OrderStatus;
  dispatchedAt?: number;
  expectedAt?: number;
  deliveredAt?: number;
  items: OrderItem[];
  shippingPence: number;
  address: string;
  country: string;
  refundedPence: number;
  /** Idempotency keys of actions already carried out on this order. */
  applied: string[];
  history: { at: number; text: string }[];
}

export interface Customer {
  id: string;
  name: string;
  since: number;
}

export interface Doc {
  id: string;
  version: number;
  title: string;
  /** Internal documents inform checks but are never quoted to a customer. */
  audience: 'public' | 'internal';
  body: string;
  updatedAt: number;
  updatedBy: string;
}

export interface Sentence {
  line: number;
  text: string;
}

export interface Chunk {
  id: string;
  docId: string;
  docTitle: string;
  docVersion: number;
  audience: Doc['audience'];
  heading: string;
  lineStart: number;
  lineEnd: number;
  sentences: Sentence[];
  text: string;
}

export interface RetrievalConfig {
  name: string;
  lexical: boolean;
  vector: boolean;
  thesaurus: boolean;
  rerank: boolean;
  chunkWords: number;
  topK: number;
  /** Below this confidence the agent hands the letter to a person. */
  handoverBelow: number;
}

export interface ScoredChunk {
  chunk: Chunk;
  score: number;
  lexicalRank: number | null;
  vectorRank: number | null;
  lexicalScore: number;
  vectorScore: number;
  fused: number;
  rerank: number | null;
}

export type Source =
  | { kind: 'policy'; docId: string; docTitle: string; docVersion: number; line: number; quote: string }
  | { kind: 'record'; orderId: string; field: string; quote: string };

export type SentenceKind = 'policy' | 'record' | 'action' | 'question' | 'courtesy' | 'written';
export type Support = 'supported' | 'weak' | 'none' | 'not-needed';

export interface DraftSentence {
  id: string;
  text: string;
  kind: SentenceKind;
  sources: Source[];
  support: Support;
  supportNote?: string;
  actionId?: string;
}

export interface Draft {
  sentences: DraftSentence[];
  runId: string;
  writer: string;
  editedBy?: string;
  confidence: number;
  createdAt: number;
}

export type ActionTool = 'propose_refund' | 'propose_replacement' | 'propose_address_change' | 'propose_cancellation';
export type ActionStatus = 'waiting' | 'refused' | 'done' | 'declined';

export interface Check {
  id: string;
  label: string;
  result: 'pass' | 'fail' | 'ask';
  detail: string;
  source?: Source;
}

export interface Action {
  id: string;
  tool: ActionTool;
  args: Record<string, unknown>;
  summary: string;
  amountPence: number;
  status: ActionStatus;
  checks: Check[];
  /** Who has to say yes. null means nobody at this desk can. */
  approver: 'support' | 'lead' | null;
  proposedBy: string;
  proposedAt: number;
  decidedBy?: string;
  decidedAt?: number;
  note?: string;
}

export interface Message {
  id: string;
  from: 'customer' | 'desk';
  author: string;
  text: string;
  at: number;
  sources?: Source[];
}

export interface Flag {
  start: number;
  end: number;
  text: string;
  rule: string;
  why: string;
}

export interface Refusal {
  layer: string;
  asked: string;
  why: string;
}

export interface Memory {
  orderId?: string;
  skus: string[];
  topic?: string;
  facts: { text: string; at: number }[];
}

export type TicketStatus = 'new' | 'drafted' | 'handed-over' | 'answered' | 'on-hold';
export type Priority = 'urgent' | 'normal' | 'low';

export interface Clock {
  startedAt: number;
  targetMs: number;
  pausedAt?: number;
  pausedMs: number;
  answeredAt?: number;
}

export interface Ticket {
  id: string;
  version: number;
  subject: string;
  customerId: string;
  priority: Priority;
  status: TicketStatus;
  createdAt: number;
  updatedAt: number;
  sample: boolean;
  messages: Message[];
  memory: Memory;
  draft: Draft | null;
  actions: Action[];
  runIds: string[];
  flags: Record<string, Flag[]>;
  handover?: { reason: string; at: number; by: string };
  owner?: string;
  clock: Clock;
}

export type StepStatus = 'ok' | 'refused' | 'empty' | 'stopped';

export interface Step {
  n: number;
  name: string;
  tool?: string;
  status: StepStatus;
  input: string;
  output: string;
  ms: number;
  tokensIn: number;
  tokensOut: number;
  costMicros: number;
}

export interface Budget {
  steps: number;
  toolCalls: number;
  tokens: number;
  ms: number;
}

export interface Run {
  id: string;
  ticketId: string;
  at: number;
  writer: string;
  model: string;
  config: RetrievalConfig;
  budget: Budget;
  steps: Step[];
  totals: { ms: number; tokensIn: number; tokensOut: number; costMicros: number; toolCalls: number };
  tokensAreEstimates: boolean;
  confidence: number;
  outcome: 'drafted' | 'handed-over' | 'stopped' | 'superseded';
  outcomeReason: string;
  refusals: Refusal[];
  passages: { docId: string; docTitle: string; heading: string; lineStart: number; lineEnd: number; score: number; lexicalRank: number | null; vectorRank: number | null }[];
}

export interface AuditEntry {
  seq: number;
  at: number;
  actor: string;
  actorKind: ActorKind;
  what: string;
  subject: string;
  detail: string;
  prev: string;
  hash: string;
}

export interface Presence {
  sessionId: string;
  ticketId: string;
  name: string;
  role: Role;
  editing: boolean;
  at: number;
  simulated: boolean;
}

export class DeskError extends Error {
  code: 'conflict' | 'forbidden' | 'not-found' | 'invalid' | 'blocked' | 'unauthenticated';
  data: unknown;
  constructor(code: DeskError['code'], message: string, data?: unknown) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

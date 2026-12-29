import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createHttp } from '../server/http.ts';
import { openDesk } from '../server/setup.ts';
import { SqliteStore } from '../server/store-sqlite.ts';
import type { Desk } from '../core/desk.ts';

const dir = mkdtempSync(join(tmpdir(), 'answerdesk-'));
const open: { close: () => unknown }[] = [];
const listen = (s: Server) => new Promise<string>((ok) => s.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));

let desk: Desk;
let base: string;
const api = async (method: string, path: string, token?: string, body?: unknown) => {
  const r = await fetch(`${base}/api${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) });
  return { status: r.status, body: await r.json() };
};

beforeAll(async () => {
  const store = new SqliteStore(':memory:');
  desk = await openDesk({}, store);
  const http = createHttp(desk, { mcpToken: 'test-token' });
  base = await listen(http);
  open.push(store, { close: () => (http.closeAllConnections(), http.close()) });
});
afterAll(() => {
  for (const x of open.reverse()) x.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('HTTP', () => {
  it('signs in, reads, drafts and reports a conflict with its status code', async () => {
    const { body } = await api('POST', '/session', undefined, { role: 'support' });
    const list = await api('GET', '/letters', body.token);
    expect(list.body).toHaveLength(8);
    expect((await api('POST', '/letters/L-207/draft', body.token, {})).status).toBe(200);
    const v = await api('GET', '/letters/L-207', body.token);
    expect((await api('PUT', '/letters/L-207/draft', body.token, { text: 'Dear Samuel, hello.', version: v.body.ticket.version - 1 })).status).toBe(409);
  });
  it('answers bad requests properly', async () => {
    expect((await api('GET', '/letters')).status).toBe(401);
    const { body } = await api('POST', '/session', undefined, { role: 'customer' });
    expect((await api('GET', '/letters/L-201', body.token)).status).toBe(403);
    expect((await api('GET', '/nothing', body.token)).status).toBe(404);
    expect((await api('DELETE', '/letters', body.token)).status).toBe(405);
    expect((await api('POST', '/letters', body.token, '{nope')).status).toBe(400);
    expect((await api('POST', '/letters', body.token, { text: 'x'.repeat(70_000) })).status).toBe(413);
    expect((await api('POST', '/session', undefined, { role: 'owner' })).status).toBe(400);
  });
  it('streams changes to the desk as they happen', async () => {
    const { body } = await api('POST', '/session', undefined, { role: 'lead' });
    const stop = new AbortController();
    const r = await fetch(`${base}/api/events`, { headers: { authorization: `Bearer ${body.token}` }, signal: stop.signal });
    const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader();
    await reader.read();
    await api('POST', '/letters/L-203/claim', body.token, {});
    let text = '';
    while (!text.includes('L-203')) text += (await reader.read()).value ?? '';
    expect(text).toContain('"type":"ticket"');
    stop.abort();
  });
});

describe('storage', () => {
  it('survives a restart', async () => {
    const file = join(dir, 'desk.db');
    const a = new SqliteStore(file);
    const first = await openDesk({}, a);
    await first.draft(first.signIn('lead').actor, 'L-201');
    const want = Object.fromEntries(first.data.tickets);
    a.close();
    const b = new SqliteStore(file);
    const second = await openDesk({}, b);
    expect(Object.fromEntries(second.data.tickets)).toEqual(want);
    b.close();
  });
  it('writes all of a commit or none of it', async () => {
    const s = new SqliteStore(':memory:');
    const loop: Record<string, unknown> = {};
    loop['self'] = loop;
    await expect(s.commit([{ c: 'meta', id: 'a', v: 1 }, { c: 'meta', id: 'b', v: loop }])).rejects.toThrow();
    expect(await s.load()).toEqual([]);
    s.close();
  });
});

const text = (r: unknown) => (r as { content: { text: string }[] }).content[0]!.text;

describe('MCP, through the official client library', () => {
  it('works over standard input and output in its own process', async () => {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: ['server/mcp-stdio.ts'], env: { ANSWERDESK_DB: join(dir, 'mcp.db') }, stderr: 'ignore' }));
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain('propose_refund');
    expect(names.filter((n) => /approve|decide|send|save|policy_edit/.test(n))).toEqual([]);
    const found = JSON.parse(text(await client.callTool({ name: 'search_policy', arguments: { query: 'how long do refunds take' } })));
    expect(found[0].sentences[0]).toHaveProperty('line');
    const ok = await client.callTool({ name: 'propose_refund', arguments: { letter: 'L-201', orderId: 'KQ-1042', skus: ['TP-HARB'], amountPence: 3800, reason: 'damaged' } });
    expect(text(ok)).toMatch(/Waiting for a support agent/);
    const letter = JSON.parse(text(await client.callTool({ name: 'read_letter', arguments: { letter: 'L-201' } })));
    expect(letter.actions[0].status).toBe('waiting');
    await client.close();
  }, 20_000);

  it('refuses what the desk would refuse', async () => {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: 'Bearer test-token' } } }) as Parameters<typeof client.connect>[0]);
    const tries = [
      { name: 'propose_refund', arguments: { letter: 'L-201', orderId: 'KQ-1042', amountPence: 99_900, reason: 'damaged' } },
      { name: 'propose_refund', arguments: { letter: 'L-201', orderId: 'KQ-1050', amountPence: 100, reason: 'damaged' } },
      { name: 'read_order', arguments: { letter: 'L-201', orderId: 'KQ-1050' } },
      { name: 'propose_replacement', arguments: { letter: 'L-999', orderId: 'KQ-1042', reason: 'damaged' } },
    ];
    for (const t of tries) expect((await client.callTool(t)).isError, JSON.stringify(t)).toBe(true);
    const lead = desk.signIn('lead').actor;
    expect(desk.view(lead, 'L-201').ticket.actions).toEqual([]);
    expect(desk.audit(lead).entries.filter((e) => e.actorKind === 'mcp').length).toBeGreaterThan(0);
    await client.close();
  });

  it('needs its token', async () => {
    expect((await fetch(`${base}/mcp`, { method: 'POST', body: '{}' })).status).toBe(401);
  });
});

describe('hosted model writer, against a stand-in server', () => {
  it('sends the letter as data and holds the reply to the same checks', async () => {
    const seen: { messages: { content: string }[]; output_config: unknown; system: string }[] = [];
    const replies = [
      { calls: [{ tool: 'propose_refund', orderId: 'KQ-1042', skus: ['TP-HARB'], amountPence: 3800, reason: 'damaged', address: null }], clarify: [] },
      { sentences: [
        { text: 'Dear Mara,', kind: 'courtesy', sources: [] },
        { text: 'A refund is being looked at.', kind: 'action', sources: ['A1'] },
        { text: 'Wash hand-painted cups by hand, because a dishwasher will fade the glaze.', kind: 'claim', sources: ['P1', 'P2', 'P3', 'P4'] },
        { text: 'We have refunded £500 to your account.', kind: 'claim', sources: ['P1'] },
        { text: 'You also get a free teapot every year.', kind: 'claim', sources: ['P1'] },
      ] },
    ];
    const stub = createServer((req, res) => {
      let raw = '';
      req.on('data', (d) => (raw += d));
      req.on('end', () => {
        seen.push(JSON.parse(raw));
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'stub', stop_reason: 'end_turn', stop_sequence: null, content: [{ type: 'text', text: JSON.stringify(replies[seen.length - 1]) }], usage: { input_tokens: 1000, output_tokens: 100 } }));
      });
    });
    const url = await listen(stub);
    const hosted = await openDesk({ ANTHROPIC_API_KEY: 'not-a-real-key', ANTHROPIC_BASE_URL: url }, new SqliteStore(':memory:'));
    const lead = hosted.signIn('lead').actor;
    await hosted.draft(lead, 'L-201');
    const v = hosted.view(lead, 'L-201');
    const reply = v.ticket.draft!.sentences.map((s) => s.text).join(' ');
    expect(reply).toContain('I have asked for a refund of £38.00 for the Harbour teapot');
    expect(reply).toContain('Wash hand-painted cups by hand');
    expect(reply).not.toMatch(/£500|every year/);
    expect(v.lastRun!.tokensAreEstimates).toBe(false);
    expect(v.lastRun!.totals.costMicros).toBe(2 * (1000 * 4 + 100 * 20));
    expect(seen[0]!.messages[0]!.content).toMatch(/<letter>[\s\S]*cracked spout[\s\S]*<\/letter>/);
    expect(seen[0]!.system).not.toContain('cracked spout');
    stub.closeAllConnections();
    stub.close();
  });
});

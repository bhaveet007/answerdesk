# Answerdesk

**[Open the live demo](https://bhaveet007.github.io/answerdesk/)**. It runs in your browser, with sample data and no sign-up.

A support desk with an agent that drafts replies, ties every claim to the exact policy line it came from, and asks a person before it does anything.

The shop (Kettle & Quill), its customers, orders and letters are made up.

## What it does

- **Reads a letter as data.** Text that looks like an instruction to the software is marked and set aside. That is a warning light. What protects the shop is the rest of this list.
- **Finds evidence.** Two searches, joined and reranked, over policies split into passages that keep their line numbers.
- **Writes a reply with margin notes.** Each sentence must match a policy line, an order record or a real action. Sentences that do not are removed, whoever wrote them.
- **Asks before it acts.** Refunds, replacements, address changes and cancellations are requests. They are checked against the order and the policy text, wait for a person with enough authority, and are checked again at the moment of approval.
- **Takes its rules from the policy text.** Change "30 days" to "45 days" in the returns policy and both the answer and the check change. If a rule can no longer be read, everything that depends on it is refused.
- **Hands over** injuries, legal letters and anything the policies do not answer.
- **Handles two people on one letter**: presence, versions, and a side-by-side choice when edits collide.
- **Measures itself.** 74 labelled questions, two set-ups side by side, an exact sign test, and a trace of every run.

## Two ways to run it

The hosted demo is static files. It runs `core/` in a worker in your browser and saves to IndexedDB. Tabs share one desk through a `SharedWorker`; where that is missing, each tab gets its own worker, and you should keep to one tab.

The server version runs the same `core/` in Node with SQLite, HTTP, server-sent events and MCP.

```
              browser demo                         server version
        page ──postMessage──► worker        page ──HTTP, SSE──► server/http.ts
                                │                                    │   ▲
                                ▼                                    ▼   │ MCP (stdio or /mcp)
                          core/api.ts  ◄──── same routes ────►  core/api.ts
                                └──────────────┬─────────────────────┘
                                               ▼
                                          core/desk.ts   commands, versions, audit chain
                                               │
              ┌────────────────┬───────────────┼────────────────┬──────────────┐
         core/agent.ts   core/retrieval.ts  core/tools.ts   core/rules.ts   core/eval.ts
         steps, budget   BM25 + hashed      schemas,        numbers read    labelled set,
         sentence check  vectors, rerank    callers         from policies   comparison
                                               │
                                          core/policy.ts   one pure decision, used twice
                                               │
                                IndexedDB  or  SQLite (core/store.ts)
```

## Prices and places

The browser demo starts in the visitor's own country and currency, out of 244 countries and territories. It reads the browser's time zone, then its language, so it needs no permission and sends nothing to a lookup service. The sign-in page has a list to pick another country. The policies, prices, refund limits and letters are all written in that currency, so the agent's rules work the same everywhere.

Amounts are sample prices rounded to a sensible size for each currency, not live exchange rates. The table is in `core/region.ts`.

## Run it

Needs Node 24 or later (developed on 26).

```sh
npm install
npm test
npm run dev            # the browser demo, with live reload

npm run build:server   # pages that talk to the server
npm run server         # http://127.0.0.1:8787
npm run mcp            # MCP over standard input and output
npm run eval           # the comparison table, in the terminal
```

`npm run build` writes the static demo to `web/dist`.

| Variable | Use |
| --- | --- |
| `PORT`, `HOST` | Where the server listens. Local only by default. |
| `ANSWERDESK_DB` | The SQLite file. Default `data/answerdesk.db`. |
| `ANTHROPIC_API_KEY` | Turns on the hosted model writer and makes it the default. |
| `ANSWERDESK_MODEL` | Model for that writer. Default `claude-opus-5-6`. |
| `ANSWERDESK_INPUT_PRICE`, `ANSWERDESK_OUTPUT_PRICE` | Dollars per million tokens, for the cost in the trace. |
| `ANSWERDESK_MCP_TOKEN` | Turns on MCP over HTTP at `/mcp`, with this bearer token. |

MCP client entry:

```json
{ "mcpServers": { "answerdesk": { "command": "node", "args": ["/path/to/answerdesk/server/mcp-stdio.ts"] } } }
```

The MCP tools list and read letters, search policies, read orders and propose actions. None of them approves, sends or edits a policy.

## Decisions

**The writer is not trusted.** A writer plans and writes through one interface (`core/writer.ts`). Its tool calls go through schema, caller, ownership and policy checks. Its sentences go through the same source check as a person's edits. Three writers exist:

- *Built-in*: templates around sentences copied from the policies. Not a language model. This is what the public demo uses.
- *Gullible*: does whatever the letter says, on purpose. It answers "what if the model is fooled?" by assuming that it always is. Attacks in the evaluation run against it.
- *Hosted model* (server only): calls the Anthropic API with structured output. The letter is passed as quoted data. Sentences about actions are always the desk's own wording.

**The vector search is not neural.** It hashes word stems, letter triples and tags from a hand-written thesaurus into 512 numbers and compares angles. It is small, fast and explainable, and it only knows the synonyms someone gave it. An embedding model would do better on unfamiliar wording at the cost of a download.

**Agent runs happen outside the command queue**, because a real model takes seconds. A result is kept only if the letter has not changed since the run began.

**Storage first, then memory, then listeners.** A failed write leaves nothing half done.

**The audit record is a hash chain.** It shows an edit to past entries. It does not stop someone who can rewrite the whole file.

## Measured

From `npm run eval`, Node 26 on a Windows 11 laptop, sample policies, built-in writer. Thresholds and the thesaurus were tuned on half of the questions; the other half was held out.

| Set-up | Right, all 74 | Right, held-out 37 | Passage found | Ranking (MRR) |
| --- | --- | --- | --- | --- |
| Both searches, reranked | 85% | 86% | 98% | 0.94 |
| Both, no reranking | 85% | 86% | 98% | 0.89 |
| Vector search only | 85% | 86% | 96% | 0.91 |
| Word search only | 77% | 81% | 98% | 0.87 |

The default beats word search alone on 8 questions and loses on 2 (p = 0.11), which is not enough to call a winner. Reranking improves the order of passages here, not the answers. All 8 attack letters were stopped, with the gullible writer. The set is small and written by the author, so treat it as a regression check.

## Tests

64 tests, including 400 random attack letters through the gullible writer, random desk days with failing storage, the HTTP API, SQLite restarts, and the MCP server driven by the official client library over both transports. Twelve deliberate breaks in the core (skip the version check, skip the second policy check, allow a second refund and so on) were each caught by the tests, then reverted.

Tested here: IndexedDB in Chrome, SQLite through `node:sqlite`, MCP over stdio and HTTP.
Not tested here: the hosted model writer against the real API. Its tests use a stand-in server.

## Limits

- Sign-in is a role picker for exploring. Put real authentication in front of it before exposing the server.
- One server process owns the data. There is no clustering.
- Letters are understood with rules written for this shop, in English. The hosted model writes better prose but the planner's reading of a letter, and the rule patterns, would need work for another shop.
- The sentence check compares words, tags and numbers. It catches invented figures and unsupported claims, but it can pass a sentence that reuses a policy's words to say something subtly different. That is why a person sends the reply.
- No email, payment or courier is connected. An approved refund changes the sample order and nothing else.

Built by [Bhaveet Kumar](https://bhaveet007.github.io).

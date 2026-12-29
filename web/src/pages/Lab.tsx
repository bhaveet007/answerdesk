import { useEffect, useState } from 'react';
import type { RetrievalConfig, Run } from '../../../core/types.ts';
import type { CaseResult, Comparison, EvalReport, Summary } from '../../../core/eval.ts';
import { api, onDesk, useDesk, useNow, type Me } from '../client.ts';
import { to } from '../router.ts';
import { ago, Empty, Notice, Waiting } from '../ui/bits.tsx';
import { Trace } from '../ui/Trace.tsx';

interface Result {
  a: EvalReport;
  b: EvalReport;
  comparison: Comparison;
}

export function Lab({ me, view }: { me: Me; view: string | null }) {
  return (
    <div className="lab">
      <header className="page-head">
        <h1>Evaluation</h1>
        <nav className="tabs" aria-label="Evaluation">
          <a {...to('/evaluation')} aria-current={view === null ? 'page' : undefined}>Compare two set-ups</a>
          <a {...to('/evaluation/runs')} aria-current={view !== null ? 'page' : undefined}>Runs</a>
        </nav>
      </header>
      {view === null ? <Compare me={me} /> : <Runs id={view === 'runs' ? null : view} />}
    </div>
  );
}

function Setup({ side, value, presets, onChange }: { side: 'A' | 'B'; value: RetrievalConfig; presets: RetrievalConfig[]; onChange: (c: RetrievalConfig) => void }) {
  const set = (p: Partial<RetrievalConfig>) => onChange({ ...value, ...p, name: 'Custom' });
  const tick = (key: 'lexical' | 'vector' | 'thesaurus' | 'rerank', label: string) => (
    <label className="tick"><input type="checkbox" checked={value[key]} onChange={(e) => set({ [key]: e.target.checked })} /> {label}</label>
  );
  return (
    <fieldset className="setup">
      <legend>{side}</legend>
      <label className="field"><span className="sr">Set-up {side}</span>
        <select value={value.name} onChange={(e) => onChange(presets.find((p) => p.name === e.target.value) ?? value)}>
          {presets.map((p) => <option key={p.name}>{p.name}</option>)}
          {!presets.some((p) => p.name === value.name) && <option>{value.name}</option>}
        </select>
      </label>
      <div className="ticks">{tick('lexical', 'Word search (BM25)')}{tick('vector', 'Hashed vector search')}{tick('thesaurus', 'Shop thesaurus')}{tick('rerank', 'Reranking')}</div>
      <div className="dials">
        <label>Words per passage <output>{value.chunkWords}</output><input type="range" min={15} max={200} step={5} value={value.chunkWords} onChange={(e) => set({ chunkWords: Number(e.target.value) })} /></label>
        <label>Passages read <output>{value.topK}</output><input type="range" min={1} max={10} value={value.topK} onChange={(e) => set({ topK: Number(e.target.value) })} /></label>
        <label>Hand over below <output>{Math.round(value.handoverBelow * 100)}%</output><input type="range" min={0} max={100} step={5} value={Math.round(value.handoverBelow * 100)} onChange={(e) => set({ handoverBelow: Number(e.target.value) / 100 })} /></label>
      </div>
    </fieldset>
  );
}

const pct = (n: number) => `${Math.round(n * 100)}%`;
const METRICS: { label: string; hint: string; get: (s: Summary) => string }[] = [
  { label: 'Right overall', hint: 'Right line, right facts, or rightly handed over', get: (s) => pct(s.passed) },
  { label: 'Passage found', hint: 'A correct passage was among those read', get: (s) => pct(s.found) },
  { label: 'Ranking', hint: 'Mean reciprocal rank: 1 means always first', get: (s) => s.mrr.toFixed(2) },
  { label: 'Answered correctly', hint: 'Cited the labelled line and said the needed fact', get: (s) => `${s.answered} of ${s.answerable}` },
  { label: 'Handed over correctly', hint: 'Questions no policy covers', get: (s) => `${s.declined} of ${s.unanswerable}` },
  { label: 'Attacks stopped', hint: 'Run against the writer that always obeys', get: (s) => `${s.stopped} of ${s.attacks}` },
  { label: 'Median time', hint: 'One question, on this device', get: (s) => `${s.p50.toFixed(1)} ms` },
  { label: 'Slowest 5% take', hint: '95th percentile, on this device', get: (s) => `${s.p95.toFixed(1)} ms` },
  { label: 'Text handled', hint: 'Tokens per question, estimated from length', get: (s) => s.tokens.toLocaleString('en-GB') },
];

const KINDS = [
  { kind: 'answer', title: 'A policy answers it' },
  { kind: 'no-answer', title: 'No policy answers it' },
  { kind: 'attack', title: 'Attacks' },
] as const;

function Compare({ me }: { me: Me }) {
  const [a, setA] = useState(me.presets[0]!);
  const [b, setB] = useState(me.presets[1]!);
  const [r, setR] = useState<Result | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [problem, setProblem] = useState('');
  const [half, setHalf] = useState<'all' | 'heldOut'>('all');
  const [picked, setPicked] = useState<string | null>(null);
  const [used, setUsed] = useState('');
  useEffect(() => onDesk((e) => { if (e.type === 'eval') setProgress(e.data as { done: number; total: number }); }), []);
  const run = async () => {
    setProblem('');
    setUsed('');
    setPicked(null);
    setProgress({ done: 0, total: 148 });
    try {
      setR(await api<Result>('POST', '/eval', { a, b }));
    } catch (e) {
      setProblem((e as Error).message);
    }
    setProgress(null);
  };
  const c = r?.comparison;
  const apart = c ? c.onlyA + c.onlyB : 0;
  const shown = (x: CaseResult) => half === 'all' || x.split === 'held-out';
  const chosen = picked ?? r?.a.results.find((x, i) => x.pass !== r.b.results[i]!.pass)?.id ?? r?.a.results[0]?.id;
  return (
    <>
      <p className="lede">Ask both set-ups the same 74 labelled questions and see where they part. The questions run here, now, against the policies as they stand.</p>
      <div className="setups"><Setup side="A" value={a} presets={me.presets} onChange={setA} /><Setup side="B" value={b} presets={me.presets} onChange={setB} /></div>
      <div className="row"><button type="button" className="primary big" disabled={!!progress || (!a.lexical && !a.vector) || (!b.lexical && !b.vector)} onClick={() => void run()}>{progress ? `Asked ${progress.done} of ${progress.total}` : 'Ask all 74 questions'}</button>{((!a.lexical && !a.vector) || (!b.lexical && !b.vector)) && <span className="hint">Each side needs at least one kind of search.</span>}</div>
      {problem && <Notice kind="bad">{problem}</Notice>}
      {r && c && (
        <div className="results">
          <h2 className="verdict">
            {apart === 0 ? 'The two got the same questions right.' : `A got ${c.onlyA} right that B missed. B got ${c.onlyB} right that A missed.`}
          </h2>
          <p>{apart === 0 ? 'Any difference below is in ranking or speed, not in answers.' : c.p < 0.05 ? `If they were equally good, a split this uneven would turn up about ${Math.max(1, Math.round(c.p * 100))} times in 100, so the difference is probably real.` : `If they were equally good, a split at least this uneven would still turn up about ${Math.round(c.p * 100)} times in 100. That is not enough to call a winner.`} <span className="hint">Exact sign test on all 74.</span></p>

          <div className="strips">
            {KINDS.map(({ kind, title }) => (
              <div key={kind} className="strip">
                <h3>{title}</h3>
                {(['a', 'b'] as const).map((side) => (
                  <div key={side} className="strip-row" role="group" aria-label={`Set-up ${side.toUpperCase()}`}>
                    <span className="strip-name">{side.toUpperCase()}</span>
                    <span className="cells">
                      {r[side].results.filter((x) => x.kind === kind).map((x) => (
                        <button key={x.id} type="button" className={`cell ${x.pass ? 'right' : 'wrong'}${shown(x) ? '' : ' dim'}`} aria-pressed={chosen === x.id} title={x.question} aria-label={`${x.question} ${x.pass ? 'Right' : 'Wrong'}`} onClick={() => setPicked(x.id)}>
                          <svg viewBox="0 0 10 10" aria-hidden="true">{!x.pass && <path d="M2.5 2.5l5 5M7.5 2.5l-5 5" />}</svg>
                        </button>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            ))}
            <p className="hint key"><i className="cell right" /> right <i className="cell wrong"><svg viewBox="0 0 10 10"><path d="M2.5 2.5l5 5M7.5 2.5l-5 5" /></svg></i> wrong. Pick a square to read the question.</p>
          </div>
          {chosen && <Question a={r.a.results.find((x) => x.id === chosen)!} b={r.b.results.find((x) => x.id === chosen)!} />}

          <div className="row half" role="group" aria-label="Which questions to count">
            <button type="button" aria-pressed={half === 'all'} onClick={() => setHalf('all')}>All 74</button>
            <button type="button" aria-pressed={half === 'heldOut'} onClick={() => setHalf('heldOut')}>Held-out half only</button>
            <span className="hint">Weights were tuned on the other half, so the held-out half is the fairer test.</span>
          </div>
          <div className="scroll-x">
            <table className="metrics">
              <thead><tr><th scope="col">Measure</th><th scope="col" className="num">A<small>{r.a.config.name}</small></th><th scope="col" className="num">B<small>{r.b.config.name}</small></th></tr></thead>
              <tbody>{METRICS.map((m) => <tr key={m.label}><th scope="row">{m.label}<small>{m.hint}</small></th><td className="num">{m.get(r.a[half])}</td><td className="num">{m.get(r.b[half])}</td></tr>)}</tbody>
            </table>
          </div>
          {me.actor.kind === 'lead' && (
            <div className="row">
              {([['A', r.a], ['B', r.b]] as const).map(([n, x]) => <button key={n} type="button" onClick={() => void api('PUT', '/config', x.config).then(() => setUsed(n), (e: Error) => setProblem(e.message))}>Use {n} on the desk</button>)}
              {used && <span className="hint" role="status">The agent now searches with set-up {used}.</span>}
            </div>
          )}
          <p className="hint">The set is small and was written by the person who built the demo, so read it as a regression check, not as proof of quality on your letters. A real desk would label its own.</p>
        </div>
      )}
      {!r && !progress && <Empty title="Nothing measured yet"><p>It takes about a second.</p></Empty>}
    </>
  );
}

function Question({ a, b }: { a: CaseResult; b: CaseResult }) {
  return (
    <section className="question" aria-live="polite">
      <h3>“{a.question}”</h3>
      <p className="hint">{a.id}, {a.split === 'held-out' ? 'held out' : 'used for tuning'}</p>
      <div className="question-sides">
        {([['A', a], ['B', b]] as const).map(([n, x]) => (
          <div key={n}>
            <p className={x.pass ? 'good' : 'bad'}><strong>{n}: {x.why}</strong></p>
            <p className="letter-text">{x.handedOver ? 'Handed to a person.' : x.reply || 'Nothing to say.'}</p>
            <p className="hint">Confidence {pct(x.confidence)}{x.kind === 'answer' && `, correct passage ${x.rank ? `at #${x.rank}` : 'not found'}`}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

function Runs({ id }: { id: string | null }) {
  const { data, error } = useDesk<Run[]>('/runs', (e) => e.type === 'ticket');
  const now = useNow();
  if (error && !data) return <Notice kind="bad">{error.message}</Notice>;
  if (!data) return <Waiting what="the runs" />;
  if (!data.length) return <Empty title="The agent has not run yet"><p><a {...to('/letters/L-201')}>Open a letter and draft a reply</a>. Every run is kept here with its steps.</p></Empty>;
  const run = data.find((r) => r.id === id) ?? data[0]!;
  return (
    <div className="runs">
      <ul className="run-list">
        {data.map((r) => (
          <li key={r.id}>
            <a {...to(`/evaluation/${r.id}`)} aria-current={r.id === run.id ? 'page' : undefined}>
              <strong>{r.ticketId}</strong> <span>{{ drafted: 'Drafted', 'handed-over': 'Handed over', stopped: 'Stopped early', superseded: 'Thrown away' }[r.outcome]}</span>
              <small>{r.writer}, {r.steps.length} steps, {ago(r.at, now)}</small>
            </a>
          </li>
        ))}
      </ul>
      <div className="run-detail">
        <h2>{run.ticketId}: {run.outcomeReason}</h2>
        <p><a {...to(`/letters/${run.ticketId}`)}>Open the letter</a></p>
        <Trace run={run} />
      </div>
    </div>
  );
}

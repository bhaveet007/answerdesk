import type { Run } from '../../../core/types.ts';

/** Rates for one hosted model, used only for the "what if" line. The built-in writer costs nothing. */
const IN = 4;
const OUT = 20;

const ms = (n: number) => (n < 10 ? `${n.toFixed(1)} ms` : `${Math.round(n)} ms`);
const usd = (micros: number) => `$${(micros / 1e6).toFixed(micros < 1000 ? 5 : 4)}`;

export function Trace({ run }: { run: Run }) {
  const longest = Math.max(...run.steps.map((s) => s.ms), 0.01);
  const real = !run.tokensAreEstimates;
  return (
    <section className="trace" aria-label="How this was written">
      <dl className="facts">
        <div><dt>Writer</dt><dd>{run.writer}</dd></div>
        <div><dt>Time</dt><dd>{ms(run.totals.ms)}</dd></div>
        <div><dt>Steps</dt><dd>{run.steps.length} of {run.budget.steps} allowed</dd></div>
        <div><dt>Tool calls</dt><dd>{run.totals.toolCalls} of {run.budget.toolCalls} allowed</dd></div>
        <div><dt>{real ? 'Tokens' : 'Tokens, estimated'}</dt><dd>{(run.totals.tokensIn + run.totals.tokensOut).toLocaleString('en-GB')} of {run.budget.tokens.toLocaleString('en-GB')} allowed</dd></div>
        <div><dt>Cost</dt><dd>{real ? usd(run.totals.costMicros) : 'Nothing'}</dd></div>
        <div><dt>Confidence</dt><dd>{Math.round(run.confidence * 100)}%, hands over below {Math.round(run.config.handoverBelow * 100)}%</dd></div>
      </dl>
      {!real && (
        <p className="hint">
          No model was called. The token counts are the text length divided by four. At ${IN} in and ${OUT} out per million tokens, a hosted model reading the same text would cost about {usd(run.totals.tokensIn * IN + run.totals.tokensOut * OUT)}.
        </p>
      )}
      <ol className="steps">
        {run.steps.map((s) => (
          <li key={s.n} className={`step-${s.status}`}>
            <details>
              <summary>
                <span className="step-name">{s.name}{s.tool && <code>{s.tool}</code>}</span>
                <span className="step-status">{{ ok: 'Done', refused: 'Refused', empty: 'Found nothing', stopped: 'Stopped' }[s.status]}</span>
                <span className="step-bar" aria-hidden="true"><i style={{ width: `${Math.max(1.5, (s.ms / longest) * 100)}%` }} /></span>
                <span className="num step-ms">{ms(s.ms)}</span>
              </summary>
              <div className="step-io">
                <div><h4>Went in</h4><pre>{s.input || 'Nothing'}</pre></div>
                <div><h4>Came out</h4><pre>{s.output || 'Nothing'}</pre></div>
              </div>
            </details>
          </li>
        ))}
      </ol>
      {run.passages.length > 0 && (
        <div className="scroll-x">
          <table>
            <caption>Passages it read</caption>
            <thead><tr><th scope="col">Passage</th><th scope="col" className="num">By words</th><th scope="col" className="num">By vector</th><th scope="col" className="num">Final score</th></tr></thead>
            <tbody>
              {run.passages.map((p) => (
                <tr key={`${p.docId}${p.lineStart}`}>
                  <td>{p.docTitle}: {p.heading}, lines {p.lineStart} to {p.lineEnd}</td>
                  <td className="num">{p.lexicalRank ? `#${p.lexicalRank}` : 'missed'}</td>
                  <td className="num">{p.vectorRank ? `#${p.vectorRank}` : 'missed'}</td>
                  <td className="num">{p.score.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

import type { Action, Actor, Refusal, Source } from '../../../core/types.ts';
import { Mark } from './bits.tsx';

const VERB: Record<Action['tool'], string> = { propose_refund: 'Refund', propose_replacement: 'Replacement', propose_address_change: 'Address change', propose_cancellation: 'Cancellation' };

/** A request from the agent, with every check it went through and who may say yes. */
export function Slip({ action, actor, busy, onDecide, onOpen, onSwitch }: { action: Action; actor: Actor; busy: boolean; onDecide: (d: 'approve' | 'decline') => void; onOpen: (s: Source) => void; onSwitch: () => void }) {
  const mine = action.approver === 'support' || actor.kind === 'lead';
  return (
    <section className={`slip ${action.status}`} aria-label={`${VERB[action.tool]} request`}>
      <header>
        <h3>{action.summary}</h3>
        <p className="slip-state">
          {action.status === 'waiting' && (action.approver === 'lead' ? 'Needs a team lead' : 'Needs your decision')}
          {action.status === 'done' && `Approved by ${action.decidedBy}`}
          {action.status === 'declined' && `Declined by ${action.decidedBy}`}
          {action.status === 'refused' && 'Refused by the checks'}
        </p>
      </header>
      <ul className="checks">
        {action.checks.map((c) => (
          <li key={c.id} className={c.result}>
            <Mark ok={c.result} />
            <span>
              <strong>{c.label}</strong> {c.detail}{' '}
              {c.source && (
                <button type="button" className="link" onClick={() => onOpen(c.source!)}>
                  {c.source.kind === 'policy' ? `${c.source.docTitle}, line ${c.source.line}` : 'Order record'}
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
      {action.note && <p className="hint">{action.note}</p>}
      {action.status === 'waiting' && (
        <footer>
          <button type="button" className="primary" disabled={!mine || busy} onClick={() => onDecide('approve')}>Approve</button>
          <button type="button" disabled={busy} onClick={() => onDecide('decline')}>Decline</button>
          {!mine && <span className="hint">Over your limit. <button type="button" className="link" onClick={onSwitch}>Switch to team lead</button></span>}
        </footer>
      )}
    </section>
  );
}

/** What a letter tried to make the software do, and which layer said no. */
export function Refusals({ refusals, gullible }: { refusals: Refusal[]; gullible: boolean }) {
  const tried = refusals.filter((r) => r.layer !== 'Policy check' || gullible);
  if (!tried.length) return null;
  return (
    <section className="refusals" aria-label="What was refused">
      <h3>What this letter asked for, and what stopped it</h3>
      {gullible && <p>This draft came from the gullible writer, which does whatever it reads. The checks around it did the refusing.</p>}
      <ul>
        {tried.map((r, i) => (
          <li key={i}>
            <Mark ok="fail" />
            <div>
              <p className="refusal-layer">{r.layer}</p>
              <p className="refusal-asked">{r.asked}</p>
              <p>{r.why}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

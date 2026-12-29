import { useEffect, useId, useRef, type ReactNode } from 'react';
import type { Source } from '../../../core/types.ts';
import type { ClockState } from '../../../core/sla.ts';

export function span(ms: number): string {
  const m = Math.round(Math.abs(ms) / 60_000);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 && h < 10 ? `${h} h ${m % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return d === 1 ? '1 day' : `${d} days`;
}

export function ago(at: number, now: number): string {
  return now - at < 60_000 ? 'just now' : `${span(now - at)} ago`;
}

const dayTime = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const when = (at: number) => dayTime.format(at);

/** Time left, kept current between reads. */
export function TimeLeft({ clock, now }: { clock: ClockState; now: number }) {
  if (clock.dueAt === null) {
    const text = clock.state === 'paused' ? `Paused, ${clock.remainingMs < 0 ? 'late by' : 'with'} ${span(clock.remainingMs)}${clock.remainingMs < 0 ? '' : ' left'}` : clock.state === 'met' ? 'Answered in time' : `Answered ${span(clock.remainingMs)} late`;
    return <span className={`clock ${clock.state}`}>{text}</span>;
  }
  const left = clock.dueAt - now;
  return <span className={`clock ${left < 0 ? 'late' : clock.state === 'late' ? 'late' : clock.state}`}>{left < 0 ? `Late by ${span(left)}` : `${span(left)} left`}</span>;
}

export function Dialog({ open, onClose, title, children, side = false, wide = false }: { open: boolean; onClose: () => void; title: string; children: ReactNode; side?: boolean; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current!;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className={`dialog${side ? ' side' : ''}${wide ? ' wide' : ''}`} aria-labelledby={id} onClose={onClose} onClick={(e) => e.target === ref.current && onClose()}>
      {open && (
        <div className="dialog-body">
          <header className="dialog-head">
            <h2 id={id}>{title}</h2>
            <button type="button" className="quiet" onClick={onClose}>
              Close
            </button>
          </header>
          {children}
        </div>
      )}
    </dialog>
  );
}

export function Notice({ kind = 'plain', children, action }: { kind?: 'plain' | 'bad' | 'warn' | 'good'; children: ReactNode; action?: ReactNode }) {
  return (
    <div className={`notice ${kind}`} role={kind === 'bad' ? 'alert' : 'status'}>
      <div>{children}</div>
      {action}
    </div>
  );
}

export const sourceKey = (s: Source) => (s.kind === 'policy' ? `p:${s.docId}:${s.line}` : `r:${s.orderId}:${s.field}`);
export const sourceName = (s: Source) => (s.kind === 'policy' ? `${s.docTitle}, line ${s.line}` : `Order ${s.orderId}`);

export function Mark({ ok }: { ok: 'pass' | 'fail' | 'ask' }) {
  return (
    <svg className={`mark ${ok}`} viewBox="0 0 16 16" width="16" height="16" role="img" aria-label={ok === 'pass' ? 'Passes' : ok === 'fail' ? 'Fails' : 'A person must check'}>
      {ok === 'pass' && <path d="M3 8.5l3.2 3.2L13 4.6" />}
      {ok === 'fail' && <path d="M4 4l8 8M12 4l-8 8" />}
      {ok === 'ask' && <path d="M5.4 6a2.6 2.6 0 1 1 3.7 2.3c-.8.4-1.1.8-1.1 1.7M8 12.6v.2" />}
    </svg>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <p className="empty-title">{title}</p>
      {children}
    </div>
  );
}

export function Waiting({ what }: { what: string }) {
  return (
    <p className="loading" role="status">
      Fetching {what}…
    </p>
  );
}

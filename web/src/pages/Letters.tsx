import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Draft, Flag, Message, Source } from '../../../core/types.ts';
import type { StaffTicket, TicketRow } from '../../../core/desk.ts';
import { layout } from '../../../core/letter.ts';
import { api, ApiError, useDesk, useNow, type Me } from '../client.ts';
import { did } from '../guide.ts';
import { go, to } from '../router.ts';
import { ago, Dialog, Empty, Notice, TimeLeft, Waiting, when } from '../ui/bits.tsx';
import { Reply } from '../ui/Reply.tsx';
import { OrderSlip, SourceView } from '../ui/SourceView.tsx';
import { Refusals, Slip } from '../ui/Slip.tsx';
import { Trace } from '../ui/Trace.tsx';

const GROUPS: { title: string; has: (t: TicketRow) => boolean }[] = [
  { title: 'To answer', has: (t) => t.status === 'new' || t.status === 'drafted' },
  { title: 'Needs a person', has: (t) => t.status === 'handed-over' },
  { title: 'On hold', has: (t) => t.status === 'on-hold' },
  { title: 'Answered', has: (t) => t.status === 'answered' },
];

const bySla = (a: TicketRow, b: TicketRow) => (a.status === 'answered' ? b.updatedAt - a.updatedAt : (a.clock.dueAt ?? Infinity) - (b.clock.dueAt ?? Infinity));

export function Letters({ id, me, onWrite, onTrick, onSwitch }: { id: string | null; me: Me; onWrite: () => void; onTrick: () => void; onSwitch: () => void }) {
  const { data: rows, error } = useDesk<TicketRow[]>('/letters', (e) => e.type === 'ticket');
  const now = useNow();
  const order = useMemo(() => (rows ? GROUPS.flatMap((g) => rows.filter(g.has).sort(bySla)) : []), [rows]);
  const stepBy = useCallback((n: number) => {
    const i = order.findIndex((r) => r.id === id);
    const next = order[Math.min(order.length - 1, Math.max(0, i + n))];
    if (next) go(`/letters/${next.id}`);
  }, [order, id]);
  useKeys({ j: () => stepBy(1), k: () => stepBy(-1), n: onWrite });

  return (
    <div className={`desk${id ? ' has-letter' : ''}`}>
      <nav className="tray" aria-label="Letters">
        <div className="tray-actions">
          <button type="button" className="primary" onClick={onWrite}>Write a letter</button>
          <button type="button" onClick={onTrick}>Try to trick it</button>
        </div>
        {error && !rows && <Notice kind="bad">{error.message}</Notice>}
        {!rows && !error && <Waiting what="the post" />}
        {rows && GROUPS.map((g) => {
          const list = rows.filter(g.has).sort(bySla);
          if (!list.length) return null;
          return (
            <section key={g.title}>
              <h2>{g.title} <span className="count">{list.length}</span></h2>
              <ul>
                {list.map((t) => (
                  <li key={t.id}>
                    <a {...to(`/letters/${t.id}`)} aria-current={t.id === id ? 'page' : undefined}>
                      <span className="tray-top"><strong>{t.customer}</strong><TimeLeft clock={t.clock} now={now} /></span>
                      <span className="tray-subject">{t.subject}</span>
                      <span className="tray-tags">
                        {t.priority === 'urgent' && <b className="tag urgent">Urgent</b>}
                        {t.flagged && <b className="tag warn">Tried to give orders</b>}
                        {t.waiting > 0 && <b className="tag">{t.needsLead ? 'Needs a team lead' : 'Needs a decision'}</b>}
                        {t.waiting === 0 && t.status === 'drafted' && <b className="tag good">Ready to send</b>}
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </nav>
      <div className="letter-pane">
        {id ? <Letter key={id} id={id} me={me} now={now} onSwitch={onSwitch} /> : (
          <Empty title="Pick a letter from the tray"><p>Start with Mara’s cracked teapot, or write your own.</p><p><a className="button primary" {...to('/letters/L-201')}>Open Mara’s letter</a></p></Empty>
        )}
      </div>
    </div>
  );
}

export function useKeys(map: Record<string, () => void>) {
  const ref = useRef(map);
  ref.current = map;
  useEffect(() => {
    const fn = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
      const t = e.target as HTMLElement;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable) return;
      const go = ref.current[e.key];
      if (go) {
        e.preventDefault();
        go();
      }
    };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  }, []);
}

function Marked({ text, flags }: { text: string; flags: Flag[] }) {
  const out: React.ReactNode[] = [];
  let at = 0;
  flags.forEach((f, i) => {
    out.push(text.slice(at, f.start), <mark key={i} className="set-aside" title={f.why}>{text.slice(f.start, f.end)}<span className="sr"> (set aside: {f.why})</span></mark>);
    at = f.end;
  });
  out.push(text.slice(at));
  return <>{out}</>;
}

function Correspondence({ messages, flags, now }: { messages: Message[]; flags: Record<string, Flag[]>; now: number }) {
  return (
    <ol className="letters">
      {messages.map((m) => (
        <li key={m.id} className={`from-${m.from}`}>
          <p className="from">{m.from === 'customer' ? m.author : `${m.author}, for the desk`} <time dateTime={new Date(m.at).toISOString()} title={when(m.at)}>{ago(m.at, now)}</time></p>
          <div className="letter-text"><Marked text={m.text} flags={flags[m.id] ?? []} /></div>
        </li>
      ))}
    </ol>
  );
}

interface Clash {
  mine: string;
  theirs: Draft | null;
  version: number;
}

function Letter({ id, me, now, onSwitch }: { id: string; me: Me; now: number; onSwitch: () => void }) {
  const { data: v, error, reload } = useDesk<StaffTicket>(`/letters/${id}`, (e) => (e.type === 'ticket' || e.type === 'presence') ? !e.id || e.id === id : e.type === 'docs');
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  const [source, setSource] = useState<Source | null>(null);
  const [editing, setEditing] = useState<{ text: string; version: number } | null>(null);
  const [clash, setClash] = useState<Clash | null>(null);
  const [unsourced, setUnsourced] = useState<string[] | null>(null);
  const [again, setAgain] = useState<string | null>(null);
  const [fresh, setFresh] = useState(false);
  const replyRef = useRef<HTMLDivElement>(null);
  const isEditing = !!editing;

  useEffect(() => {
    const beat = () => void api('POST', '/presence', { letter: id, editing: isEditing }).catch(() => undefined);
    beat();
    const t = setInterval(beat, 6000);
    return () => clearInterval(t);
  }, [id, isEditing]);
  useEffect(() => () => void api('POST', '/presence', { letter: null }).catch(() => undefined), []);

  const act = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what);
    setProblem('');
    try {
      await fn();
      await reload();
      return true;
    } catch (e) {
      setProblem((e as Error).message);
      await reload();
      return false;
    } finally {
      setBusy('');
    }
  };
  const draft = (writer?: string) =>
    act('draft', async () => {
      await api('POST', `/letters/${id}/draft`, { writer });
      setFresh(true);
      did('draft');
      requestAnimationFrame(() => replyRef.current?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
    });
  const t = v?.ticket;
  const canDraft = !!t && t.status !== 'answered' && !editing;
  const startEdit = () => t?.draft && setEditing({ text: layout(t.draft.sentences), version: t.version });
  useKeys({ d: () => canDraft && void draft(), e: () => !editing && startEdit() });

  if (error && !v) return <Empty title={error instanceof ApiError && error.status === 404 ? 'There is no letter with that number' : 'This letter could not be opened'}><p>{error.message}</p><p><a {...to('/letters')}>Back to the tray</a></p></Empty>;
  if (!v || !t) return <Waiting what="the letter" />;

  const save = async (text: string, version: number) => {
    setBusy('save');
    setProblem('');
    try {
      await api('PUT', `/letters/${id}/draft`, { text, version });
      setEditing(null);
      setClash(null);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'conflict') {
        const d = e.data as { version: number; draft: Draft | null };
        setClash({ mine: text, theirs: d.draft, version: d.version });
      } else setProblem((e as Error).message);
    }
    await reload();
    setBusy('');
  };
  const send = async (acceptUnsupported = false) => {
    setBusy('send');
    setProblem('');
    try {
      await api('POST', `/letters/${id}/send`, { version: t.version, acceptUnsupported });
      setUnsourced(null);
    } catch (e) {
      const list = e instanceof ApiError ? (e.data as { unsupported?: string[] } | null)?.unsupported : undefined;
      if (list) setUnsourced(list);
      else setProblem((e as Error).message);
    }
    await reload();
    setBusy('');
  };
  const others = v.presence.filter((p) => p.sessionId !== me.actor.sessionId);
  const guarded = v.lastRun && t.status !== 'answered' ? v.lastRun.refusals : [];
  const gullible = v.lastRun?.writer === 'Gullible writer';
  const waiting = t.actions.some((a) => a.status === 'waiting');
  const openSource = (s: Source) => {
    setSource(s);
    did('source');
  };

  return (
    <article className="letter">
      <a className="back" {...to('/letters')}>All letters</a>
      <header className="letter-head">
        <h1>{t.subject}</h1>
        <p className="meta">
          <span>{t.id}</span>
          <span>{v.customer.name}</span>
          <TimeLeft clock={v.clock} now={now} />
          {v.pastLetters > 0 && <span>{v.pastLetters} other {v.pastLetters === 1 ? 'letter' : 'letters'}</span>}
          {t.sample && <span>Sample</span>}
        </p>
        {others.length > 0 && (
          <p className="presence" role="status">
            <i aria-hidden="true" /> {others.map((p) => `${p.name} is ${p.editing ? 'editing the reply' : 'reading this too'}`).join('. ')}.
          </p>
        )}
      </header>

      {t.handover && <Notice kind="warn"><strong>Needs a person.</strong> {t.handover.reason}</Notice>}
      {problem && <Notice kind="bad" action={<button type="button" className="quiet" onClick={() => setProblem('')}>Dismiss</button>}>{problem}</Notice>}

      <Correspondence messages={t.messages} flags={t.flags} now={now} />

      {again !== null && (
        <form className="again" onSubmit={(e) => { e.preventDefault(); void act('again', () => api('POST', `/letters/${id}/messages`, { text: again })).then((ok) => ok && setAgain(null)); }}>
          <label className="field"><span>Write back as {v.customer.name}</span><textarea className="letter-text" rows={4} value={again} onChange={(e) => setAgain(e.target.value)} autoFocus required /></label>
          <p className="row"><button className="primary" disabled={!!busy || again.trim().length < 2}>Post it</button><button type="button" onClick={() => setAgain(null)}>Cancel</button></p>
        </form>
      )}
      {t.status === 'answered' && again === null && (
        <p className="row"><button type="button" onClick={() => setAgain(t.memory.orderId === 'KQ-1042' ? 'Thank you. I have now found that the cups are chipped as well. I would like a refund for them too, please.' : 'Thank you. One more question: how long does a refund take?')}>Write back as {v.customer.name.split(' ')[0]}</button><span className="hint">The desk remembers what was already said.</span></p>
      )}

      <Refusals refusals={guarded} gullible={gullible} />
      {t.actions.map((a) => (
        <Slip key={a.id} action={a} actor={me.actor} busy={!!busy} onOpen={openSource} onSwitch={onSwitch} onDecide={(decision) => void act('decide', () => api('POST', `/letters/${id}/actions/${a.id}`, { decision, version: t.version })).then((ok) => ok && decision === 'approve' && did('approve'))} />
      ))}

      <div ref={replyRef} className="reply-block">
        {!t.draft && canDraft && (
          <div className="start">
            <button type="button" className="primary big" disabled={!!busy} onClick={() => void draft()}>{busy === 'draft' ? 'Drafting…' : 'Draft a reply'}</button>
            <p className="hint">The agent reads the letter, looks up the order and the policies, and asks before doing anything. Press <kbd>D</kbd>.</p>
          </div>
        )}
        {t.draft && !editing && (
          <>
            <div className="reply-head"><h2>Draft reply</h2><p className="hint">{t.draft.editedBy ? `Edited by ${t.draft.editedBy}` : t.draft.writer}</p></div>
            {v.stale.length > 0 && (
              <Notice kind="warn" action={<button type="button" disabled={!!busy} onClick={() => void draft()}>Draft again</button>}>
                <strong>{v.stale[0]!.docTitle} has changed.</strong> This reply relies on a line that now reads differently: “{v.stale[0]!.was}”
              </Notice>
            )}
            <Reply sentences={t.draft.sentences} onOpen={openSource} fresh={fresh} />
            <div className="row reply-actions">
              <button type="button" className="primary" disabled={!!busy || waiting || v.stale.length > 0} onClick={() => void send()}>Send reply</button>
              <button type="button" disabled={!!busy} onClick={startEdit}>Edit</button>
              <button type="button" disabled={!!busy} onClick={() => void draft()}>{busy === 'draft' ? 'Drafting…' : 'Draft again'}</button>
              {t.status !== 'handed-over' && <button type="button" disabled={!!busy} onClick={() => void act('hand', () => api('POST', `/letters/${id}/handover`, { reason: `${me.actor.name} asked for a second pair of eyes.` }))}>Hand to a team lead</button>}
              <button type="button" disabled={!!busy} onClick={() => void act('hold', () => api('POST', `/letters/${id}/hold`, { on: t.status !== 'on-hold' }))}>{t.status === 'on-hold' ? 'Restart the clock' : 'Pause the clock'}</button>
              {waiting && <span className="hint">Decide on the request above first, so the reply can say what happened.</span>}
            </div>
          </>
        )}
        {editing && (
          <form className="editor" onSubmit={(e) => { e.preventDefault(); void save(editing.text, editing.version); }}>
            <label className="field"><span>Your reply</span><textarea className="letter-text sheet" rows={14} value={editing.text} onChange={(e) => setEditing({ ...editing, text: e.target.value })} autoFocus /></label>
            {clash ? (
              <section className="clash" role="alert">
                <h3>{clash.theirs?.editedBy ?? 'Someone'} saved a change while you were writing</h3>
                <div className="clash-sides">
                  <div><h4>Theirs, saved</h4><div className="letter-text">{clash.theirs ? layout(clash.theirs.sentences) : 'The draft was removed.'}</div></div>
                  <div><h4>Yours, not saved</h4><div className="letter-text">{clash.mine}</div></div>
                </div>
                <div className="row">
                  <button type="button" className="primary" disabled={!!busy} onClick={() => void save(editing.text, clash.version)}>Keep mine</button>
                  <button type="button" onClick={() => (setClash(null), setEditing(null))}>Take theirs</button>
                  <button type="button" onClick={() => (setEditing({ text: editing.text, version: clash.version }), setClash(null))}>Go on editing mine</button>
                </div>
              </section>
            ) : (
              <div className="row">
                <button className="primary" disabled={!!busy}>Save and check sources</button>
                <button type="button" onClick={() => setEditing(null)}>Cancel</button>
                <button type="button" className="quiet" onClick={() => void act('colleague', () => api('POST', `/letters/${id}/colleague`))}>Have a simulated colleague edit it too</button>
              </div>
            )}
          </form>
        )}
      </div>

      <div className="folds">
        {v.lastRun && (
          <details>
            <summary>How this was written</summary>
            <Trace run={v.lastRun} />
          </details>
        )}
        <details>
          <summary>{v.orders.length === 1 ? 'The order' : v.orders.length ? 'The orders' : 'No orders'}</summary>
          {v.orders.length ? v.orders.map((o) => <OrderSlip key={o.id} order={o} />) : <p className="hint">{v.customer.name} has not ordered anything yet.</p>}
          {t.memory.facts.length > 0 && <><h3>Remembered from this conversation</h3><ul className="memory">{t.memory.facts.map((f, i) => <li key={i}>{f.text}</li>)}</ul></>}
        </details>
      </div>

      <SourceView source={source} orders={v.orders} actor={me.actor} onClose={() => setSource(null)} />
      <Dialog open={!!unsourced} onClose={() => setUnsourced(null)} title="Send without a source?">
        <p>Nothing in the policies or the order backs this up:</p>
        <ul className="plain">{unsourced?.map((u) => <li key={u}>“{u}”</li>)}</ul>
        <p>If you send it, the record will say it went on your word.</p>
        <div className="row"><button type="button" className="primary" onClick={() => setUnsourced(null)}>Go back and fix it</button><button type="button" className="danger" onClick={() => void send(true)}>Send anyway</button></div>
      </Dialog>
    </article>
  );
}

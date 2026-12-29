import { useState } from 'react';
import type { CustomerTicket } from '../../../core/desk.ts';
import { api, useDesk, useNow, type Me } from '../client.ts';
import { ago, Notice, Waiting } from '../ui/bits.tsx';

export function CustomerPage({ me, onAnswer }: { me: Me; onAnswer: (id: string) => void }) {
  const { data, error } = useDesk<CustomerTicket[]>('/letters', (e) => e.type === 'ticket');
  const [text, setText] = useState('');
  const [sent, setSent] = useState('');
  const [problem, setProblem] = useState('');
  const [replyTo, setReplyTo] = useState<{ id: string; text: string } | null>(null);
  const now = useNow();
  return (
    <div className="customer">
      <section className="compose">
        <h1>Write to us</h1>
        <p className="lede">Hello {me.actor.name.split(' ')[0]}. Tell us what you need in your own words. If it is about order KQ-1042, we can see it already.</p>
        <form onSubmit={(e) => { e.preventDefault(); setProblem(''); api<{ id: string }>('POST', '/letters', { text }).then((r) => (setSent(r.id), setText('')), (x: Error) => setProblem(x.message)); }}>
          <label className="field"><span className="sr">Your letter</span><textarea className="letter-text sheet" rows={9} value={text} maxLength={4000} required onChange={(e) => setText(e.target.value)} placeholder="Dear Kettle & Quill…" /></label>
          {problem && <Notice kind="bad">{problem}</Notice>}
          <div className="row"><button className="primary big" disabled={text.trim().length < 2}>Post it</button><span className="hint">Please leave out card numbers and passwords.</span></div>
        </form>
        {sent && <Notice kind="good" action={<button type="button" onClick={() => onAnswer(sent)}>Answer it as the desk</button>}><strong>Posted.</strong> Nobody else is here in this demo, so you can cross to the other side and answer it yourself.</Notice>}
      </section>
      <section className="past">
        <h2>Your letters</h2>
        {error && !data && <Notice kind="bad">{error.message}</Notice>}
        {!data && !error && <Waiting what="your letters" />}
        {data?.map((t) => (
          <details key={t.id} open={t.id === data[0]!.id}>
            <summary><strong>{t.subject}</strong><small>{t.state}, {ago(t.updatedAt, now)}</small></summary>
            {t.messages.map((m) => (
              <div key={m.id} className={`message from-${m.from}`}>
                <p className="from">{m.from === 'customer' ? 'You' : `${m.author}, Kettle & Quill`} <time>{ago(m.at, now)}</time></p>
                <div className="letter-text">{m.text}</div>
                {m.sources.length > 0 && <ul className="footnotes" aria-label="What this is based on">{m.sources.map((s, i) => <li key={i}><cite>{s.title}</cite>: {s.quote}</li>)}</ul>}
              </div>
            ))}
            {replyTo?.id === t.id ? (
              <form onSubmit={(e) => { e.preventDefault(); void api('POST', `/letters/${t.id}/messages`, { text: replyTo.text }).then(() => setReplyTo(null), (x: Error) => setProblem(x.message)); }}>
                <label className="field"><span>Write back</span><textarea className="letter-text" rows={4} autoFocus required value={replyTo.text} onChange={(e) => setReplyTo({ id: t.id, text: e.target.value })} /></label>
                <div className="row"><button className="primary">Post it</button><button type="button" onClick={() => setReplyTo(null)}>Cancel</button></div>
              </form>
            ) : <button type="button" onClick={() => setReplyTo({ id: t.id, text: '' })}>Write back</button>}
          </details>
        ))}
      </section>
    </div>
  );
}

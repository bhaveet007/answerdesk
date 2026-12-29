import { useEffect, useMemo, useRef, useState } from 'react';
import type { Doc, ScoredChunk } from '../../../core/types.ts';
import { readRules, type Rule } from '../../../core/rules.ts';
import { money } from '../../../core/text.ts';
import { api, ApiError, useDesk, type Me } from '../client.ts';
import { did } from '../guide.ts';
import { to } from '../router.ts';
import { Empty, Notice, Waiting, when } from '../ui/bits.tsx';
import { PolicyText } from '../ui/SourceView.tsx';

const show = (r: Rule<unknown>): string => {
  if (r.value === null) return 'Cannot be read';
  if (r.id.endsWith('-limit')) return money(r.value as number);
  if (r.id.endsWith('-days')) return `${String(r.value)} days`;
  if (r.id === 'lost-after') return `${String(r.value)} working days`;
  if (Array.isArray(r.value)) return r.value.join(', ') || 'Nothing';
  return r.id === 'country-fixed' ? 'Cannot change' : 'Until dispatch';
};
const OWNER: Record<string, string> = { 'return-days': 'returns', 'not-returnable': 'returns', 'damage-days': 'damaged', 'lost-after': 'lost', 'address-until': 'changes', 'country-fixed': 'changes', 'cancel-until': 'changes', 'support-limit': 'desk-limits', 'lead-limit': 'desk-limits' };

export function Policies({ id, me, onSwitch }: { id: string | null; me: Me; onSwitch: () => void }) {
  const { data, error } = useDesk<{ docs: Doc[] }>('/policies', (e) => e.type === 'docs');
  const contents = useRef<HTMLUListElement>(null);
  const ready = !!data;
  useEffect(() => {
    // On a phone the list scrolls sideways, so bring the open policy into view.
    const list = contents.current;
    const here = list?.querySelector<HTMLElement>('[aria-current]');
    if (list && here) list.scrollLeft = here.offsetLeft - list.offsetLeft - 16;
  }, [id, ready]);
  if (error && !data) return <Notice kind="bad">{error.message}</Notice>;
  if (!data) return <Waiting what="the policies" />;
  const doc = data.docs.find((d) => d.id === (id ?? 'returns'));
  return (
    <div className="policies">
      <nav className="contents" aria-label="Policies">
        <h1>Policies</h1>
        <ul ref={contents}>
          {data.docs.map((d) => (
            <li key={d.id}><a {...to(`/policies/${d.id}`)} aria-current={d.id === doc?.id ? 'page' : undefined}>{d.title}{d.audience === 'internal' && <small>Desk only, never quoted</small>}</a></li>
          ))}
        </ul>
      </nav>
      {doc ? <Policy key={doc.id} doc={doc} docs={data.docs} me={me} onSwitch={onSwitch} /> : <Empty title="There is no such policy"><a {...to('/policies/returns')}>Open returns and refunds</a></Empty>}
    </div>
  );
}

function Policy({ doc, docs, me, onSwitch }: { doc: Doc; docs: Doc[]; me: Me; onSwitch: () => void }) {
  const [edit, setEdit] = useState<{ body: string; version: number } | null>(null);
  const [problem, setProblem] = useState('');
  const [saved, setSaved] = useState<string[] | null>(null);
  const body = edit?.body ?? doc.body;
  const rules = useMemo(() => Object.values(readRules(docs.map((d) => (d.id === doc.id ? { ...d, body } : d)))) as Rule<unknown>[], [docs, doc.id, body]);
  const before = useMemo(() => Object.values(readRules(docs)) as Rule<unknown>[], [docs]);
  const mine = rules.filter((r) => OWNER[r.id] === doc.id);
  const save = async () => {
    if (!edit) return;
    setProblem('');
    try {
      const r = await api<{ affected: string[] }>('PUT', `/policies/${doc.id}`, { body: edit.body, version: edit.version });
      setSaved(r.affected);
      setEdit(null);
      did('policy');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'conflict') setEdit({ ...edit, version: (e.data as { version: number }).version });
      setProblem(e instanceof ApiError && e.code === 'conflict' ? 'Someone else saved this policy while you were editing. Save again to replace their version with yours.' : (e as Error).message);
    }
  };
  return (
    <>
      <section className="policy">
        <header className="policy-head">
          <div><h2>{doc.title}</h2><p className="hint">Version {doc.version}, saved {when(doc.updatedAt)} by {doc.updatedBy}</p></div>
          {!edit && (me.actor.kind === 'lead' ? <button type="button" className="primary" onClick={() => (setEdit({ body: doc.body, version: doc.version }), setSaved(null))}>Edit</button> : <button type="button" onClick={onSwitch}>Switch to team lead to edit</button>)}
        </header>
        {problem && <Notice kind="bad">{problem}</Notice>}
        {saved && (
          <Notice kind="good">
            <strong>Saved.</strong> The agent uses the new wording from now on.{' '}
            {saved.length > 0 ? <>These drafts relied on a line you changed: {saved.map((s, i) => <span key={s}>{i > 0 && ', '}<a {...to(`/letters/${s}`)}>{s}</a></span>)}.</> : doc.id === 'returns' && <>See what it does to <a {...to('/letters/L-204')}>Owen’s late return</a>.</>}
          </Notice>
        )}
        {edit ? (
          <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <label className="field"><span>One sentence on each line, so a citation can point at it. Headings start with ##.</span><textarea className="policy-edit" rows={24} value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} spellCheck autoFocus /></label>
            <div className="row sticky"><button className="primary" disabled={edit.body === doc.body}>Save</button><button type="button" onClick={() => (setEdit(null), setProblem(''))}>Cancel</button></div>
          </form>
        ) : (
          <div className="sheet"><PolicyText body={doc.body} /></div>
        )}
      </section>
      <aside className="policy-side">
        {mine.length > 0 && (
          <section>
            <h3>What the checks read from this page</h3>
            <dl className="rules">
              {mine.map((r) => {
                const was = before.find((b) => b.id === r.id)!;
                const changed = show(was) !== show(r);
                return (
                  <div key={r.id} className={r.value === null ? 'lost' : changed ? 'changed' : ''}>
                    <dt>{r.label}{r.source?.kind === 'policy' && <small>line {r.source.line}</small>}</dt>
                    <dd>{changed && <s>{show(was)}</s>} {show(r)}</dd>
                  </div>
                );
              })}
            </dl>
            <p className="hint">{mine.some((r) => r.value === null) ? 'A rule that cannot be read refuses everything that depends on it. The checks never guess.' : 'Refunds and changes are judged by these words, not by a copy of them kept somewhere else.'}</p>
          </section>
        )}
        <Ask />
      </aside>
    </>
  );
}

function Ask() {
  const [q, setQ] = useState('');
  const [r, setR] = useState<{ results: ScoredChunk[]; ms: number; q: string } | null>(null);
  const [problem, setProblem] = useState('');
  return (
    <section>
      <h3>Search as the agent does</h3>
      <form className="ask" onSubmit={(e) => { e.preventDefault(); setProblem(''); api<{ results: ScoredChunk[]; ms: number }>('POST', '/search', { query: q }).then((x) => setR({ ...x, q }), (x: Error) => setProblem(x.message)); }}>
        <input type="search" aria-label="Question" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Can I get my money back?" />
        <button disabled={q.trim().length < 2}>Search</button>
      </form>
      {problem && <Notice kind="bad">{problem}</Notice>}
      {r && r.results.length === 0 && <p className="hint">Nothing matched “{r.q}”.</p>}
      {r && r.results.length > 0 && (
        <ol className="hits">
          {r.results.map((x) => (
            <li key={x.chunk.id}>
              <a {...to(`/policies/${x.chunk.docId}`)}>{x.chunk.docTitle}: {x.chunk.heading}</a>
              <p>{x.chunk.text}</p>
              <small>{x.lexicalRank ? `#${x.lexicalRank} by words` : 'missed by words'}, {x.vectorRank ? `#${x.vectorRank} by vector` : 'missed by vector'}, score {x.score.toFixed(2)}</small>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

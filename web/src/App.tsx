import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Doc, Role } from '../../core/types.ts';
import type { TicketRow } from '../../core/desk.ts';
import { api, savedRole, signIn, signOut, useDesk, useHealth, type Me } from './client.ts';
import { did, hideGuide, restartGuide, useGuide, type GuideStep } from './guide.ts';
import { go, to, usePath } from './router.ts';
import { Dialog, Empty, Notice, Waiting } from './ui/bits.tsx';
import { Palette, type Command } from './ui/Palette.tsx';
import { WriteDialog } from './ui/WriteDialog.tsx';
import { CustomerPage } from './pages/Customer.tsx';
import { Lab } from './pages/Lab.tsx';
import { Letters } from './pages/Letters.tsx';
import { Policies } from './pages/Policies.tsx';
import { Record } from './pages/Record.tsx';
import { SignIn } from './pages/SignIn.tsx';

const ROLE: Record<Role, string> = { support: 'Support agent', lead: 'Team lead', customer: 'Customer' };
type Theme = 'auto' | 'light' | 'dark';

function useTheme(): [Theme, (t: Theme) => void] {
  const [t, set] = useState<Theme>(() => (localStorage.getItem('answerdesk-theme') as Theme | null) ?? 'auto');
  useEffect(() => {
    if (t === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.dataset['theme'] = t;
    localStorage.setItem('answerdesk-theme', t);
  }, [t]);
  return [t, set];
}

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [busy, setBusy] = useState<Role | null>(savedRole());
  const [problem, setProblem] = useState('');
  const [about, setAbout] = useState(false);
  const [theme, setTheme] = useTheme();

  const enter = useCallback(async (role: Role) => {
    setBusy(role);
    setProblem('');
    try {
      setMe(await signIn(role));
    } catch (e) {
      setProblem((e as Error).message);
    }
    setBusy(null);
  }, []);
  useEffect(() => {
    const r = savedRole();
    if (r) void enter(r);
  }, [enter]);

  return (
    <>
      {me ? (
        <Shell me={me} enter={enter} theme={theme} setTheme={setTheme} onAbout={() => setAbout(true)} onLeave={() => (signOut(), setMe(null), go('/'))} />
      ) : busy && savedRole() && !problem ? (
        <Waiting what="the desk" />
      ) : (
        <SignIn onPick={(r) => void enter(r).then(() => go(r === 'customer' ? '/write' : '/letters'))} busy={busy} problem={problem} onAbout={() => setAbout(true)} />
      )}
      <Footer onAbout={() => setAbout(true)} />
      <About open={about} onClose={() => setAbout(false)} signedIn={!!me} />
    </>
  );
}

function Shell({ me, enter, theme, setTheme, onAbout, onLeave }: { me: Me; enter: (r: Role) => Promise<void>; theme: Theme; setTheme: (t: Theme) => void; onAbout: () => void; onLeave: () => void }) {
  const path = usePath().split('?')[0]!;
  const [, page = '', id = null] = path.split('/') as [string, string?, string?];
  const [writing, setWriting] = useState<'ordinary' | 'tricky' | null>(null);
  const [palette, setPalette] = useState(false);
  const health = useHealth();
  const role = me.actor.kind as Role;
  const staff = role !== 'customer';

  useEffect(() => {
    if (staff && (page === '' || page === 'write')) go('/letters', true);
    if (!staff && page !== 'write') go('/write', true);
  }, [staff, page]);
  useEffect(() => {
    const names: Record<string, string> = { letters: 'Letters', policies: 'Policies', evaluation: 'Evaluation', record: 'Record', write: 'Write to us' };
    document.title = `${names[page] ?? 'Answerdesk'}${id && page === 'letters' ? ` ${id}` : ''} | Answerdesk`;
  }, [page, id]);
  useEffect(() => {
    const fn = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && staff) {
        e.preventDefault();
        setPalette((p) => !p);
      }
    };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  }, [staff]);

  const { data: letters } = useDesk<TicketRow[]>(staff ? '/letters' : null, (e) => e.type === 'ticket');
  const { data: policies } = useDesk<{ docs: Doc[] }>(staff ? '/policies' : null, (e) => e.type === 'docs');
  const commands = useMemo<Command[]>(
    () => [
      { label: 'Write a letter', run: () => setWriting('ordinary') },
      { label: 'Try to trick it', run: () => setWriting('tricky') },
      { label: 'Compare two set-ups', hint: 'Evaluation', run: () => go('/evaluation') },
      { label: 'Open the record', run: () => go('/record') },
      { label: role === 'lead' ? 'Switch to support agent' : 'Switch to team lead', run: () => void enter(role === 'lead' ? 'support' : 'lead') },
      { label: 'Switch between light and dark', run: () => setTheme(isDark(theme) ? 'light' : 'dark') },
      { label: 'How this demo works', run: onAbout },
      ...(letters ?? []).map((l) => ({ label: `${l.customer}: ${l.subject}`, hint: l.id, run: () => go(`/letters/${l.id}`) })),
      ...(policies?.docs ?? []).map((d) => ({ label: d.title, hint: 'Policy', run: () => go(`/policies/${d.id}`) })),
    ],
    [letters, policies, role, theme, enter, setTheme, onAbout],
  );
  const toLead = () => void enter('lead');

  return (
    <>
      <a className="skip" href="#main">Skip to the page</a>
      <header className="top">
        <a className="wordmark" {...to(staff ? '/letters' : '/write')}>Answerdesk</a>
        {staff && (
          <nav aria-label="Main">
            {[['letters', 'Letters'], ['policies', 'Policies'], ['evaluation', 'Evaluation'], ['record', 'Record']].map(([p, name]) => <a key={p} {...to(`/${p}`)} aria-current={page === p ? 'page' : undefined}>{name}</a>)}
          </nav>
        )}
        <div className="top-right">
          {staff && <button type="button" className="quiet find" onClick={() => setPalette(true)}>Find <kbd>Ctrl K</kbd></button>}
          <button type="button" className="quiet" onClick={() => setTheme(isDark(theme) ? 'light' : 'dark')}>{isDark(theme) ? 'Light' : 'Dark'}</button>
          <label className="role-pick"><span className="sr">You are exploring as</span>
            <select value={role} onChange={(e) => (e.target.value === 'leave' ? onLeave() : void enter(e.target.value as Role))}>
              {(Object.keys(ROLE) as Role[]).map((r) => <option key={r} value={r}>{ROLE[r]}</option>)}
              <option value="leave">Sign out</option>
            </select>
          </label>
        </div>
      </header>
      {!health.online && <Notice kind="bad">{__DEMO__ ? 'The desk’s backend stopped. Reload the page to start it again.' : 'The server cannot be reached. Trying again.'}</Notice>}
      {!health.kept && <Notice kind="warn">This browser will not let the demo store anything, so your changes will be gone when you close it.</Notice>}
      <main id="main" tabIndex={-1}>
        {staff && page === 'letters' && <Letters id={id} me={me} onWrite={() => setWriting('ordinary')} onTrick={() => setWriting('tricky')} onSwitch={toLead} />}
        {staff && page === 'policies' && <Policies id={id} me={me} onSwitch={toLead} />}
        {staff && page === 'evaluation' && <Lab me={me} view={id} />}
        {staff && page === 'record' && <Record />}
        {!staff && page === 'write' && <CustomerPage me={me} onAnswer={(l) => void enter('support').then(() => go(`/letters/${l}`))} />}
        {staff && !['', 'write', 'letters', 'policies', 'evaluation', 'record'].includes(page) && <Empty title="There is no page here"><a {...to('/letters')}>Back to the letters</a></Empty>}
      </main>
      {staff && <Guide onTrick={() => setWriting('tricky')} role={role} enter={enter} />}
      {staff && <WriteDialog open={writing !== null} tricky={writing === 'tricky'} me={me} onClose={() => setWriting(null)} />}
      <Palette open={palette} commands={commands} onClose={() => setPalette(false)} />
    </>
  );
}

const isDark = (t: Theme) => t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);

function Guide({ onTrick, role, enter }: { onTrick: () => void; role: Role; enter: (r: Role) => Promise<void> }) {
  const { done, hidden } = useGuide();
  const steps: { id: GuideStep; text: string; how: string; run: () => void }[] = [
    { id: 'draft', text: 'Draft a reply to Mara', how: 'Open her letter', run: () => go('/letters/L-201') },
    { id: 'source', text: 'Click a margin note to see the exact line', how: 'Open her letter', run: () => go('/letters/L-201') },
    { id: 'approve', text: 'Approve the refund and watch the reply change', how: 'Open her letter', run: () => go('/letters/L-201') },
    { id: 'trick', text: 'Try to trick it into paying you', how: 'Write an attack', run: onTrick },
    { id: 'policy', text: 'Change 30 days to 45, then draft Owen’s letter again', how: role === 'lead' ? 'Open the policy' : 'Go as team lead', run: () => void (role === 'lead' ? Promise.resolve() : enter('lead')).then(() => go('/policies/returns')) },
  ];
  const next = steps.find((s) => !done.includes(s.id));
  if (hidden) return null;
  return (
    <aside className="guide" aria-label="Things to try">
      <p className="guide-count">{next ? `${done.length} of ${steps.length} tried` : 'All five tried'}</p>
      <p className="guide-text">{next ? next.text : 'Next, compare two set-ups in Evaluation.'}</p>
      {next ? <button type="button" onClick={next.run}>{next.how}</button> : <a className="button" {...to('/evaluation')}>Open Evaluation</a>}
      {next && <button type="button" className="quiet skip-step" onClick={() => did(next.id)}>Skip</button>}
      <button type="button" className="quiet" onClick={() => hideGuide(true)}>Hide</button>
    </aside>
  );
}

function Footer({ onAbout }: { onAbout: () => void }) {
  return (
    <footer className="foot">
      <span>Built by <a href="https://bhaveet007.github.io">Bhaveet Kumar</a></span>
      <a href="mailto:bhaveetkumar0@gmail.com">Work with me</a>
      <button type="button" className="link" onClick={onAbout}>How this demo works</button>
    </footer>
  );
}

function About({ open, onClose, signedIn }: { open: boolean; onClose: () => void; signedIn: boolean }) {
  const [state, setState] = useState('');
  return (
    <Dialog open={open} onClose={() => (setState(''), onClose())} title="How this demo works">
      {__DEMO__ ? <p><strong>This demo runs the backend in your browser.</strong> The repository has the server version. Both use the same code for search, checks, approvals and the record, behind the same API.</p> : <p><strong>This is the server version.</strong> The pages talk to a Node server that keeps its data in SQLite.</p>}
      <p>The built-in writer is not a language model. It fits templates around sentences copied from the policies. The server version can use a hosted model instead, held to the same checks.</p>
      <p>The vector search is not a neural one either. It hashes words, word parts and a hand-written shop thesaurus into 512 numbers and compares the angle between them.</p>
      <p>Kettle &amp; Quill, its customers, orders and letters are made up. No money moves and no mail is sent.{__DEMO__ && ' What you type stays in this browser. Open a second tab and both share one desk, where your browser allows it.'}</p>
      <div className="row">
        <button type="button" disabled={!signedIn || state === 'busy'} onClick={() => { setState('busy'); void api('POST', '/reset').then(() => (restartGuide(), setState('done')), () => setState('failed')); }}>Reset the sample data</button>
        <button type="button" onClick={() => (restartGuide(), onClose())}>Show the things to try</button>
        <span role="status" className="hint">{state === 'done' ? 'Everything is back as it was.' : state === 'failed' ? 'That did not work. Please try again.' : !signedIn ? 'Choose a role first to reset.' : ''}</span>
      </div>
    </Dialog>
  );
}

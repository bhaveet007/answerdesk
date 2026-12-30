import { useState } from 'react';
import type { DraftSentence, Role, Source } from '../../../core/types.ts';
import { localize } from '../../../core/text.ts';
import { Where } from '../ui/Where.tsx';
import { Reply } from '../ui/Reply.tsx';
import { Dialog, Notice } from '../ui/bits.tsx';

const note = (docTitle: string, line: number, quote: string): Source => ({ kind: 'policy', docId: docTitle, docTitle, docVersion: 1, line, quote });
const s = (id: string, text: string, kind: DraftSentence['kind'], sources: Source[] = []): DraftSentence => ({ id, text, kind, sources, support: sources.length ? 'supported' : 'not-needed' });

/** The welcome is itself a letter with margin notes, so the idea is clear before anyone signs in. */
const WELCOME: DraftSentence[] = [
  s('a', 'Dear visitor,', 'courtesy'),
  s('b', 'This is a support desk with an agent that drafts the replies.', 'record'),
  s('c', 'It shows its evidence.', 'policy', [note('How it works', 1, 'Every claim is tied to the exact line it came from. A sentence with no source is taken out.')]),
  s('d', 'It asks before it acts.', 'action', [note('How it works', 2, 'Refunds and changes are checked against the order and the written policy, then wait for a person.')]),
  s('e', 'And it knows when to stop.', 'policy', [note('How it works', 3, 'Injuries, legal letters and anything the policies do not cover go to a person.')]),
];

export function SignIn({ onPick, busy, problem, onAbout }: { onPick: (r: Role) => void; busy: Role | null; problem: string; onAbout: () => void }) {
  const [open, setOpen] = useState<Source | null>(null);
  const roles: [Role, string, string][] = [
    ['support', 'Support agent', localize('Answer letters. Approve refunds up to £75.')],
    ['lead', 'Team lead', 'Approve more, and change the policies.'],
    ['customer', 'Customer', 'Write to the shop and read the replies.'],
  ];
  return (
    <main className="signin">
      <div className="signin-inner">
        <p className="wordmark big">Answerdesk</p>
        <Reply sentences={WELCOME} onOpen={setOpen} fresh />
        <h1>Explore as</h1>
        {problem && <Notice kind="bad">{problem}</Notice>}
        <div className="roles">
          {roles.map(([r, name, text]) => (
            <button key={r} type="button" className="role" disabled={!!busy} onClick={() => onPick(r)}>
              <strong>{busy === r ? 'Opening the desk…' : name}</strong>
              <span>{text}</span>
            </button>
          ))}
        </div>
        <Where />
        <p className="hint">No account and no password. The shop, the people and the letters are made up. <button type="button" className="link" onClick={onAbout}>How this demo works</button></p>
      </div>
      <Dialog open={!!open} onClose={() => setOpen(null)} title="How it works">{open?.kind === 'policy' && <><p>{open.quote}</p><p>On the desk, a note like this opens the real policy at that line.</p></>}</Dialog>
    </main>
  );
}

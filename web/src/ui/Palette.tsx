import { useMemo, useState } from 'react';
import { Dialog } from './bits.tsx';

export interface Command {
  label: string;
  hint?: string;
  run: () => void;
}

export function Palette({ open, commands, onClose }: { open: boolean; commands: Command[]; onClose: () => void }) {
  return <Dialog open={open} onClose={onClose} title="Go to or do">{open && <Inner commands={commands} onClose={onClose} />}</Dialog>;
}

function Inner({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const list = useMemo(() => {
    const parts = q.toLowerCase().split(/\s+/).filter(Boolean);
    return commands.filter((c) => parts.every((p) => `${c.label} ${c.hint ?? ''}`.toLowerCase().includes(p))).slice(0, 12);
  }, [q, commands]);
  const run = (c: Command | undefined) => {
    if (!c) return;
    onClose();
    c.run();
  };
  return (
    <div className="palette">
      <input
        type="text" role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={list[at] ? `cmd-${at}` : undefined} aria-label="Search letters, policies and actions" autoFocus value={q} placeholder="A customer, a policy, an action"
        onChange={(e) => (setQ(e.target.value), setAt(0))}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') (e.preventDefault(), setAt((i) => Math.min(list.length - 1, i + 1)));
          if (e.key === 'ArrowUp') (e.preventDefault(), setAt((i) => Math.max(0, i - 1)));
          if (e.key === 'Enter') (e.preventDefault(), run(list[at]));
        }}
      />
      <ul id="palette-list" role="listbox" aria-label="Results">
        {list.map((c, i) => <li key={c.label} id={`cmd-${i}`} role="option" aria-selected={i === at} onMouseMove={() => setAt(i)} onClick={() => run(c)}><span>{c.label}</span>{c.hint && <small>{c.hint}</small>}</li>)}
      </ul>
      {!list.length && <p className="hint">Nothing matches “{q}”.</p>}
      <p className="hint keys"><kbd>J</kbd> <kbd>K</kbd> next and previous letter, <kbd>D</kbd> draft, <kbd>E</kbd> edit, <kbd>N</kbd> new letter</p>
    </div>
  );
}

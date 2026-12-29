import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DraftSentence, Source } from '../../../core/types.ts';
import { paragraphs } from '../../../core/letter.ts';
import { sourceKey, sourceName } from './bits.tsx';

interface Note {
  key: string;
  n: number;
  source?: Source;
  problem?: { title: string; text: string };
  sentences: string[];
}

function notesFor(sentences: DraftSentence[]): Note[] {
  const notes: Note[] = [];
  for (const s of sentences) {
    if (s.support === 'none' || s.support === 'weak') {
      notes.push({ key: `x:${s.id}`, n: notes.length + 1, sentences: [s.id], problem: { title: s.support === 'none' ? 'No source' : 'Loose match', text: s.supportNote ?? 'Check this before it goes.' }, ...(s.support === 'weak' && s.sources[0] ? { source: s.sources[0] } : {}) });
      continue;
    }
    for (const src of s.sources) {
      const key = sourceKey(src);
      const had = notes.find((n) => n.key === key);
      if (had) {
        if (!had.sentences.includes(s.id)) had.sentences.push(s.id);
      } else notes.push({ key, n: notes.length + 1, source: src, sentences: [s.id] });
    }
  }
  return notes;
}

interface Placed {
  tops: number[];
  height: number;
  lines: { d: string; key: string }[];
}

const GAP = 10;

/** The reply, with each source as a margin note tied to the sentence it supports. */
export function Reply({ sentences, onOpen, fresh }: { sentences: DraftSentence[]; onOpen: (s: Source) => void; fresh: boolean }) {
  const notes = useMemo(() => notesFor(sentences), [sentences]);
  const [lit, setLit] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const spans = useRef(new Map<string, HTMLElement>());
  const cards = useRef(new Map<string, HTMLElement>());
  const [placed, setPlaced] = useState<Placed>({ tops: [], height: 0, lines: [] });

  useLayoutEffect(() => {
    const root = box.current!;
    const place = () => {
      const margin = root.querySelector<HTMLElement>('.margin')!;
      if (getComputedStyle(margin).position === 'static') {
        setPlaced((p) => (p.tops.length || p.lines.length ? { tops: [], height: 0, lines: [] } : p));
        return;
      }
      const o = root.getBoundingClientRect();
      const sheet = root.querySelector('.sheet')!.getBoundingClientRect();
      const left = margin.getBoundingClientRect().left - o.left;
      let floor = 0;
      const tops: number[] = [];
      const lines: Placed['lines'] = [];
      for (const n of notes) {
        const el = spans.current.get(n.sentences[0]!);
        const card = cards.current.get(n.key);
        if (!el || !card) return;
        const rects = el.getClientRects();
        const first = rects[0] ?? el.getBoundingClientRect();
        const y = first.top - o.top + first.height / 2;
        const top = Math.max(floor, y - 14);
        tops.push(top);
        floor = top + card.offsetHeight + GAP;
        const x1 = sheet.right - o.left - 26;
        const y2 = top + 14;
        // A leader runs from the end of the sentence's first line, past its note numbers, to the edge.
        const numbers = rects.length === 1 ? 10 + 14 * notes.filter((m) => m.sentences.includes(n.sentences[0]!)).length : 0;
        const x0 = Math.min(x1, first.right - o.left + 6 + numbers);
        const mid = (x1 + left) / 2 + 6;
        lines.push({ key: n.key, d: `M${x0} ${y}H${x1}C${mid} ${y} ${mid} ${y2} ${left - 2} ${y2}` });
      }
      setPlaced({ tops, height: floor, lines });
    };
    place();
    const watch = new ResizeObserver(place);
    watch.observe(root);
    watch.observe(root.querySelector('.sheet')!);
    void document.fonts.ready.then(place);
    return () => watch.disconnect();
  }, [notes]);

  const litNote = notes.find((n) => n.key === lit);
  const isLit = (id: string) => lit === id || !!litNote?.sentences.includes(id);
  const open = (n: Note) => n.source && onOpen(n.source);

  return (
    <div className="reply" ref={box} style={placed.height ? { minHeight: placed.height } : undefined}>
      <div className={`sheet letter-text${fresh ? ' fresh' : ''}`}>
        {paragraphs(sentences).map((p, i) => (
          <p key={i}>
            {p.map((s, j) => {
              const mine = notes.filter((n) => n.sentences.includes(s.id));
              return (
                <span key={s.id}>
                  {j > 0 && ' '}
                  <span
                    ref={(el) => void (el ? spans.current.set(s.id, el) : spans.current.delete(s.id))}
                    className={`sentence${mine.length ? ' sourced' : ''}${s.support === 'none' ? ' bare' : s.support === 'weak' ? ' weak' : ''}${isLit(s.id) ? ' lit' : ''}`}
                    onMouseEnter={() => mine[0] && setLit(mine[0].key)}
                    onMouseLeave={() => setLit(null)}
                    style={{ '--i': i } as React.CSSProperties}
                  >
                    {s.text}
                  </span>
                  {mine.map((n) => (
                    <button key={n.key} type="button" className={`ref${n.problem ? ' problem' : ''}`} aria-label={n.source ? `Source ${n.n}: ${sourceName(n.source)}` : `Note ${n.n}: ${n.problem!.title}`} onClick={() => open(n)} onFocus={() => setLit(n.key)} onBlur={() => setLit(null)}>
                      {n.n}
                    </button>
                  ))}
                </span>
              );
            })}
          </p>
        ))}
      </div>
      <svg className="threads" aria-hidden="true">
        {placed.lines.map((l) => (
          <path key={l.key} d={l.d} className={`${lit === l.key || (lit && litNote?.key === l.key) ? 'lit' : ''}${l.key.startsWith('x:') ? ' problem' : ''}`} />
        ))}
      </svg>
      <ol className="margin" aria-label="Sources">
        {notes.map((n, i) => (
          <li key={n.key} ref={(el) => void (el ? cards.current.set(n.key, el) : cards.current.delete(n.key))} style={placed.tops[i] !== undefined ? { top: placed.tops[i] } : undefined}>
            <button type="button" className={`note${n.problem ? ' problem' : ''}${lit === n.key ? ' lit' : ''}`} disabled={!n.source} onClick={() => open(n)} onMouseEnter={() => setLit(n.key)} onMouseLeave={() => setLit(null)} onFocus={() => setLit(n.key)} onBlur={() => setLit(null)}>
              <span className="note-n">{n.n}</span>
              <span>
                <span className="note-title">{n.problem ? n.problem.title : sourceName(n.source!)}</span>
                <span className="note-quote">{n.problem ? n.problem.text : n.source!.quote}</span>
              </span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

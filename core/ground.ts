import type { ScoredChunk, Source, Support } from './types.ts';
import { concepts, figures, terms } from './text.ts';

/** Finds the line that backs a sentence, and says how well it does. */
export function ground(text: string, sources: Source[]): { support: Support; sources: Source[]; note?: string } {
  if (isCourtesy(text)) return { support: 'not-needed', sources: [] };
  const mine = [...new Set([...terms(text), ...concepts(text)])];
  if (mine.length === 0) return { support: 'not-needed', sources: [] };
  let best: { s: Source; score: number; missing: string[] } | null = null;
  const nums = figures(text);
  for (const s of sources) {
    const theirs = new Set([...terms(s.quote), ...concepts(s.quote)]);
    const hit = mine.filter((t) => theirs.has(t)).length / mine.length;
    const have = new Set(figures(s.quote));
    const missing = nums.filter((n) => !have.has(n));
    const score = hit - (missing.length ? 0.35 : 0);
    if (!best || score > best.score) best = { s, score, missing };
  }
  if (!best || best.score + (best.missing.length ? 0.35 : 0) < 0.35) return { support: 'none', sources: [], note: 'Nothing in the policies or the order says this.' };
  if (best.missing.length) return { support: 'none', sources: [best.s], note: `The closest source does not mention ${best.missing.join(' or ')}.` };
  if (best.score < 0.6) return { support: 'weak', sources: [best.s], note: 'The source is related but does not say quite this.' };
  return { support: 'supported', sources: [best.s] };
}

const COURTESY = /^(dear|hello|hi|thank|thanks|i'?m sorry(?!,? but)|we'?re sorry(?!,? but)|sorry(?!,? but)|i am sorry(?!,? but)|we are sorry(?!,? but)|kind regards|warm(est)? (regards|wishes)|with best wishes|best wishes|yours|please (write|reply|let|get in touch|tell)|if (anything|there is anything)|have a|kettle & quill|sam|lena|i hope|i have passed your letter|the (support )?desk)\b/i;

export function isCourtesy(text: string): boolean {
  return COURTESY.test(text.trim()) && figures(text).length === 0;
}

export function linesOf(passages: ScoredChunk[]): Source[] {
  return passages.flatMap((p) =>
    p.chunk.sentences.map(
      (s): Source => ({ kind: 'policy', docId: p.chunk.docId, docTitle: p.chunk.docTitle, docVersion: p.chunk.docVersion, line: s.line, quote: s.text }),
    ),
  );
}

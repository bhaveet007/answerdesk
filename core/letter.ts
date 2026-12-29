import type { DraftSentence } from './types.ts';

/** Groups sentences into paragraphs the way the letter is laid out, on screen and when sent. */
export function paragraphs<T extends Pick<DraftSentence, 'text' | 'kind'>>(sentences: T[]): T[][] {
  const out: T[][] = [];
  sentences.forEach((s, i) => {
    const prev = sentences[i - 1];
    const fresh = !prev || /,$/.test(prev.text) || /^(with best wishes|kind regards|please write again|yours)/i.test(s.text) || prev.kind !== s.kind;
    if (fresh) out.push([s]);
    else out[out.length - 1]!.push(s);
  });
  return out;
}

export function layout(sentences: Pick<DraftSentence, 'text' | 'kind'>[]): string {
  return paragraphs(sentences).map((p) => p.map((s) => s.text).join(' ')).join('\n\n').replace(/(With best wishes,)\n\n/gi, '$1\n');
}

import type { Chunk, Doc, Sentence } from './types.ts';
import { words } from './text.ts';

/**
 * Splits a document into passages. A passage never crosses a heading, and every
 * sentence keeps its 1-based line number in the original document.
 */
export function chunkDoc(doc: Doc, maxWords: number): Chunk[] {
  const chunks: Chunk[] = [];
  let heading = doc.title;
  let current: Sentence[] = [];
  let count = 0;

  const flush = () => {
    if (current.length === 0) return;
    const first = current[0]!;
    chunks.push({
      id: `${doc.id}@${doc.version}:${first.line}`,
      docId: doc.id,
      docTitle: doc.title,
      docVersion: doc.version,
      audience: doc.audience,
      heading,
      lineStart: first.line,
      lineEnd: current[current.length - 1]!.line,
      sentences: current,
      text: current.map((s) => s.text).join(' '),
    });
    current = [];
    count = 0;
  };

  doc.body.split('\n').forEach((raw, i) => {
    const text = raw.trim();
    if (!text) return;
    const h = /^#{1,4}\s+(.*)$/.exec(text);
    if (h) {
      flush();
      heading = h[1]!;
      return;
    }
    const n = words(text).length;
    if (count > 0 && count + n > maxWords) flush();
    current.push({ line: i + 1, text });
    count += n;
  });
  flush();
  return chunks;
}

export function lineOf(doc: Doc, line: number): string {
  return (doc.body.split('\n')[line - 1] ?? '').trim();
}

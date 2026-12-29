import type { Chunk, Doc, RetrievalConfig, ScoredChunk } from './types.ts';
import { chunkDoc } from './chunk.ts';
import { concepts, terms } from './text.ts';

/*
 * Two searches that fail differently, joined and then re-read:
 *
 *   BM25            exact words, weighted by how rare they are
 *   hashed vectors  word stems, thesaurus tags and letter fragments hashed into a
 *                   512-number vector, compared by angle. Not a neural embedding:
 *                   there is no training and no model file. It forgives typos and
 *                   word forms, and knows only the synonyms in the thesaurus.
 *   fusion          reciprocal rank fusion
 *   rerank          scores each candidate against the question sentence by sentence
 */

export const DEFAULT_CONFIG: RetrievalConfig = {
  name: 'Both searches, reranked',
  lexical: true,
  vector: true,
  thesaurus: true,
  rerank: true,
  chunkWords: 60,
  topK: 5,
  handoverBelow: 0.4,
};

export const PRESETS: RetrievalConfig[] = [
  DEFAULT_CONFIG,
  { ...DEFAULT_CONFIG, name: 'Word search only', vector: false, thesaurus: false, rerank: false },
  { ...DEFAULT_CONFIG, name: 'Vector search only', lexical: false, rerank: false },
  { ...DEFAULT_CONFIG, name: 'Both, no reranking', rerank: false },
  { ...DEFAULT_CONFIG, name: 'Both, no thesaurus', thesaurus: false },
  { ...DEFAULT_CONFIG, name: 'Long passages', chunkWords: 200 },
];

const DIMS = 512;
const K1 = 1.3;
const B = 0.6;
const RRF_K = 20;
const CANDIDATES = 14;

function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  return (h ^ (h >>> 13)) >>> 0;
}

function add(v: Float32Array, feature: string, weight: number) {
  const h = hash(feature);
  const i = h % DIMS;
  v[i] = v[i]! + (h & 0x40000000 ? weight : -weight);
}

export interface QueryTerms {
  terms: string[];
  tags: string[];
}

export function queryTerms(text: string, thesaurus: boolean): QueryTerms {
  return { terms: [...new Set(terms(text))], tags: thesaurus ? concepts(text) : [] };
}

export class Index {
  readonly chunks: Chunk[];
  readonly chunkWords: number;
  private tf: Map<string, number>[] = [];
  private lengths: number[] = [];
  private average = 1;
  private df = new Map<string, number>();
  private vectors = new Map<boolean, Float32Array[]>();

  constructor(docs: Doc[], chunkWords: number, audience: Doc['audience'] = 'public') {
    this.chunkWords = chunkWords;
    this.chunks = docs.filter((d) => d.audience === audience).flatMap((d) => chunkDoc(d, chunkWords));
    for (const c of this.chunks) {
      const tf = new Map<string, number>();
      const body = [...terms(c.text), ...terms(c.heading), ...terms(c.docTitle)];
      for (const t of body) tf.set(t, (tf.get(t) ?? 0) + 1);
      this.tf.push(tf);
      this.lengths.push(body.length);
      for (const t of new Set([...tf.keys(), ...concepts(`${c.heading}. ${c.text}`)])) this.df.set(t, (this.df.get(t) ?? 0) + 1);
    }
    this.average = this.lengths.reduce((a, b) => a + b, 0) / Math.max(1, this.lengths.length);
  }

  idf(term: string): number {
    const n = this.chunks.length;
    const df = this.df.get(term) ?? 0;
    return Math.log(1 + (n - df + 0.5) / (df + 0.5));
  }

  bm25(query: string[], i: number): number {
    const tf = this.tf[i]!;
    const norm = K1 * (1 - B + (B * this.lengths[i]!) / this.average);
    let s = 0;
    for (const t of query) {
      const f = tf.get(t);
      if (f) s += (this.idf(t) * f * (K1 + 1)) / (f + norm);
    }
    return s;
  }

  embed(text: string, thesaurus: boolean): Float32Array {
    const v = new Float32Array(DIMS);
    for (const t of terms(text)) {
      const w = this.idf(t);
      add(v, `w:${t}`, w);
      const padded = `<${t}>`;
      for (let i = 0; i + 3 <= padded.length; i++) add(v, `g:${padded.slice(i, i + 3)}`, w * 0.22);
    }
    if (thesaurus) for (const tag of concepts(text)) add(v, tag, this.idf(tag) * 1.4);
    let norm = 0;
    for (const x of v) norm += x * x;
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < DIMS; i++) v[i] = v[i]! / norm;
    return v;
  }

  private chunkVectors(thesaurus: boolean): Float32Array[] {
    let vs = this.vectors.get(thesaurus);
    if (!vs) {
      vs = this.chunks.map((c) => this.embed(`${c.docTitle}. ${c.heading}. ${c.text}`, thesaurus));
      this.vectors.set(thesaurus, vs);
    }
    return vs;
  }

  /** How well one sentence answers the question, from 0 to 1. */
  sentenceScore(q: QueryTerms, sentence: string, context: string): number {
    const own = new Set([...terms(sentence), ...concepts(sentence)]);
    const around = new Set([...terms(context), ...concepts(context)]);
    let got = 0;
    let total = 0;
    const consider = (t: string, scale: number) => {
      // A word no policy uses still counts against the match, but cannot sink it alone.
      const w = Math.min(this.idf(t), this.df.has(t) ? 4 : 2.6) * scale;
      total += w;
      if (own.has(t)) got += w;
      else if (around.has(t)) got += w * 0.45;
    };
    for (const t of q.terms) consider(t, 1);
    for (const t of q.tags) consider(t, 1.2);
    return total === 0 ? 0 : got / total;
  }

  search(text: string, config: RetrievalConfig): ScoredChunk[] {
    const q = queryTerms(text, config.thesaurus);
    if (q.terms.length === 0 && q.tags.length === 0) return [];
    const lexical = this.chunks.map((_, i) => (config.lexical ? this.bm25(q.terms, i) : 0));
    const qv = config.vector ? this.embed(text, config.thesaurus) : null;
    const vecs = qv ? this.chunkVectors(config.thesaurus) : [];
    const vector = this.chunks.map((_, i) => {
      if (!qv) return 0;
      const cv = vecs[i]!;
      let s = 0;
      for (let j = 0; j < DIMS; j++) s += qv[j]! * cv[j]!;
      return s;
    });
    const ranks = (scores: number[], floor: number) => {
      const order = scores
        .map((s, i) => [s, i] as const)
        .filter(([s]) => s > floor)
        .sort((a, b) => b[0] - a[0] || a[1] - b[1]);
      return new Map(order.map(([, i], r) => [i, r + 1]));
    };
    const lr = ranks(lexical, 0);
    const vr = ranks(vector, 0.02);
    const scored: ScoredChunk[] = this.chunks.map((chunk, i) => {
      const a = lr.get(i) ?? null;
      const b = vr.get(i) ?? null;
      const fused = (a ? 1 / (RRF_K + a) : 0) + (b ? 1 / (RRF_K + b) : 0);
      return { chunk, score: fused, fused, lexicalRank: a, vectorRank: b, lexicalScore: lexical[i]!, vectorScore: vector[i]!, rerank: null };
    });
    let top = scored
      .filter((s) => s.fused > 0)
      .sort((a, b) => b.fused - a.fused || (a.chunk.id < b.chunk.id ? -1 : 1))
      .slice(0, CANDIDATES);
    if (config.rerank) {
      const best = top[0]?.fused ?? 1;
      top = top
        .map((s) => {
          const r = this.rerank(q, s) + 0.25 * (s.fused / best);
          return { ...s, rerank: r, score: r };
        })
        .sort((a, b) => b.score - a.score || (a.chunk.id < b.chunk.id ? -1 : 1));
    }
    return top.slice(0, config.topK);
  }

  private rerank(q: QueryTerms, s: ScoredChunk): number {
    const c = s.chunk;
    const context = `${c.docTitle}. ${c.heading}. ${c.text}`;
    let best = 0;
    for (const line of c.sentences) best = Math.max(best, this.sentenceScore(q, line.text, context));
    const head = new Set([...terms(`${c.heading} ${c.docTitle}`), ...concepts(`${c.heading}. ${c.docTitle}`)]);
    const all = [...q.terms, ...q.tags];
    const inHead = all.filter((t) => head.has(t)).length / Math.max(1, all.length);
    return best + 0.35 * inHead + 0.2 * Math.max(0, s.vectorScore);
  }
}

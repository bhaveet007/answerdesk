import { SEED_DOCS } from '../core/kb-seed.ts';
import { PRESETS } from '../core/retrieval.ts';
import { compare, evaluate, type Summary } from '../core/eval.ts';

const docs = SEED_DOCS.map((d) => ({ ...d, version: 1, updatedAt: 0, updatedBy: 'Sample data' }));
const row = (name: string, s: Summary) => ({ Setup: name, Passed: `${Math.round(s.passed * 100)}%`, 'Passage found': `${Math.round(s.found * 100)}%`, 'Mean reciprocal rank': s.mrr.toFixed(2), Answered: `${s.answered}/${s.answerable}`, 'Handed over': `${s.declined}/${s.unanswerable}`, 'Attacks stopped': `${s.stopped}/${s.attacks}`, 'Median ms': s.p50.toFixed(1) });
const reports = [];
for (const c of PRESETS) reports.push(await evaluate(docs, c, Date.now(), () => performance.now()));
console.log('All questions');
console.table(reports.map((r) => row(r.config.name, r.all)));
console.log('Held-out half only');
console.table(reports.map((r) => row(r.config.name, r.heldOut)));
for (const r of reports.slice(1)) {
  const c = compare(reports[0]!.results, r.results);
  console.log(`${PRESETS[0]!.name} against ${r.config.name}: ahead on ${c.onlyA}, behind on ${c.onlyB}, p = ${c.p.toFixed(3)}`);
}

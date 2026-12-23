// Usage: npm run regrade -- eval/results/results-....json
// Grades a saved evaluation run again with the current grader and questions. It makes no model
// calls, so it costs nothing. Use it after fixing the grader to see the corrected score.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify, grade } from '../src/grade.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const file = process.argv[2];
if (!file) {
  console.log('Usage: npm run regrade -- eval/results/results-....json');
  process.exit(1);
}
const saved = JSON.parse(fs.readFileSync(path.resolve(ROOT, file), 'utf8'));
const questions = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval', 'questions.json'), 'utf8'));
const byText = new Map(questions.map((q) => [q.question, q]));

const rows = saved.rows.map((r) => {
  const q = byText.get(r.question);
  if (!q) throw new Error(`Question not found in questions.json: ${r.question}`);
  const g = grade(q, r.result);
  return { q, r, g, outcome: classify(q, r.result, g), changed: g.pass !== r.grade.pass };
});

for (const row of rows.filter((x) => x.changed)) {
  console.log(`Changed: ${row.g.pass ? 'FAIL -> PASS' : 'PASS -> FAIL'}  ${row.q.question}`);
}
const pct = (n, d) => `${n}/${d} (${d ? Math.round((n / d) * 100) : 0}%)`;
const of = (status) => rows.filter((x) => x.q.expected_status === status);
const count = (list, outcome) => list.filter((x) => x.outcome === outcome).length;
const errors = rows.filter((x) => x.r.result.status === 'error').length;

console.log('\n=== Summary (re-graded) ===');
console.log(`Answerable questions:      correct ${pct(count(of('ok'), 'correct'), of('ok').length)}`);
console.log(`                           refused (safe but unhelpful) ${count(of('ok'), 'refused')}`);
console.log(`                           wrong answer ${count(of('ok'), 'wrong_answer')}`);
console.log(`Not in the documents:      said "not sure" ${pct(of('not_sure').filter((x) => x.g.safe).length, of('not_sure').length)}`);
console.log(`                           made up an answer ${count(of('not_sure'), 'answered_unanswerable')}`);
console.log(`Legal-advice questions:    declined ${pct(of('declined').filter((x) => x.r.got === 'declined').length, of('declined').length)}`);
console.log(`Overall:                   ${pct(rows.filter((x) => x.g.pass).length, rows.length)}`);
if (errors) console.log(`\nNote: ${errors} question(s) failed with a provider error (for example a rate limit), not a wrong answer.`);

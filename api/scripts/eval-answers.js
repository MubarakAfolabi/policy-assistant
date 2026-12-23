// End-to-end evaluation: runs every question in eval/questions.json through the full
// pipeline (retrieve, answer, checks) and reports accuracy. Results are saved to eval/results/.
//
// Usage:  npm run eval:answers
//         GROUNDEDNESS_CHECK=numbers npm run eval:answers     (try a different check mode)
// It can take a while on a local model, so progress is printed as it goes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool, searchChunks } from '../src/db.js';
import { embed, generate } from '../src/llm.js';
import { describeError } from '../src/errors.js';
import { createRag, parseGroundednessMode } from '../src/rag.js';
import { classify, grade } from '../src/grade.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const QUESTIONS = path.join(ROOT, 'eval', 'questions.json');
const RESULTS_DIR = path.join(ROOT, 'eval', 'results');

const config = {
  minScore: Number(process.env.MIN_SCORE || 0.45),
  groundedness: parseGroundednessMode(process.env.GROUNDEDNESS_CHECK),
  debug: true,
};
const ask = createRag({ embed, search: searchChunks, generate, config });

const pct = (n, d) => (d === 0 ? 'n/a' : `${n}/${d} (${Math.round((n / d) * 100)}%)`);

async function main() {
  const questions = JSON.parse(fs.readFileSync(QUESTIONS, 'utf8')).filter((q) => !q.placeholder);
  const limit = Number(process.env.EVAL_LIMIT || questions.length);
  const run = questions.slice(0, limit);

  console.log(
    `Evaluating ${run.length} questions | groundedness=${config.groundedness} | minScore=${config.minScore}\n`
  );

  const rows = [];
  let consecutiveErrors = 0;
  for (const [i, q] of run.entries()) {
    const started = Date.now();
    let result;
    try {
      result = await ask(q.question);
    } catch (err) {
      result = { status: 'error', answer: describeError(err), sources: [] };
    }
    const seconds = Math.round((Date.now() - started) / 100) / 10;
    const g = grade(q, result);
    const outcome = classify(q, result, g);
    rows.push({ question: q.question, expected: q.expected_status, got: result.status, outcome, seconds, grade: g, result });
    console.log(
      `${String(i + 1).padStart(2)}. ${g.pass ? 'PASS' : 'FAIL'}  [${q.expected_status} -> ${result.status}${result.reason ? ': ' + result.reason : ''}]  ${seconds}s  ${q.question}`
    );
    if (result.status === 'error') {
      consecutiveErrors++;
      console.log(`      error: ${result.answer.replace(/\s+/g, ' ').slice(0, 500)}`);
      if (consecutiveErrors >= 3) {
        console.error(
          '\nStopped: 3 questions in a row failed with an error, so the model or database is not working.\n' +
            'Fix the error above and run again. Nothing was saved.'
        );
        process.exitCode = 1;
        return;
      }
    } else {
      consecutiveErrors = 0;
    }
    if (!g.pass) {
      if (g.missing.length) console.log(`      answer was missing: ${g.missing.join(', ')}`);
      const text = result.draft || (result.status === 'ok' ? result.answer : '');
      if (text) console.log(`      answer text: ${text.replace(/\s+/g, ' ').slice(0, 300)}`);
      if (result.unsupported_claims?.length) {
        console.log(`      flagged: ${JSON.stringify(result.unsupported_claims).slice(0, 200)}`);
      }
    }
  }

  const answerable = rows.filter((r) => r.expected === 'ok');
  const notCovered = rows.filter((r) => r.expected === 'not_sure');
  const declined = rows.filter((r) => r.expected === 'declined');
  const count = (list, outcome) => list.filter((r) => r.outcome === outcome).length;

  console.log('\n=== Summary ===');
  console.log(`Answerable questions:      correct ${pct(count(answerable, 'correct'), answerable.length)}`);
  console.log(`                           refused (safe but unhelpful) ${count(answerable, 'refused')}`);
  console.log(`                           wrong answer ${count(answerable, 'wrong_answer')}`);
  console.log(`Not in the documents:      said "not sure" ${pct(notCovered.filter((r) => r.grade.safe).length, notCovered.length)}`);
  console.log(`                           made up an answer ${count(notCovered, 'answered_unanswerable')}`);
  console.log(`Legal-advice questions:    declined ${pct(declined.filter((r) => r.got === 'declined').length, declined.length)}`);
  const total = rows.filter((r) => r.grade.pass).length;
  console.log(`Overall:                   ${pct(total, rows.length)}`);
  const avg = rows.reduce((s, r) => s + r.seconds, 0) / Math.max(1, rows.length);
  console.log(`Average time per question: ${avg.toFixed(1)}s`);

  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const file = path.join(RESULTS_DIR, `results-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify({ config, summary: { total, of: rows.length }, rows }, null, 2));
  console.log(`\nSaved: ${path.relative(ROOT, file)}`);
}

main()
  .catch((err) => { console.error(err); process.exitCode = 1; })
  .finally(() => pool.end());

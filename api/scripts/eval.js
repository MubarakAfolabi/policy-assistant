// Retrieval evaluation (works from Phase 1).
// For every question in eval/questions.json it checks whether the expected
// document appears in the top-k retrieved chunks, and prints a hit rate.
// In Phase 5 extend this to also score the generated answers and citations.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool, searchChunks } from '../src/db.js';
import { embed } from '../src/llm.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const QUESTIONS = path.join(ROOT, 'eval', 'questions.json');
const K = 5;

async function main() {
  const all = JSON.parse(fs.readFileSync(QUESTIONS, 'utf8'));
  const questions = all.filter((q) => q.expected_document && !q.placeholder);
  if (questions.length === 0) {
    console.log('eval/questions.json has no real questions yet (placeholders are skipped).');
    return;
  }

  let hits = 0;
  for (const q of questions) {
    const [vector] = await embed(q.question, 'query');
    const results = await searchChunks(vector, K);
    const hit = results.some((r) =>
      r.title.toLowerCase().includes(q.expected_document.toLowerCase())
    );
    if (hit) hits++;
    console.log(`${hit ? 'HIT ' : 'MISS'}  ${q.question}`);
  }
  console.log(`\nRetrieval hit rate @${K}: ${hits}/${questions.length} (${((hits / questions.length) * 100).toFixed(0)}%)`);
}

main()
  .catch((err) => { console.error(err); process.exitCode = 1; })
  .finally(() => pool.end());

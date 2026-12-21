// Usage: npm run ask -- "How many days of annual leave do staff get?"
// Runs the full pipeline (retrieve, answer, groundedness check) from the terminal.
import { pool, searchChunks } from '../src/db.js';
import { embed, generate } from '../src/llm.js';
import { createRag, parseGroundednessMode } from '../src/rag.js';

const ask = createRag({
  embed,
  search: searchChunks,
  generate,
  config: {
    minScore: Number(process.env.MIN_SCORE || 0.45),
    groundedness: parseGroundednessMode(process.env.GROUNDEDNESS_CHECK),
    debug: process.env.DEBUG_RAG === 'true',
  },
});

async function main() {
  const question = process.argv.slice(2).join(' ').trim();
  if (!question) {
    console.log('Usage: npm run ask -- "your question"');
    return;
  }
  const result = await ask(question);
  console.log(`\n[${result.status}${result.reason ? ': ' + result.reason : ''}]\n`);
  console.log(result.answer);
  if (result.draft) {
    console.log('\n--- DEBUG: answer that was withheld ---\n' + result.draft);
    console.log('\n--- DEBUG: fact-checker said ---\n' + result.verdict_raw);
  }
  for (const s of result.sources) {
    console.log(`\n  [${s.n}] ${s.title}${s.page ? ', p.' + s.page : ''}  (score ${s.score})`);
  }
  console.log(`\n${result.disclaimer}\n`);
}

main()
  .catch((err) => { console.error(err); process.exitCode = 1; })
  .finally(() => pool.end());

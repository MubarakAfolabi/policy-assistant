// Usage: npm run query -- "your question"
// Prints the top matching passages so you can check retrieval quality
// before adding generation.
import { pool, searchChunks } from '../src/db.js';
import { embed } from '../src/llm.js';

async function main() {
  const question = process.argv.slice(2).join(' ').trim();
  if (!question) {
    console.log('Usage: npm run query -- "your question"');
    return;
  }

  const [vector] = await embed(question, 'query');
  const results = await searchChunks(vector, 5);

  if (results.length === 0) {
    console.log('No chunks found. Did you run `npm run ingest`?');
    return;
  }

  console.log(`\nQuestion: ${question}\n`);
  results.forEach((r, i) => {
    const where = r.page ? `${r.title}, p.${r.page}` : r.title;
    console.log(`#${i + 1}  score ${r.score.toFixed(3)}  ${where}`);
    console.log(`    ${r.content.slice(0, 900).replace(/\s+/g, ' ')}...\n`);
  });
}

main()
  .catch((err) => { console.error(err); process.exitCode = 1; })
  .finally(() => pool.end());

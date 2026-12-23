// Usage: npm run check:embed
// Makes one real embedding call with your current settings, so you can test a key and the
// provider before creating tables or ingesting anything.
import { embed } from '../src/llm.js';

const provider = process.env.EMBED_PROVIDER || 'ollama';
const model = process.env.EMBED_MODEL || 'nomic-embed-text';
console.log(`Provider: ${provider}  Model: ${model}`);
try {
  const [doc] = await embed('Full-time staff receive 20 working days of annual leave.', 'document');
  const [query] = await embed('How many days of annual leave do I get?', 'query');
  const [other] = await embed('The office car park closes at 6pm.', 'document');
  const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
  const len = (a) => Math.sqrt(dot(a, a));
  const cos = (a, b) => dot(a, b) / (len(a) * len(b));
  console.log(`Vector size: ${doc.length}`);
  console.log(`Similarity, question vs the leave sentence: ${cos(query, doc).toFixed(3)}`);
  console.log(`Similarity, question vs an unrelated sentence: ${cos(query, other).toFixed(3)}`);
  console.log(cos(query, doc) > cos(query, other) ? 'OK: related text scores higher.' : 'WARNING: related text did not score higher.');
} catch (err) {
  console.error('Failed:', err.message);
  process.exitCode = 1;
}

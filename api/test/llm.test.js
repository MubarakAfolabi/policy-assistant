import test from 'node:test';
import assert from 'node:assert/strict';

process.env.EMBED_MODEL = 'nomic-embed-text';
delete process.env.EMBED_PREFIX;
const { embed } = await import('../src/llm.js');

test('nomic embeddings use document and query prefixes', async () => {
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    seen.push(JSON.parse(opts.body));
    return { ok: true, json: async () => ({ embeddings: [[0.1]] }) };
  };
  try {
    await embed('hello');
    await embed(['a', 'b'], 'document');
    await embed('what is the leave policy?', 'query');
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(seen[0].input, ['search_document: hello']);
  assert.deepEqual(seen[1].input, ['search_document: a', 'search_document: b']);
  assert.deepEqual(seen[2].input, ['search_query: what is the leave policy?']);
  assert.equal(seen[0].model, 'nomic-embed-text');
});

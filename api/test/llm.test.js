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

// ---- hosted (openai-compatible) embeddings ----
import { embedPrefixes, parseEmbeddings } from '../src/llm.js';

test('embedPrefixes per model, and off switch', () => {
  assert.deepEqual(embedPrefixes('nomic-embed-text'), { doc: 'search_document: ', query: 'search_query: ' });
  assert.deepEqual(embedPrefixes('jina-embeddings-v5-text-small'), { doc: 'Document: ', query: 'Query: ' });
  assert.deepEqual(embedPrefixes('some-other-model'), { doc: '', query: '' });
  assert.deepEqual(embedPrefixes('nomic-embed-text', 'off'), { doc: '', query: '' });
});

test('parseEmbeddings keeps input order and rejects bad shapes', () => {
  assert.deepEqual(parseEmbeddings({ data: [{ index: 1, embedding: [2] }, { index: 0, embedding: [1] }] }), [[1], [2]]);
  assert.deepEqual(parseEmbeddings({ data: [{ embedding: [1] }, { embedding: [2] }] }), [[1], [2]]);
  assert.throws(() => parseEmbeddings({ error: 'x' }), /Unexpected response/);
  assert.throws(() => parseEmbeddings({ data: [] }), /Unexpected response/);
});

function withEnv(vars, fn) {
  const saved = {};
  for (const k of Object.keys(vars)) { saved[k] = process.env[k]; process.env[k] = vars[k]; }
  const realFetch = globalThis.fetch;
  return fn().finally(() => {
    globalThis.fetch = realFetch;
    for (const k of Object.keys(vars)) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
  });
}
const hosted = {
  EMBED_PROVIDER: 'openai-compatible', EMBED_BASE_URL: 'https://api.example.com/v1/', EMBED_API_KEY: 'sk-test',
  EMBED_MODEL: 'jina-embeddings-v5-text-small', EMBED_PREFIX: 'auto',
};

test('hosted embeddings: request shape, prefix and key header', () =>
  withEnv({ ...hosted, EMBED_DIM: '2' }, async () => {
    let seen;
    globalThis.fetch = async (url, opts) => {
      seen = { url, headers: opts.headers, body: JSON.parse(opts.body) };
      return { ok: true, json: async () => ({ data: [{ index: 0, embedding: [0.1, 0.2] }] }) };
    };
    const out = await embed('How much leave?', 'query');
    assert.deepEqual(out, [[0.1, 0.2]]);
    assert.equal(seen.url, 'https://api.example.com/v1/embeddings');
    assert.equal(seen.headers.Authorization, 'Bearer sk-test');
    assert.deepEqual(seen.body, { model: 'jina-embeddings-v5-text-small', input: ['Query: How much leave?'] });
  }));

test('hosted embeddings: wrong vector size gives a clear error', () =>
  withEnv({ ...hosted, EMBED_DIM: '768' }, async () => {
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: [{ embedding: [0.1, 0.2] }] }) });
    await assert.rejects(embed('x'), /EMBED_DIM is 768/);
  }));

test('hosted embeddings: a 429 is retried, then succeeds; other errors are not retried', () =>
  withEnv(hosted, async () => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      if (calls === 1) return { ok: false, status: 429, headers: { get: () => '0' }, text: async () => 'slow down' };
      return { ok: true, json: async () => ({ data: [{ embedding: [1] }] }) };
    };
    assert.deepEqual(await embed('x'), [[1]]);
    assert.equal(calls, 2);
    calls = 0;
    globalThis.fetch = async () => { calls++; return { ok: false, status: 401, text: async () => 'bad key' }; };
    await assert.rejects(embed('x'), /401 bad key/);
    assert.equal(calls, 1);
  }));

test('hosted embeddings: missing base URL and unknown provider are clear errors', async () => {
  await withEnv({ ...hosted, EMBED_BASE_URL: '' }, () => assert.rejects(embed('x'), /EMBED_BASE_URL is required/));
  await withEnv({ EMBED_PROVIDER: 'nope' }, () => assert.rejects(embed('x'), /Unknown EMBED_PROVIDER/));
});

// ---- Gemini embeddings ----
import { buildGeminiRequests, normalise, parseGeminiEmbeddings } from '../src/llm.js';

test('gemini request shapes (current and legacy) and task types', () => {
  const [r] = buildGeminiRequests('gemini-embedding-001', ['hi'], 'query', 768);
  assert.deepEqual(r, { model: 'models/gemini-embedding-001', content: { parts: [{ text: 'hi' }] },
    embedContentConfig: { taskType: 'RETRIEVAL_QUERY', outputDimensionality: 768 } });
  const [l] = buildGeminiRequests('models/gemini-embedding-001', ['hi'], 'document', 768, { legacy: true });
  assert.deepEqual(l, { model: 'models/gemini-embedding-001', content: { parts: [{ text: 'hi' }] },
    taskType: 'RETRIEVAL_DOCUMENT', outputDimensionality: 768 });
});

test('normalise gives unit length and leaves a zero vector alone', () => {
  const v = normalise([3, 4]);
  assert.ok(Math.abs(Math.hypot(...v) - 1) < 1e-12);
  assert.deepEqual(normalise([0, 0]), [0, 0]);
});

test('parseGeminiEmbeddings checks count and shape; 3072 is not re-normalised', () => {
  const ok = { embeddings: [{ values: [3, 4] }, { values: [0, 2] }] };
  const out = parseGeminiEmbeddings(ok, 2, 768);
  assert.ok(Math.abs(Math.hypot(...out[0]) - 1) < 1e-12);
  assert.deepEqual(parseGeminiEmbeddings(ok, 2, 3072)[0], [3, 4]);
  assert.throws(() => parseGeminiEmbeddings(ok, 3, 768), /Unexpected response/);
  assert.throws(() => parseGeminiEmbeddings({}, 1, 768), /Unexpected response/);
});

const gemini = { EMBED_PROVIDER: 'gemini', EMBED_API_KEY: 'g-key', EMBED_MODEL: 'gemini-embedding-001', EMBED_DIM: '2', EMBED_BASE_URL: '', EMBED_PREFIX: 'auto' };

test('gemini embed: URL, key header (not in URL), task type, normalised result', () =>
  withEnv(gemini, async () => {
    let seen;
    globalThis.fetch = async (url, opts) => {
      seen = { url, headers: opts.headers, body: JSON.parse(opts.body) };
      return { ok: true, json: async () => ({ embeddings: [{ values: [3, 4] }] }) };
    };
    const out = await embed('How much leave?', 'query');
    assert.equal(seen.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents');
    assert.ok(!seen.url.includes('g-key'));
    assert.equal(seen.headers['x-goog-api-key'], 'g-key');
    assert.equal(seen.body.requests[0].taskType, 'RETRIEVAL_QUERY');
    assert.equal(seen.body.requests[0].outputDimensionality, 2);
    assert.equal(seen.body.requests[0].content.parts[0].text, 'How much leave?'); // no prefix added
    assert.ok(Math.abs(Math.hypot(...out[0]) - 1) < 1e-12);
  }));

test('gemini embed: falls back to the newer layout once if the older one is rejected', () =>
  withEnv(gemini, async () => {
    const bodies = [];
    globalThis.fetch = async (url, opts) => {
      bodies.push(JSON.parse(opts.body));
      if (bodies.length === 1) return { ok: false, status: 400, text: async () => 'Unknown name "taskType"' };
      return { ok: true, json: async () => ({ embeddings: [{ values: [1, 0] }] }) };
    };
    assert.deepEqual(await embed('x', 'document'), [[1, 0]]);
    assert.equal(bodies.length, 2);
    assert.equal(bodies[1].requests[0].embedContentConfig.taskType, 'RETRIEVAL_DOCUMENT');
  }));

test('gemini embed: other errors are not retried; missing key is a clear error', async () => {
  await withEnv(gemini, async () => {
    let calls = 0;
    globalThis.fetch = async () => { calls++; return { ok: false, status: 403, text: async () => 'API key not valid' }; };
    await assert.rejects(embed('x'), /403 API key not valid/);
    assert.equal(calls, 1);
  });
  await withEnv({ ...gemini, EMBED_API_KEY: '' }, () => assert.rejects(embed('x'), /EMBED_API_KEY is required/));
});

test('gemini embed: a vector longer than requested is shortened and normalised', () =>
  withEnv(gemini, async () => {
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ embeddings: [{ values: [3, 4, 9, 9] }] }) });
    const [v] = await embed('x');
    assert.equal(v.length, 2);
    assert.ok(Math.abs(Math.hypot(...v) - 1) < 1e-12);
    assert.ok(Math.abs(v[0] - 0.6) < 1e-12);
  }));

// ---- retry delay and pacing ----
import { retryDelayMs, createPacer } from '../src/llm.js';

test('retryDelayMs: header, Google body formats, and backoff', () => {
  assert.equal(retryDelayMs('7', '', 0), 7000);
  assert.equal(retryDelayMs('0', '', 0), 0);
  assert.ok(Math.abs(retryDelayMs(null, 'Please retry in 47.563149743s.', 0) - 48563.15) < 1);
  assert.equal(retryDelayMs(null, '{"retryDelay": "46s"}', 0), 47000);
  assert.equal(retryDelayMs(null, 'retry in 500s', 0), 65000);
  assert.equal(retryDelayMs(null, 'nothing useful', 2), 6000);
  assert.equal(retryDelayMs(null, 'Rate limit reached. Please try again in 9.405s. Need more tokens?', 0), 10405);
  assert.equal(retryDelayMs(null, 'try again in 1m5.2s', 0), 65000);
  assert.equal(retryDelayMs(null, 'try again in 250ms', 0), 1250);
});

test('pacer lets a batch through while there is room and waits when the window is full', async () => {
  let clock = 0; const waits = [];
  const acquire = createPacer({ limit: 10, windowMs: 1000, now: () => clock, wait: async (ms) => { waits.push(ms); clock += ms; } });
  await acquire(6); await acquire(4);            // fills the window exactly, no waiting
  assert.equal(waits.length, 0);
  await acquire(5);                              // must wait for the first requests to age out
  assert.ok(waits.length >= 1);
  assert.ok(clock >= 1000);
  await acquire(100);                            // bigger than the limit never hangs
});

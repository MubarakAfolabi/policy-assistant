import 'dotenv/config';

const OLLAMA_URL = process.env.OLLAMA_URL || 'http://localhost:11434';
const CHAT_MODEL = process.env.CHAT_MODEL || 'llama3.2:3b';
const PROVIDER = process.env.LLM_PROVIDER || 'ollama';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// How long to wait before retrying a 429: the Retry-After header, else "retry in 47.5s" /
// "retryDelay": "47s" in the body (Google puts it there), else a short backoff. Capped at 65 s.
// Parses "9.405s", "250ms", "1m5.2s", "2h3m" into milliseconds (null if there is none).
export function parseDuration(text) {
  let total = 0, found = false;
  for (const m of String(text).matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) {
    found = true;
    total += Number(m[1]) * { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[m[2]];
  }
  return found ? total : null;
}

export function retryDelayMs(retryAfterHeader, bodyText, attempt) {
  const header = Number(retryAfterHeader);
  if (retryAfterHeader !== null && retryAfterHeader !== undefined && retryAfterHeader !== '' && Number.isFinite(header) && header >= 0) {
    return Math.min(header, 65) * 1000;
  }
  // "Please retry in 47.5s" (Google), "Please try again in 9.405s" (Groq), "retryDelay": "46s"
  const m = /(?:retry|try again) in ([0-9hms.]+)/i.exec(bodyText || '') || /"retryDelay"\s*:\s*"([0-9hms.]+)"/i.exec(bodyText || '');
  const ms = m ? parseDuration(m[1]) : null;
  if (ms !== null) return Math.min(ms + 1000, 65_000);
  return 2000 * (attempt + 1);
}

// POSTs JSON. A 429 (rate limit) is retried, which matters on free hosted tiers.
async function postJson(url, body, headers = {}, { retries = 2 } = {}) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    if (res.ok) return res.json();
    const text = await res.text();
    if (res.status === 429 && attempt < retries) {
      await sleep(retryDelayMs(res.headers?.get?.('retry-after'), text, attempt));
      continue;
    }
    throw new Error(`${url} -> ${res.status} ${text}`);
  }
}

// Keeps requests under a per-minute limit by waiting when the window is full. Each text counts as
// one request (Gemini's free tier counts every text in a batch).
export function createPacer({ limit, windowMs = 60_000, now = () => Date.now(), wait = sleep } = {}) {
  const sent = [];
  return async function acquire(count = 1) {
    const n = Math.min(count, limit);
    for (;;) {
      const t = now();
      while (sent.length && t - sent[0] >= windowMs) sent.shift();
      if (sent.length + n <= limit) {
        for (let i = 0; i < n; i++) sent.push(t);
        return;
      }
      await wait(Math.max(50, windowMs - (t - sent[0]) + 50));
    }
  };
}
let geminiPacer;
const pacer = () => (geminiPacer ??= createPacer({ limit: Number(process.env.EMBED_MAX_PER_MINUTE) || 90 }));

// Some embedding models are trained with task prefixes and retrieve noticeably better when they
// are used. nomic-embed-text: "search_document: " / "search_query: ". Jina v5 (retrieval): "Document: " /
// "Query: ". Set EMBED_PREFIX=off to disable, or if you switch to a model that does not use them.
export function embedPrefixes(model, setting = 'auto') {
  if (String(setting).toLowerCase() === 'off') return { doc: '', query: '' };
  if (/nomic-embed/i.test(model)) return { doc: 'search_document: ', query: 'search_query: ' };
  if (/jina-embeddings-v5/i.test(model)) return { doc: 'Document: ', query: 'Query: ' };
  return { doc: '', query: '' };
}

// Reads an OpenAI-style embeddings response: { data: [{ index, embedding }] }.
export function parseEmbeddings(data) {
  const rows = data?.data;
  if (!Array.isArray(rows) || rows.length === 0 || !rows.every((r) => Array.isArray(r?.embedding))) {
    throw new Error('Unexpected response from the embeddings provider');
  }
  return [...rows].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map((r) => r.embedding);
}

// ---- Google Gemini embeddings (EMBED_PROVIDER=gemini) ----------------------------------------
// Uses Google's own batchEmbedContents format. 768 numbers per vector is a recommended size, so the
// default database schema works unchanged. Vectors that are not 3072 long must be normalised by hand.
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

export function buildGeminiRequests(model, inputs, kind, dim, { legacy = false } = {}) {
  const name = model.startsWith('models/') ? model : `models/${model}`;
  const taskType = kind === 'query' ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT';
  return inputs.map((text) => {
    const base = { model: name, content: { parts: [{ text }] } };
    // Current documented form puts the options in embedContentConfig; older code used top-level fields.
    return legacy
      ? { ...base, taskType, ...(dim && { outputDimensionality: dim }) }
      : { ...base, embedContentConfig: { taskType, ...(dim && { outputDimensionality: dim }) } };
  });
}

export function normalise(vector) {
  const norm = Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0));
  return norm === 0 ? vector : vector.map((x) => x / norm);
}

// If the API returns more numbers than asked for (it can ignore the size setting), keep the first
// `dim` and normalise. That is how Gemini's resizable ("Matryoshka") embeddings are meant to be shortened.
export function parseGeminiEmbeddings(data, expected, dim) {
  const rows = data?.embeddings;
  if (!Array.isArray(rows) || rows.length !== expected || !rows.every((r) => Array.isArray(r?.values))) {
    throw new Error('Unexpected response from the Gemini embeddings API');
  }
  return rows.map((r) => {
    const values = r.values.length > dim ? r.values.slice(0, dim) : r.values;
    return dim === 3072 ? values : normalise(values);
  });
}

async function embedGemini(input, kind, model) {
  const key = process.env.EMBED_API_KEY;
  if (!key) throw new Error('EMBED_API_KEY is required when EMBED_PROVIDER=gemini');
  const base = (process.env.EMBED_BASE_URL || GEMINI_BASE).replace(/\/$/, '');
  const name = model.replace(/^models\//, '');
  const dim = Number(process.env.EMBED_DIM) || 768;
  const url = `${base}/models/${name}:batchEmbedContents`;
  const headers = { 'x-goog-api-key': key }; // sent as a header, so it never appears in URLs or logs

  await pacer()(input.length);
  const call = (legacy) =>
    postJson(url, { requests: buildGeminiRequests(model, input, kind, dim, { legacy }) }, headers, { retries: 4 });
  let data;
  try {
    // The long-standing layout (options at the top level of each request) goes first: in testing the
    // newer embedContentConfig layout was accepted but its size setting was ignored.
    data = await call(true);
  } catch (err) {
    if (!/ 400 /.test(err.message) || !/embedContentConfig|taskType|outputDimensionality|Unknown name|Invalid JSON payload/i.test(err.message)) throw err;
    data = await call(false);
  }
  return parseGeminiEmbeddings(data, input.length, dim);
}

// EMBED_PROVIDER=ollama (default, free, local), gemini (Google), or openai-compatible (other hosted APIs).
// kind is 'document' (default, for ingestion) or 'query' (for a user's question).
// If EMBED_DIM is set, a vector of any other length is rejected with a clear message.
export async function embed(texts, kind = 'document') {
  const model = process.env.EMBED_MODEL || 'nomic-embed-text';
  const provider = process.env.EMBED_PROVIDER || 'ollama';
  const prefixes = embedPrefixes(model, process.env.EMBED_PREFIX);
  const prefix = kind === 'query' ? prefixes.query : prefixes.doc;
  const input = (Array.isArray(texts) ? texts : [texts]).map((t) => prefix + t);

  let vectors;
  if (provider === 'ollama') {
    const data = await postJson(`${OLLAMA_URL}/api/embed`, { model, input });
    vectors = data.embeddings;
  } else if (provider === 'gemini') {
    vectors = await embedGemini(input, kind, model);
  } else if (provider === 'openai-compatible') {
    const base = process.env.EMBED_BASE_URL;
    if (!base) throw new Error('EMBED_BASE_URL is required when EMBED_PROVIDER=openai-compatible');
    const data = await postJson(
      `${base.replace(/\/$/, '')}/embeddings`,
      { model, input },
      { Authorization: `Bearer ${process.env.EMBED_API_KEY || ''}` }
    );
    vectors = parseEmbeddings(data);
  } else {
    throw new Error(`Unknown EMBED_PROVIDER: ${provider}`);
  }

  const dim = Number(process.env.EMBED_DIM) || 0;
  if (dim && vectors.some((v) => v.length !== dim)) {
    throw new Error(
      `The embedding model returned ${vectors[0]?.length} numbers per vector but EMBED_DIM is ${dim}. ` +
        'Set EMBED_DIM to match, and create the database with the same size (see the README).'
    );
  }
  return vectors;
}

// messages: [{ role: 'system' | 'user' | 'assistant', content: string }]
export async function generate(messages, { temperature = 0.1 } = {}) {
  if (PROVIDER === 'ollama') {
    const data = await postJson(`${OLLAMA_URL}/api/chat`, {
      model: CHAT_MODEL,
      messages,
      stream: false,
      options: { temperature },
    });
    return data.message.content;
  }

  if (PROVIDER === 'openai-compatible') {
    const base = process.env.OPENAI_BASE_URL;
    if (!base) throw new Error('OPENAI_BASE_URL is required for openai-compatible');
    const data = await postJson(
      `${base.replace(/\/$/, '')}/chat/completions`,
      { model: CHAT_MODEL, messages, temperature },
      { Authorization: `Bearer ${process.env.OPENAI_API_KEY || ''}` },
      { retries: 4 } // free tiers limit tokens per minute, so wait and retry
    );
    return data.choices[0].message.content;
  }

  throw new Error(`Unknown LLM_PROVIDER: ${PROVIDER}`);
}

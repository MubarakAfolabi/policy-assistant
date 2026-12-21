import 'dotenv/config';

const OLLAMA_URL = process.env.OLLAMA_URL || 'http://localhost:11434';
const EMBED_MODEL = process.env.EMBED_MODEL || 'nomic-embed-text';
const CHAT_MODEL = process.env.CHAT_MODEL || 'llama3.2:3b';
const PROVIDER = process.env.LLM_PROVIDER || 'ollama';

async function postJson(url, body, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`${url} -> ${res.status} ${await res.text()}`);
  }
  return res.json();
}

// Embeddings always run locally through Ollama: free, and no rate limits during evaluation.
export async function embed(texts) {
  const input = Array.isArray(texts) ? texts : [texts];
  const data = await postJson(`${OLLAMA_URL}/api/embed`, { model: EMBED_MODEL, input });
  return data.embeddings;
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
      { Authorization: `Bearer ${process.env.OPENAI_API_KEY || ''}` }
    );
    return data.choices[0].message.content;
  }

  throw new Error(`Unknown LLM_PROVIDER: ${PROVIDER}`);
}

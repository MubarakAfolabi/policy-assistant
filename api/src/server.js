import 'dotenv/config';
import express from 'express';
import { searchChunks } from './db.js';
import { embed, generate } from './llm.js';
import { createRag, parseGroundednessMode } from './rag.js';
import { createRateLimiter } from './ratelimit.js';

const ask = createRag({
  embed,
  search: searchChunks,
  generate,
  config: {
    k: Number(process.env.TOP_K || 5),
    minScore: Number(process.env.MIN_SCORE || 0.45),
    groundedness: parseGroundednessMode(process.env.GROUNDEDNESS_CHECK),
  },
});

const app = express();
app.set('trust proxy', 1); // correct client IPs behind a hosting proxy
app.use(express.json({ limit: '10kb' }));

// Allow the Next.js app to call this API. Set ALLOWED_ORIGIN in production.
app.use((req, res, next) => {
  res.set('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN || 'http://localhost:3000');
  res.set('Access-Control-Allow-Headers', 'Content-Type');
  res.set('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

const limiter = createRateLimiter({
  limit: Number(process.env.RATE_LIMIT_PER_MIN || 20),
  windowMs: 60_000,
});
setInterval(limiter.sweep, 5 * 60_000).unref();

app.get('/health', (req, res) => res.json({ ok: true }));

app.post('/chat', limiter, async (req, res) => {
  const question = req.body?.question;
  if (typeof question !== 'string' || question.trim() === '') {
    return res.status(400).json({ error: 'Send JSON like {"question": "..."}' });
  }
  try {
    res.json(await ask(question));
  } catch (err) {
    console.error('chat error:', err.message);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

const port = Number(process.env.PORT || 4000);
app.listen(port, () => console.log(`API listening on http://localhost:${port}`));

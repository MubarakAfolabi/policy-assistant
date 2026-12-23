import 'dotenv/config';
import express from 'express';
import { searchChunks, listDocuments, countUploads, insertUpload, deleteUpload, deleteExpired } from './db.js';
import { embed, generate } from './llm.js';
import { createRag, parseGroundednessMode } from './rag.js';
import { createRateLimiter } from './ratelimit.js';
import { createUploadHandler, isValidSessionId } from './upload.js';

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
  res.set('Access-Control-Allow-Headers', 'Content-Type, X-Session-Id, X-Filename');
  res.set('Access-Control-Allow-Methods', 'POST, GET, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

const limiter = createRateLimiter({
  limit: Number(process.env.RATE_LIMIT_PER_MIN || 20),
  windowMs: 60_000,
});
setInterval(limiter.sweep, 5 * 60_000).unref();

app.get('/health', (req, res) => res.json({ ok: true }));

// A visitor's session id (see upload.js). Missing or malformed means "shared library only".
const sessionOf = (req) => {
  const id = req.get('x-session-id');
  return isValidSessionId(id) ? id : null;
};

// The documents the assistant answers from: the shared library plus this visitor's uploads.
app.get('/documents', async (req, res) => {
  try {
    res.json({ documents: await listDocuments(sessionOf(req)) });
  } catch (err) {
    console.error('documents error:', err.message);
    res.status(500).json({ error: 'Could not load the document list.' });
  }
});

const MAX_UPLOAD_MB = Number(process.env.UPLOAD_MAX_MB || 5);
const uploadLimiter = createRateLimiter({ limit: Number(process.env.UPLOAD_LIMIT_PER_MIN || 5), windowMs: 60_000 });
setInterval(uploadLimiter.sweep, 5 * 60_000).unref();

// The file is sent as the raw request body, with its name in the X-Filename header.
app.post(
  '/upload',
  uploadLimiter,
  express.raw({ type: () => true, limit: `${MAX_UPLOAD_MB}mb` }),
  createUploadHandler({
    embed,
    store: { countUploads, insertUpload },
    config: {
      maxDocs: Number(process.env.UPLOAD_MAX_DOCS || 5),
      maxChunks: Number(process.env.UPLOAD_MAX_CHUNKS || 200),
      ttlHours: Number(process.env.UPLOAD_TTL_HOURS || 24),
    },
  })
);

app.delete('/documents/:id', async (req, res) => {
  const sessionId = sessionOf(req);
  const id = Number(req.params.id);
  if (!sessionId || !Number.isInteger(id)) return res.status(400).json({ error: 'Invalid request.' });
  try {
    if (!(await deleteUpload(id, sessionId))) return res.status(404).json({ error: 'Document not found.' });
    res.status(204).end();
  } catch (err) {
    console.error('delete error:', err.message);
    res.status(500).json({ error: 'Could not delete that document.' });
  }
});

app.post('/chat', limiter, async (req, res) => {
  const question = req.body?.question;
  if (typeof question !== 'string' || question.trim() === '') {
    return res.status(400).json({ error: 'Send JSON like {"question": "..."}' });
  }
  try {
    res.json(await ask(question, { sessionId: sessionOf(req) }));
  } catch (err) {
    console.error('chat error:', err.message);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Turns body-parser failures (file too large, bad JSON) into clean JSON errors.
app.use((err, req, res, next) => {
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: `That file is too large (limit ${MAX_UPLOAD_MB} MB).` });
  }
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON.' });
  console.error('unhandled error:', err?.message);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

// Remove expired uploads now and every 10 minutes (queries already ignore them either way).
const sweepUploads = () =>
  deleteExpired().then((n) => n && console.log(`Removed ${n} expired upload(s)`)).catch((e) => console.error('sweep:', e.message));
sweepUploads();
setInterval(sweepUploads, 10 * 60_000).unref();

const port = Number(process.env.PORT || 4000);
app.listen(port, () => console.log(`API listening on http://localhost:${port}`));

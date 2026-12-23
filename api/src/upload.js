// Handles documents uploaded by a visitor. Kept free of database and web-framework imports so the
// logic can be tested on its own: the database is passed in as `store`.
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { chunkMarkdown, chunkText } from './chunk.js';

export class UploadError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const ALLOWED = new Set(['.pdf', '.txt', '.md']);

// The browser makes up a random id and sends it as X-Session-Id. It is not a login: it only keeps
// one visitor's uploads separate from another's, so it must be long and unguessable.
export const isValidSessionId = (id) => typeof id === 'string' && /^[A-Za-z0-9-]{16,64}$/.test(id);

export function cleanFilename(raw) {
  let name = String(raw ?? '');
  try { name = decodeURIComponent(name); } catch { /* keep the raw value */ }
  name = path
    .basename(name.replace(/\\/g, '/'))
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  return name.slice(-120) || 'document';
}

export const titleFromFilename = (filename) =>
  path.basename(filename, path.extname(filename)).replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) ||
  'Uploaded document';

// Returns [{ page, text }]. Checks the content, not just the file name.
export async function extractUploadPages(buffer, filename) {
  const ext = path.extname(filename).toLowerCase();
  if (!ALLOWED.has(ext)) throw new UploadError(415, 'Upload a PDF, .txt or .md file.');

  if (ext === '.pdf') {
    if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
      throw new UploadError(400, 'That file is not a valid PDF.');
    }
    const { default: pdf } = await import('pdf-parse/lib/pdf-parse.js');
    const pages = [];
    try {
      await pdf(buffer, {
        pagerender: async (pageData) => {
          const content = await pageData.getTextContent();
          const text = content.items.map((item) => item.str).join(' ');
          pages.push(text);
          return text;
        },
      });
    } catch {
      throw new UploadError(400, 'Could not read that PDF. It may be damaged or password protected.');
    }
    return pages.map((text, i) => ({ page: i + 1, text }));
  }

  if (buffer.includes(0)) throw new UploadError(400, 'That file does not look like text.');
  return [{ page: null, text: buffer.toString('utf8') }];
}

export function buildPieces(pages, { title, maxChunks, markdown }) {
  const pieces = [];
  for (const { page, text } of pages) {
    const parts = markdown ? chunkMarkdown(text, { docTitle: title }) : chunkText(text);
    for (const content of parts) pieces.push({ page, content });
  }
  if (pieces.length === 0) {
    throw new UploadError(422, 'No readable text found. Scanned PDFs (images of text) are not supported.');
  }
  if (pieces.length > maxChunks) {
    throw new UploadError(413, `That document is too long (the limit is about ${maxChunks} sections). Try a shorter one.`);
  }
  return pieces;
}

// Returns an Express-style handler for POST /upload.
// store: { countUploads(sessionId), insertUpload({...}) }
export function createUploadHandler({ embed, store, config = {} }) {
  const { maxDocs = 5, maxChunks = 200, ttlHours = 24, embedBatch = 16 } = config;

  return async function handleUpload(req, res) {
    try {
      const sessionId = req.get('x-session-id');
      if (!isValidSessionId(sessionId)) throw new UploadError(400, 'Missing or invalid session id.');

      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length === 0) throw new UploadError(400, 'No file received.');

      const filename = cleanFilename(req.get('x-filename'));
      if ((await store.countUploads(sessionId)) >= maxDocs) {
        throw new UploadError(409, `You can keep up to ${maxDocs} uploaded documents. Delete one first.`);
      }

      const pages = await extractUploadPages(body, filename);
      const title = titleFromFilename(filename);
      const pieces = buildPieces(pages, {
        title,
        maxChunks,
        markdown: path.extname(filename).toLowerCase() === '.md',
      });

      const vectors = [];
      for (let i = 0; i < pieces.length; i += embedBatch) {
        vectors.push(...(await embed(pieces.slice(i, i + embedBatch).map((p) => p.content))));
      }

      const document = await store.insertUpload({
        sessionId,
        filename: `upload:${randomUUID()}/${filename}`,
        title,
        pieces,
        vectors,
        ttlHours,
      });
      res.status(201).json({ document });
    } catch (err) {
      if (err instanceof UploadError) return res.status(err.status).json({ error: err.message });
      console.error('upload error:', err.message);
      res.status(500).json({ error: 'Could not process that file. Please try again.' });
    }
  };
}

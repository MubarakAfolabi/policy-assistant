// Reads data/sources.csv, extracts text from each file in data/raw/,
// chunks it, embeds the chunks locally, and stores everything in Postgres.
// Safe to re-run: a document is replaced if it was ingested before.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pdf from 'pdf-parse/lib/pdf-parse.js';
import { pool, toVector } from '../src/db.js';
import { chunkMarkdown, chunkText } from '../src/chunk.js';
import { embed } from '../src/llm.js';
import { describeError } from '../src/errors.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const RAW_DIR = path.join(ROOT, 'data', 'raw');
const SOURCES = path.join(ROOT, 'data', 'sources.csv');

// Minimal CSV parser that supports quoted fields.
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((c) => c.trim() !== '')) rows.push(row);

  const [header, ...body] = rows;
  return body.map((r) =>
    Object.fromEntries(header.map((h, i) => [h.trim(), (r[i] ?? '').trim()]))
  );
}

// Returns [{ page, text }]. Text files are treated as a single "page".
async function extractPages(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.pdf') {
    const pages = [];
    await pdf(fs.readFileSync(filePath), {
      pagerender: async (pageData) => {
        const content = await pageData.getTextContent();
        const text = content.items.map((item) => item.str).join(' ');
        pages.push(text);
        return text;
      },
    });
    return pages.map((text, i) => ({ page: i + 1, text }));
  }
  if (ext === '.txt' || ext === '.md') {
    return [{ page: null, text: fs.readFileSync(filePath, 'utf8') }];
  }
  throw new Error(`Unsupported file type: ${ext}`);
}

async function ingestOne(src) {
  const filePath = path.join(RAW_DIR, src.filename);
  if (!fs.existsSync(filePath)) {
    console.warn(`  skipped (file not found in data/raw): ${src.filename}`);
    return;
  }

  const pages = await extractPages(filePath);
  // Markdown files are split by section (CHUNK_MODE=words turns that off). PDFs and text
  // files are split by word count.
  const bySection =
    path.extname(src.filename).toLowerCase() === '.md' && process.env.CHUNK_MODE !== 'words';
  const pieces = [];
  for (const { page, text } of pages) {
    const parts = bySection ? chunkMarkdown(text, { docTitle: src.title }) : chunkText(text);
    for (const content of parts) pieces.push({ page, content });
  }
  if (pieces.length === 0) {
    console.warn(`  skipped (no extractable text, maybe a scanned PDF): ${src.filename}`);
    return;
  }

  // Embed in small batches so a laptop does not run out of memory.
  const vectors = [];
  const BATCH = 16;
  for (let i = 0; i < pieces.length; i += BATCH) {
    const batch = pieces.slice(i, i + BATCH).map((p) => p.content);
    vectors.push(...(await embed(batch)));
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM documents WHERE filename = $1', [src.filename]);
    const { rows } = await client.query(
      `INSERT INTO documents (filename, title, issuer, source_url, published)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [src.filename, src.title, src.issuer || null, src.url || null, src.date || null]
    );
    const docId = rows[0].id;
    for (let i = 0; i < pieces.length; i++) {
      await client.query(
        `INSERT INTO chunks (document_id, page, chunk_index, content, embedding)
         VALUES ($1, $2, $3, $4, $5::vector)`,
        [docId, pieces[i].page, i, pieces[i].content, toVector(vectors[i])]
      );
    }
    await client.query('COMMIT');
    console.log(`  ok: ${src.title} (${pieces.length} chunks)`);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function main() {
  if (!fs.existsSync(SOURCES)) throw new Error(`Missing ${SOURCES}`);
  const sources = parseCsv(fs.readFileSync(SOURCES, 'utf8')).filter((s) => s.filename);
  if (sources.length === 0) {
    console.log('data/sources.csv has no rows yet. Add your documents first.');
    return;
  }
  console.log(`Ingesting ${sources.length} document(s)...`);
  for (const src of sources) {
    try {
      await ingestOne(src);
    } catch (err) {
      console.error(`  failed: ${src.filename}: ${describeError(err)}`);
    }
  }
}

main()
  .catch((err) => { console.error(err); process.exitCode = 1; })
  .finally(() => pool.end());

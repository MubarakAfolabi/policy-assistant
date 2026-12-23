import 'dotenv/config';
import net from 'node:net';
import pg from 'pg';

// Node tries each address of a host for only 250 ms by default, which can fail on a slow connection
// to a hosted database. Allow 5 seconds.
if (typeof net.setDefaultAutoSelectFamilyAttemptTimeout === 'function') {
  net.setDefaultAutoSelectFamilyAttemptTimeout(5000);
}


export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

// pgvector accepts vectors as the text form "[0.1,0.2,...]".
export const toVector = (arr) => `[${arr.join(',')}]`;

// Visible documents: the shared library plus this session's own unexpired uploads.
const VISIBLE = `(d.owner IS NULL OR (d.owner = $OWNER AND d.expires_at > now()))`;

export async function searchChunks(embedding, k = 5, { sessionId = null } = {}) {
  const { rows } = await pool.query(
    `SELECT c.content, c.page, d.title, d.issuer, d.source_url,
            1 - (c.embedding <=> $1::vector) AS score
       FROM chunks c
       JOIN documents d ON d.id = c.document_id
      WHERE ${VISIBLE.replace('$OWNER', '$3')}
   ORDER BY c.embedding <=> $1::vector
      LIMIT $2`,
    [toVector(embedding), k, sessionId]
  );
  return rows;
}

export async function listDocuments(sessionId = null) {
  const { rows } = await pool.query(
    `SELECT d.id, d.title, d.issuer, d.source_url, d.published, d.expires_at,
            (d.owner IS NOT NULL) AS uploaded, count(c.id)::int AS chunks
       FROM documents d LEFT JOIN chunks c ON c.document_id = d.id
      WHERE ${VISIBLE.replace('$OWNER', '$1')}
   GROUP BY d.id ORDER BY (d.owner IS NOT NULL), d.title`,
    [sessionId]
  );
  // Only expose ids for the visitor's own uploads.
  return rows.map(({ id, ...doc }) => (doc.uploaded ? { id, ...doc } : doc));
}

export async function countUploads(sessionId) {
  const { rows } = await pool.query(
    'SELECT count(*)::int AS n FROM documents WHERE owner = $1 AND expires_at > now()',
    [sessionId]
  );
  return rows[0].n;
}

export async function insertUpload({ sessionId, filename, title, pieces, vectors, ttlHours }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO documents (filename, title, issuer, owner, expires_at)
       VALUES ($1, $2, 'Uploaded by you', $3, now() + make_interval(hours => $4))
       RETURNING id, title, issuer, expires_at`,
      [filename, title, sessionId, ttlHours]
    );
    const doc = rows[0];
    for (let i = 0; i < pieces.length; i++) {
      await client.query(
        `INSERT INTO chunks (document_id, page, chunk_index, content, embedding)
         VALUES ($1, $2, $3, $4, $5::vector)`,
        [doc.id, pieces[i].page, i, pieces[i].content, toVector(vectors[i])]
      );
    }
    await client.query('COMMIT');
    return { ...doc, uploaded: true, chunks: pieces.length };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Returns true if a document owned by this session was deleted.
export async function deleteUpload(id, sessionId) {
  const { rowCount } = await pool.query('DELETE FROM documents WHERE id = $1 AND owner = $2', [id, sessionId]);
  return rowCount > 0;
}

export async function deleteExpired() {
  const { rowCount } = await pool.query('DELETE FROM documents WHERE expires_at IS NOT NULL AND expires_at <= now()');
  return rowCount;
}

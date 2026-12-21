import 'dotenv/config';
import pg from 'pg';

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

// pgvector accepts vectors as the text form "[0.1,0.2,...]".
export const toVector = (arr) => `[${arr.join(',')}]`;

export async function searchChunks(embedding, k = 5) {
  const { rows } = await pool.query(
    `SELECT c.content, c.page, d.title, d.issuer, d.source_url,
            1 - (c.embedding <=> $1::vector) AS score
       FROM chunks c
       JOIN documents d ON d.id = c.document_id
   ORDER BY c.embedding <=> $1::vector
      LIMIT $2`,
    [toVector(embedding), k]
  );
  return rows;
}

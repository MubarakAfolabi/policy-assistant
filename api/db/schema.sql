CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS documents (
  id          SERIAL PRIMARY KEY,
  filename    TEXT UNIQUE NOT NULL,
  title       TEXT NOT NULL,
  issuer      TEXT,
  source_url  TEXT,
  published   TEXT,
  created_at  TIMESTAMPTZ DEFAULT now()
);

-- 768 dimensions matches nomic-embed-text. Change it if you change the embedding model.
CREATE TABLE IF NOT EXISTS chunks (
  id           SERIAL PRIMARY KEY,
  document_id  INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  page         INTEGER,
  chunk_index  INTEGER NOT NULL,
  content      TEXT NOT NULL,
  embedding    vector(768) NOT NULL
);

-- Uploaded documents are private to one browser session and expire. owner = NULL means the
-- shared library (data/raw). Safe to re-run on an existing database.
ALTER TABLE documents ADD COLUMN IF NOT EXISTS owner TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS documents_owner_idx ON documents (owner);

CREATE INDEX IF NOT EXISTS chunks_embedding_idx
  ON chunks USING hnsw (embedding vector_cosine_ops);

-- Used from Phase 3 on.
CREATE TABLE IF NOT EXISTS conversations (
  id          SERIAL PRIMARY KEY,
  created_at  TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS messages (
  id               SERIAL PRIMARY KEY,
  conversation_id  INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role             TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content          TEXT NOT NULL,
  sources          JSONB,
  created_at       TIMESTAMPTZ DEFAULT now()
);

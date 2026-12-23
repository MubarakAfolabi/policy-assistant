// Applies db/schema.sql to an existing database. Every statement is idempotent, so it is safe
// to run any time. Needed once after updating, because Docker only runs schema.sql on a fresh volume.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../src/db.js';
import { describeError } from '../src/errors.js';

const schema = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../db/schema.sql');
// A fresh database can use a different embedding size: set EMBED_DIM (for example 1024 for Jina).
// An existing database cannot change size without re-embedding everything, so use a new database.
const dim = Number(process.env.EMBED_DIM) || 768;
const sql = fs.readFileSync(schema, 'utf8').replace(/vector\(768\)/g, `vector(${dim})`);

pool
  .query(sql)
  .then(() => console.log('Database schema is up to date.'))
  .catch((err) => { console.error('Failed:', describeError(err)); process.exitCode = 1; })
  .finally(() => pool.end());

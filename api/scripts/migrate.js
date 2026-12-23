// Applies db/schema.sql to an existing database. Every statement is idempotent, so it is safe
// to run any time. Needed once after updating, because Docker only runs schema.sql on a fresh volume.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../src/db.js';

const schema = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../db/schema.sql');
pool
  .query(fs.readFileSync(schema, 'utf8'))
  .then(() => console.log('Database schema is up to date.'))
  .catch((err) => { console.error(err.message); process.exitCode = 1; })
  .finally(() => pool.end());

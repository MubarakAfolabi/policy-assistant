import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  UploadError, isValidSessionId, cleanFilename, titleFromFilename,
  extractUploadPages, buildPieces, createUploadHandler,
} from '../src/upload.js';
import { createRag } from '../src/rag.js';

const SID = 'a3f1c2d4-1111-4222-8333-444455556666';

test('session ids must be long and url-safe', () => {
  assert.equal(isValidSessionId(SID), true);
  assert.equal(isValidSessionId('short'), false);
  assert.equal(isValidSessionId("x".repeat(16) + "'; DROP TABLE"), false);
  assert.equal(isValidSessionId(undefined), false);
});

test('cleanFilename strips paths and control characters', () => {
  assert.equal(cleanFilename('..%2F..%2Fetc%2Fpasswd.txt'), 'passwd.txt');
  assert.equal(cleanFilename('C:\\Users\\me\\Leave Policy.pdf'), 'Leave Policy.pdf');
  assert.equal(cleanFilename('bad\u0000name.md'), 'badname.md');
  assert.equal(cleanFilename('%E0%A4%A'), '%E0%A4%A'); // malformed escape does not throw
  assert.equal(cleanFilename(undefined), 'document');
  assert.ok(cleanFilename('a'.repeat(300) + '.pdf').endsWith('.pdf'));
});

test('titleFromFilename', () => {
  assert.equal(titleFromFilename('Staff_Leave_Policy.pdf'), 'Staff Leave Policy');
});

test('extract: unsupported type, fake pdf and binary text are rejected', async () => {
  await assert.rejects(extractUploadPages(Buffer.from('x'), 'a.exe'), (e) => e instanceof UploadError && e.status === 415);
  await assert.rejects(extractUploadPages(Buffer.from('not a pdf'), 'a.pdf'), (e) => e.status === 400);
  await assert.rejects(extractUploadPages(Buffer.from([65, 0, 66]), 'a.txt'), (e) => e.status === 400);
  const pages = await extractUploadPages(Buffer.from('Hello policy'), 'a.txt');
  assert.deepEqual(pages, [{ page: null, text: 'Hello policy' }]);
});

test('buildPieces: empty and oversized documents are rejected', () => {
  assert.throws(() => buildPieces([{ page: 1, text: '   ' }], { title: 't', maxChunks: 5 }), (e) => e.status === 422);
  const long = 'word '.repeat(5000);
  assert.throws(() => buildPieces([{ page: null, text: long }], { title: 't', maxChunks: 5 }), (e) => e.status === 413);
  const ok = buildPieces([{ page: null, text: '# Leave\n\nYou get 20 days.' }], { title: 'T', maxChunks: 5, markdown: true });
  assert.ok(ok[0].content.includes('20 days'));
});

// --- handler, with a fake request/response and an in-memory store ---
function call(handler, { headers = {}, body } = {}) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const req = { get: (k) => h[k.toLowerCase()], body };
  return new Promise((resolve) => {
    const res = {
      status(code) { this.code = code; return this; },
      json(payload) { resolve({ code: this.code ?? 200, payload }); },
    };
    handler(req, res);
  });
}
const makeStore = (existing = 0) => {
  const inserted = [];
  return {
    inserted,
    countUploads: async () => existing,
    insertUpload: async (args) => { inserted.push(args); return { id: 1, title: args.title, chunks: args.pieces.length, uploaded: true }; },
  };
};
const fakeEmbed = async (texts) => texts.map(() => [0.1, 0.2]);

test('upload handler: success stores chunks for the session', async () => {
  const store = makeStore();
  const handler = createUploadHandler({ embed: fakeEmbed, store });
  const { code, payload } = await call(handler, {
    headers: { 'X-Session-Id': SID, 'X-Filename': encodeURIComponent('My Policy.txt') },
    body: Buffer.from('Staff get 20 days of annual leave. '.repeat(10)),
  });
  assert.equal(code, 201);
  assert.equal(payload.document.title, 'My Policy');
  assert.equal(store.inserted[0].sessionId, SID);
  assert.equal(store.inserted[0].vectors.length, store.inserted[0].pieces.length);
  assert.match(store.inserted[0].filename, /^upload:.+\/My Policy\.txt$/);
});

test('upload handler: validation errors and limits', async () => {
  const handler = createUploadHandler({ embed: fakeEmbed, store: makeStore(), config: { maxDocs: 2 } });
  const good = { 'X-Session-Id': SID, 'X-Filename': 'a.txt' };
  assert.equal((await call(handler, { headers: { 'X-Filename': 'a.txt' }, body: Buffer.from('x') })).code, 400); // no session
  assert.equal((await call(handler, { headers: good, body: {} })).code, 400); // no file (express gives {})
  assert.equal((await call(handler, { headers: good, body: Buffer.alloc(0) })).code, 400);
  assert.equal((await call(handler, { headers: { ...good, 'X-Filename': 'a.exe' }, body: Buffer.from('x') })).code, 415);
  const full = createUploadHandler({ embed: fakeEmbed, store: makeStore(2), config: { maxDocs: 2 } });
  assert.equal((await call(full, { headers: good, body: Buffer.from('some text here') })).code, 409);
});

test('upload handler: embedding failure returns a clean 500 and stores nothing', async () => {
  const store = makeStore();
  const handler = createUploadHandler({ embed: async () => { throw new Error('ollama down'); }, store });
  const origError = console.error; console.error = () => {};
  const { code, payload } = await call(handler, { headers: { 'X-Session-Id': SID, 'X-Filename': 'a.txt' }, body: Buffer.from('some words here to embed') });
  console.error = origError;
  assert.equal(code, 500);
  assert.equal(store.inserted.length, 0);
  assert.ok(!JSON.stringify(payload).includes('ollama'));
});

test('rag passes the context (session) through to search', async () => {
  let seen;
  const ask = createRag({
    embed: async () => [[0.1]],
    search: async (v, k, ctx) => { seen = ctx; return []; },
    generate: async () => '',
  });
  const out = await ask('How many days of leave?', { sessionId: SID });
  assert.deepEqual(seen, { sessionId: SID });
  assert.equal(out.status, 'not_sure');
});

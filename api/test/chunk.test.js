import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkMarkdown, chunkText } from '../src/chunk.js';

const doc = `# Handbook

Note: this is a sample.

## 1. First topic
Alpha beta gamma.

## 2. Second topic
Delta epsilon.

## 3. Empty section

## 4. Last topic
Zeta eta.
`;

test('markdown is split by section, with title and heading as a prefix', () => {
  const chunks = chunkMarkdown(doc, { docTitle: 'Staff Handbook' });
  assert.deepEqual(chunks, [
    'Staff Handbook - Handbook: Note: this is a sample.',
    'Staff Handbook - First topic: Alpha beta gamma.',
    'Staff Handbook - Second topic: Delta epsilon.',
    'Staff Handbook - Last topic: Zeta eta.',
  ]);
});

test('heading numbers are removed so they cannot be mistaken for passage numbers', () => {
  const chunks = chunkMarkdown('## 13. Grievances\nRaise it in writing.', { docTitle: 'D' });
  assert.equal(chunks[0], 'D - Grievances: Raise it in writing.');
  assert.ok(!chunks[0].includes('13'));
});

test('a long section is split and every piece keeps the prefix', () => {
  const body = Array.from({ length: 500 }, (_, i) => 'w' + i).join(' ');
  const chunks = chunkMarkdown(`## Big\n${body}`, { docTitle: 'D', maxWords: 200, overlap: 30 });
  assert.ok(chunks.length >= 3);
  assert.ok(chunks.every((c) => c.startsWith('D - Big: ')));
});

test('word chunking still works and respects CHUNK_SIZE overrides', () => {
  const words = Array.from({ length: 1000 }, (_, i) => 'w' + i).join(' ');
  const c = chunkText(words, { size: 350, overlap: 50 });
  assert.equal(c.length, 4);
  assert.equal(c[0].split(' ').slice(-50).join(' '), c[1].split(' ').slice(0, 50).join(' '));
});

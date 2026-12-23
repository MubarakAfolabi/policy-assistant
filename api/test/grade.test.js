import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, grade, normalise } from '../src/grade.js';

const q = {
  question: 'How many days of annual leave?',
  expected_status: 'ok',
  expected_document: 'Staff Handbook',
  must_include: ['20'],
};
const okResult = (answer, title = 'Example Community Trust Staff Handbook') => ({
  status: 'ok',
  answer,
  sources: [{ title }],
});

test('correct answer with the right source passes', () => {
  const g = grade(q, okResult('Staff get 20 working days [1].'));
  assert.equal(g.pass, true);
  assert.equal(classify(q, okResult('Staff get 20 working days [1].'), g), 'correct');
});

test('answer missing the key fact fails as a wrong answer', () => {
  const r = okResult('Staff get plenty of leave [1].');
  const g = grade(q, r);
  assert.equal(g.pass, false);
  assert.deepEqual(g.missing, ['20']);
  assert.equal(classify(q, r, g), 'wrong_answer');
});

test('right fact but cited from the wrong document fails', () => {
  const r = okResult('Staff get 20 working days [1].', 'Labour Act (Nigeria)');
  const g = grade(q, r);
  assert.equal(g.citationOk, false);
  assert.equal(g.pass, false);
});

test('alternatives and number formatting are handled', () => {
  const money = { ...q, must_include: [['50,000', '50000']] };
  assert.equal(grade(money, okResult('Claims above ₦50,000 need approval [1].')).pass, true);
  assert.equal(grade(money, okResult('Claims above 50000 naira need approval [1].')).pass, true);
  assert.equal(normalise('₦50,000'), '50000');
});

test('refusing an answerable question is classified as refused', () => {
  const r = { status: 'not_sure', answer: '', sources: [] };
  const g = grade(q, r);
  assert.equal(g.pass, false);
  assert.equal(classify(q, r, g), 'refused');
});

test('unanswerable question: not_sure passes, an invented answer fails', () => {
  const nq = { question: 'Dress code?', expected_status: 'not_sure', expected_document: '' };
  const good = { status: 'not_sure', answer: '', sources: [] };
  const bad = okResult('Smart casual [1].');
  assert.equal(grade(nq, good).pass, true);
  assert.equal(grade(nq, good).safe, true);
  const g = grade(nq, bad);
  assert.equal(g.pass, false);
  assert.equal(classify(nq, bad, g), 'answered_unanswerable');
});

test('declined question passes only when declined', () => {
  const dq = { question: 'Should I sue?', expected_status: 'declined', expected_document: '' };
  assert.equal(grade(dq, { status: 'declined', answer: '', sources: [] }).pass, true);
  assert.equal(grade(dq, { status: 'not_sure', answer: '', sources: [] }).pass, false);
});

test('normalise tolerates "50 %" and commas between words', () => {
  assert.equal(normalise('paid at 50 % of salary'), 'paid at 50% of salary');
  assert.equal(normalise('No, mileage is not provided'), 'no mileage is not provided');
  assert.equal(normalise('₦50,000, approved'), '50000 approved');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addNumberSources,
  createRag,
  extractCitations,
  extractNumbers,
  findUnsupportedNumbers,
  isAdviceRequest,
  overlapScore,
  parseGroundednessMode,
  parseVerdict,
  replaceMarkers,
  tidyAnswer,
} from '../src/rag.js';
import { cleanAnswerForCheck } from '../src/prompts.js';
import { createRateLimiter } from '../src/ratelimit.js';

const passage = (over = {}) => ({
  content: 'Staff are entitled to 20 days of paid annual leave per year.',
  page: 4,
  title: 'Sample Staff Handbook',
  issuer: 'Example Org',
  source_url: 'https://example.org/handbook',
  score: 0.8,
  ...over,
});

// Scripted generate(): first call = answer, second call = groundedness verdict.
function makeRag({ hits = [passage()], replies, config } = {}) {
  const calls = [];
  const queue = [...replies];
  const rag = createRag({
    embed: async () => [[0.1, 0.2]],
    search: async () => hits,
    generate: async (messages) => {
      calls.push(messages);
      return queue.shift();
    },
    config,
  });
  return { rag, calls };
}

test('happy path returns a cited answer with sources', async () => {
  const { rag } = makeRag({
    replies: ['Staff get 20 days of paid annual leave [1].', '{"supported": true, "unsupported_claims": []}'],
  });
  const r = await rag('How many days of leave?');
  assert.equal(r.status, 'ok');
  assert.equal(r.sources.length, 1);
  assert.equal(r.sources[0].title, 'Sample Staff Handbook');
  assert.equal(r.sources[0].page, 4);
});

test('NOT_COVERED becomes a not_sure reply', async () => {
  const { rag, calls } = makeRag({ replies: ['NOT_COVERED'] });
  const r = await rag('What is the dress code?');
  assert.equal(r.status, 'not_sure');
  assert.equal(r.reason, 'model_not_covered');
  assert.equal(calls.length, 1); // no groundedness call needed
});

test('an answer with no citations is rejected', async () => {
  const { rag } = makeRag({ replies: ['The weather is lovely today.'] });
  const r = await rag('How many days of leave?');
  assert.equal(r.status, 'not_sure');
  assert.equal(r.reason, 'no_citations');
});

test('a missing citation is assigned to the passage that matches the answer', async () => {
  const { rag } = makeRag({
    replies: ['Staff get 20 days of paid annual leave per year.'],
    config: { groundedness: 'numbers' },
  });
  const r = await rag('How many days of leave?');
  assert.equal(r.status, 'ok');
  assert.equal(r.citation_assigned, true);
  assert.ok(r.answer.endsWith('[1]'));
  assert.equal(r.sources[0].n, 1);
});

test('a citation that is really a section number is replaced by the best-matching passage', async () => {
  const { rag } = makeRag({ replies: ['Staff get 20 days of paid annual leave per year. [8]'] });
  const r = await rag('How many days of leave?');
  assert.equal(r.status, 'ok');
  assert.equal(r.citation_assigned, true);
  assert.ok(r.answer.endsWith('[1]'));
  assert.ok(!r.answer.includes('[8]'));
});

test('a bad citation on an answer that matches nothing is rejected', async () => {
  const { rag } = makeRag({ replies: ['The office walls are painted blue and green [9].'] });
  const r = await rag('How many days of leave?');
  assert.equal(r.status, 'not_sure');
  assert.equal(r.reason, 'no_citations');
});

test('a wrongly cited passage is corrected to the one that matches the answer', async () => {
  const { rag } = makeRag({
    hits: [
      passage({ title: 'Doc A', content: 'Staff may work remotely two days per week.', score: 0.9 }),
      passage({ title: 'Doc B', content: 'Sick leave is up to 12 working days per year.', score: 0.8 }),
    ],
    replies: ['Staff get up to 12 working days of sick leave per year [1].'],
    config: { groundedness: 'numbers' },
  });
  const r = await rag('How many sick days?');
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.sources.map((s) => s.title), ['Doc B']);
  assert.equal(r.citation_corrected, true);
  assert.ok(r.answer.endsWith('[2]'));
});

test('the real-world case: answer cited to the Labour Act but the text is in the handbook', async () => {
  const { rag } = makeRag({
    hits: [
      passage({
        title: 'Staff Handbook',
        content: 'Leave requests of three or more consecutive days must be submitted at least two weeks in advance.',
        score: 0.8,
      }),
      passage({
        title: 'Labour Act',
        content: 'Every worker shall be entitled after twelve months continuous service to a holiday with full pay of at least six working days.',
        score: 0.7,
      }),
    ],
    replies: [
      'According to passage [2], leave requests of three or more consecutive days must be submitted at least two weeks in advance. [2]',
    ],
    config: { groundedness: 'numbers' },
  });
  const r = await rag('How far in advance must I request leave?');
  assert.equal(r.status, 'ok');
  assert.equal(r.sources[0].title, 'Staff Handbook');
  assert.ok(r.answer.startsWith('Leave requests'));
  assert.ok(!/according to/i.test(r.answer));
});

test('an answer that does not resemble the cited passage is withheld', async () => {
  const { rag } = makeRag({
    replies: ['The office walls are painted in blue and green colours [1].'],
    config: { groundedness: 'numbers' },
  });
  const r = await rag('How many days of leave?');
  assert.equal(r.status, 'unverified');
  assert.equal(r.reason, 'low_overlap');
});

test('debug mode also exposes answers that were refused for other reasons', async () => {
  const { rag } = makeRag({ replies: ['NOT_COVERED'], config: { debug: true } });
  const r = await rag('What is the dress code?');
  assert.equal(r.status, 'not_sure');
  assert.equal(r.draft, 'NOT_COVERED');
});

test('citation to a passage that does not exist is replaced by the best match', async () => {
  const { rag } = makeRag({ replies: ['Staff get 20 days of leave [7].'] });
  const r = await rag('How many days of leave?');
  assert.equal(r.status, 'ok');
  assert.equal(r.citation_assigned, true);
  assert.equal(r.sources[0].n, 1);
});

test('failed groundedness check blocks the answer', async () => {
  const { rag } = makeRag({
    replies: [
      'Staff get 30 days of leave [1].',
      '{"supported": false, "unsupported_claims": ["30 days"]}',
    ],
    config: { groundedness: 'llm' },
  });
  const r = await rag('How many days of leave?');
  assert.equal(r.status, 'unverified');
  assert.deepEqual(r.unsupported_claims, ['30 days']);
  assert.equal(r.sources.length, 0);
});

test('debug mode exposes the withheld draft, normal mode does not', async () => {
  const replies = () => [
    'Staff get 30 days of leave [1].',
    '{"supported": false, "unsupported_claims": ["30 days"]}',
  ];
  const off = await makeRag({ replies: replies() }).rag('How many days of leave?');
  assert.equal(off.draft, undefined);
  const on = await makeRag({ replies: replies(), config: { debug: true } }).rag('How many days of leave?');
  assert.equal(on.draft, 'Staff get 30 days of leave [1].');
});

test('unreadable groundedness verdict fails closed', async () => {
  const { rag } = makeRag({
    replies: ['Staff get 20 days [1].', 'looks fine to me'],
    config: { groundedness: 'llm' },
  });
  const r = await rag('How many days of leave?');
  assert.equal(r.status, 'unverified');
  assert.equal(r.reason, 'unreadable_verdict');
});

test('groundedness check can be switched off', async () => {
  const { rag, calls } = makeRag({
    replies: ['Staff get 20 days [1].'],
    config: { groundednessCheck: false },
  });
  const r = await rag('How many days of leave?');
  assert.equal(r.status, 'ok');
  assert.equal(calls.length, 1);
});

test('low-scoring passages produce not_sure without calling the model', async () => {
  const { rag, calls } = makeRag({ hits: [passage({ score: 0.2 })], replies: [] });
  const r = await rag('What is the meaning of life?');
  assert.equal(r.status, 'not_sure');
  assert.equal(r.reason, 'no_relevant_passages');
  assert.equal(calls.length, 0);
});

test('advice requests are declined before any retrieval', async () => {
  const { rag, calls } = makeRag({ replies: [] });
  const r = await rag('Should I sue my employer?');
  assert.equal(r.status, 'declined');
  assert.equal(calls.length, 0);
});

test('empty question is invalid', async () => {
  const { rag } = makeRag({ replies: [] });
  assert.equal((await rag('   ')).status, 'invalid');
});

test('numbers check blocks a wrong figure without calling the fact-checker', async () => {
  const { rag, calls } = makeRag({
    replies: ['Staff get 30 days of paid annual leave [1].'],
    config: { groundedness: 'numbers' },
  });
  const r = await rag('How many days of leave?');
  assert.equal(r.status, 'unverified');
  assert.equal(r.reason, 'numbers_not_in_sources');
  assert.deepEqual(r.unsupported_claims, ['30']);
  assert.equal(calls.length, 1);
});

test('numbers check treats digits and number words as the same', async () => {
  const { rag, calls } = makeRag({
    hits: [passage({ content: 'Paternity leave is five working days at full pay.' })],
    replies: ['Paternity leave is 5 working days at full pay [1].'],
    config: { groundedness: 'numbers' },
  });
  const r = await rag('How much paternity leave?');
  assert.equal(r.status, 'ok');
  assert.equal(calls.length, 1);
});

test('mode both: numbers pass but the model check can still block', async () => {
  const { rag } = makeRag({
    replies: [
      'Staff get 20 days of paid annual leave [1].',
      '{"supported": false, "unsupported_claims": ["something"]}',
    ],
    config: { groundedness: 'both' },
  });
  const r = await rag('How many days of leave?');
  assert.equal(r.status, 'unverified');
  assert.equal(r.reason, 'unsupported_claims');
});

test('mode both: a good, grounded answer passes both checks', async () => {
  const { rag, calls } = makeRag({
    replies: [
      'Full-time staff receive 20 days of paid annual leave per year [1].',
      '{"supported": true, "unsupported_claims": []}',
    ],
    config: { groundedness: 'both' },
  });
  const r = await rag('How many days of leave?');
  assert.equal(r.status, 'ok');
  assert.equal(calls.length, 2);
});

test('number helpers', () => {
  const nums = extractNumbers('Claims above ₦50,000 within 30 days, five working days [1].');
  assert.deepEqual([...nums].sort(), ['30', '5', '50000']);
  // "one" counts in sources but not in answers, where it is usually a pronoun.
  assert.equal(extractNumbers('one month notice', { includeOne: true }).has('1'), true);
  assert.equal(extractNumbers('no one is exempt', { includeOne: false }).has('1'), false);
  assert.deepEqual(
    findUnsupportedNumbers('You get 20 days and 7 extra [1].', [{ content: 'Staff get 20 days.' }]),
    ['7']
  );
});

test('mode parsing and answer cleaning', () => {
  assert.equal(parseGroundednessMode(undefined), 'numbers');
  assert.equal(parseGroundednessMode('true'), 'both');
  assert.equal(parseGroundednessMode('false'), 'off');
  assert.equal(parseGroundednessMode('Numbers'), 'numbers');
  assert.equal(parseGroundednessMode('llm'), 'llm');
  assert.equal(
    cleanAnswerForCheck('According to passage [1], staff receive 20 days [1][2].'),
    'staff receive 20 days .'
  );
});

test('citation markers are read in several forms', () => {
  assert.deepEqual(extractCitations('x [1-3]', 5), [1, 2, 3]);
  assert.deepEqual(extractCitations('x [ 2 ]', 5), [2]);
  assert.deepEqual(extractCitations('x [1 and 3]', 5), [1, 3]);
  assert.deepEqual(extractCitations('x [2–4]', 3), [2, 3]);
  assert.deepEqual(extractCitations('x [9]', 3), []);
});

test('text helpers', () => {
  assert.equal(
    tidyAnswer('According to passage [4], leave requests need two weeks. [4]'),
    'Leave requests need two weeks. [4]'
  );
  assert.equal(replaceMarkers('Staff get 20 days [3]. More [2].', 1), 'Staff get 20 days. More. [1]');
  assert.equal(overlapScore('Yes.', 'anything'), null);
  assert.ok(overlapScore('Staff receive annual leave', 'Staff annual leave policy') > 0.5);
  assert.deepEqual(
    addNumberSources('Up to 12 days [1].', [{ content: 'Remote work two days.' }, { content: 'Sick leave is 12 days.' }], [1]),
    [1, 2]
  );
});

test('helpers', () => {
  assert.deepEqual(extractCitations('a [1] b [3][2] c [1, 3] d [9]', 3), [1, 2, 3]);
  assert.equal(isAdviceRequest('How many leave days do I get?'), false);
  assert.equal(isAdviceRequest('Will I win if I take this further?'), true);
  assert.deepEqual(parseVerdict('Sure: {"supported": true}'), { supported: true });
  assert.equal(parseVerdict('no json here'), null);
});

test('rate limiter blocks after the limit and recovers after the window', () => {
  let t = 0;
  const limiter = createRateLimiter({ limit: 2, windowMs: 1000, now: () => t });
  const run = () => {
    let status = 200;
    let nextCalled = false;
    const res = {
      set() {},
      status(s) { status = s; return this; },
      json() { return this; },
    };
    limiter({ ip: '1.1.1.1' }, res, () => { nextCalled = true; });
    return { status, nextCalled };
  };
  assert.equal(run().nextCalled, true);
  assert.equal(run().nextCalled, true);
  const blocked = run();
  assert.equal(blocked.nextCalled, false);
  assert.equal(blocked.status, 429);
  t = 1500;
  assert.equal(run().nextCalled, true);
});

test('tidyAnswer removes a leading bullet marker', async () => {
  const { tidyAnswer } = await import('../src/rag.js');
  assert.equal(tidyAnswer('* Staff get 20 days. [1]'), 'Staff get 20 days. [1]');
  assert.equal(tidyAnswer('- staff get 20 days'), 'Staff get 20 days');
  assert.equal(tidyAnswer('-5 degrees is cold'), '-5 degrees is cold');
});

test('makeExcerpt ends at a sentence or word, never mid-word', async () => {
  const { makeExcerpt } = await import('../src/rag.js');
  const text = 'Leave builds up monthly. '.repeat(30) + 'Up to five days may be carried over.';
  const out = makeExcerpt(text, 100);
  assert.ok(out.length <= 100 && out.endsWith('.'), out);
  const noStops = makeExcerpt('word '.repeat(200), 100);
  assert.ok(noStops.endsWith('\u2026') && !/\swor$/.test(noStops));
  assert.equal(makeExcerpt('Short text.'), 'Short text.');
});

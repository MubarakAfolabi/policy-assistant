import test from 'node:test';
import assert from 'node:assert/strict';
import { describeError } from '../src/errors.js';

test('describeError shows the real reason for an empty AggregateError', () => {
  const agg = new AggregateError([
    Object.assign(new Error(''), { code: 'ETIMEDOUT', address: '1.2.3.4', port: 5432 }),
    Object.assign(new Error(''), { code: 'ENETUNREACH', address: '::1', port: 5432 }),
  ], '');
  assert.equal(describeError(agg), 'ETIMEDOUT 1.2.3.4:5432; ENETUNREACH ::1:5432');
  assert.equal(describeError(new Error('boom')), 'boom');
  assert.equal(describeError(Object.assign(new Error(''), { code: 'ECONNREFUSED' })), 'ECONNREFUSED');
  assert.equal(describeError(undefined), 'Unknown error');
});

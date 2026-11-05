import assert from 'node:assert/strict';
import test from 'node:test';

import { nextStatusAfterFeedback } from '../lib/index.js';

test('a healthy entry stays active', () => {
  assert.equal(nextStatusAfterFeedback('active', { ok: 0, fail: 0 }), 'active');
  assert.equal(nextStatusAfterFeedback('active', { ok: 0, fail: 1 }), 'active');
  assert.equal(nextStatusAfterFeedback('active', { ok: 3, fail: 3 }), 'active');
  assert.equal(nextStatusAfterFeedback('active', { ok: 5, fail: 2 }), 'active');
});

test('experience that never worked retires instead of lingering as a draft', () => {
  assert.equal(nextStatusAfterFeedback('active', { ok: 0, fail: 2 }), 'deprecated');
  assert.equal(nextStatusAfterFeedback('active', { ok: 0, fail: 9 }), 'deprecated');
});

test('mostly-broken experience is retired once it has ever worked', () => {
  assert.equal(nextStatusAfterFeedback('active', { ok: 1, fail: 3 }), 'deprecated');
});

test('questionable experience goes back to draft for revision', () => {
  assert.equal(nextStatusAfterFeedback('active', { ok: 1, fail: 2 }), 'draft');
  assert.equal(nextStatusAfterFeedback('active', { ok: 2, fail: 3 }), 'draft');
});

test('the deprecated branch is reachable before the draft branch', () => {
  // Regression guard: with the branches swapped, fail=2/ok=0 dropped to draft
  // first, the entry left `active`, and `deprecated` became unreachable code.
  assert.equal(nextStatusAfterFeedback('active', { ok: 0, fail: 2 }), 'deprecated');
  const step1 = nextStatusAfterFeedback('active', { ok: 0, fail: 1 });
  assert.equal(step1, 'active');
  const step2 = nextStatusAfterFeedback(step1, { ok: 0, fail: 2 });
  assert.equal(step2, 'deprecated');
});

test('only active entries are demoted automatically', () => {
  assert.equal(nextStatusAfterFeedback('draft', { ok: 0, fail: 9 }), 'draft');
  assert.equal(nextStatusAfterFeedback('deprecated', { ok: 0, fail: 9 }), 'deprecated');
});

test('missing statistics are treated as zero', () => {
  assert.equal(nextStatusAfterFeedback('active', undefined), 'active');
  assert.equal(nextStatusAfterFeedback('active', {}), 'active');
});

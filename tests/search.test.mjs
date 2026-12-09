import assert from 'node:assert/strict';
import test from 'node:test';

import { MIN_SCORE, selectMatches } from '../lib/search.js';

/** Minimal entry shape, enough for scoring. */
function entryOf(id, { status = 'draft', title = '', tags = [], whenToUse = '', body = '', updated = '2026-01-01T00:00:00.000Z', ok = 0, fail = 0 } = {}) {
  return {
    id,
    title,
    status,
    tags,
    whenToUse,
    body,
    updated,
    stats: { uses: 0, ok, fail },
  };
}

const JETSON = entryOf('jetson-node-red', {
  title: 'Node-RED 自定义节点上板验收',
  tags: ['jetson', 'node-red', '验收'],
  whenToUse: '要在 Jetson 板端部署 Node-RED 自定义节点并验收时',
  body: '步骤：npm pack → 板端 npm install <tgz> → 重启 node-red → 检查节点出现在面板。',
  updated: '2026-11-17T13:55:00.000Z',
});

const UNRELATED_ACTIVE = entryOf('host-plugin', {
  status: 'active',
  title: '为 DSH 开发并热装一个本地 Host 插件',
  tags: ['dsh', 'plugin', 'cordis'],
  whenToUse: '需要给 DeepSeek Harness 新增 Host 插件时',
  body: '注册工具、斜杠命令、技能，然后重启 DSH。',
  updated: '2026-12-07T09:24:00.000Z',
});

test('archived entries stay out of the default search and out of browsing', () => {
  const retired = entryOf('node-red-2233', {
    title: 'Node-RED 流程合并与字段持久化',
    tags: ['jetson', 'node-red', '2233'],
    status: 'archived',
    updated: '2026-11-17T13:55:00.000Z',
  });
  const { results, total } = selectMatches([retired, JETSON], { query: 'Node-RED 2233 字段持久化' });
  assert.equal(total, 1, 'the archived entry is not a candidate at all');
  assert.ok(results.every(item => item.entry.id !== 'node-red-2233'));

  // Browsing (no query, no tags) must not surface retired experience either.
  const browsing = selectMatches([retired, JETSON]);
  assert.ok(browsing.results.every(item => item.entry.id !== 'node-red-2233'));

  // Asking for them explicitly still works.
  const onlyArchived = selectMatches([retired, JETSON], { status: 'archived' });
  assert.deepEqual(onlyArchived.results.map(item => item.entry.id), ['node-red-2233']);
});

test('draft entries take part in the default search', () => {
  // Regression: the default used to be `active`, so a store with 1 active and
  // 9 drafts answered every query from the single active entry.
  const { results, total } = selectMatches([UNRELATED_ACTIVE, JETSON], { query: 'Node-RED 自定义节点 上板 验收 Jetson' });
  assert.equal(total, 2);
  assert.equal(results[0].entry.id, 'jetson-node-red');
});

test('a relevant draft outranks an unrelated active entry', () => {
  const { results } = selectMatches([UNRELATED_ACTIVE, JETSON], { query: 'Jetson node-red 上板 验收' });
  assert.equal(results[0].entry.id, 'jetson-node-red');
  // The unrelated entry scores 0 on relevance and must not be listed at all.
  assert.deepEqual(results.map(item => item.entry.id), ['jetson-node-red']);
});

test('an unrelated query reports no hits instead of noise', () => {
  // Regression: `scored.slice(0, limit)` returned 0-score entries as 命中 1/1.
  const { results, total, belowThreshold, browsing } = selectMatches([UNRELATED_ACTIVE, JETSON], { query: 'zzz 完全无关的词组' });
  assert.deepEqual(results, []);
  assert.equal(total, 2);
  assert.equal(belowThreshold, 2);
  assert.equal(browsing, false);
});

test('a track record alone cannot lift a no-match entry over the floor', () => {
  const veteran = entryOf('veteran', { title: 'totally unrelated topic', ok: 9, fail: 0 });
  const { results } = selectMatches([veteran], { query: 'zzz qqq' });
  assert.deepEqual(results, []);
});

test('the floor still admits a tag match and a whenToUse match', () => {
  const tagged = entryOf('tagged', { tags: ['jetson'] });
  const whenToUse = entryOf('when', { whenToUse: '部署 jetson 时' });
  const { results } = selectMatches([tagged, whenToUse], { query: 'jetson' });
  assert.equal(results.length, 2);
});

test('a single body substring is below the floor', () => {
  assert.ok(MIN_SCORE >= 2);
  const bodyOnly = entryOf('body-only', { body: '提到了 node 一次' });
  const { results, belowThreshold } = selectMatches([bodyOnly], { query: 'node' });
  assert.deepEqual(results, []);
  assert.equal(belowThreshold, 1);
});

test('an explicit status filter still narrows the search', () => {
  const { results, total } = selectMatches([UNRELATED_ACTIVE, JETSON], { query: 'Jetson', status: 'active' });
  assert.equal(total, 1);
  assert.deepEqual(results, []);
});

test('browsing mode lists by update time with no relevance floor', () => {
  const older = entryOf('older', { updated: '2026-01-01T00:00:00.000Z' });
  const newer = entryOf('newer', { updated: '2026-02-01T00:00:00.000Z' });
  const { results, browsing, belowThreshold } = selectMatches([older, newer], {});
  assert.equal(browsing, true);
  assert.equal(belowThreshold, 0);
  assert.deepEqual(results.map(item => item.entry.id), ['newer', 'older']);
});

test('browsing mode honours limit and status', () => {
  const entries = [
    entryOf('jan', { updated: '2026-01-01T00:00:00.000Z' }),
    entryOf('feb', { updated: '2026-02-01T00:00:00.000Z' }),
    entryOf('mar', { updated: '2026-03-01T00:00:00.000Z', status: 'active' }),
  ];
  const { results } = selectMatches(entries, { limit: 2 });
  assert.deepEqual(results.map(item => item.entry.id), ['mar', 'feb']);

  const narrowed = selectMatches(entries, { status: 'draft' });
  assert.deepEqual(narrowed.results.map(item => item.entry.id), ['feb', 'jan']);
});

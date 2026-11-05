import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  assess,
  difficultyFactor,
  failedEvidence,
  gateDir,
  gateId,
  gateMatches,
  levelFor,
  listGates,
  missingEvidence,
  nextGateStats,
  normalizeGate,
  normalizeFactors,
  parseGateHistory,
  parseGateItems,
  parseItemLine,
  readGate,
  renderGateItems,
  riskScore,
  serializeGate,
  successFactor,
  summarizeGate,
  withItems,
  writeGate,
} from '../lib/gates.js';
import { parseDocument } from '../lib/store.js';

const SAMPLE = {
  id: 'dsh-host',
  title: '为 DSH 开发并热装一个本地 Host 插件',
  level: 'L2',
  confirmedByUser: true,
  confirmedAt: '2025-01-01T00:00:00.000Z',
  updated: '2025-01-02T00:00:00.000Z',
  applies: { tags: ['dsh-plugin', 'host'] },
  sources: ['dsh-host'],
  factors: { touchSurface: 0.8, chainLength: 0.6, cognitiveLoad: 0.5, irreversible: true, objectiveCheck: true },
  stats: { runs: 3, passed: 2, failed: 1, reworks: 1 },
  items: [
    { id: 'tests-green', required: true, check: '单元测试全绿', evidence: 'node --test "tests/*.test.mjs" 退出码 0' },
    { id: 'reload-evidence', required: false, check: '重载有证据', evidence: '新工具可调用' },
  ],
  history: ['2025-01-02 pass', '2025-01-03 fail'],
};

test('a check line round-trips through parse and render', () => {
  const item = parseItemLine('- [required] tests-green :: 单元测试全绿 :: 退出码 0 :: 且无 skipped');
  assert.deepEqual(item, {
    id: 'tests-green',
    required: true,
    check: '单元测试全绿',
    evidence: '退出码 0 :: 且无 skipped',
  });
  assert.equal(parseItemLine('- [optional] perf :: 性能不退化 :: 无测量').required, false);
  assert.equal(parseItemLine('普通说明文字'), undefined);
  assert.equal(parseItemLine(''), undefined);
  assert.equal(parseItemLine(undefined), undefined);

  const rendered = renderGateItems([item]);
  assert.deepEqual(parseGateItems(rendered), [item]);
});

test('a gate document round-trips through serialize and normalize', () => {
  const text = serializeGate(SAMPLE);
  const { data, body } = parseDocument(text);
  const back = normalizeGate(data, body, join('C:', 'ws', '.dsh', 'gates', 'dsh-host.md'));

  assert.equal(back.id, 'dsh-host');
  assert.equal(back.title, SAMPLE.title);
  assert.equal(back.level, 'L2');
  assert.equal(back.confirmedByUser, true);
  assert.equal(back.confirmedAt, '2025-01-01T00:00:00.000Z');
  assert.equal(back.updated, '2025-01-02T00:00:00.000Z');
  assert.deepEqual(back.applies.tags, ['dsh-plugin', 'host']);
  assert.deepEqual(back.sources, ['dsh-host']);
  assert.deepEqual(back.factors, SAMPLE.factors);
  assert.deepEqual(back.stats, SAMPLE.stats);
  assert.deepEqual(back.items, SAMPLE.items);
  assert.deepEqual(back.history, SAMPLE.history);
});

test('the 何时适用 paragraph survives a round trip', () => {
  const text = serializeGate({ ...SAMPLE, when: '当任务是给 DSH 加宿主插件时。' });
  const { data, body } = parseDocument(text);
  const back = normalizeGate(data, body, 'x.md');
  assert.equal(back.when, '当任务是给 DSH 加宿主插件时。');
  assert.deepEqual(back.items, SAMPLE.items);
});

test('an empty document normalizes to inert defaults instead of throwing', () => {
  const back = normalizeGate({}, '', join('C:', 'ws', '.dsh', 'gates', 'fallback.md'));
  assert.equal(back.id, 'fallback');
  assert.equal(back.title, 'fallback');
  assert.equal(back.level, 'L1');
  assert.equal(back.confirmedByUser, false);
  assert.deepEqual(back.items, []);
  assert.deepEqual(back.history, []);
  assert.deepEqual(back.stats, { runs: 0, passed: 0, failed: 0, reworks: 0 });
});

test('history is only read under its own heading', () => {
  const body = ['# g', '', '## 检查项', '- [required] a :: c :: e', '', '## 历史', '- 一次 pass', '- 一次 fail', '', '## 别的', '- 不算'].join('\n');
  assert.deepEqual(parseGateHistory(body), ['一次 pass', '一次 fail']);
  assert.deepEqual(parseGateItems(body).map(i => i.id), ['a']);
});

test('irreversibility adds a hard surcharge and an objective check discounts', () => {
  const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} !~ ${expected}`);
  assert.equal(difficultyFactor({}), 0);
  assert.equal(difficultyFactor({ touchSurface: 1, chainLength: 1, cognitiveLoad: 1 }), 1);
  assert.equal(difficultyFactor({ touchSurface: 0.5, chainLength: 0.5, cognitiveLoad: 0.5 }), 0.5);
  assert.equal(difficultyFactor({ touchSurface: 0.5, chainLength: 0.5, cognitiveLoad: 0.5, irreversible: true }), 0.8);
  assert.equal(difficultyFactor({ touchSurface: 0.5, chainLength: 0.5, cognitiveLoad: 0.5, objectiveCheck: true }), 0.35);
  close(difficultyFactor({ touchSurface: 0.5, chainLength: 0.5, cognitiveLoad: 0.5, objectiveCheck: true, irreversible: true }), 0.65);
  assert.equal(difficultyFactor({ touchSurface: 9, chainLength: 9, cognitiveLoad: 9, irreversible: true }), 1);
});

test('an unseen task type is neutral, a proven one approaches certainty', () => {
  assert.equal(successFactor({}), 0.5);
  assert.equal(successFactor({ runs: 0, passed: 0, failed: 0 }), 0.5);
  assert.equal(successFactor({ runs: 4, passed: 4 }), 1);
  assert.equal(successFactor({ runs: 1, passed: 5 }), 1);
  assert.equal(Number(successFactor({ runs: 4, passed: 2, reworks: 1 }).toFixed(3)), 0.333);
  assert.equal(successFactor({ runs: 4, passed: 2, reworks: 1 }, 0), 0.5);
});

test('risk bands move at exactly 0.25 / 0.5 / 0.75', () => {
  assert.equal(levelFor(0), 'L0');
  assert.equal(levelFor(0.2499), 'L0');
  assert.equal(levelFor(0.25), 'L1');
  assert.equal(levelFor(0.4999), 'L1');
  assert.equal(levelFor(0.5), 'L2');
  assert.equal(levelFor(0.7499), 'L2');
  assert.equal(levelFor(0.75), 'L3');
  assert.equal(levelFor(1), 'L3');
  assert.equal(levelFor(9), 'L3');

  // R = 0.5·D + 0.5·(1−P): a hard task that always passes is as risky as an
  // easy task that never passes.
  assert.equal(riskScore(0, 0), 0.5);
  assert.equal(riskScore(1, 1), 0.5);
  assert.equal(riskScore(0, 1), 0);
  assert.equal(riskScore(1, 0), 1);
  assert.equal(riskScore(0.5, 0.5), 0.5);
});

test('assess turns factors and history into a level', () => {
  assert.deepEqual(assess({ factors: {}, stats: {} }), { difficulty: 0, success: 0.5, risk: 0.25, level: 'L1' });
  assert.deepEqual(
    assess({ factors: { touchSurface: 1, chainLength: 1, cognitiveLoad: 1, irreversible: true }, stats: {} }),
    { difficulty: 1, success: 0.5, risk: 0.75, level: 'L3' },
  );
  assert.equal(assess({ factors: {}, stats: { runs: 3, passed: 3 } }).level, 'L0');
});

test('a gate matches by exact tag, partial tag and free text', () => {
  const gate = { applies: { tags: ['dsh-plugin', 'host'] }, title: '为 DSH 开发并热装一个本地 Host 插件' };
  assert.equal(gateMatches(gate, { tags: ['host'] }), 6);
  assert.equal(gateMatches(gate, { tags: ['dsh'] }), 3);
  assert.equal(gateMatches(gate, { tags: ['unrelated'] }), 0);
  assert.equal(gateMatches(gate, {}), 0);
  assert.ok(gateMatches(gate, { query: '插件' }) > 0);
  assert.equal(gateMatches(gate, { query: '数据库' }), 0);
});

test('only pass and fail move the counters; exempt and unknown are inert', () => {
  const base = { runs: 2, passed: 1, failed: 1, reworks: 1 };
  assert.deepEqual(nextGateStats(base, 'pass'), { runs: 3, passed: 2, failed: 1, reworks: 1 });
  assert.deepEqual(nextGateStats(base, 'fail'), { runs: 3, passed: 1, failed: 2, reworks: 2 });
  assert.deepEqual(nextGateStats(base, 'exempt'), base);
  assert.deepEqual(nextGateStats(base, 'anything-else'), base);
  assert.deepEqual(nextGateStats(undefined, 'pass'), { runs: 1, passed: 1, failed: 0, reworks: 0 });
});

test('required items without evidence block a pass; optional ones never do', () => {
  const gate = {
    items: [
      { id: 'a', required: true },
      { id: 'b', required: true },
      { id: 'c', required: true },
      { id: 'd', required: false },
    ],
  };
  const recorded = new Map([
    ['a', { status: 'passed' }],
    ['c', { status: 'failed' }],
  ]);
  assert.deepEqual(missingEvidence(gate, recorded), ['b']);
  assert.deepEqual(failedEvidence(gate, recorded), ['c']);
  assert.deepEqual(missingEvidence(gate), ['a', 'b', 'c']);
  assert.deepEqual(missingEvidence({}), []);
});

test('withItems keeps the rendered body in sync with the items', () => {
  const next = withItems(SAMPLE, [{ id: 'new', required: true, check: '新增检查', evidence: '证据' }]);
  assert.match(next.body, /- \[required\] new :: 新增检查 :: 证据/);
  assert.match(next.body, /## 检查项/);
  const { data, body } = parseDocument(serializeGate(next));
  assert.deepEqual(normalizeGate(data, body, 'x.md').items.map(i => i.id), ['new']);
});

test('gate ids follow the same ASCII kebab rules as playbook ids', () => {
  assert.equal(gateId('为 DSH 开发并热装一个本地 Host 插件'), 'dsh-host');
  assert.equal(gateId('Tests Green!'), 'tests-green');
  assert.match(gateId('纯中文标题'), /^pb-[0-9a-f]{8}$/);
  assert.equal(gateDir('/ws', 'g'), join('/ws', 'g'));
  assert.ok(gateDir('C:/ws').endsWith('gates'));
});

test('gates are written, listed and read back from disk', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'playbook-gates-'));
  try {
    assert.deepEqual(await listGates(join(dir, 'missing')), { gates: [], errors: [] });

    const file = await writeGate(dir, SAMPLE);
    assert.ok(file.endsWith('dsh-host.md'));

    const one = await readGate(file);
    assert.equal(one.id, 'dsh-host');
    assert.equal(one.level, 'L2');
    assert.deepEqual(one.items, SAMPLE.items);

    await writeGate(dir, { ...SAMPLE, id: 'second', title: 'second', updated: '2030-01-01T00:00:00.000Z' });
    await writeFile(join(dir, 'notes.txt'), 'ignored', 'utf8');

    const { gates, errors } = await listGates(dir);
    assert.deepEqual(errors, []);
    assert.deepEqual(gates.map(g => g.id), ['second', 'dsh-host']);

    assert.equal(await readGate(join(dir, 'absent.md')), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('summarizeGate exposes the checklist without the whole body', () => {
  const summary = summarizeGate({ ...SAMPLE, file: 'C:/ws/.dsh/gates/dsh-host.md' }, 0.625);
  assert.equal(summary.score, 0.63);
  assert.equal(summary.confirmed_by_user, true);
  assert.deepEqual(summary.tags, ['dsh-plugin', 'host']);
  assert.deepEqual(summary.items, [
    { id: 'tests-green', required: true, check: '单元测试全绿' },
    { id: 'reload-evidence', required: false, check: '重载有证据' },
  ]);
  assert.equal(summarizeGate(SAMPLE).score, undefined);
});

test('normalizeFactors clamps numbers and keeps booleans strict', () => {
  assert.deepEqual(normalizeFactors(undefined), {
    touchSurface: 0,
    chainLength: 0,
    cognitiveLoad: 0,
    irreversible: false,
    objectiveCheck: false,
  });
  assert.deepEqual(normalizeFactors({ touchSurface: 2, chainLength: -3, cognitiveLoad: '1', irreversible: 1, objectiveCheck: 'yes' }), {
    touchSurface: 1,
    chainLength: 0,
    cognitiveLoad: 1,
    irreversible: false,
    objectiveCheck: false,
  });
  assert.deepEqual(normalizeFactors({ touchSurface: 0.25, chainLength: 0.5, cognitiveLoad: 0.75, irreversible: true, objectiveCheck: true }), {
    touchSurface: 0.25,
    chainLength: 0.5,
    cognitiveLoad: 0.75,
    irreversible: true,
    objectiveCheck: true,
  });
});

test('normalizeGate round-trips the factors it was given', () => {
  const text = serializeGate({ ...SAMPLE, factors: { touchSurface: 1, chainLength: 0.6, cognitiveLoad: 0.2, irreversible: true, objectiveCheck: true } });
  const parsed = parseDocument(text);
  const gate = normalizeGate(parsed.data, parsed.body, 'C:/ws/.dsh/gates/x.md');
  assert.deepEqual(gate.factors, { touchSurface: 1, chainLength: 0.6, cognitiveLoad: 0.2, irreversible: true, objectiveCheck: true });
  assert.equal(summarizeGate(gate).assessment.risk, assess({ factors: gate.factors, stats: gate.stats }).risk);
});

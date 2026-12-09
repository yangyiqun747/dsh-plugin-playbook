/**
 * Unit tests for the gate → playbook drafter.
 *
 * The integration path (a real gate_finish) is covered in gate-tools.test.mjs;
 * this file pins down what the generated body contains, because the whole point
 * of drafting on pass is that the checklist and the proven commands survive
 * into the reusable entry.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { bodyFromGate, draftFromGate, draftDirOf, gateDraftId } from '../lib/gate-draft.js';
import { listPlaybooks, writePlaybook } from '../lib/store.js';

const GATE = {
  id: 'demo-gate',
  title: '演示闸门',
  level: 'L2',
  items: [
    { id: 'unit', check: '单测全绿', required: true },
    { id: 'docs', check: '文档已更新', required: true },
  ],
  history: [
    '2026-12-08T01:00:00.000Z fail · 单元测试还有 2 个红的',
    '2026-12-09T02:00:00.000Z pass · 全绿',
  ],
};

const EVIDENCE = new Map([
  ['unit', { status: 'passed', command: 'node --test', exit_code: 0 }],
  ['docs', { status: 'passed', command: 'grep -c 段落 README.md', exit_code: 0 }],
]);

test('the body carries the checklist in order with the command that proved it', () => {
  const body = bodyFromGate({ gate: GATE, evidence: EVIDENCE, at: '2026-12-09T02:00:00.000Z', workspace: 'C:/demo' });
  assert.equal(body.steps.length, 2);
  assert.match(body.steps[0], /单测全绿/);
  assert.match(body.steps[0], /node --test/);
  assert.match(body.steps[0], /exit 0/);
  assert.match(body.steps[1], /grep -c 段落/);
  assert.equal(body.preconditions[0], '工作区：C:/demo');
});

test('failed history becomes pitfalls, not prose', () => {
  const body = bodyFromGate({ gate: GATE, evidence: EVIDENCE, at: '2026-12-09T02:00:00.000Z' });
  assert.equal(body.pitfalls.length, 1);
  assert.match(body.pitfalls[0].symptom, /单元测试还有 2 个红的/);
});

test('an item without evidence still becomes a step, without inventing a command', () => {
  const body = bodyFromGate({ gate: GATE, evidence: new Map(), at: '2026-12-09T02:00:00.000Z' });
  assert.equal(body.steps.length, 2);
  assert.equal(body.steps[0], '单测全绿');
});

test('draftFromGate writes a draft, then refreshes it instead of duplicating', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'playbook-draft-'));
  const dir = draftDirOf(workspace);
  assert.equal(gateDraftId('demo-gate'), 'gate-demo-gate');

  const first = await draftFromGate({ dir, gate: GATE, evidence: EVIDENCE, at: '2026-12-09T02:00:00.000Z', sourceSession: 'session-1' });
  assert.equal(first.action, 'created');
  const second = await draftFromGate({ dir, gate: GATE, evidence: EVIDENCE, at: '2026-12-09T03:00:00.000Z' });
  assert.equal(second.action, 'updated');
  assert.equal(second.id, first.id);

  const { entries } = await listPlaybooks(dir);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].status, 'draft');
  assert.equal(entries[0].sourceSession, 'session-1', 'a refresh keeps the original session');
  assert.equal(entries[0].updated, '2026-12-09T03:00:00.000Z');
});

test('an active entry that already covers the gate is kept instead of duplicated', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'playbook-draft-covered-'));
  const dir = draftDirOf(workspace);
  await writePlaybook(dir, {
    id: 'written-by-hand',
    title: '手工写好的同类流程',
    status: 'active',
    scope: 'workspace',
    tags: ['gate', 'demo-gate'],
    whenToUse: '同类任务',
    created: '2026-12-09T02:00:00.000Z',
    updated: '2026-12-09T02:00:00.000Z',
    stats: { uses: 0, ok: 0, fail: 0 },
    steps: ['照着做'],
  });

  const made = await draftFromGate({ dir, gate: GATE, evidence: new Map(), at: '2026-12-09T03:00:00.000Z' });
  assert.equal(made.action, 'kept');
  assert.equal(made.id, 'written-by-hand');
  assert.equal((await listPlaybooks(dir)).entries.length, 1);
});

test('a passing run whose note mentions "fail 0" is not dragged in as a pitfall', () => {
  const gate = {
    ...GATE,
    history: [
      '2026-12-08T01:00:00.000Z fail · 两个红的',
      '2026-12-09T02:00:00.000Z pass · tests 69/pass 69/fail 0',
    ],
  };
  const body = bodyFromGate({ gate, evidence: new Map(), at: '2026-12-09T02:00:00.000Z' });
  assert.equal(body.pitfalls.length, 1);
  assert.match(body.pitfalls[0].symptom, /两个红的/);
});

test('long gate notes are clipped so one pitfall cannot swallow the page', () => {
  const gate = { ...GATE, history: [`2026-12-08T01:00:00.000Z fail · ${'很长'.repeat(400)}`] };
  const body = bodyFromGate({ gate, evidence: new Map(), at: '2026-12-09T02:00:00.000Z' });
  assert.ok(body.pitfalls[0].symptom.length <= 180);
  assert.ok(body.pitfalls[0].symptom.endsWith('…'));
});

test('an active entry named exactly like the gate is kept too', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'playbook-draft-samename-'));
  const dir = draftDirOf(workspace);
  await writePlaybook(dir, {
    id: 'demo-gate',
    title: '闸门同名的转正条目',
    status: 'active',
    scope: 'workspace',
    tags: ['demo'],
    whenToUse: '同类任务',
    created: '2026-12-09T02:00:00.000Z',
    updated: '2026-12-09T02:00:00.000Z',
    stats: { uses: 0, ok: 0, fail: 0 },
    steps: ['照着做'],
  });

  const made = await draftFromGate({ dir, gate: GATE, evidence: new Map(), at: '2026-12-09T03:00:00.000Z' });
  assert.equal(made.action, 'kept');
  assert.equal(made.id, 'demo-gate');
  assert.equal((await listPlaybooks(dir)).entries.length, 1);
});

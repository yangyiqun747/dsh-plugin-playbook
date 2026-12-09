import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { zstdCompressSync } from 'node:zlib';

import { captureReport } from '../lib/index.js';
import { decodeTranscript, digestRecords, encodeWorkspace, parseTranscript, renderDigest } from '../lib/transcript.js';

const WORKSPACE = 'C:\\Users\\杨艺群\\Documents\\deepseek-harness\\default-workspace';

function userMessage(text, kind = 'user') {
  return { type: 'user/message', time: 1, data: { content: [{ type: 'text', text }], source: { kind } } };
}

function assistantMessage(text) {
  return { type: 'assistant/message', time: 2, data: { message: { role: 'assistant', content: [{ type: 'text', text }] } } };
}

/** Concatenate one zstd frame per record group, like DSH's append-only log. */
function frames(...groups) {
  return Buffer.concat(groups.map(group => zstdCompressSync(Buffer.from(group.map(record => `${JSON.stringify(record)}\n`).join('')))));
}

test('encodeWorkspace mirrors the directory names DSH writes', () => {
  assert.equal(
    encodeWorkspace(WORKSPACE),
    'C-Users-~6768~827A~7FA4-Documents-deepseek-harness-default-workspace',
  );
  assert.equal(encodeWorkspace('/home/dev/project'), '-home-dev-project');
});

test('decodeTranscript joins every zstd frame in the file', () => {
  const buffer = frames([userMessage('第一段')], [userMessage('第二段')]);
  const records = parseTranscript(decodeTranscript(buffer));
  assert.equal(records.length, 2);
  assert.deepEqual(records.map(record => record.data.content[0].text), ['第一段', '第二段']);
});

test('parseTranscript ignores a truncated tail', () => {
  const records = parseTranscript('{"type":"session"}\n{"type":"user/messa');
  assert.equal(records.length, 1);
});

test('digestRecords keeps human asks and drops injected messages', () => {
  const records = [
    { type: 'session', createdAt: 10, cwd: WORKSPACE },
    { type: 'session/title', time: 11, data: { title: '插件开发' } },
    userMessage('帮我装一个插件'),
    userMessage('The user changed the approval policy', 'user-approval'),
    userMessage('Time sampled while preparing turn 3', 'user'),
    userMessage('[Plugin context from "batching-guidance"] do it', 'user'),
    userMessage('Current runtime context.\n\nblah', 'runtime-context'),
    userMessage('再来一步', 'user'),
    assistantMessage('好的，先看文档。'),
    { type: 'tool/call', data: { name: 'read' } },
    { type: 'tool/call', data: { name: 'read' } },
    { type: 'tool/call', data: { name: 'write' } },
    { type: 'turn/start' },
    { type: 'turn/start' },
  ];
  const digest = digestRecords(records, { id: 'session-x', cwd: WORKSPACE });
  assert.equal(digest.id, 'session-x');
  assert.equal(digest.title, '插件开发');
  assert.equal(digest.turns, 2);
  assert.deepEqual(digest.asks.map(ask => ask.text), ['帮我装一个插件', '再来一步']);
  assert.deepEqual(digest.tools, [
    { name: 'read', count: 2 },
    { name: 'write', count: 1 },
  ]);
  assert.equal(digest.replies.length, 1);
});

test('digestRecords returns undefined when the session has no real ask', () => {
  const records = [userMessage('Time sampled while preparing turn 3, step 1: 2026-12-08T00:00:00Z', 'user'), userMessage('The user changed the approval policy', 'user-approval')];
  assert.equal(digestRecords(records, { id: 'session-y' }), undefined);
});

test('renderDigest shows title, turns and asks', () => {
  const digest = digestRecords(
    [
      { type: 'session/title', data: { title: '会话标题' } },
      userMessage('做一件事'),
      { type: 'turn/start' },
    ],
    { id: 'session-z' },
  );
  const text = renderDigest(digest);
  assert.match(text, /会话标题/);
  assert.match(text, /1 轮/);
  assert.match(text, /做一件事/);
});

/** Build a temp state root with one session log for `cwd`. */
async function withSessions(cwd, run) {
  const root = await mkdtemp(join(tmpdir(), 'playbook-capture-'));
  const sessionDir = join(root, 'sessions', `--${encodeWorkspace(cwd)}--`, 'session-abc123');
  try {
    await mkdir(sessionDir, { recursive: true });
    await writeFile(
      join(sessionDir, 'session.v4.jsonl.zstd'),
      frames(
        [{ type: 'session', createdAt: 1000, cwd }, { type: 'session/title', time: 1001, data: { title: '装插件' } }, { type: 'turn/start' }],
        [userMessage('帮我装插件'), assistantMessage('装好了')],
      ),
    );
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('captureReport lists sessions that have no playbook yet', async () => {
  await withSessions(WORKSPACE, async root => {
    const result = await captureReport([], { cwd: WORKSPACE, stateRoot: root });
    assert.equal(result.kind, 'success');
    assert.match(result.text, /待沉淀 1/);
    assert.match(result.text, /session-abc123/);
    assert.match(result.text, /装插件/);
  });
});

test('captureReport counts a session as captured through sourceSession', async () => {
  await withSessions(WORKSPACE, async root => {
    const entries = [{ id: 'installed-plugin', sourceSession: 'session-abc123' }];
    const result = await captureReport(entries, { cwd: WORKSPACE, stateRoot: root });
    assert.match(result.text, /待沉淀 0/);
    assert.match(result.text, /已沉淀 1/);
  });
});

test('captureReport excludes the session that is asking', async () => {
  await withSessions(WORKSPACE, async root => {
    const result = await captureReport([], { cwd: WORKSPACE, stateRoot: root, currentSession: 'session-abc123' });
    assert.match(result.text, /没有找到会话记录/);
  });
});

test('captureReport renders one session digest when given an id prefix', async () => {
  await withSessions(WORKSPACE, async root => {
    const result = await captureReport([], { cwd: WORKSPACE, stateRoot: root }, { sessionId: 'session-abc' });
    assert.equal(result.kind, 'success');
    assert.match(result.text, /用户诉求/);
    assert.match(result.text, /帮我装插件/);
    assert.match(result.text, /结束时回复：装好了/);
    assert.match(result.text, /还没有沉淀/);
  });
});

test('captureReport explains an unknown session id', async () => {
  await withSessions(WORKSPACE, async root => {
    const result = await captureReport([], { cwd: WORKSPACE, stateRoot: root }, { sessionId: 'nope' });
    assert.equal(result.kind, 'error');
    assert.match(result.text, /找不到会话/);
  });
});

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  deletePlaybook,
  freeId,
  listPlaybooks,
  normalizeEntry,
  parseDocument,
  playbookDir,
  readPlaybook,
  relevanceScore,
  renderBody,
  scoreEntry,
  serialize,
  slugify,
  touchUsage,
  writePlaybook,
} from '../lib/store.js';

const SAMPLE = {
  id: 'windows-sandbox-shell',
  title: 'Windows 沙箱里跑构建',
  status: 'active',
  scope: 'project',
  tags: ['windows', 'sandbox', 'build'],
  whenToUse: '需要在 workspace-write 沙箱内执行 pnpm/node 构建时',
  created: '2026-01-01T00:00:00.000Z',
  updated: '2026-01-02T00:00:00.000Z',
  sourceSession: 'session-1',
  stats: { uses: 3, ok: 2, fail: 1, lastUsed: '2026-01-02T00:00:00.000Z', lastOutcome: 'ok' },
  body: renderBody({
    title: 'Windows 沙箱里跑构建',
    whenToUse: '需要在 workspace-write 沙箱内执行 pnpm/node 构建时',
    summary: '用受管后台任务代替一次性前台命令。',
    preconditions: ['已获得写入权限'],
    steps: ['确认沙箱模式', '用后台作业启动构建', '读取 job_output 收集结果'],
    pitfalls: [{ symptom: '命令立刻 exit 1', cause: '前台超时被杀', fix: '改用后台作业' }],
    verification: ['job_output 显示 exit code 0'],
    evidence: 'pnpm build → exit 0',
  }),
};

test('slugify produces ascii kebab-case ids', () => {
  assert.equal(slugify('Windows 沙箱里跑构建!'), 'windows');
  assert.equal(slugify("Don't: do / that*"), 'dont-do-that');
  assert.equal(slugify('为 DSH 开发并热装一个本地 Host 插件'), 'dsh-host');
  assert.match(slugify('纯中文标题'), /^pb-[0-9a-f]{8}$/);
  assert.match(slugify('   '), /^pb-[0-9a-f]{8}$/);
  assert.equal(slugify('纯中文标题'), slugify('纯中文标题'), 'hash fallback is deterministic');
});

test('freeId suffixes when the slug is taken', () => {
  const taken = new Set(['a', 'a-2']);
  assert.equal(freeId('b', taken), 'b');
  assert.equal(freeId('a', taken), 'a-3');
});

test('serialize → parseDocument round-trips every machine field', () => {
  const { data, body } = parseDocument(serialize(SAMPLE));
  assert.equal(data.id, SAMPLE.id);
  assert.equal(data.title, SAMPLE.title);
  assert.equal(data.status, 'active');
  assert.deepEqual(data.tags, SAMPLE.tags);
  assert.equal(data.whenToUse, SAMPLE.whenToUse);
  assert.equal(data.sourceSession, 'session-1');
  assert.equal(data.stats.uses, 3);
  assert.equal(data.stats.ok, 2);
  assert.equal(data.stats.fail, 1);
  assert.equal(data.stats.lastOutcome, 'ok');
  assert.match(body, /## SOP/);
  assert.match(body, /## 坑/);
});

test('normalizeEntry fills defaults for a malformed document', () => {
  const entry = normalizeEntry({}, 'raw body', join('C:', 'store', 'my-id.md'));
  assert.equal(entry.id, 'my-id');
  assert.equal(entry.title, 'my-id');
  assert.equal(entry.status, 'draft');
  assert.deepEqual(entry.tags, []);
  assert.deepEqual(entry.stats, { uses: 0, ok: 0, fail: 0, lastUsed: undefined, lastOutcome: undefined });
});

test('write/list/read a store directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playbook-test-'));
  try {
    const dir = playbookDir(root, '.dsh/playbooks');
    const file = await writePlaybook(dir, SAMPLE);
    assert.equal(file, join(dir, 'windows-sandbox-shell.md'));

    const raw = await readFile(file, 'utf8');
    assert.ok(raw.startsWith('---\n'), 'document starts with frontmatter');

    const { entries, errors } = await listPlaybooks(dir);
    assert.deepEqual(errors, []);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].id, SAMPLE.id);
    assert.equal(entries[0].status, 'active');

    const one = await readPlaybook(file);
    assert.equal(one.title, SAMPLE.title);
    assert.match(one.body, /## 前置条件/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('listPlaybooks on a missing directory is empty, not an error', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playbook-test-'));
  try {
    const { entries, errors } = await listPlaybooks(join(root, 'nope'));
    assert.deepEqual(entries, []);
    assert.deepEqual(errors, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('scoreEntry ranks tag and title matches above body matches', () => {
  const base = normalizeEntry({ id: 'x', title: 'generic', status: 'active' }, 'body text', 'x.md');
  const tagged = { ...base, tags: ['pnpm'] };
  const titled = { ...base, title: 'pnpm workspace build' };
  const bodyOnly = { ...base, body: 'pnpm appears only here\n' };

  assert.ok(scoreEntry(tagged, { tags: ['pnpm'] }) > 0);
  assert.ok(scoreEntry(titled, { query: 'pnpm' }) > 0);
  assert.ok(scoreEntry(bodyOnly, { query: 'pnpm' }) > 0);
  assert.ok(scoreEntry(tagged, { tags: ['pnpm'] }) > scoreEntry(bodyOnly, { query: 'pnpm' }));
  assert.ok(scoreEntry(titled, { query: 'pnpm' }) > scoreEntry(bodyOnly, { query: 'pnpm' }));
});

test('scoreEntry rewards proven experience and penalises failures', () => {
  const base = normalizeEntry({ id: 'x', title: 'task' }, 'body', 'x.md');
  const proven = { ...base, stats: { uses: 5, ok: 5, fail: 0 } };
  const broken = { ...base, stats: { uses: 5, ok: 0, fail: 5 } };
  assert.ok(scoreEntry(proven, { query: 'task' }) > scoreEntry(broken, { query: 'task' }));
});

test('deletePlaybook unlinks one file and refuses unsafe ids', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'playbook-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  await writePlaybook(dir, normalizeEntry({ id: 'ask-me', title: 'Ask me' }, 'body', join(dir, 'ask-me.md')));
  await writePlaybook(dir, normalizeEntry({ id: 'ask-me-too', title: 'Ask me too' }, 'body', join(dir, 'ask-me-too.md')));

  assert.equal(await deletePlaybook(dir, 'ask-me'), true);
  assert.equal(await deletePlaybook(dir, 'ask-me'), false, 'a missing file is not an error');
  const { entries } = await listPlaybooks(dir);
  assert.deepEqual(entries.map(entry => entry.id), ['ask-me-too']);

  for (const id of ['../ask-me-too', 'sub/ask-me-too', '', '.', '..']) {
    assert.equal(await deletePlaybook(dir, id), false, `id ${JSON.stringify(id)} must be refused`);
  }
  const after = await listPlaybooks(dir);
  assert.equal(after.entries.length, 1, 'refused ids leave the store untouched');
});

test('relevanceScore ignores the track record', () => {
  // The floor asks "is this about my task", not "did it work before".
  const veteran = { ...normalizeEntry({ id: 'v', title: 'unrelated' }, 'body', 'v.md'), stats: { uses: 9, ok: 9, fail: 0 } };
  assert.equal(relevanceScore(veteran, { query: 'jetson' }), 0);
  assert.ok(scoreEntry(veteran, { query: 'jetson' }) > 0, 'scoreEntry still rewards the record for ordering');
});

test('touchUsage records a use and keeps the publication date', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'playbook-usage-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const entry = await writePlaybook(dir, normalizeEntry({ id: 'used', title: 'Used', updated: '2026-01-02T00:00:00.000Z' }, 'body', join(dir, 'used.md')));
  const written = await readPlaybook(entry);
  const published = written.updated;

  touchUsage(written, '2026-03-01T00:00:00.000Z');
  assert.equal(written.stats.uses, 1);
  assert.equal(written.stats.lastUsed, '2026-03-01T00:00:00.000Z');
  assert.equal(written.updated, published, 'a use is not a publication');

  await writePlaybook(dir, written);
  const reread = await readPlaybook(entry);
  assert.equal(reread.stats.uses, 1);
  assert.equal(reread.stats.lastUsed, '2026-03-01T00:00:00.000Z');
});

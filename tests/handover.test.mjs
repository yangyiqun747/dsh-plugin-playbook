/**
 * Handover bundle + continuity check.
 *
 * The cases worth pinning down are the ones a handover actually runs into:
 * a bundle that was edited or truncated by hand, an id that already exists on
 * the receiving side, and a playbook whose environment assumptions do not hold
 * on the new machine. Everything here runs on a temp directory - no host.
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  BUNDLE_KIND,
  SCHEMA_VERSION,
  buildBundle,
  extractChecks,
  exportBundle,
  hasCommand,
  importBundle,
  importFile,
  parseBundle,
  verifyEntry,
} from '../lib/handover.js';
import { listPlaybooks, normalizeEntry, writePlaybook } from '../lib/store.js';
import { listGates, writeGate } from '../lib/gates.js';

/** One playbook entry written into `dir`. */
async function seed(dir, overrides = {}) {
  const id = overrides.id ?? 'demo';
  const entry = normalizeEntry(
    {
      id,
      title: overrides.title ?? `Demo ${id}`,
      status: overrides.status ?? 'active',
      tags: ['demo'],
      whenToUse: '同一类任务再次出现时',
      created: '2026-01-01T00:00:00.000Z',
      updated: '2026-01-02T00:00:00.000Z',
      sourceSession: 'session-abc',
      stats: { uses: 3, ok: 2, fail: 1 },
    },
    overrides.body ?? '# Demo\n\n## SOP\n1. 第一步\n',
    `${id}.md`,
  );
  await writePlaybook(dir, entry);
  return entry;
}

/** One gate document written into `dir`. */
async function seedGate(dir, id = 'demo-gate', confirmed = true) {
  const gate = {
    id,
    title: 'Demo gate',
    level: 'L2',
    confirmedByUser: confirmed,
    confirmedAt: '2026-01-01T00:00:00.000Z',
    updated: '2026-01-02T00:00:00.000Z',
    applies: { tags: ['demo'] },
    sources: [],
    factors: undefined,
    stats: { runs: 2, passed: 1, failed: 1, reworks: 0 },
    items: [{ id: 'tests', check: '单元测试全绿', required: true, evidence: 'node --test', exitCode: 0, output: 'ok' }],
    history: [],
    when: '同类任务',
  };
  await writeGate(dir, gate);
  return gate;
}

describe('handover bundle', () => {
  it('round-trips through JSON with a stable checksum', () => {
    const bundle = buildBundle({
      workspace: 'C:/work',
      playbooks: [normalizeEntry({ id: 'a', title: 'A' }, '# A\n', 'a.md')],
      gates: [],
      dshVersion: '0.11.0',
      host: 'HOST',
      user: 'dev',
      at: '2026-01-01T00:00:00.000Z',
    });
    assert.equal(bundle.kind, BUNDLE_KIND);
    assert.equal(bundle.schemaVersion, SCHEMA_VERSION);
    const parsed = parseBundle(JSON.stringify(bundle));
    assert.equal(parsed.ok, true);
    assert.equal(parsed.bundle.checksum, bundle.checksum);
    // Same input, same checksum - a diff can show that nothing but ordering changed.
    assert.equal(parseBundle(JSON.stringify(bundle)).bundle.checksum, bundle.checksum);
  });

  it('rejects a hand-edited bundle whose checksum no longer matches', () => {
    const bundle = buildBundle({ workspace: 'C:/work', playbooks: [], gates: [], dshVersion: null });
    const tampered = JSON.parse(JSON.stringify(bundle));
    tampered.playbooks.push({ id: 'evil', title: 'Evil', body: '# Evil\n', tags: [] });
    const parsed = parseBundle(JSON.stringify(tampered));
    assert.equal(parsed.ok, false);
    assert.match(parsed.problems.join(' '), /校验和不匹配/);
  });

  it('rejects a bundle of the wrong kind or schema version', () => {
    const wrongKind = parseBundle(JSON.stringify({ kind: 'other', schemaVersion: 1, playbooks: [], gates: [] }));
    assert.equal(wrongKind.ok, false);
    const wrongVersion = parseBundle(JSON.stringify({ kind: BUNDLE_KIND, schemaVersion: 99, playbooks: [], gates: [] }));
    assert.equal(wrongVersion.ok, false);
    assert.match(wrongVersion.problems.join(' '), /schemaVersion/);
  });

  it('rejects invalid JSON without throwing', () => {
    const parsed = parseBundle('{ not json');
    assert.equal(parsed.ok, false);
    assert.match(parsed.problems[0], /不是合法 JSON/);
  });

  it('rejects a playbook entry without a body', () => {
    const bundle = buildBundle({ workspace: 'C:/work', playbooks: [], gates: [], dshVersion: null });
    bundle.playbooks.push({ id: 'empty' });
    bundle.checksum = 'x';
    const parsed = parseBundle(JSON.stringify(bundle));
    assert.equal(parsed.ok, false);
    assert.match(parsed.problems.join(' '), /缺少 body/);
  });
});

describe('handover export and import', () => {
  let root;
  let booksDir;
  let gatesDir;
  let out;

  before(async () => {
    root = await mkdtemp(join(tmpdir(), 'playbook-handover-'));
    booksDir = join(root, 'src', '.dsh', 'playbooks');
    gatesDir = join(root, 'src', '.dsh', 'gates');
    out = join(root, 'handover.json');
    await seed(booksDir, { id: 'alpha', title: 'Alpha' });
    await seedGate(gatesDir, 'alpha-gate', true);
  });

  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('writes one readable JSON file and reports its counts', async () => {
    const result = await exportBundle({
      workspace: join(root, 'src'),
      dir: booksDir,
      gatesDir,
      out,
      dshVersion: '0.11.0',
      host: 'HOST',
      user: 'dev',
    });
    assert.equal(result.counts.playbooks, 1);
    assert.equal(result.counts.gates, 1);
    assert.ok(result.bytes > 100);
    const text = await readFile(out, 'utf8');
    const bundle = JSON.parse(text);
    assert.equal(bundle.source.host, 'HOST');
    assert.equal(bundle.requires.dshVersion, '0.11.0');
    assert.equal(bundle.playbooks[0].body.trim().startsWith('# Demo'), true);
  });

  it('imports into an empty workspace as draft and unconfirmed', async () => {
    const parsed = parseBundle(await readFile(out, 'utf8'));
    const dest = join(root, 'dest-a', '.dsh', 'playbooks');
    const destGates = join(root, 'dest-a', '.dsh', 'gates');
    const report = await importBundle({ dir: dest, gatesDir: destGates, bundle: parsed.bundle, strategy: 'keep' });
    assert.deepEqual(report.added, ['alpha']);
    assert.deepEqual(report.gatesAdded, ['alpha-gate']);
    const { entries } = await listPlaybooks(dest);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].status, 'draft');
    assert.equal(entries[0].stats.uses, 3, 'usage history survives the move');
    assert.equal(entries[0].verifiedAt, undefined, 'a different machine is a different environment');
    const { gates } = await listGates(destGates);
    assert.equal(gates.length, 1);
    assert.equal(gates[0].confirmedByUser, false);
    assert.equal(gates[0].level, 'L2');
  });

  it('keeps, takes or renames on id conflicts', async () => {
    const parsed = parseBundle(await readFile(out, 'utf8'));
    const dest = join(root, 'dest-b', '.dsh', 'playbooks');
    const destGates = join(root, 'dest-b', '.dsh', 'gates');
    await seed(dest, { id: 'alpha', title: 'Local alpha', body: '# Local\n' });

    const keep = await importBundle({ dir: dest, gatesDir: destGates, bundle: parsed.bundle, strategy: 'keep' });
    assert.deepEqual(keep.skipped, ['alpha']);
    assert.equal((await listPlaybooks(dest)).entries[0].title, 'Local alpha');

    const take = await importBundle({ dir: dest, gatesDir: destGates, bundle: parsed.bundle, strategy: 'take' });
    assert.deepEqual(take.taken, ['alpha']);
    const taken = (await listPlaybooks(dest)).entries[0];
    assert.equal(taken.title, 'Alpha');
    assert.equal(taken.status, 'draft');

    const rename = await importBundle({ dir: dest, gatesDir: destGates, bundle: parsed.bundle, strategy: 'rename' });
    assert.deepEqual(rename.renamed, [{ from: 'alpha', to: 'alpha-2' }]);
    const ids = (await listPlaybooks(dest)).entries.map(entry => entry.id).sort();
    assert.deepEqual(ids, ['alpha', 'alpha-2']);
  });

  it('importFile reports a broken file instead of throwing', async () => {
    const bad = join(root, 'bad.json');
    await writeFile(bad, '{ oops', 'utf8');
    const result = await importFile({ dir: join(root, 'dest-c'), gatesDir: join(root, 'dest-c', 'gates'), file: bad });
    assert.equal(result.ok, false);
    assert.match(result.problems[0], /不是合法 JSON/);
  });
});

describe('continuity check', () => {
  it('extracts only concrete backticked paths and commands', () => {
    const body = [
      '## 前置条件',
      '- 有 `C:/Users/dev/tool.exe` 在手边',
      '- 依赖 `~/work/project` 目录',
      '- 跑 `node --test "tests/*.test.mjs"`',
      '- 占位路径 `<profile>` 不算',
      '- 裸路径 C:/not/backticked 不算',
      '- `definitely-not-a-command` 不是命令',
    ].join('\n');
    const checks = extractChecks(body);
    assert.deepEqual(checks.map(check => `${check.kind}:${check.value}`), [
      'path:C:/Users/dev/tool.exe',
      'path:~/work/project',
      'command:node',
    ]);
  });

  it('does not turn prose, URLs or placeholders into checks', () => {
    const body = [
      '接口是 `/api/status` 和 `http://localhost:1880/flows`',
      '临时目录 `/tmp/xxx/` 只是示意',
      '命令写作 `/playbook gates`',
      '驱动盘根 `C:/` 不算',
    ].join('\n');
    assert.deepEqual(extractChecks(body), []);
  });

  it('finds node on PATH and not an invented command', async () => {
    assert.equal(await hasCommand('node'), true);
    assert.equal(await hasCommand('definitely-not-a-command-xyz'), false);
  });

  it('asks for review, not broken, when only a command is missing', async () => {
    const candidates = ['cargo', 'kubectl', 'dotnet', 'uv'];
    let missing;
    for (const candidate of candidates) {
      if (!(await hasCommand(candidate))) { missing = candidate; break; }
    }
    if (missing === undefined) return; // every candidate happens to be installed
    const dir = await mkdtemp(join(tmpdir(), 'playbook-verify-'));
    try {
      await seed(dir, { id: 'cmd', body: `# Cmd\n\n- 跑 \`${missing} build\`\n` });
      const { entries } = await listPlaybooks(dir);
      const row = await verifyEntry({ dir, entry: entries[0], host: 'HOST' });
      assert.equal(row.status, 'needs-review');
      assert.deepEqual(row.findings.map(item => item.ok), [false]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('verifies existing paths and stamps the entry', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'playbook-verify-'));
    try {
      await seed(dir, { id: 'ok', body: `# Ok\n\n- 目录 \`${dir}\` 存在\n- 跑 \`node\`\n` });
      const { entries } = await listPlaybooks(dir);
      const row = await verifyEntry({ dir, entry: entries[0], host: 'HOST', at: '2026-01-01T00:00:00.000Z' });
      assert.equal(row.status, 'verified');
      assert.equal(row.checks, 2);
      const saved = (await listPlaybooks(dir)).entries[0];
      assert.equal(saved.verifiedAt, '2026-01-01T00:00:00.000Z');
      assert.equal(saved.verifiedBy, 'HOST');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('marks a missing path broken and does not stamp it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'playbook-verify-'));
    try {
      await seed(dir, { id: 'bad', body: '# Bad\n\n- 目录 `C:/no/such/dir/anywhere` 存在\n' });
      const { entries } = await listPlaybooks(dir);
      const row = await verifyEntry({ dir, entry: entries[0], host: 'HOST' });
      assert.equal(row.status, 'broken');
      assert.equal(row.findings[0].ok, false);
      assert.equal((await listPlaybooks(dir)).entries[0].verifiedAt, undefined);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('asks for review when nothing checkable was written', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'playbook-verify-'));
    try {
      await seed(dir, { id: 'vague', body: '# Vague\n\n凭经验判断。\n' });
      const { entries } = await listPlaybooks(dir);
      const row = await verifyEntry({ dir, entry: entries[0], host: 'HOST' });
      assert.equal(row.status, 'needs-review');
      assert.equal(row.checks, 0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

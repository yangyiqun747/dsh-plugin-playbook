import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { runPlaybookCommand } from '../lib/index.js';
import { writeGate } from '../lib/gates.js';
import { readPlaybook, writePlaybook } from '../lib/store.js';

function entry(id, status, overrides = {}) {
  return {
    id,
    title: `Title for ${id}`,
    status,
    scope: 'project',
    tags: ['tag-a'],
    whenToUse: `use ${id} when testing`,
    created: '2026-01-01T00:00:00.000Z',
    updated: '2026-01-01T00:00:00.000Z',
    stats: { uses: 0, ok: 0, fail: 0 },
    body: `# Title for ${id}\n\nBODY-MARKER-${id}\n`,
    ...overrides,
  };
}

async function withStore(run) {
  const root = await mkdtemp(join(tmpdir(), 'playbook-cmd-'));
  const dir = join(root, '.dsh/playbooks');
  try {
    await writePlaybook(dir, entry('active-one', 'active'));
    await writePlaybook(dir, entry('draft-two', 'draft'));
    await run(dir);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('/playbook with no arguments prints help with a live summary', async () => {
  await withStore(async dir => {
    const result = await runPlaybookCommand('', dir);
    assert.equal(result.kind, 'success');
    assert.match(result.text, /用法：/);
    assert.match(result.text, /共 2 条/);
    assert.match(result.text, /active 1/);
    assert.match(result.text, /draft 1/);
  });
});

test('/playbook list defaults to visible (no archived) and honours a status filter', async () => {
  await withStore(async dir => {
    const visible = await runPlaybookCommand('list', dir);
    assert.match(visible.text, /active-one/);
    assert.match(visible.text, /draft-two/);

    const archived = await runPlaybookCommand('archive draft-two', dir);
    assert.match(archived.text, /draft → archived/);

    const afterArchive = await runPlaybookCommand('list', dir);
    assert.match(afterArchive.text, /active-one/);
    assert.doesNotMatch(afterArchive.text, /draft-two/);

    const archivedOnly = await runPlaybookCommand('list archived', dir);
    assert.match(archivedOnly.text, /draft-two/);
    assert.doesNotMatch(archivedOnly.text, /active-one/);

    const restored = await runPlaybookCommand('restore draft-two', dir);
    assert.match(restored.text, /archived → draft/);

    const drafts = await runPlaybookCommand('list draft', dir);
    assert.match(drafts.text, /draft-two/);
    assert.doesNotMatch(drafts.text, /active-one/);

    const all = await runPlaybookCommand('list all', dir);
    assert.match(all.text, /active-one/);
    assert.match(all.text, /draft-two/);
  });
});

test('/playbook list reports an empty status instead of failing', async () => {
  await withStore(async dir => {
    const result = await runPlaybookCommand('list deprecated', dir);
    assert.equal(result.kind, 'success');
    assert.match(result.text, /没有 deprecated 条目/);
  });
});

test('/playbook show prints the full body and rejects a missing id', async () => {
  await withStore(async dir => {
    const found = await runPlaybookCommand('show active-one', dir);
    assert.equal(found.kind, 'success');
    assert.match(found.text, /BODY-MARKER-active-one/);

    assert.equal((await runPlaybookCommand('show', dir)).kind, 'error');
    const missing = await runPlaybookCommand('show nope', dir);
    assert.equal(missing.kind, 'error');
    assert.match(missing.text, /找不到 playbook/);
  });
});

test('/playbook promote, deprecate and draft rewrite the stored status', async () => {
  await withStore(async dir => {
    let mutated = 0;
    const onMutate = () => { mutated += 1; };

    const promoted = await runPlaybookCommand('promote draft-two', dir, onMutate);
    assert.equal(promoted.kind, 'success');
    assert.match(promoted.text, /draft → active/);
    assert.equal((await readPlaybook(join(dir, 'draft-two.md'))).status, 'active');

    const deprecated = await runPlaybookCommand('deprecate active-one', dir, onMutate);
    assert.match(deprecated.text, /active → deprecated/);
    assert.equal((await readPlaybook(join(dir, 'active-one.md'))).status, 'deprecated');

    const back = await runPlaybookCommand('draft active-one', dir, onMutate);
    assert.match(back.text, /deprecated → draft/);
    assert.equal((await readPlaybook(join(dir, 'active-one.md'))).status, 'draft');
    assert.equal(mutated, 3, 'every status change invalidates the skill catalog');
  });
});

test('/playbook promote on an already-targeted status is a no-op, not an error', async () => {
  await withStore(async dir => {
    let mutated = 0;
    const result = await runPlaybookCommand('promote active-one', dir, () => { mutated += 1; });
    assert.equal(result.kind, 'success');
    assert.match(result.text, /已经是 active/);
    assert.equal(mutated, 0);
  });
});

test('/playbook status commands need an id', async () => {
  await withStore(async dir => {
    for (const subcommand of ['promote', 'deprecate', 'draft']) {
      const result = await runPlaybookCommand(subcommand, dir);
      assert.equal(result.kind, 'error');
      assert.match(result.text, new RegExp(`/playbook ${subcommand} <id>`));
    }
  });
});

test('/playbook stats summarises statuses and reuse counts', async () => {
  await withStore(async dir => {
    await writePlaybook(dir, entry('used-one', 'active', { stats: { uses: 4, ok: 3, fail: 1 } }));
    const result = await runPlaybookCommand('stats', dir);
    assert.equal(result.kind, 'success');
    assert.match(result.text, /总计 3 条/);
    assert.match(result.text, /复用累计 4 次（ok 3 \/ fail 1）/);
  });
});

test('/playbook rejects an unknown subcommand and shows usage', async () => {
  await withStore(async dir => {
    const result = await runPlaybookCommand('frobnicate', dir);
    assert.equal(result.kind, 'error');
    assert.match(result.text, /未知子命令 "frobnicate"/);
    assert.match(result.text, /用法：/);
  });
});

function gate(id, overrides = {}) {
  return {
    id,
    title: `Gate ${id}`,
    level: 'L2',
    confirmedByUser: true,
    confirmedAt: '2026-01-02T00:00:00.000Z',
    updated: '2026-01-02T00:00:00.000Z',
    applies: { tags: ['tag-a'] },
    sources: [],
    factors: { touchSurface: 1, chainLength: 1, cognitiveLoad: 1, irreversible: false, objectiveCheck: true },
    stats: { runs: 2, passed: 1, failed: 1, reworks: 0 },
    items: [
      { id: 'unit', required: true, check: 'unit tests pass', evidence: 'node --test' },
      { id: 'docs', required: false, check: 'README updated', evidence: 'diff' },
    ],
    history: ['2026-01-02 提议（自动评估 L2）'],
    ...overrides,
  };
}

test('/playbook gates lists the delivery gates of the workspace', async () => {
  await withStore(async dir => {
    const gatesDir = join(dir, '..', 'gates');
    await writeGate(gatesDir, gate('host-plugin'));
    const result = await runPlaybookCommand('gates', dir, () => undefined, gatesDir);
    assert.equal(result.kind, 'success');
    assert.match(result.text, /闸门目录/);
    assert.match(result.text, /✔ L2 {2}host-plugin {2}Gate host-plugin/);
    assert.match(result.text, /通过率 50%（跑 2 · 过 1 · 失 1 · 返工 0）/);
  });
});

test('/playbook gates marks unconfirmed gates and level drift', async () => {
  await withStore(async dir => {
    const gatesDir = join(dir, '..', 'gates');
    await writeGate(gatesDir, gate('draft-gate', { confirmedByUser: false, stats: { runs: 0, passed: 0, failed: 0, reworks: 0 } }));
    await writeGate(gatesDir, gate('hard-gate', {
      factors: { touchSurface: 1, chainLength: 1, cognitiveLoad: 1, irreversible: true, objectiveCheck: true },
    }));
    const result = await runPlaybookCommand('gates', dir, () => undefined, gatesDir);
    assert.equal(result.kind, 'success');
    assert.match(result.text, /· L2 {2}draft-gate/);
    assert.match(result.text, /通过率 —（跑 0 · 过 0 · 失 0 · 返工 0）/);
    assert.match(result.text, /按当前数据建议 L3/);
  });
});

test('/playbook gates <id> prints every check item with its required flag', async () => {
  await withStore(async dir => {
    const gatesDir = join(dir, '..', 'gates');
    await writeGate(gatesDir, gate('host-plugin'));
    const result = await runPlaybookCommand('gates host-plugin', dir, () => undefined, gatesDir);
    assert.equal(result.kind, 'success');
    assert.match(result.text, /^L2 {2}host-plugin/);
    assert.match(result.text, /用户确认：是（2026-01-02T00:00:00\.000Z）/);
    assert.match(result.text, /- \[必过\] unit :: unit tests pass/);
    assert.match(result.text, /- \[可选\] docs :: README updated/);
    assert.match(result.text, /历史：/);
  });
});

test('/playbook gates reports a missing directory and an unknown id', async () => {
  await withStore(async dir => {
    const gatesDir = join(dir, '..', 'gates');
    const noDir = await runPlaybookCommand('gates', dir);
    assert.equal(noDir.kind, 'error');
    assert.match(noDir.text, /拿不到闸门目录/);
    await writeGate(gatesDir, gate('host-plugin'));
    const missing = await runPlaybookCommand('gates nope', dir, () => undefined, gatesDir);
    assert.equal(missing.kind, 'error');
    assert.match(missing.text, /找不到闸门 "nope"/);
  });
});

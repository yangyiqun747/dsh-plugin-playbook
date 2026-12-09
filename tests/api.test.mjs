import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  gateRow,
  playbookRow,
  registerPlaybookApi,
  workspaceSummary,
} from '../lib/api.js';
import { normalizeGate, writeGate } from '../lib/gates.js';
import { normalizeEntry, writePlaybook } from '../lib/store.js';

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'playbook-api-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function playbook(id, over = {}) {
  const data = {
    id,
    title: `Title ${id}`,
    status: 'draft',
    scope: 'project',
    tags: ['dsh', 'plugin'],
    whenToUse: 'when the task looks familiar',
    created: '2025-01-01T00:00:00.000Z',
    updated: '2025-02-02T00:00:00.000Z',
    stats: { uses: 2, ok: 1, fail: 1 },
    ...over,
  };
  return normalizeEntry(data, `# Title ${id}\n\nbody of ${id}\n`, join('/tmp', `${id}.md`));
}

function gate(id, over = {}) {
  const data = {
    id,
    title: `Gate ${id}`,
    level: 'L2',
    confirmed_by_user: true,
    confirmed_at: '2025-03-01T00:00:00.000Z',
    updated: '2025-03-03T00:00:00.000Z',
    factors: { touchSurface: 0.5, chainLength: 0.4, cognitiveLoad: 0.3, irreversible: false, objectiveCheck: true },
    stats: { runs: 2, passed: 1, failed: 1, reworks: 0 },
    ...over,
  };
  const body = [
    '- [required] tests :: tests pass :: exit code 0',
    '- [optional] docs :: docs exist ::',
  ].join('\n');
  return normalizeGate(data, body, join('/tmp', `${id}.md`));
}

function options(extra = {}) {
  return {
    dirOf: cwd => join(cwd, '.dsh', 'playbooks'),
    gateDirOf: cwd => join(cwd, '.dsh', 'gates'),
    knownWorkspaces: () => [],
    fallbackWorkspace: () => '',
    version: '9.9.9',
    nowIso: () => '2025-04-04T00:00:00.000Z',
    ...extra,
  };
}

function harness(setup = options()) {
  const routes = new Map();
  const disposers = [];
  const ctx = {
    inject(_services, factory) {
      factory({
        webServer: {
          register(spec) {
            routes.set(spec.path, spec.handler);
            return () => routes.delete(spec.path);
          },
        },
        effect(callback) {
          disposers.push(callback());
          return () => {};
        },
      });
      return () => {
        for (const dispose of disposers) dispose();
      };
    },
  };
  const dispose = registerPlaybookApi(ctx, setup);
  return { routes, dispose };
}

function request(method, url, body) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')];
  return {
    method,
    url,
    headers: {},
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk;
    },
  };
}

function response() {
  return {
    status: 0,
    headers: {},
    payload: '',
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers ?? {};
    },
    end(text) {
      this.payload = text ?? '';
    },
  };
}

async function call(routes, method, url, body) {
  const handler = routes.get(url.split('?')[0]);
  assert.equal(typeof handler, 'function', `route ${url} is registered`);
  const res = response();
  await handler(request(method, url, body), res);
  return { status: res.status, headers: res.headers, json: JSON.parse(res.payload || 'null') };
}

test('the panel routes register together and unwire together', () => {
  const { routes, dispose } = harness();
  assert.deepEqual([...routes.keys()].sort(), [
    '/playbook/api/archive',
    '/playbook/api/delete',
    '/playbook/api/export',
    '/playbook/api/import',
    '/playbook/api/playbook',
    '/playbook/api/promote',
    '/playbook/api/summary',
    '/playbook/api/verify',
    '/playbook/api/workspaces',
  ]);
  dispose();
  assert.equal(routes.size, 0);
});

test('a summary counts statuses and gates for one workspace', async t => {
  const dir = await workspace(t);
  const playbooks = join(dir, '.dsh', 'playbooks');
  await writePlaybook(playbooks, playbook('alpha'));
  await writePlaybook(playbooks, playbook('beta', { status: 'active', updated: '2025-05-05T00:00:00.000Z' }));
  await writePlaybook(playbooks, playbook('gamma', { status: 'deprecated' }));
  await writeGate(join(dir, '.dsh', 'gates'), gate('sentinel'));

  const summary = await workspaceSummary(options(), dir);
  assert.equal(summary.cwd, dir);
  assert.deepEqual(summary.counts, {
    playbooks: 3,
    active: 1,
    draft: 1,
    deprecated: 1,
    archived: 0,
    gates: 1,
    confirmedGates: 1,
  });
  assert.equal(summary.unreadable, 0);
  assert.equal(summary.playbooks[0].id, 'beta', 'newest update sorts first');
});

test('the summary route answers over HTTP and echoes the version', async t => {
  const dir = await workspace(t);
  await writePlaybook(join(dir, '.dsh', 'playbooks'), playbook('alpha'));
  const { routes } = harness();
  const result = await call(routes, 'GET', `/playbook/api/summary?cwd=${encodeURIComponent(dir)}`);
  assert.equal(result.status, 200);
  assert.equal(result.headers['cache-control'], 'no-store');
  assert.equal(result.json.version, '9.9.9');
  assert.equal(result.json.workspaces.length, 1);
  assert.equal(result.json.workspaces[0].counts.playbooks, 1);
});

test('the summary falls back to the known workspaces when no cwd is asked for', async t => {
  const dir = await workspace(t);
  const { routes } = harness(options({ knownWorkspaces: () => [dir] }));
  const result = await call(routes, 'GET', '/playbook/api/summary');
  assert.equal(result.json.workspaces.length, 1);
  assert.equal(result.json.workspaces[0].cwd, dir);
});

test('the summary returns no workspace card before any workspace is known', async () => {
  // The panel must not invent a workspace out of the host process cwd: a
  // restarting host has no session yet, and an empty card reads as "no data".
  const { routes } = harness();
  const result = await call(routes, 'GET', '/playbook/api/summary');
  assert.equal(result.status, 200);
  assert.deepEqual(result.json.workspaces, []);
});

test('a broken workspace is reported next to the healthy ones', async t => {
  const good = await workspace(t);
  await writePlaybook(join(good, '.dsh', 'playbooks'), playbook('alpha'));
  const broken = { dirOf: () => { throw new Error('boom'); } };
  const { routes } = harness({
    ...options(),
    dirOf: cwd => (cwd === good ? join(cwd, '.dsh', 'playbooks') : broken.dirOf()),
    knownWorkspaces: () => [good, 'C:/nope'],
  });
  const result = await call(routes, 'GET', '/playbook/api/summary');
  assert.equal(result.json.workspaces[0].counts.playbooks, 1);
  assert.match(result.json.workspaces[1].error, /boom/);
});

test('the playbook route returns the body and 404s an unknown id', async t => {
  const dir = await workspace(t);
  await writePlaybook(join(dir, '.dsh', 'playbooks'), playbook('alpha'));
  const { routes } = harness();
  const found = await call(routes, 'GET', `/playbook/api/playbook?cwd=${encodeURIComponent(dir)}&id=alpha`);
  assert.equal(found.status, 200);
  assert.equal(found.json.id, 'alpha');
  assert.match(found.json.body, /body of alpha/);
  assert.match(found.json.file, /alpha\.md$/);

  const missing = await call(routes, 'GET', `/playbook/api/playbook?cwd=${encodeURIComponent(dir)}&id=nope`);
  assert.equal(missing.status, 404);
  assert.match(missing.json.error, /no playbook/);
});

test('promote flips a draft to active once and rewrites the file', async t => {
  const dir = await workspace(t);
  let mutated = 0;
  const { routes } = harness(options({ onMutate: () => { mutated += 1; } }));
  const file = await writePlaybook(join(dir, '.dsh', 'playbooks'), playbook('alpha'));

  const first = await call(routes, 'POST', '/playbook/api/promote', { cwd: dir, id: 'alpha' });
  assert.equal(first.status, 200);
  assert.equal(first.json.changed, true);
  assert.equal(first.json.playbook.status, 'active');
  assert.equal(first.json.playbook.updated, '2025-04-04T00:00:00.000Z');
  assert.equal(mutated, 1);
  assert.match(await readFile(file, 'utf8'), /status: "?active"?/);

  const second = await call(routes, 'POST', '/playbook/api/promote', { cwd: dir, id: 'alpha' });
  assert.equal(second.status, 200);
  assert.equal(second.json.changed, false);
  assert.equal(mutated, 1, 'an already active playbook is not rewritten');
});

test('archive retires a draft without deleting it and restore brings it back', async t => {
  const dir = await workspace(t);
  let mutated = 0;
  const { routes } = harness(options({ onMutate: () => { mutated += 1; } }));
  const file = await writePlaybook(join(dir, '.dsh', 'playbooks'), playbook('alpha'));

  const archived = await call(routes, 'POST', '/playbook/api/archive', { cwd: dir, id: 'alpha' });
  assert.equal(archived.status, 200);
  assert.equal(archived.json.changed, true);
  assert.equal(archived.json.playbook.status, 'archived');
  assert.equal(mutated, 1);
  // The knowledge is retired, not destroyed: the file is still on disk.
  assert.match(await readFile(file, 'utf8'), /status: "?archived"?/);

  const again = await call(routes, 'POST', '/playbook/api/archive', { cwd: dir, id: 'alpha' });
  assert.equal(again.json.changed, false);
  assert.equal(mutated, 1);

  const restored = await call(routes, 'POST', '/playbook/api/archive', { cwd: dir, id: 'alpha', restore: true });
  assert.equal(restored.json.changed, true);
  assert.equal(restored.json.playbook.status, 'draft');
  assert.equal(mutated, 2);

  const missing = await call(routes, 'POST', '/playbook/api/archive', { cwd: dir, id: 'nope' });
  assert.equal(missing.status, 404);
});

test('promote refuses an unknown id and a bad body', async t => {
  const dir = await workspace(t);
  const { routes } = harness();
  const missing = await call(routes, 'POST', '/playbook/api/promote', { cwd: dir, id: 'nope' });
  assert.equal(missing.status, 404);

  const broken = await call(routes, 'POST', '/playbook/api/promote', 'not-an-object');
  assert.equal(broken.status, 400);
  assert.ok(broken.json.error.length > 0);
});

test('delete removes a draft, refuses an active entry, and 404s an unknown id', async t => {
  const dir = await workspace(t);
  let mutated = 0;
  const { routes } = harness(options({ onMutate: () => { mutated += 1; } }));
  const store = join(dir, '.dsh', 'playbooks');
  await writePlaybook(store, playbook('draft-one'));
  await writePlaybook(store, playbook('live-one', { status: 'active' }));

  const live = await call(routes, 'POST', '/playbook/api/delete', { cwd: dir, id: 'live-one' });
  assert.equal(live.status, 409);
  assert.match(live.json.error, /is active/);
  assert.equal(mutated, 0);

  const missing = await call(routes, 'POST', '/playbook/api/delete', { cwd: dir, id: 'never-existed' });
  assert.equal(missing.status, 404);

  const removed = await call(routes, 'POST', '/playbook/api/delete', { cwd: dir, id: 'draft-one' });
  assert.equal(removed.status, 200);
  assert.equal(removed.json.removed, true);
  assert.equal(mutated, 1);
  await assert.rejects(readFile(join(store, 'draft-one.md'), 'utf8'), /ENOENT/);

  const again = await call(routes, 'POST', '/playbook/api/delete', { cwd: dir, id: 'draft-one' });
  assert.equal(again.status, 404);

  const empty = await call(routes, 'POST', '/playbook/api/delete', { cwd: dir, id: '' });
  assert.equal(empty.status, 400);
});

test('delete refuses an id that tries to escape the store', async t => {
  const dir = await workspace(t);
  const { routes } = harness();
  await writePlaybook(join(dir, '.dsh', 'playbooks'), playbook('alpha'));
  for (const id of ['../alpha', '..\\alpha', 'sub/alpha', '.hidden']) {
    const result = await call(routes, 'POST', '/playbook/api/delete', { cwd: dir, id });
    assert.equal(result.status, 404, `id ${id} must not be usable`);
  }
  assert.equal((await readFile(join(dir, '.dsh', 'playbooks', 'alpha.md'), 'utf8')).length > 0, true);
});

test('every route rejects the wrong method with an allow header', async t => {
  const dir = await workspace(t);
  const { routes } = harness();
  const wrong = await call(routes, 'POST', `/playbook/api/summary?cwd=${encodeURIComponent(dir)}`);
  assert.equal(wrong.status, 405);
  assert.equal(wrong.headers.allow, 'GET');

  const alsoWrong = await call(routes, 'GET', '/playbook/api/promote');
  assert.equal(alsoWrong.status, 405);
  assert.equal(alsoWrong.headers.allow, 'POST');
});

test('the workspaces route lists what the host navigated to', async () => {
  const { routes } = harness(options({ knownWorkspaces: () => ['C:/one', 'C:/two'] }));
  const result = await call(routes, 'GET', '/playbook/api/workspaces');
  assert.equal(result.status, 200);
  assert.deepEqual(result.json, { version: '9.9.9', workspaces: ['C:/one', 'C:/two'] });
});

test('rows keep exactly the fields the panel renders', () => {
  assert.deepEqual(playbookRow(playbook('alpha')), {
    id: 'alpha',
    title: 'Title alpha',
    status: 'draft',
    updated: '2025-02-02T00:00:00.000Z',
    tags: ['dsh', 'plugin'],
    whenToUse: 'when the task looks familiar',
    uses: 2,
    ok: 1,
    fail: 1,
  });
  const row = gateRow(gate('sentinel'));
  assert.equal(row.level, 'L2');
  assert.equal(row.confirmed, true);
  assert.equal(row.required, 1);
  assert.equal(row.items, 2);
  assert.equal(row.runs, 2);
  assert.equal(row.passed, 1);
});

test('the handover routes export, import and verify through HTTP', async t => {
  const from = await workspace(t);
  const to = await workspace(t);
  await writePlaybook(join(from, '.dsh', 'playbooks'), playbook('alpha'));
  await writePlaybook(join(from, '.dsh', 'playbooks'), playbook('beta', { status: 'active' }));
  await writeGate(join(from, '.dsh', 'gates'), gate('ship-it'));

  const { routes, dispose } = harness();
  t.after(dispose);

  const exported = await call(routes, 'POST', '/playbook/api/export', { cwd: from });
  assert.equal(exported.status, 200);
  assert.equal(exported.json.ok, true);
  assert.equal(exported.json.playbooks, 2);
  assert.equal(exported.json.gates, 1);
  assert.match(exported.json.file, /handover-.*\.json$/);
  const bundle = JSON.parse(await readFile(exported.json.file, 'utf8'));
  assert.equal(bundle.kind, 'dsh-playbook-handover');
  assert.equal(bundle.source.workspace, from);
  // The producer is the plugin version, not a DSH version we cannot read here.
  assert.equal(bundle.source.producer, '9.9.9');
  assert.equal(bundle.requires.dshVersion, null);

  const body = { cwd: to, text: JSON.stringify(bundle), strategy: 'keep' };
  const first = await call(routes, 'POST', '/playbook/api/import', body);
  assert.equal(first.status, 200);
  assert.deepEqual(first.json.added, ['alpha', 'beta']);

  const second = await call(routes, 'POST', '/playbook/api/import', body);
  assert.deepEqual(second.json.skipped, ['alpha', 'beta']);

  const third = await call(routes, 'POST', '/playbook/api/import', { ...body, strategy: 'rename' });
  assert.deepEqual(third.json.renamed.map(item => item.to), ['alpha-2', 'beta-2']);

  const summary = await call(routes, 'GET', '/playbook/api/summary?cwd=' + encodeURIComponent(to));
  const statuses = summary.json.workspaces[0].playbooks.map(row => row.status);
  assert.ok(statuses.length >= 4);
  assert.ok(statuses.every(status => status === 'draft'), 'imports always land as draft');
});

test('the import route rejects a tampered bundle with the problems list', async t => {
  const dir = await workspace(t);
  const { routes, dispose } = harness();
  t.after(dispose);
  const exported = await call(routes, 'POST', '/playbook/api/export', { cwd: dir });
  const raw = JSON.parse(await readFile(exported.json.file, 'utf8'));
  raw.playbooks = [{ id: 'x', title: 'x', body: '# x' }];
  const rejected = await call(routes, 'POST', '/playbook/api/import', {
    cwd: dir,
    text: JSON.stringify(raw),
    strategy: 'keep',
  });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.json.ok, false);
  assert.ok(Array.isArray(rejected.json.problems) && rejected.json.problems.length > 0);
});

test('the verify route stamps verified entries and reports broken ones', async t => {
  const dir = await workspace(t);
  const books = join(dir, '.dsh', 'playbooks');
  const present = join(dir, '.dsh', 'playbooks');
  const missing = join(dir, '.dsh', 'nowhere');
  await writePlaybook(books, normalizeEntry(
    { id: 'here', title: 'Here', status: 'draft', stats: { uses: 0, ok: 0, fail: 0 } },
    '# Here' + String.fromCharCode(10) + String.fromCharCode(10) + 'run `' + present + '`' + String.fromCharCode(10),
    join('/tmp', 'here.md'),
  ));
  await writePlaybook(books, normalizeEntry(
    { id: 'gone', title: 'Gone', status: 'draft', stats: { uses: 0, ok: 0, fail: 0 } },
    '# Gone' + String.fromCharCode(10) + String.fromCharCode(10) + 'run `' + missing + '`' + String.fromCharCode(10),
    join('/tmp', 'gone.md'),
  ));

  const { routes, dispose } = harness();
  t.after(dispose);
  const reply = await call(routes, 'POST', '/playbook/api/verify', { cwd: dir });
  assert.equal(reply.status, 200);
  const byId = new Map(reply.json.rows.map(row => [row.id, row]));
  assert.equal(byId.get('here').status, 'verified');
  assert.equal(byId.get('gone').status, 'broken');
  assert.ok(byId.get('here').verifiedAt !== '');
  assert.equal(byId.get('gone').verifiedAt, '');

  // The stamp is a claim about this machine, so it must land on disk.
  const stamped = await call(routes, 'GET', '/playbook/api/playbook?cwd=' + encodeURIComponent(dir) + '&id=here');
  assert.equal(stamped.json.verifiedAt, '2025-04-04T00:00:00.000Z');
});

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { apply } from '../lib/index.js';

let workdir;
let tools;
let exec;

before(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'playbook-tools-'));
  exec = { agent: { session: { header: { cwd: workdir } } } };
  tools = new Map();
  const ctx = {
    logger: { warn() {}, info() {}, debug() {} },
    on() {},
    effect(effect) {
      const dispose = effect();
      return typeof dispose === 'function' ? dispose : () => {};
    },
    get() {
      throw new Error('no such service');
    },
    inject() {},
    tools: { register(definition) { tools.set(definition.name, definition); return () => {}; } },
    systemPrompt: { section() { return () => {}; } },
    commands: { register() { return () => {}; } },
    skills: { registerProvider() { return () => {}; } },
  };
  apply(ctx, {});
  assert.ok(tools.has('playbook_save'));
  assert.ok(tools.has('playbook_feedback'));
});

after(async () => {
  await rm(workdir, { recursive: true, force: true });
});

function tool(name) {
  return tools.get(name);
}

function rendered(name, args, value) {
  return tool(name).output.render(args, value).map(block => block.text).join('\n');
}

test('same title is stored once and pointed at instead of copied', async () => {
  const first = await tool('playbook_save').execute(
    { title: 'Same title', whenToUse: 'when', steps: ['one'] },
    exec,
  );
  const second = await tool('playbook_save').execute(
    { title: 'SAME TITLE', whenToUse: 'when', steps: ['two'] },
    exec,
  );
  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  assert.equal(second.id, first.id);
  assert.match(rendered('playbook_save', {}, second), /同名/);
});

test('overwrite updates the existing entry instead of reporting a duplicate', async () => {
  const updated = await tool('playbook_save').execute(
    { title: 'Same title', whenToUse: 'when again', steps: ['three'], overwrite: true },
    exec,
  );
  assert.equal(updated.updated_existing, true);
  assert.equal(updated.duplicate, false);
});

test('a title with no ASCII falls back to a hashed id and still dedupes', async () => {
  const first = await tool('playbook_save').execute(
    { title: '中文标题只有汉字', whenToUse: 'when', steps: ['one'] },
    exec,
  );
  const second = await tool('playbook_save').execute(
    { title: '中文标题只有汉字', whenToUse: 'when', steps: ['two'] },
    exec,
  );
  assert.match(first.id, /^pb-/);
  assert.equal(second.duplicate, true);
  assert.equal(second.id, first.id);
});

test('a draft reused successfully twice is flagged for promotion', async () => {
  const created = await tool('playbook_save').execute(
    { title: 'promotion candidate', whenToUse: 'when', steps: ['one'] },
    exec,
  );
  const first = await tool('playbook_feedback').execute({ id: created.id, outcome: 'ok' }, exec);
  assert.equal(first.suggest_promote, false);
  const second = await tool('playbook_feedback').execute({ id: created.id, outcome: 'ok' }, exec);
  assert.equal(second.suggest_promote, true);
  assert.match(rendered('playbook_feedback', { outcome: 'ok' }, second), /转正/);

  await tool('playbook_promote').execute({ id: created.id, status: 'active' }, exec);
  const third = await tool('playbook_feedback').execute({ id: created.id, outcome: 'ok' }, exec);
  assert.equal(third.suggest_promote, false);
});

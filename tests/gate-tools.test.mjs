/**
 * Integration tests for the gate layer.
 *
 * `registerGates` is driven through a mock host context, so tool registration,
 * the `tools/pre-execute` guard and the prompt section can be exercised without
 * a running harness — the same code path the host runs at activation time.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { writeFileSync } from 'node:fs';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { HARD_LEVELS, LEVELS } from '../lib/gates.js';
import { DELIVERABLE_TOOLS, MAX_BOUNCES, registerGates } from '../lib/gate-tools.js';

const AGENT = { id: 'agent-1' };

function mockContext(services = {}) {
  const tools = new Map();
  const listeners = new Map();
  const sections = new Map();
  const warnings = [];
  const ctx = {
    logger: { warn: message => warnings.push(String(message)), info() {}, error() {} },
    get: key => services[key],
    effect(fn) {
      const dispose = fn();
      return typeof dispose === 'function' ? dispose : () => {};
    },
    on(event, listener) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return () => {};
    },
    systemPrompt: {
      section(section) {
        sections.set(section.name, section);
      },
    },
    tools: {
      register(definition) {
        tools.set(definition.name, definition);
        return () => {};
      },
    },
  };
  return { ctx, tools, listeners, sections, warnings };
}

/** A hard-ish task: D = 0.7, P = 0.5 → R = 0.6 → L2. */
const HARD_FACTORS = { touchSurface: 1, chainLength: 1, cognitiveLoad: 1, objectiveCheck: true };
/** D = 0.28 → R = 0.39 → L1. */
const SOFT_FACTORS = { touchSurface: 0.4, chainLength: 0.4, cognitiveLoad: 0.4, objectiveCheck: true };
const ITEMS = [
  { id: 'unit', check: '单测全绿', evidence: 'node --test 输出' },
  { id: 'docs', check: 'README 已更新', evidence: 'README 段落' },
];

function gateDeps(workspace, mock) {
  return {
    workspaceOf: () => workspace,
    playbookDirOf: () => join(workspace, '.dsh', 'playbooks'),
    gateDirName: '.dsh/gates',
    promptSectionOrder: 140,
    textBlock: text => [{ type: 'text', text }],
    nowIso: () => new Date().toISOString(),
    optionalService: (ctx, key) => ctx.get(key),
    logger: mock.ctx.logger,
  };
}

async function harness(services = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'playbook-gates-'));
  const mock = mockContext(services);
  const deps = gateDeps(workspace, mock);
  const sessions = registerGates(mock.ctx, deps);
  const tool = name => {
    const definition = mock.tools.get(name);
    assert.ok(definition !== undefined, `tool ${name} is registered`);
    return definition;
  };
  const call = (name, args, agent = AGENT) => tool(name).execute(args, { agent, signal: undefined });
  const guard = exec => mock.listeners.get('tools/pre-execute')[0](exec, async () => ({ kind: 'allow' }));
  const section = agent => mock.sections.get('playbook:gates').text({ agent });
  // The live session map is module-scoped: look this workspace's entry up by
  // its gate directory instead of taking the first value of the shared map.
  const session = () => sessions.get(join(workspace, '.dsh', 'gates'));
  return { workspace, mock, deps, sessions, session, tool, call, guard, section };
}

/** propose → confirm → start, i.e. an open gate of the expected level. */
async function openGate(services = {}, title = '集成测试闸门', factors = HARD_FACTORS, expectedLevel = 'L2') {
  const h = await harness(services);
  const proposed = await h.call('gate_propose', { title, items: ITEMS, factors });
  await h.call('gate_confirm', { id: proposed.id, user_confirmed: true });
  const started = await h.call('gate_start', { id: proposed.id, user_confirmed: true });
  assert.equal(started.level, expectedLevel);
  return { ...h, proposed, started };
}

test('registers the six gate tools, one guard and one section', async () => {
  const h = await harness();
  assert.deepEqual(
    [...h.mock.tools.keys()].sort(),
    ['gate_check', 'gate_confirm', 'gate_finish', 'gate_propose', 'gate_start', 'gate_status'],
  );
  assert.equal(h.mock.listeners.get('tools/pre-execute').length, 1);
  assert.ok(h.mock.sections.has('playbook:gates'));
  assert.equal(h.mock.sections.get('playbook:gates').order, 141);
  assert.deepEqual(DELIVERABLE_TOOLS, ['write', 'edit', 'present']);
  assert.deepEqual(LEVELS, ['L0', 'L1', 'L2', 'L3']);
  assert.equal(MAX_BOUNCES, 2);
  const status = await h.call('gate_status', {});
  assert.equal(typeof status, 'object');
});

test('gate_propose writes an unconfirmed gate and gate_start refuses it', async () => {
  const h = await harness();
  const proposed = await h.call('gate_propose', { title: '未确认闸门', items: ITEMS, factors: HARD_FACTORS });
  assert.equal(proposed.level, 'L2');
  assert.equal(proposed.updated_existing, false);
  assert.match(await readFile(proposed.file, 'utf8'), /confirmed_by_user: false/);
  await assert.rejects(() => h.call('gate_start', { id: proposed.id }), /not confirmed by the user yet/);
  assert.equal(h.session(), undefined);
});

test('gate_confirm needs an explicit yes when no question channel exists', async () => {
  const h = await harness();
  const proposed = await h.call('gate_propose', { title: '兜底确认', items: ITEMS, factors: HARD_FACTORS });
  await assert.rejects(() => h.call('gate_confirm', { id: proposed.id }), /user_confirmed must be true/);
  const confirmed = await h.call('gate_confirm', { id: proposed.id, user_confirmed: true });
  assert.equal(confirmed.confirmed_via, 'explicit-flag');
  assert.match(await readFile(confirmed.file, 'utf8'), /confirmed_by_user: true/);
});

test('gate_confirm asks the user through the native question channel', async () => {
  const asked = [];
  const h = await harness({
    userQuestions: {
      async ask(request) {
        asked.push(request);
        return { answers: [{ id: 'gate-confirm', selected: ['确认'] }] };
      },
    },
  });
  const proposed = await h.call('gate_propose', { title: '原生通道确认', items: ITEMS, factors: HARD_FACTORS });
  const confirmed = await h.call('gate_confirm', { id: proposed.id });
  assert.equal(confirmed.confirmed_via, 'user-question');
  assert.equal(asked.length, 1);
  assert.equal(asked[0].agent, AGENT);
  assert.equal(asked[0].questions[0].id, 'gate-confirm');
  assert.deepEqual(asked[0].questions[0].options.map(option => option.label), ['确认', '先不确认']);
  assert.match(asked[0].questions[0].detail, /unit/);
});

test('gate_confirm refuses when the user declines in the question channel', async () => {
  const h = await harness({
    userQuestions: { async ask() { return { answers: [{ id: 'gate-confirm', selected: ['先不确认'] }] }; } },
  });
  const proposed = await h.call('gate_propose', { title: '用户拒绝', items: ITEMS, factors: HARD_FACTORS });
  await assert.rejects(() => h.call('gate_confirm', { id: proposed.id, user_confirmed: true }), /did not confirm/);
  assert.match(await readFile(proposed.file, 'utf8'), /confirmed_by_user: false/);
});

test('gate_confirm falls back to the flag when the question channel throws', async () => {
  const h = await harness({
    userQuestions: { async ask() { throw new Error('CALLER_NOT_LIVE'); } },
  });
  const proposed = await h.call('gate_propose', { title: '通道失败', items: ITEMS, factors: HARD_FACTORS });
  const confirmed = await h.call('gate_confirm', { id: proposed.id, user_confirmed: true });
  assert.equal(confirmed.confirmed_via, 'explicit-flag');
  assert.match(h.mock.warnings.join('\n'), /gate confirmation question failed/);
});

test('gate_start activates the gate and switches on native plan mode', async () => {
  const planCalls = [];
  const h = await harness({
    planMode: {
      set(agent, active) {
        planCalls.push({ agent, active });
        return 'committed';
      },
    },
  });
  const proposed = await h.call('gate_propose', { title: '计划模式', items: ITEMS, factors: HARD_FACTORS });
  await h.call('gate_confirm', { id: proposed.id, user_confirmed: true });
  const started = await h.call('gate_start', { id: proposed.id, user_confirmed: true });
  assert.equal(started.plan_mode, 'committed');
  assert.deepEqual(planCalls, [{ agent: AGENT, active: true }]);
  assert.equal(started.items.length, 2);
  assert.equal(h.session().active, true);
});

test('gate_start survives a missing or throwing plan mode service', async () => {
  const noService = await harness();
  const first = await noService.call('gate_propose', { title: '无计划服务', items: ITEMS, factors: HARD_FACTORS });
  await noService.call('gate_confirm', { id: first.id, user_confirmed: true });
  assert.match((await noService.call('gate_start', { id: first.id, user_confirmed: true })).plan_mode, /^unavailable/);

  const throwing = await harness({ planMode: { set() { throw new Error('not live'); } } });
  const second = await throwing.call('gate_propose', { title: '计划服务报错', items: ITEMS, factors: HARD_FACTORS });
  await throwing.call('gate_confirm', { id: second.id, user_confirmed: true });
  assert.match((await throwing.call('gate_start', { id: second.id, user_confirmed: true })).plan_mode, /^failed: not live$/);
  assert.equal(throwing.session().active, true);
});

test('gate_propose persists the risk factors it scored with', async () => {
  const h = await harness();
  const proposed = await h.call('gate_propose', { title: '因子落盘', items: ITEMS, factors: HARD_FACTORS });
  const text = await readFile(proposed.file, 'utf8');
  assert.match(text, /touchSurface: 1/);
  assert.match(text, /chainLength: 1/);
  assert.match(text, /cognitiveLoad: 1/);
  assert.match(text, /objectiveCheck: true/);
  const status = await h.call('gate_status', {});
  assert.equal(status.gates[0].factors.touchSurface, 1);
  assert.equal(status.gates[0].factors.objectiveCheck, true);
});

test('gate_start asks the user to review the plan before activating', async () => {
  const asked = [];
  const h = await harness({
    userQuestions: {
      async ask(request) {
        asked.push(request);
        const id = request.questions[0].id;
        return { answers: [{ id, selected: [id === 'gate-start' ? '开始执行' : '确认'] }] };
      },
    },
  });
  const proposed = await h.call('gate_propose', { title: '执行前 review', items: ITEMS, factors: HARD_FACTORS });
  await h.call('gate_confirm', { id: proposed.id });
  const started = await h.call('gate_start', { id: proposed.id, plan: '先写代码再跑单测' });
  assert.equal(asked.length, 2, 'confirm and start both go through the channel');
  assert.equal(asked[1].questions[0].id, 'gate-start');
  assert.deepEqual(asked[1].questions[0].options.map(option => option.label), ['开始执行', '先改方案']);
  assert.match(asked[1].questions[0].detail, /先写代码再跑单测/);
  assert.match(asked[1].questions[0].detail, /unit/);
  assert.equal(started.reviewed_via, 'user-question');
  assert.equal(h.session().active, true);
});

test('gate_start refuses to activate when the user rejects the plan', async () => {
  const h = await harness({
    userQuestions: {
      async ask(request) {
        return { answers: [{ id: request.questions[0].id, selected: request.questions[0].id === 'gate-start' ? ['先改方案'] : ['确认'] }] };
      },
    },
  });
  const proposed = await h.call('gate_propose', { title: '方案被打回', items: ITEMS, factors: HARD_FACTORS });
  await h.call('gate_confirm', { id: proposed.id });
  await assert.rejects(() => h.call('gate_start', { id: proposed.id, plan: '原方案', user_confirmed: true }), /did not approve this plan/);
  assert.equal(h.session(), undefined);
});

test('the guard blocks the deliverable tools while the gate is open', async () => {
  const h = await openGate();
  for (const name of ['write', 'edit']) {
    const decision = await h.guard({ name, agent: AGENT, signal: undefined });
    assert.equal(decision.kind, 'deny', `${name} is blocked`);
    assert.match(decision.reason, /交付闸门「集成测试闸门」/);
    assert.match(decision.reason, /缺证据：unit, docs/);
    assert.match(decision.reason, /gate_check/);
  }
});

test('the guard lets unrelated tools through', async () => {
  const h = await openGate();
  for (const name of ['read', 'pwsh', 'playbook_search', 'gate_check']) {
    let nextCalled = 0;
    const decision = await h.mock.listeners.get('tools/pre-execute')[0]({ name, agent: AGENT }, async () => {
      nextCalled += 1;
      return { kind: 'allow' };
    });
    assert.deepEqual(decision, { kind: 'allow' });
    assert.equal(nextCalled, 1, `${name} reaches the registry`);
  }
});

test('the guard opens the breaker after MAX_BOUNCES and hands the call back to the user', async () => {
  const h = await openGate();
  const once = () => h.guard({ name: 'write', agent: AGENT });
  assert.equal((await once()).kind, 'deny');
  assert.equal((await once()).kind, 'deny');
  assert.deepEqual(await once(), { kind: 'allow' });
  assert.equal(h.session().breaker, true);
  assert.match(h.mock.warnings.join('\n'), /breaker open/);
  assert.match(h.section(AGENT), /熔断已触发/);
});

test('the guard stays out of L1 gates', async () => {
  const h = await harness();
  const proposed = await h.call('gate_propose', { title: '软闸门', items: ITEMS, factors: SOFT_FACTORS });
  await h.call('gate_confirm', { id: proposed.id, user_confirmed: true });
  const started = await h.call('gate_start', { id: proposed.id, user_confirmed: true });
  assert.equal(started.level, 'L1');
  assert.equal(HARD_LEVELS.includes('L1'), false);
  assert.deepEqual(await h.guard({ name: 'write', agent: AGENT }), { kind: 'allow' });
});

test('gate_finish(pass) refuses while evidence is missing', async () => {
  const h = await openGate();
  await assert.rejects(() => h.call('gate_finish', { outcome: 'pass' }), /cannot pass: missing evidence for \[unit, docs\]/);
  await h.call('gate_check', { item: 'unit', status: 'passed', command: 'node --test', exit_code: 0, output: '40 pass' });
  await assert.rejects(() => h.call('gate_finish', { outcome: 'pass' }), /missing evidence for \[docs\]/);
  await h.call('gate_check', { item: 'docs', status: 'failed', command: 'grep README', exit_code: 1, output: 'no section' });
  await assert.rejects(() => h.call('gate_finish', { outcome: 'pass' }), /failed items \[docs\]/);
});

test('gate_check + gate_finish(pass) records stats and closes the gate', async () => {
  const h = await openGate();
  const first = await h.call('gate_check', { item: 'unit', status: 'passed', command: 'node --test', exit_code: 0 });
  assert.deepEqual(first.missing, ['docs']);
  await h.call('gate_check', { item: 'docs', status: 'passed', command: 'grep README' });
  const finished = await h.call('gate_finish', { outcome: 'pass', note: '全绿' });
  assert.equal(finished.runs, 1);
  assert.equal(finished.passed, 1);
  assert.equal(finished.failed, 0);
  assert.equal(h.session().active, false);
  const text = await readFile(finished.file, 'utf8');
  assert.match(text, /passed: 1/);
  assert.match(text, /全绿/);
  // A passing gate is the one moment the evidence already exists in checked
  // form, so a draft must appear without any model work.
  const gateId = h.session().gate.id;
  assert.equal(finished.draft, `gate-${gateId}`);
  assert.equal(finished.draft_action, 'created');
  const draft = await readFile(join(h.workspace, '.dsh', 'playbooks', `${finished.draft}.md`), 'utf8');
  assert.match(draft, /status: "draft"/);
  assert.match(draft, /单测全绿 —— 验证：`node --test`/);
  assert.match(draft, /README 已更新 —— 验证：`grep README`/);
  assert.match(draft, /## SOP/);
  assert.match(draft, /## 验证/);
  assert.deepEqual(await h.guard({ name: 'write', agent: AGENT }), { kind: 'allow' });
});

test('a second pass refreshes the same draft and never overwrites a promoted one', async () => {
  const h = await openGate();
  await h.call('gate_check', { item: 'unit', status: 'passed', command: 'node --test', exit_code: 0 });
  await h.call('gate_check', { item: 'docs', status: 'passed', command: 'grep README', exit_code: 0 });
  const first = await h.call('gate_finish', { outcome: 'pass' });
  assert.equal(first.draft_action, 'created');

  // promote it by hand, then run the gate again: the machine draft must not
  // clobber what a person already curated.
  const playbookDir = join(h.workspace, '.dsh', 'playbooks');
  const promoted = await readFile(join(playbookDir, `${first.draft}.md`), 'utf8');
  writeFileSync(join(playbookDir, `${first.draft}.md`), promoted.replace('status: "draft"', 'status: "active"'));

  await h.call('gate_start', { id: h.proposed.id, user_confirmed: true });
  await h.call('gate_check', { item: 'unit', status: 'passed', command: 'node --test', exit_code: 0 });
  await h.call('gate_check', { item: 'docs', status: 'passed', command: 'grep README', exit_code: 0 });
  const second = await h.call('gate_finish', { outcome: 'pass' });
  assert.equal(second.draft_action, 'kept');
  assert.match(await readFile(join(playbookDir, `${first.draft}.md`), 'utf8'), /status: "active"/);
});

test('gate_finish(fail) counts a failure and gate_finish(exempt) does not', async () => {
  const failing = await openGate();
  const failed = await failing.call('gate_finish', { outcome: 'fail', note: '缺证据', findings: ['没用真实命令'] });
  assert.equal(failed.runs, 1);
  assert.equal(failed.failed, 1);
  assert.match(await readFile(failed.file, 'utf8'), /问题：没用真实命令/);

  const exempted = await openGate({}, '豁免闸门');
  const exempt = await exempted.call('gate_finish', { outcome: 'exempt', note: '用户说这次不用' });
  assert.equal(exempt.runs, 0);
  assert.equal(exempt.failed, 0);
  assert.match(await readFile(exempt.file, 'utf8'), /exempt/);
});

test('the gate section broadcasts the open gate and then falls silent', async () => {
  const h = await openGate();
  const open = h.section(AGENT);
  assert.match(open, /【交付闸门】已激活「集成测试闸门」/);
  assert.match(open, /未完成检查项：unit, docs/);
  assert.match(open, /write\/edit\/present 会被硬拦截/);
  await h.call('gate_check', { item: 'unit', status: 'passed' });
  await h.call('gate_check', { item: 'docs', status: 'passed' });
  assert.match(h.section(AGENT), /必过项证据已齐/);
  await h.call('gate_finish', { outcome: 'pass' });
  assert.equal(h.section(AGENT), '');
});

test('the gate section names failed items instead of announcing the gate is ready', async () => {
  const h = await openGate();
  await h.call('gate_check', { item: 'unit', status: 'passed' });
  await h.call('gate_check', { item: 'docs', status: 'failed', command: 'grep README', exit_code: 1, output: '缺一节' });
  const text = h.section(AGENT);
  assert.match(text, /⚠ 必过项证据为 failed：docs/);
  assert.doesNotMatch(text, /必过项证据已齐/);
  await assert.rejects(() => h.call('gate_finish', { outcome: 'pass' }), /failed items \[docs\]/);
});

test('the guard degrades to allow + warning when its own state is broken', async () => {
  const h = await openGate();
  const broken = { name: 'write', get agent() { throw new Error('boom'); } };
  assert.deepEqual(await h.guard(broken), { kind: 'allow' });
  assert.match(h.mock.warnings.join('\n'), /gate guard failed, allowing the call: boom/);
  assert.match(h.section(AGENT), /⚠ 闸门守护自身出错/);
});

/** Every factor maxed + irreversible: D = 1.0, P = 0.5 → R = 0.75 → L3. */
const L3_FACTORS = { touchSurface: 1, chainLength: 1, cognitiveLoad: 1, irreversible: true, objectiveCheck: true };
const VERIFIER = { id: 'agent-2' };

test('L3 refuses to pass until another agent records the evidence itself', async () => {
  const h = await openGate({}, 'L3 闸门', L3_FACTORS, 'L3');
  await h.call('gate_check', { item: 'docs', status: 'passed', command: 'grep README', exit_code: 0 });
  const own = await h.call('gate_check', { item: 'unit', status: 'passed', command: 'node --test', exit_code: 0 });
  assert.equal(own.verifier, 'agent-1');
  assert.equal(own.independent, false);
  assert.match(h.section(AGENT), /L3 需要独立验证者/);
  await assert.rejects(() => h.call('gate_finish', { outcome: 'pass' }), /L3 requires an independent verifier/);

  const independent = await h.call(
    'gate_check',
    { item: 'unit', status: 'passed', command: 'node --test', exit_code: 0, output: '复跑 62 pass' },
    VERIFIER,
  );
  assert.equal(independent.verifier, 'agent-2');
  assert.equal(independent.independent, true);
  assert.match(h.section(AGENT), /L3 独立验证已覆盖：unit/);

  await assert.rejects(() => h.call('gate_finish', { outcome: 'pass' }, VERIFIER), /only the agent that started the gate/);
  const finished = await h.call('gate_finish', { outcome: 'pass', note: '独立复跑通过' });
  assert.deepEqual(finished.independent, ['unit']);
  assert.equal(finished.passed, 1);
  assert.match(await readFile(finished.file, 'utf8'), /独立复跑通过/);
});

test('one workspace, one gate: a subagent in the same workspace is gated too', async () => {
  const h = await openGate();
  const decision = await h.guard({ name: 'write', agent: VERIFIER });
  assert.equal(decision.kind, 'deny');
  assert.match(decision.reason, /尚未通过，已拦截 `write`/);
  const sub = await h.call('gate_check', { item: 'unit', status: 'passed', command: 'node --test', exit_code: 0 }, VERIFIER);
  assert.equal(sub.independent, true);
  assert.deepEqual(sub.missing, ['docs']);
});

test('re-applying the plugin keeps an in-flight gate session (0.14.1)', async () => {
  const h = await openGate();
  assert.equal(h.session().active, true);

  // The host re-runs `apply` on set_bundle off/on and on remove+install, but
  // Node keeps the module instance, so the session map must be module-scoped.
  const reapplied = mockContext();
  const sessions = registerGates(reapplied.ctx, gateDeps(h.workspace, reapplied));
  assert.equal(sessions, h.sessions, 'the session map survives a re-apply');

  const guard = reapplied.listeners.get('tools/pre-execute')[0];
  const denied = await guard({ name: 'edit', agent: AGENT }, async () => ({ kind: 'allow' }));
  assert.equal(denied.kind, 'deny');
  assert.match(denied.reason, /尚未通过，已拦截 `edit`/);

  const status = await reapplied.tools.get('gate_status').execute({}, { agent: AGENT });
  assert.equal(status.active_id, h.proposed.id);
  assert.deepEqual(status.missing, ['unit', 'docs']);
});

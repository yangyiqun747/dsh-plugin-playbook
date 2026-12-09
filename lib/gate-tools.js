/**
 * Delivery gates: tools, enforcement and status broadcasting.
 *
 * Reuses native harness mechanisms instead of inventing them:
 *
 *   - `tools/pre-execute` (waterfall, pure data) hard-blocks the tools that
 *     actually produce a deliverable while a confirmed L2+ gate is open,
 *   - `ctx.userQuestions.ask` is the one channel that reaches the human, so both
 *     "confirm this gate definition" and "review this plan before execution"
 *     are asked through it (same service the built-in `ask_user_question` uses);
 *     the caller can never self-approve,
 *   - `ctx.planMode.set(agent, true)` is attempted on top of that, but only as a
 *     best-effort extra - the first live run showed it is not reachable from a
 *     plugin context (`ctx.get('planMode')` returned nothing),
 *   - `ctx.systemPrompt.section` broadcasts the open gate every step.
 *
 * Gate state is keyed by **workspace**, not by the agent that opened it, so an
 * independent agent (the native `subagent` tool) lands on the same session and
 * can record its own evidence. `gate_finish(pass)` at `L3` refuses to pass
 * unless at least one required item was recorded by an agent other than the one
 * that started the gate - the caller cannot certify itself.
 *
 * No `@deepseek-ai/*` import is needed anywhere here, which matters because this
 * plugin is installed as a link to a working copy outside the profile.
 *
 * @module playbook/gate-tools
 */
import {
  DEFAULT_GATE_DIR,
  HARD_LEVELS,
  LEVELS,
  assess,
  failedEvidence,
  gateDir,
  gateMatches,
  listGates,
  missingEvidence,
  nextGateStats,
  normalizeFactors,
  summarizeGate,
  withItems,
  writeGate,
} from './gates.js';
import { draftFromGate } from './gate-draft.js';
import { freeId, slugify } from './store.js';

/** Tools that create the deliverable a gate is supposed to qualify. */
export const DELIVERABLE_TOOLS = ['write', 'edit', 'present'];

/** How many times one gate may bounce a tool call before the breaker opens. */
export const MAX_BOUNCES = 2;

/**
 * Per-workspace gate session state (in memory).
 *
 * Keyed by gate directory so every agent working in the same workspace - the
 * root agent and any subagent it dispatches - shares one gate session.
 *
 * The live map is created once at module scope, because re-applying the plugin
 * (`set_bundle` off/on, `remove_bundle` + `install_bundle`) re-runs `apply`
 * without re-importing the module: a map allocated inside `registerGates` would
 * drop every recorded evidence of an in-flight gate on each toggle.
 */
export function createGateSessions() {
  return new Map();
}

/** The one session map this module instance keeps, shared by every re-apply. */
const gateSessions = createGateSessions();

function keyOf(agent) {
  const id = agent?.id;
  return id === undefined || id === null ? 'shared' : String(id);
}

/** Required check items of a gate. */
function requiredItems(gate) {
  return (gate?.items ?? []).filter(item => item.required !== false);
}

/**
 * Required items verified by an agent other than the one that opened the gate.
 * Used only at `L3`.
 */
export function independentPasses(gate, session) {
  const root = session?.rootAgentId ?? '';
  const records = session?.independent;
  if (records === undefined) return [];
  return requiredItems(gate).filter(item => {
    const record = records.get(item.id);
    return record !== undefined && record.status === 'passed' && record.verifier !== root;
  });
}

function itemId(item, index) {
  const given = String(item?.id ?? '').trim();
  if (/^[A-Za-z0-9._-]+$/.test(given)) return given;
  const derived = slugify(item?.check ?? '');
  return derived.startsWith('pb-') ? `item-${index + 1}` : derived;
}

function normalizeItems(items) {
  return (items ?? []).map((item, index) => ({
    id: itemId(item, index),
    required: item?.required !== false,
    check: String(item?.check ?? '').trim(),
    evidence: String(item?.evidence ?? '').trim(),
  })).filter(item => item.check !== '');
}

/**
 * Ask the user one structured question through the native question service.
 *
 * Reuses `ctx.userQuestions.ask` — the same channel the built-in
 * `ask_user_question` tool uses — so the plugin can never self-approve anything.
 *
 * @returns {Promise<true|false|undefined>} `true` when the user approved,
 *   `false` when the user declined, `undefined` when the native channel is not
 *   available (the caller then falls back to an explicit flag).
 */
async function runGateQuestion(ctx, deps, exec, spec) {
  const questions = deps.optionalService(ctx, 'userQuestions');
  if (questions === undefined || typeof questions.ask !== 'function') return undefined;
  if (exec?.agent === undefined) return undefined;
  try {
    const answer = await questions.ask({
      agent: exec.agent,
      signal: exec.signal,
      questions: [
        {
          id: spec.id,
          header: spec.header,
          question: spec.question,
          detail: spec.detail,
          options: spec.options,
        },
      ],
    });
    const answers = answer?.answers ?? [];
    const selected = answers.flatMap(item => item.selected ?? []);
    if (selected.includes(spec.approve)) return true;
    if (selected.length > 0) return false;
    const custom = String(answers[0]?.custom ?? '').trim();
    if (custom === '') return false;
    return /^(确认|同意|好|可以|开始|yes|y|ok)/i.test(custom);
  } catch (error) {
    deps.logger?.warn?.(`playbook: ${spec.label} question failed, falling back to the explicit flag: ${String(error?.message ?? error)}`);
    return undefined;
  }
}

/** Ask the user to confirm a gate definition (definition changes need consent). */
function askUserToConfirm(ctx, deps, exec, gate) {
  return runGateQuestion(ctx, deps, exec, {
    id: 'gate-confirm',
    label: 'gate confirmation',
    header: '交付闸门确认',
    question: `把「${gate.title}」确认为 ${gate.level} 交付闸门？确认后同类任务交付前必须逐项通过，未通过时 write/edit/present 会被拦截。`,
    detail: (gate.items ?? []).map(item => `${item.required ? '[必]' : '[选]'} ${item.id}: ${item.check}`).join('\n'),
    options: [
      { label: '确认', description: '写入 .dsh/gates/，对同类任务生效' },
      { label: '先不确认', description: '保持未确认，不拦截任何动作' },
    ],
    approve: '确认',
  });
}

/** Ask the user to review the plan before execution starts. */
function askUserToStart(ctx, deps, exec, gate, plan) {
  const items = (gate.items ?? []).map(item => `${item.required ? '[必]' : '[选]'} ${item.id}: ${item.check}`);
  return runGateQuestion(ctx, deps, exec, {
    id: 'gate-start',
    label: 'gate start',
    header: '执行前 review',
    question: `准备按下面的方案开始执行「${gate.title}」(${gate.level})，确认开始吗？`,
    detail: [plan === '' ? '（本次没有给出方案摘要）' : `方案：\n${plan}`, '', '交付前必须逐项过的检查：', ...items].join('\n'),
    options: [
      { label: '开始执行', description: '启用闸门并按方案执行' },
      { label: '先改方案', description: '不启用闸门，改完方案再重来' },
    ],
    approve: '开始执行',
  });
}

/**
 * Best-effort attempt to put the run into the native plan mode.
 *
 * The pre-execution review itself is delivered by `askUserToStart` (it reuses
 * the proven native question channel), so plan mode is only an extra. The
 * returned string is deliberately diagnostic: the first live run reported a bare
 * `unavailable`, which was not enough to tell "service missing" from "wrong
 * shape", so every branch now explains itself.
 */
function setPlanMode(ctx, exec) {
  const lookup = () => {
    try {
      return { service: ctx.get('planMode'), error: undefined };
    } catch (error) {
      return { service: undefined, error: String(error?.message ?? error) };
    }
  };
  const { service, error } = lookup();
  if (error !== undefined) return `unavailable: ctx.get("planMode") threw ${error}`;
  if (service === undefined || service === null) return 'unavailable: ctx.get("planMode") returned nothing';
  if (typeof service.set !== 'function') {
    const keys = Object.keys(service).slice(0, 8).join(', ');
    return `unavailable: planMode.set is not a function (keys: ${keys === '' ? 'none' : keys})`;
  }
  if (exec?.agent === undefined) return 'skipped: no agent on this execution';
  try {
    return String(service.set(exec.agent, true));
  } catch (error2) {
    return `failed: ${String(error2?.message ?? error2)}`;
  }
}

/**
 * Register the gate tools, the pre-execute guard and the prompt section.
 *
 * @param ctx host plugin context
 * @param deps `{ workspaceOf, gateDirName, promptSectionOrder, textBlock, nowIso, optionalService }`
 */
export function registerGates(ctx, deps) {
  const sessions = gateSessions;
  const dirOf = agent => gateDir(deps.workspaceOf(agent), deps.gateDirName ?? DEFAULT_GATE_DIR);

  const findGate = async (dir, id) => {
    const { gates } = await listGates(dir);
    return gates.find(gate => gate.id === id);
  };

  /** The gate session of the workspace this agent works in, if any. */
  const sessionFor = agent => sessions.get(dirOf(agent));

  // -------------------------------------------------------------------
  // Enforcement: block the deliverable-producing tools of an open gate.
  // -------------------------------------------------------------------
  /** Non-fatal facts the guard wants to surface (breaker tripped, guard error). */
  const details = { breaker: false, error: undefined };

  const guard = async (exec, next) => {
    const allow = () => (typeof next === 'function' ? next() : { kind: 'allow' });
    try {
      const session = sessionFor(exec?.agent);
      if (session === undefined || session.active !== true) return allow();
      const gate = session.gate;
      if (gate === undefined || gate.confirmedByUser !== true) return allow();
      if (HARD_LEVELS.includes(gate.level) !== true) return allow();
      if (DELIVERABLE_TOOLS.includes(String(exec?.name)) !== true) return allow();
      if (session.bounces >= MAX_BOUNCES) {
        session.breaker = true;
        details.breaker = true;
        deps.logger?.warn?.(`playbook: gate ${gate.id} breaker open after ${session.bounces} bounces - allowing ${exec?.name}`);
        return allow();
      }
      session.bounces += 1;
      const missing = missingEvidence(gate, session.evidence);
      const failed = failedEvidence(gate, session.evidence);
      return {
        kind: 'deny',
        reason: [
          `交付闸门「${gate.title}」(${gate.id}, ${gate.level}) 尚未通过，已拦截 \`${exec?.name}\`。`,
          missing.length > 0 ? `缺证据：${missing.join(', ')}` : '',
          failed.length > 0 ? `证据为失败：${failed.join(', ')}` : '',
          '请用 `gate_check` 逐项记录客观证据（命令 + 退出码 + 输出摘要），全部就绪后用 `gate_finish(outcome="pass")`。',
          '这次确实用不上闸门时，先问用户，再用 `gate_finish(outcome="exempt")` 放行（豁免不计入统计）。',
        ].filter(line => line !== '').join('\n'),
      };
    } catch (error) {
      details.error = String(error?.message ?? error);
      deps.logger?.warn?.(`playbook: gate guard failed, allowing the call: ${details.error}`);
      return allow();
    }
  };

  // -------------------------------------------------------------------
  // Tools
  // -------------------------------------------------------------------
  const tool = (definition, render) => ({
    ...definition,
    output: { schema: definition.output.schema, render: (args, value) => deps.textBlock(render(args, value)) },
  });

  const definitions = [
    tool({
      name: 'gate_status',
      description: '查看交付闸门：本会话是否有已激活闸门、工作区里已确认/待确认的闸门清单及其历史通过率。开始一个可能做过同类的任务前先看这里，命中后 gate_start 激活。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', description: '只看某一条闸门的详情。' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['dir', 'active_id', 'active_level', 'missing', 'gates'],
          properties: {
            dir: { type: 'string' },
            active_id: { type: 'string' },
            active_level: { type: 'string' },
            missing: { type: 'array', items: { type: 'string' } },
            gates: { type: 'array', items: { type: 'object', additionalProperties: true } },
          },
        },
      },
      async execute(args, exec) {
        const dir = dirOf(exec.agent);
        const { gates, errors } = await listGates(dir);
        // Sessions are keyed by gate directory, not by agent id: a subagent in
        // the same workspace must see the gate its root opened (0.14.1).
        const session = sessionFor(exec.agent);
        const active = session?.active === true ? session.gate : undefined;
        const selected = typeof args.id === 'string' && args.id.trim() !== ''
          ? gates.filter(gate => gate.id === args.id.trim())
          : gates;
        if (errors.length > 0) ctx.logger?.warn?.(`playbook: ${errors.length} unreadable gate file(s) in ${dir}`);
        return {
          dir,
          active_id: active?.id ?? '',
          active_level: active?.level ?? '',
          missing: active === undefined ? [] : missingEvidence(active, session.evidence),
          gates: selected.map(gate => summarizeGate(gate)),
        };
      },
    }, (args, value) => {
      const lines = [`闸门目录：${value.dir}`];
      if (value.active_id !== '') {
        lines.push(`本会话已激活：\`${value.active_id}\` (${value.active_level})`);
        lines.push(`未完成检查项：${value.missing.length === 0 ? '（无，可 gate_finish(outcome="pass")）' : value.missing.join(', ')}`);
      } else {
        lines.push('本会话还没有激活闸门。');
      }
      if (value.gates.length === 0) {
        lines.push('工作区里还没有闸门定义。同类任务重复做过 ≥3 次后，用 gate_propose 提议一条，请用户确认。');
      } else {
        lines.push('工作区闸门：');
        for (const gate of value.gates) {
          lines.push(`- ${gate.id} · ${gate.title} · ${gate.level} · ${gate.confirmed_by_user ? '已确认' : '待用户确认'} · 通过 ${gate.stats.passed}/${gate.stats.runs}（返工 ${gate.stats.reworks}）· R=${gate.assessment.risk} (D=${gate.assessment.difficulty} P=${gate.assessment.success})`);
          for (const item of gate.items) lines.push(`    - ${item.required ? '[必]' : '[选]'} ${item.id}: ${item.check}`);
        }
      }
      return lines.join('\n');
    }),

    tool({
      name: 'gate_propose',
      description: '为某一类任务提议一条交付闸门（检查项 + 客观证据要求），写成待用户确认的草稿。等级由风险分自动算出。不要自己确认——必须把结果拿给用户 review。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'items'],
        properties: {
          title: { type: 'string', description: '闸门标题，通常与对应 playbook 同名。' },
          when: { type: 'string', description: '什么时候该启用这条闸门（同类任务的判定依据）。' },
          items: {
            type: 'array',
            minItems: 1,
            description: '检查项。required 项必须有客观证据才能放行。',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['check'],
              properties: {
                id: { type: 'string', description: 'ASCII 短 id，便于引用。缺省时由 check 推导。' },
                check: { type: 'string', description: '要满足什么。' },
                evidence: { type: 'string', description: '什么算证据：命令、退出码、输出摘要。' },
                required: { type: 'boolean', description: '默认 true。' },
              },
            },
          },
          tags: { type: 'array', items: { type: 'string' }, description: '适用标签，用于同类任务匹配。' },
          sources: { type: 'array', items: { type: 'string' }, description: '这条闸门从哪来，如 playbook:dsh-host。' },
          factors: {
            type: 'object',
            additionalProperties: false,
            description: '风险因子（0..1）：改动面 / 链路长度 / 认知密度 / 是否不可逆 / 是否有客观验证手段。',
            properties: {
              touchSurface: { type: 'number' },
              chainLength: { type: 'number' },
              cognitiveLoad: { type: 'number' },
              irreversible: { type: 'boolean' },
              objectiveCheck: { type: 'boolean' },
            },
          },
          level: { type: 'string', enum: LEVELS, description: '强制等级，覆盖风险分结果。' },
          overwrite: { type: 'boolean', description: 'true 时原地更新同名闸门（会重置确认状态）。' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'title', 'level', 'risk', 'difficulty', 'success', 'file', 'updated_existing'],
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
            level: { type: 'string' },
            risk: { type: 'number' },
            difficulty: { type: 'number' },
            success: { type: 'number' },
            file: { type: 'string' },
            updated_existing: { type: 'boolean' },
          },
        },
      },
      async execute(args, exec) {
        const title = String(args.title ?? '').trim();
        if (title === '') throw new Error('title must be a non-empty string');
        const items = normalizeItems(args.items);
        if (items.length === 0) throw new Error('items must contain at least one check');
        const dir = dirOf(exec.agent);
        const slug = slugify(title);
        const { gates } = await listGates(dir);
        const taken = new Set(gates.map(gate => gate.id));
        const overwrite = args.overwrite === true && taken.has(slug);
        const id = overwrite ? slug : freeId(slug, taken);
        const existing = overwrite ? await findGate(dir, id) : undefined;
        const assessment = assess({ factors: args.factors ?? {}, stats: existing?.stats ?? {} });
        const level = LEVELS.includes(args.level) ? args.level : assessment.level;
        const now = deps.nowIso();
        const gate = withItems({
          id,
          title,
          level,
          confirmedByUser: false,
          confirmedAt: '',
          updated: now,
          applies: { tags: (args.tags ?? []).map(String).filter(tag => tag !== '') },
          sources: (args.sources ?? []).map(String).filter(source => source !== ''),
          factors: normalizeFactors(args.factors),
          stats: existing?.stats ?? { runs: 0, passed: 0, failed: 0, reworks: 0 },
          history: [
            ...(existing?.history ?? []),
            `${now} 提议（未确认）· 风险 ${assessment.risk} → ${level}`,
          ],
          when: String(args.when ?? '').trim(),
        }, items);
        const file = await writeGate(dir, gate);
        return {
          id,
          title,
          level,
          risk: assessment.risk,
          difficulty: assessment.difficulty,
          success: assessment.success,
          file,
          updated_existing: overwrite,
        };
      },
    }, (args, value) => [
      `已提议闸门「${value.title}」(id: \`${value.id}\`, ${value.level})`,
      `风险分解：D=${value.difficulty} · P=${value.success} · R=${value.risk} → ${value.level}`,
      value.file,
      '它现在是**未确认**状态：不会被启用，也不会拦截任何动作。',
      '请把检查项和等级拿给用户 review，得到明确同意后再调用 `gate_confirm`。',
    ].join('\n')),

    tool({
      name: 'gate_confirm',
      description: '把用户对闸门的确认写进文件。会通过原生提问通道直接问用户；只有用户本人同意才会写入。用户明确说过「确认」时也可以直接调用，但 user_confirmed 只是声明，通道可用时用户仍会被问一次。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: {
          id: { type: 'string', description: '闸门 id。' },
          user_confirmed: { type: 'boolean', description: '仅在原生提问通道不可用时作为兜底：声明用户已明确同意。' },
          level: { type: 'string', enum: LEVELS, description: '用户改过等级时填这里。' },
          note: { type: 'string', description: '用户对检查项的调整说明。' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'level', 'file', 'confirmed_via'],
          properties: {
            id: { type: 'string' },
            level: { type: 'string' },
            file: { type: 'string' },
            confirmed_via: { type: 'string' },
          },
        },
      },
      async execute(args, exec) {
        const id = String(args.id ?? '').trim();
        if (id === '') throw new Error('id must be a non-empty string');
        const dir = dirOf(exec.agent);
        const gate = await findGate(dir, id);
        if (gate === undefined) throw new Error(`no gate "${id}" in ${dir}`);
        const asked = await askUserToConfirm(ctx, deps, exec, gate);
        const confirmedVia = asked === undefined ? 'explicit-flag' : 'user-question';
        const approved = asked === undefined ? args.user_confirmed === true : asked === true;
        if (approved !== true) {
          throw new Error(
            asked === false
              ? `the user did not confirm gate "${id}" - leave it unconfirmed`
              : 'user_confirmed must be true, or the native question channel must be available so the user can approve directly',
          );
        }
        const now = deps.nowIso();
        gate.confirmedByUser = true;
        gate.confirmedAt = now;
        if (LEVELS.includes(args.level)) gate.level = args.level;
        gate.updated = now;
        gate.history = [...gate.history, `${now} 用户已确认（${confirmedVia}）· ${gate.level}${typeof args.note === 'string' && args.note !== '' ? ` · ${args.note}` : ''}`];
        gate.body = undefined;
        const file = await writeGate(dir, gate);
        return { id: gate.id, level: gate.level, file, confirmed_via: confirmedVia };
      },
    }, (args, value) => `闸门 \`${value.id}\` 已确认为 ${value.level}（确认来源：${value.confirmed_via}）：${value.file}\n此后 gate_start 启用它时，L2+ 会拦截 write/edit/present 直到闸门通过。`),

    tool({
      name: 'gate_start',
      description: '为一个同类任务启用闸门：先把本次方案交给用户 review（原生提问通道），用户同意后才激活闸门。激活后 L2+ 会拦截 write/edit/present 直到逐项通过。只在确实命中同类闸门、且已经想好方案时调用。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', description: '闸门 id。留空则按 tags/query 匹配最相关的一条。' },
          tags: { type: 'array', items: { type: 'string' }, description: '本次任务的标签，用于匹配。' },
          query: { type: 'string', description: '本次任务的关键词，用于匹配。' },
          plan: { type: 'string', description: '本次打算怎么做（要改什么、用什么命令验证）。会原样展示给用户 review。' },
          user_confirmed: { type: 'boolean', description: '仅在原生提问通道不可用时作为兜底：声明用户已 review 并同意开始。' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'title', 'level', 'dir', 'plan_mode', 'reviewed_via', 'items'],
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
            level: { type: 'string' },
            dir: { type: 'string' },
            plan_mode: { type: 'string' },
            reviewed_via: { type: 'string' },
            items: { type: 'array', items: { type: 'object', additionalProperties: true } },
          },
        },
      },
      async execute(args, exec) {
        const dir = dirOf(exec.agent);
        const { gates } = await listGates(dir);
        const wanted = String(args.id ?? '').trim();
        let gate;
        if (wanted !== '') {
          gate = gates.find(candidate => candidate.id === wanted);
          if (gate === undefined) throw new Error(`no gate "${wanted}" in ${dir}`);
        } else {
          const scored = gates
            .map(candidate => ({ gate: candidate, score: gateMatches(candidate, { tags: args.tags ?? [], query: args.query ?? '' }) }))
            .filter(item => item.score > 0)
            .sort((left, right) => right.score - left.score);
          gate = scored[0]?.gate;
          if (gate === undefined) {
            throw new Error(`no gate matched in ${dir} — run gate_status, or propose one with gate_propose first`);
          }
        }
        if (gate.confirmedByUser !== true) {
          throw new Error(`gate "${gate.id}" is not confirmed by the user yet — call gate_confirm after the user approves it`);
        }
        const plan = typeof args.plan === 'string' ? args.plan.trim() : '';
        const reviewed = await askUserToStart(ctx, deps, exec, gate, plan);
        if (reviewed === false) {
          throw new Error('the user did not approve this plan - revise it, then call gate_start again');
        }
        const reviewedVia = reviewed === undefined ? 'explicit-flag' : 'user-question';
        if (reviewed === undefined && args.user_confirmed !== true) {
          throw new Error('user_confirmed must be true, or the native question channel must be available so the user can review the plan before execution');
        }
        sessions.set(dir, {
          active: true,
          gate,
          evidence: new Map(),
          independent: new Map(),
          rootAgentId: keyOf(exec.agent),
          bounces: 0,
          breaker: false,
        });
        details.breaker = false;
        details.error = undefined;
        return {
          id: gate.id,
          title: gate.title,
          level: gate.level,
          dir,
          plan_mode: setPlanMode(ctx, exec),
          reviewed_via: reviewedVia,
          items: summarizeGate(gate).items,
        };
      },
    }, (args, value) => [
      `已启用闸门「${value.title}」(${value.id}, ${value.level})，方案已过用户 review（${value.reviewed_via}）。`,
      `plan mode：${value.plan_mode}`,
      '检查项（交付前逐项 gate_check）：',
      ...value.items.map(item => `- ${item.required ? '[必]' : '[选]'} ${item.id}: ${item.check}`),
      value.level === 'L3' ? 'L3：至少一个必过项必须由**别的 agent**（派个原生 subagent 复跑验证命令）自己调 gate_check 记录，你记的不算数。' : '',
      '闸门通过前，write/edit/present 会被拦截；连续被拦 2 次后熔断放行并把判断权交回用户。',
    ].filter(line => line !== '').join('\n')),

    tool({
      name: 'gate_check',
      description: '为闸门的一项记录客观证据（命令 + 退出码 + 输出摘要）。自评不算证据，必须有可复核的执行结果。证据会记下记录人：L3 闸门要求至少一个必过项由别的 agent（原生 subagent）记录。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['item', 'status'],
        properties: {
          item: { type: 'string', description: '检查项 id。' },
          status: { type: 'string', enum: ['passed', 'failed'], description: '这一项过没过。' },
          command: { type: 'string', description: '验证命令（客观证据）。' },
          exit_code: { type: 'integer', description: '退出码。' },
          output: { type: 'string', description: '输出摘要，别贴全文。' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['gate', 'item', 'status', 'verifier', 'independent', 'missing', 'failed'],
          properties: {
            gate: { type: 'string' },
            item: { type: 'string' },
            status: { type: 'string' },
            verifier: { type: 'string' },
            independent: { type: 'boolean' },
            missing: { type: 'array', items: { type: 'string' } },
            failed: { type: 'array', items: { type: 'string' } },
          },
        },
      },
      async execute(args, exec) {
        const session = sessionFor(exec.agent);
        if (session === undefined || session.active !== true) {
          throw new Error('no gate is active in this session — run gate_start first');
        }
        const item = String(args.item ?? '').trim();
        if (session.gate.items.some(candidate => candidate.id === item) !== true) {
          throw new Error(`gate "${session.gate.id}" has no check item "${item}"`);
        }
        if (args.status !== 'passed' && args.status !== 'failed') {
          throw new Error('status must be "passed" or "failed"');
        }
        const verifier = keyOf(exec.agent);
        const record = {
          status: args.status,
          command: String(args.command ?? ''),
          exit_code: Number.isFinite(args.exit_code) ? Math.floor(args.exit_code) : undefined,
          output: String(args.output ?? ''),
          verifier,
          at: deps.nowIso(),
        };
        session.evidence.set(item, record);
        // An agent other than the one that opened the gate counts as independent
        // evidence, which is what L3 demands.
        if (verifier !== session.rootAgentId) session.independent.set(item, record);
        return {
          gate: session.gate.id,
          item,
          status: args.status,
          verifier,
          independent: session.independent.has(item),
          missing: missingEvidence(session.gate, session.evidence),
          failed: failedEvidence(session.gate, session.evidence),
        };
      },
    }, (args, value) => [
      `闸门 \`${value.gate}\` 检查项 \`${value.item}\` → ${value.status}（记录人：${value.verifier}${value.independent ? '，独立验证' : ''}）`,
      `未记录：${value.missing.length === 0 ? '（无）' : value.missing.join(', ')}`,
      `证据为失败：${value.failed.length === 0 ? '（无）' : value.failed.join(', ')}`,
      value.missing.length === 0 && value.failed.length === 0
        ? '必过项已齐备，可以 gate_finish(outcome="pass")。'
        : '继续补证据；确实过不去就 gate_finish(outcome="fail") 记录失败。',
    ].join('\n')),

    tool({
      name: 'gate_finish',
      description: '给本次闸门下结论：pass（全部必过项都有通过证据）/ fail（记录失败原因）/ exempt（用户明确说这次不用闸门时豁免，不计入统计）。结果会写回闸门文件并驱动以后的等级建议。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['outcome'],
        properties: {
          outcome: { type: 'string', enum: ['pass', 'fail', 'exempt'] },
          note: { type: 'string', description: '结论文本：过的关键证据，或失败的原因。' },
          findings: { type: 'array', items: { type: 'string' }, description: 'fail 时的具体问题清单。' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['gate', 'outcome', 'runs', 'passed', 'failed', 'reworks', 'level', 'level_suggestion', 'independent'],
          properties: {
            gate: { type: 'string' },
            outcome: { type: 'string' },
            runs: { type: 'integer' },
            passed: { type: 'integer' },
            failed: { type: 'integer' },
            reworks: { type: 'integer' },
            level: { type: 'string' },
            level_suggestion: { type: 'string' },
            independent: { type: 'array', items: { type: 'string' } },
            file: { type: 'string' },
            draft: { type: 'string' },
            draft_action: { type: 'string' },
          },
        },
      },
      async execute(args, exec) {
        const session = sessionFor(exec.agent);
        if (session === undefined || session.active !== true) {
          throw new Error('no gate is active in this session — run gate_start first');
        }
        const caller = keyOf(exec.agent);
        if (session.rootAgentId !== '' && caller !== session.rootAgentId) {
          throw new Error('only the agent that started the gate can conclude it — record evidence with gate_check instead');
        }
        const outcome = args.outcome;
        if (outcome !== 'pass' && outcome !== 'fail' && outcome !== 'exempt') {
          throw new Error('outcome must be "pass", "fail" or "exempt"');
        }
        const gate = session.gate;
        if (outcome === 'pass') {
          const missing = missingEvidence(gate, session.evidence);
          const failed = failedEvidence(gate, session.evidence);
          if (missing.length > 0 || failed.length > 0) {
            const bits = [];
            if (missing.length > 0) bits.push(`missing evidence for [${missing.join(', ')}]`);
            if (failed.length > 0) bits.push(`failed items [${failed.join(', ')}]`);
            throw new Error(`cannot pass: ${bits.join('; ')}. Record passing evidence with gate_check, or finish with outcome="fail".`);
          }
          if (gate.level === 'L3' && independentPasses(gate, session).length === 0) {
            throw new Error(
              'L3 requires an independent verifier: at least one required item must be `passed` in a record made by another agent. '
              + 'Dispatch the native `subagent` tool with the verify commands and tell it to call `gate_check` itself - '
              + 'evidence recorded by this agent does not count.',
            );
          }
        }
        const now = deps.nowIso();
        const note = typeof args.note === 'string' ? args.note.trim() : '';
        const findings = Array.isArray(args.findings) ? args.findings.map(String).filter(item => item !== '') : [];
        const counted = outcome !== 'exempt';
        const stats = counted ? nextGateStats(gate.stats, outcome === 'pass' ? 'pass' : 'fail') : gate.stats;
        const dir = dirOf(exec.agent);
        const stored = await findGate(dir, gate.id) ?? gate;
        stored.stats = stats;
        stored.updated = now;
        stored.history = [
          ...(stored.history ?? []),
          `${now} ${outcome}${note === '' ? '' : ` · ${note}`}${findings.length === 0 ? '' : ` · 问题：${findings.join('; ')}`}`,
        ];
        stored.body = undefined;
        const file = await writeGate(dir, stored);
        session.active = false;
        session.passed = outcome === 'pass';
        session.exempt = outcome === 'exempt';

        // A passing gate already carries the checklist and the commands that
        // proved it, so the reusable SOP can be drafted mechanically. Never
        // let this break the conclusion: a gate that passed stays passed even
        // if the store happens to be unwritable.
        let draft = '';
        let draftAction = '';
        if (outcome === 'pass' && typeof deps.playbookDirOf === 'function') {
          try {
            const made = await draftFromGate({
              dir: deps.playbookDirOf(exec.agent),
              gate: stored,
              evidence: session.evidence,
              at: now,
            });
            draft = made.id ?? '';
            draftAction = made.action ?? '';
          } catch (error) {
            deps.logger?.warn?.(`playbook draft after gate pass failed: ${String(error)}`);
          }
        }
        const reassessed = assess({ factors: stored.factors ?? {}, stats });
        return {
          gate: stored.id,
          outcome,
          runs: stats.runs,
          passed: stats.passed,
          failed: stats.failed,
          reworks: stats.reworks,
          level: stored.level,
          level_suggestion: reassessed.level,
          independent: independentPasses(gate, session).map(item => item.id),
          draft,
          draft_action: draftAction,
          file,
        };
      },
    }, (args, value) => [
      `闸门 \`${value.gate}\` 结论：${value.outcome}`,
      `累计：通过 ${value.passed}/${value.runs} · 失败 ${value.failed} · 返工 ${value.reworks}`,
      value.independent.length > 0 ? `独立验证覆盖的必过项：${value.independent.join(', ')}` : '',
      `当前等级 ${value.level}，按最新数据重算建议 ${value.level_suggestion}${value.level_suggestion === value.level ? '（一致）' : '（要改等级必须先取得用户同意，用 gate_confirm）'}`,
      value.draft === '' ? '' : `已按这次的检查项与命令起草 playbook 草稿 ${value.draft}（${value.draft_action === 'kept' ? '已有转正条目覆盖，没重复起草' : 'draft，去面板补「坑」后再转正'}）`,
    ].filter(line => line !== '').join('\n')),
  ];

  ctx.effect(() => {
    const disposers = [];
    for (const definition of definitions) disposers.push(ctx.tools.register(definition));
    try {
      disposers.push(ctx.on('tools/pre-execute', guard));
    } catch (error) {
      ctx.logger?.warn?.(`playbook: could not register the gate guard: ${String(error)}`);
    }
    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose();
        } catch { /* teardown must not throw */ }
      }
    };
  }, 'playbook: gate tools');

  // -------------------------------------------------------------------
  // Status broadcast: the open gate is visible in every step.
  // -------------------------------------------------------------------
  const sectionText = agent => {
    const lines = [];
    const session = sessionFor(agent);
    if (session !== undefined && session.active === true) {
      const missing = missingEvidence(session.gate, session.evidence);
      const failed = failedEvidence(session.gate, session.evidence);
      const independent = independentPasses(session.gate, session);
      lines.push(`【交付闸门】已激活「${session.gate.title}」(${session.gate.id}, ${session.gate.level})。`);
      if (failed.length > 0) {
        lines.push(`⚠ 必过项证据为 failed：${failed.join(', ')}（补一份通过证据，补不上就只能 gate_finish(outcome="fail")，不许放行）`);
      }
      if (missing.length > 0) lines.push(`未完成检查项：${missing.join(', ')}（每项都要 gate_check 记录命令+退出码+输出摘要）`);
      if (missing.length === 0 && failed.length === 0) {
        lines.push('必过项证据已齐，交付前调用 gate_finish(outcome="pass")。');
      }
      if (session.gate.level === 'L3') {
        lines.push(independent.length > 0
          ? `L3 独立验证已覆盖：${independent.map(item => item.id).join(', ')}`
          : 'L3 需要独立验证者：派一个原生 subagent 复跑验证命令并让它自己调 gate_check，你自己记的证据不算。');
      }
      if (HARD_LEVELS.includes(session.gate.level)) {
        lines.push('闸门通过前，write/edit/present 会被硬拦截（连续 2 次后熔断放行）。');
      }
      if (session.breaker === true) lines.push('⚠ 熔断已触发：拦截次数用尽，本次交付的判断权交回用户。');
    }
    if (details.error !== undefined) lines.push(`⚠ 闸门守护自身出错，本次放行但不计通过：${details.error}`);
    return lines.join('\n');
  };

  ctx.effect(() => ctx.systemPrompt.section({
    name: 'playbook:gates',
    order: (deps.promptSectionOrder ?? 140) + 1,
    text: ({ agent }) => sectionText(agent),
  }), 'playbook: gate section');

  return sessions;
}

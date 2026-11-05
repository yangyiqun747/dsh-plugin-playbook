/**
 * Playbook for DeepSeek Harness.
 *
 * A host-plane plugin that turns a successful task into a reusable playbook
 * (SOP + pitfall list) and replays it on similar tasks. It contributes:
 *
 *   - five `playbook_*` tools into the shared `tools` registry,
 *   - six `gate_*` tools plus a `tools/pre-execute` guard that enforces a
 *     user-confirmed delivery gate before a deliverable is written,
 *   - one `skills` provider, so every `active` playbook appears in the native
 *     skill catalog as `playbook-<id>` and can be loaded on demand,
 *   - one `/playbook` slash command,
 *   - usage + gate-status sections in the system prompt.
 *
 * Storage is plain Markdown under `<workspace>/.dsh/playbooks/` and
 * `<workspace>/.dsh/gates/` — human editable, diffable, and shareable through
 * git. Nothing is written outside the session workspace.
 *
 * @module dsh-plugin-playbook
 */
import { basename, join } from 'node:path';
import {
  DEFAULT_DIR,
  STATUSES,
  freeId,
  listPlaybooks,
  playbookDir,
  readPlaybook,
  renderBody,
  scoreEntry,
  slugify,
  writePlaybook,
} from './store.js';
import { usageSectionText } from './prompt.js';
import {
  DEFAULT_GATE_DIR,
  assess,
  gateDir as gateDirPath,
  listGates,
} from './gates.js';
import { registerGates } from './gate-tools.js';

export const name = 'playbook';
export const inject = ['tools', 'systemPrompt'];

// No Config schema on purpose: this plugin is installed as a link to a working
// copy outside the profile, and a `@deepseek-ai/*` import would not resolve from
// there. `apply` validates the raw config defensively instead.

/** `ctx.get` that never throws for an absent optional service. */
function optionalService(ctx, key) {
  try {
    return ctx.get(key);
  } catch {
    return undefined;
  }
}

function textBlock(text) {
  return [{ type: 'text', text }];
}

function nowIso() {
  return new Date().toISOString();
}

function requiredString(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value.trim();
}

function stringList(value) {
  if (!Array.isArray(value)) return [];
  return value.map(item => String(item).trim()).filter(item => item !== '');
}

/** Status counts plus accumulated reuse statistics. */
function storeStats(entries) {
  const byStatus = Object.fromEntries(STATUSES.map(status => [status, 0]));
  let uses = 0;
  let ok = 0;
  let fail = 0;
  for (const entry of entries) {
    byStatus[entry.status] = (byStatus[entry.status] ?? 0) + 1;
    uses += entry.stats.uses;
    ok += entry.stats.ok;
    fail += entry.stats.fail;
  }
  return { total: entries.length, byStatus, uses, ok, fail };
}

function formatEntryLine(entry, score) {
  const tags = entry.tags.length === 0 ? '' : ` [${entry.tags.join(', ')}]`;
  const stats = entry.stats.uses === 0
    ? '未使用'
    : `用过 ${entry.stats.uses} 次 (ok ${entry.stats.ok}/fail ${entry.stats.fail})`;
  const relevance = score === undefined ? '' : ` · 相关度 ${score.toFixed(2)}`;
  return `${entry.id} · ${entry.title} · ${entry.status}${tags} · ${stats}${relevance}`;
}

/**
 * Status after one reuse outcome, given the accumulated statistics.
 *
 * Never-worked experience retires (`deprecated`); experience that mostly worked
 * but just failed needs revision (`draft`). Order matters: the `deprecated`
 * branches must be reachable *before* the `draft` branch, otherwise the entry
 * leaves `active` too early and can never be retired automatically.
 *
 * Pure on purpose — the rule is unit tested without a live agent.
 */
export function nextStatusAfterFeedback(status, stats) {
  if (status !== 'active') return status;
  const ok = Number(stats?.ok ?? 0);
  const fail = Number(stats?.fail ?? 0);
  if (fail >= 2 && ok === 0) return 'deprecated';
  if (fail >= 3 && fail > ok * 2) return 'deprecated';
  if (fail >= 2 && fail > ok) return 'draft';
  return status;
}

/** Find one entry by id, or by the file name when the id was hand-edited. */
async function findEntry(dir, id) {
  const { entries } = await listPlaybooks(dir);
  return entries.find(entry => entry.id === id || basename(entry.file, '.md') === id);
}

function findIn(entries, id) {
  return entries.find(entry => entry.id === id || basename(entry.file, '.md') === id);
}

/** Usage text for `/playbook`, including a live status summary. */
function playbookHelp(dir, entries) {
  const stats = storeStats(entries);
  return [
    `经验库 ${dir}`,
    `共 ${stats.total} 条 · draft ${stats.byStatus.draft ?? 0} · active ${stats.byStatus.active ?? 0} · deprecated ${stats.byStatus.deprecated ?? 0}`,
    '',
    '用法：',
    '  /playbook                    显示本帮助',
    '  /playbook list [status|all]  列出条目（status 默认 active）',
    '  /playbook show <id>          查看全文',
    '  /playbook promote <id>       转正为 active（此后作为 Skill 暴露）',
    '  /playbook deprecate <id>     标记为已淘汰',
    '  /playbook draft <id>         退回 draft 重新修订',
    '  /playbook stats              汇总统计',
    '  /playbook gates [id]         列出本工作区的交付闸门（给 id 看单个详情）',
  ].join('\n');
}

/** One compact line per gate: level, confirmation state, pass rate, risk. */
function formatGateLine(gate) {
  const stats = gate.stats ?? {};
  const runs = stats.runs ?? 0;
  const passed = stats.passed ?? 0;
  const failed = stats.failed ?? 0;
  const reworks = stats.reworks ?? 0;
  const rate = runs === 0 ? '—' : `${Math.round((passed / runs) * 100)}%`;
  const suggestion = assess({ factors: gate.factors, stats });
  const drift = suggestion.level === gate.level ? '' : ` · 按当前数据建议 ${suggestion.level}`;
  return [
    `${gate.confirmedByUser === true ? '✔' : '·'} ${gate.level}  ${gate.id}  ${gate.title}`,
    `    通过率 ${rate}（跑 ${runs} · 过 ${passed} · 失 ${failed} · 返工 ${reworks}）· R=${suggestion.risk}${drift}`,
  ].join('\n');
}

/** Full detail for one gate, including every check item. */
function formatGateDetail(gate) {
  const suggestion = assess({ factors: gate.factors, stats: gate.stats });
  const lines = [
    `${gate.level}  ${gate.id}`,
    `标题：${gate.title}`,
    `用户确认：${gate.confirmedByUser === true ? `是（${gate.confirmedAt || '时间未知'}）` : '否 —— 未确认的闸门不会拦截任何动作'}`,
    `风险：D=${suggestion.difficulty} · P=${suggestion.success} · R=${suggestion.risk} · 建议 ${suggestion.level}`,
    `统计：跑 ${gate.stats?.runs ?? 0} · 过 ${gate.stats?.passed ?? 0} · 失 ${gate.stats?.failed ?? 0} · 返工 ${gate.stats?.reworks ?? 0}`,
    `文件：${gate.file}`,
    '检查项：',
  ];
  for (const item of gate.items ?? []) {
    lines.push(`  - [${item.required === false ? '可选' : '必过'}] ${item.id} :: ${item.check}`);
  }
  const history = gate.history ?? [];
  if (history.length > 0) {
    lines.push('历史：');
    for (const line of history.slice(-8)) lines.push(`  - ${line}`);
  }
  return lines.join('\n');
}

/**
 * Execute one `/playbook` invocation.
 *
 * Kept at module scope and free of plugin state on purpose: the whole command
 * surface is unit tested against a temporary store directory instead of being
 * verifiable only through the Web UI. `onMutate` is the skill-catalog
 * invalidation hook the plugin passes in.
 */
export async function runPlaybookCommand(input, dir, onMutate = () => undefined, gatesDir = undefined) {
  const parts = String(input ?? '').trim().split(/\s+/).filter(part => part !== '');
  const [subcommand = 'help', ...rest] = parts;
  const { entries } = await listPlaybooks(dir);

  if (subcommand === 'help') return { kind: 'success', text: playbookHelp(dir, entries) };

  if (subcommand === 'gates') {
    if (gatesDir === undefined || String(gatesDir).trim() === '') {
      return { kind: 'error', text: '拿不到闸门目录（插件没有解析出当前工作区）' };
    }
    const { gates, errors } = await listGates(gatesDir);
    const wanted = rest[0];
    if (wanted !== undefined) {
      const gate = gates.find(item => item.id === wanted || basename(item.file, '.md') === wanted);
      if (gate === undefined) return { kind: 'error', text: `找不到闸门 "${wanted}"（目录：${gatesDir}）` };
      return { kind: 'success', text: formatGateDetail(gate) };
    }
    if (gates.length === 0) {
      return { kind: 'success', text: `工作区里还没有闸门定义：${gatesDir}` };
    }
    const lines = [`闸门目录 ${gatesDir}`, ...gates.map(formatGateLine)];
    if (errors.length > 0) lines.push(`（${errors.length} 个文件读不出来，已跳过）`);
    return { kind: 'success', text: lines.join('\n') };
  }

  if (subcommand === 'list') {
    const status = rest[0] ?? 'active';
    const filtered = status === 'all' ? entries : entries.filter(entry => entry.status === status);
    if (filtered.length === 0) return { kind: 'success', text: `经验库里没有 ${status} 条目：${dir}` };
    return {
      kind: 'success',
      text: `经验库 ${dir}\n${filtered.map(entry => formatEntryLine(entry)).join('\n')}`,
    };
  }

  if (subcommand === 'stats') {
    const stats = storeStats(entries);
    return {
      kind: 'success',
      text: `经验库 ${dir}\n总计 ${stats.total} 条 · draft ${stats.byStatus.draft ?? 0} · active ${stats.byStatus.active ?? 0} · deprecated ${stats.byStatus.deprecated ?? 0}\n复用累计 ${stats.uses} 次（ok ${stats.ok} / fail ${stats.fail}）`,
    };
  }

  if (subcommand === 'show') {
    const id = rest[0];
    if (id === undefined) return { kind: 'error', text: '用法：/playbook show <id>' };
    const entry = findIn(entries, id);
    if (entry === undefined) return { kind: 'error', text: `找不到 playbook "${id}"（目录：${dir}）` };
    return { kind: 'success', text: `${formatEntryLine(entry)}\n${entry.file}\n\n${entry.body}` };
  }

  if (subcommand === 'promote' || subcommand === 'deprecate' || subcommand === 'draft') {
    const id = rest[0];
    if (id === undefined) return { kind: 'error', text: `用法：/playbook ${subcommand} <id>` };
    const entry = findIn(entries, id);
    if (entry === undefined) return { kind: 'error', text: `找不到 playbook "${id}"（目录：${dir}）` };
    const next = subcommand === 'promote' ? 'active' : subcommand === 'deprecate' ? 'deprecated' : 'draft';
    const previous = entry.status;
    if (previous === next) return { kind: 'success', text: `playbook \`${entry.id}\` 已经是 ${next}` };
    entry.status = next;
    entry.updated = nowIso();
    await writePlaybook(dir, entry);
    onMutate();
    return { kind: 'success', text: `playbook \`${entry.id}\` 状态：${previous} → ${next}` };
  }

  return { kind: 'error', text: `未知子命令 "${subcommand}"\n\n${playbookHelp(dir, entries)}` };
}

export function apply(ctx, rawConfig) {
  const settings = {
    dir: rawConfig?.dir ?? DEFAULT_DIR,
    gateDir: rawConfig?.gateDir ?? DEFAULT_GATE_DIR,
    promptSectionOrder: rawConfig?.promptSectionOrder ?? 140,
    slashCommand: rawConfig?.slashCommand ?? true,
  };

  /** Last workspace observed from a live session; a fallback for `cwd`-less lookups. */
  let lastWorkspace;
  const remember = session => {
    const cwd = session?.header?.cwd;
    if (typeof cwd === 'string' && cwd !== '') lastWorkspace = cwd;
  };
  try {
    ctx.on('session/created', remember, { global: true });
  } catch (error) {
    ctx.logger?.warn?.(`playbook: could not watch session/created: ${String(error)}`);
  }

  const workspaceOf = agent => {
    const cwd = agent?.session?.header?.cwd;
    if (typeof cwd === 'string' && cwd !== '') {
      lastWorkspace = cwd;
      return cwd;
    }
    return lastWorkspace ?? process.cwd();
  };
  const dirOf = agent => playbookDir(workspaceOf(agent), settings.dir);
  const dirOfCwd = cwd => playbookDir(
    typeof cwd === 'string' && cwd !== '' ? cwd : (lastWorkspace ?? process.cwd()),
    settings.dir,
  );

  /** Invalidate the skill catalog after any store mutation. */
  let invalidateSkills = () => undefined;

  const existingIds = async dir => {
    const { entries } = await listPlaybooks(dir);
    const ids = new Set();
    for (const entry of entries) {
      ids.add(entry.id);
      ids.add(basename(entry.file, '.md'));
    }
    return ids;
  };

  // ---------------------------------------------------------------------
  // Skill provider: every active playbook becomes a loadable native skill.
  // ---------------------------------------------------------------------
  const skills = optionalService(ctx, 'skills');
  if (skills !== undefined) {
    ctx.effect(() => skills.registerProvider(control => {
      invalidateSkills = () => {
        try {
          control.invalidate();
        } catch { /* invalidation is best-effort */ }
      };
      return {
        name: 'playbook',
        async list(options) {
          const { entries } = await listPlaybooks(dirOfCwd(options?.cwd));
          return entries
            .filter(entry => entry.status === 'active')
            .map(entry => ({
              name: `playbook-${entry.id}`,
              description: entry.whenToUse === '' ? entry.title : `${entry.title} — ${entry.whenToUse}`,
              ...(entry.whenToUse === '' ? {} : { whenToUse: entry.whenToUse }),
              invocation: { modelInvocable: true, userInvocable: true },
              source: 'custom',
              provider: 'playbook',
              rank: 0,
              locator: { id: entry.id, file: entry.file },
              path: entry.file,
            }));
        },
        async get(candidate) {
          const file = candidate?.locator?.file;
          if (typeof file !== 'string' || file === '') return undefined;
          const entry = await readPlaybook(file);
          if (entry === undefined) return undefined;
          return {
            name: candidate.name,
            description: candidate.description,
            ...(candidate.whenToUse === undefined ? {} : { whenToUse: candidate.whenToUse }),
            invocation: candidate.invocation,
            source: candidate.source,
            provider: candidate.provider,
            ...(candidate.path === undefined ? {} : { path: candidate.path }),
            content: entry.body,
          };
        },
      };
    }), 'playbook: skill provider');
  } else {
    ctx.logger?.warn?.('playbook: skills service unavailable — playbooks will not appear as skills');
  }

  // ---------------------------------------------------------------------
  // Tools
  // ---------------------------------------------------------------------
  ctx.effect(() => {
    const disposers = [];

    disposers.push(ctx.tools.register({
      name: 'playbook_save',
      description: '把一次成功的任务/流程沉淀成 playbook（可复用 SOP + 踩过的坑），默认写成 draft 草稿，需用户确认后才转正为 active。只在这次成功包含非显然的步骤、顺序依赖、环境坑或验证手段时才调用。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'whenToUse', 'steps'],
        properties: {
          title: { type: 'string', description: '一句话标题，描述这套做法解决什么问题。' },
          whenToUse: { type: 'string', description: '什么情况下该复用这条经验（同质任务的判定依据）。' },
          steps: { type: 'array', minItems: 1, items: { type: 'string' }, description: '可重放的 SOP 步骤，按执行顺序。' },
          pitfalls: {
            type: 'array',
            description: '这次踩过的坑。',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['symptom'],
              properties: {
                symptom: { type: 'string', description: '症状：会看到什么现象。' },
                cause: { type: 'string', description: '原因：为什么会这样。' },
                fix: { type: 'string', description: '解决：怎么绕开或修好。' },
              },
            },
          },
          preconditions: { type: 'array', items: { type: 'string' }, description: '复用前必须成立的前提。' },
          verification: { type: 'array', items: { type: 'string' }, description: '怎么验证这次做对了（命令、检查点）。' },
          tags: { type: 'array', items: { type: 'string' }, description: '检索标签，如 pnpm / windows / git / build。' },
          summary: { type: 'string', description: '一两句话概述这套做法。' },
          evidence: { type: 'string', description: '成功证据：关键命令与结果、退出码、日志片段。' },
          overwrite: { type: 'boolean', description: 'true 时若同 slug 已存在则原地更新，而不是新建一条。' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
            status: { type: 'string' },
            file: { type: 'string' },
            updated_existing: { type: 'boolean' },
          },
          required: ['id', 'title', 'status', 'file', 'updated_existing'],
        },
        render: (args, value) => textBlock(
          `已${value.updated_existing ? '更新' : '写入'} playbook 草稿「${value.title}」(id: \`${value.id}\`, status: ${value.status})\n`
          + `${value.file}\n`
          + '它现在是 draft：不会被当作 Skill 暴露。请向用户说明这条经验并请其确认，确认后用 `playbook_promote` 设为 active。',
        ),
      },
      async execute(args, exec) {
        const dir = dirOf(exec.agent);
        const title = requiredString(args.title, 'title');
        const whenToUse = requiredString(args.whenToUse, 'whenToUse');
        const steps = stringList(args.steps);
        if (steps.length === 0) throw new Error('steps must contain at least one entry');
        const slug = slugify(title);
        const taken = await existingIds(dir);
        const overwrite = args.overwrite === true && taken.has(slug);
        const id = overwrite ? slug : freeId(slug, taken);
        const existing = overwrite ? await readPlaybook(join(dir, `${id}.md`)) : undefined;
        const timestamp = nowIso();
        const entry = {
          id,
          title,
          status: 'draft',
          scope: 'project',
          tags: stringList(args.tags),
          whenToUse,
          created: existing?.created ?? timestamp,
          updated: timestamp,
          sourceSession: exec.agent === undefined ? '' : String(exec.agent.id),
          stats: existing?.stats ?? { uses: 0, ok: 0, fail: 0 },
          body: renderBody({
            title,
            whenToUse,
            summary: args.summary,
            preconditions: args.preconditions,
            steps,
            pitfalls: args.pitfalls,
            verification: args.verification,
            evidence: args.evidence,
          }),
        };
        const file = await writePlaybook(dir, entry);
        invalidateSkills();
        return { id, title, status: entry.status, file, updated_existing: overwrite };
      },
    }));

    disposers.push(ctx.tools.register({
      name: 'playbook_search',
      description: '按标签+关键词检索经验库里的 playbook。开始一个可能做过同类的任务前先用它查一下；命中后可用 playbook_get 读全文，或直接用 skill 工具加载 playbook-<id>。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string', description: '关键词，空格分隔。可留空只按标签或状态筛选。' },
          tags: { type: 'array', items: { type: 'string' }, description: '标签筛选（命中加权，不做硬过滤）。' },
          status: {
            type: 'string',
            enum: ['active', 'draft', 'deprecated', 'any'],
            description: '要检索的状态，默认 active（只有 active 会被当作 Skill 暴露）。',
          },
          limit: { type: 'integer', minimum: 1, maximum: 50, description: '返回条数，默认 5。' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['dir', 'total', 'results'],
          properties: {
            dir: { type: 'string' },
            total: { type: 'integer' },
            results: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  id: { type: 'string' },
                  title: { type: 'string' },
                  status: { type: 'string' },
                  whenToUse: { type: 'string' },
                  tags: { type: 'array', items: { type: 'string' } },
                  score: { type: 'number' },
                  file: { type: 'string' },
                },
              },
            },
          },
        },
        render: (args, value) => {
          if (value.results.length === 0) {
            return textBlock(`经验库里没有匹配条目（目录：${value.dir}）。这是新问题，正常按自己的判断做；成功收尾时再考虑用 playbook_save 沉淀。`);
          }
          return textBlock([
            `命中 ${value.results.length}/${value.total} 条（目录：${value.dir}）：`,
            ...value.results.map(item => `- ${item.id} · ${item.title} · ${item.status} · 相关度 ${item.score}${item.whenToUse === '' ? '' : ` · 适用：${item.whenToUse}`}`),
            '用 `playbook_get` 读全文，或直接加载 Skill `playbook-<id>`。',
          ].join('\n'));
        },
      },
      async execute(args, exec) {
        const dir = dirOf(exec.agent);
        const status = typeof args.status === 'string' ? args.status : 'active';
        const limit = Number.isFinite(args.limit) ? Math.max(1, Math.min(50, Math.floor(args.limit))) : 5;
        const { entries, errors } = await listPlaybooks(dir);
        const candidates = status === 'any' ? entries : entries.filter(entry => entry.status === status);
        const scored = candidates
          .map(entry => ({ entry, score: scoreEntry(entry, { query: args.query ?? '', tags: stringList(args.tags) }) }))
          .sort((left, right) => right.score - left.score);
        if (errors.length > 0) {
          ctx.logger?.warn?.(`playbook: ${errors.length} unreadable file(s) in ${dir}`);
        }
        return {
          dir,
          total: candidates.length,
          results: scored.slice(0, limit).map(({ entry, score }) => ({
            id: entry.id,
            title: entry.title,
            status: entry.status,
            whenToUse: entry.whenToUse,
            tags: entry.tags,
            score: Number(score.toFixed(2)),
            file: entry.file,
          })),
        };
      },
    }));

    disposers.push(ctx.tools.register({
      name: 'playbook_get',
      description: '读取一条 playbook 的全文（SOP、坑、验证方式）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: {
          id: { type: 'string', description: 'playbook 的 id。' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'title', 'status', 'content', 'file'],
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
            status: { type: 'string' },
            tags: { type: 'array', items: { type: 'string' } },
            whenToUse: { type: 'string' },
            content: { type: 'string' },
            file: { type: 'string' },
          },
        },
        render: (args, value) => textBlock(`# ${value.title}\nid: ${value.id} · status: ${value.status}\n\n${value.content}`),
      },
      async execute(args, exec) {
        const id = requiredString(args.id, 'id');
        const dir = dirOf(exec.agent);
        const entry = await findEntry(dir, id);
        if (entry === undefined) {
          throw new Error(`no playbook "${id}" in ${dir} — use playbook_search first`);
        }
        return {
          id: entry.id,
          title: entry.title,
          status: entry.status,
          tags: entry.tags,
          whenToUse: entry.whenToUse,
          content: entry.body,
          file: entry.file,
        };
      },
    }));

    disposers.push(ctx.tools.register({
      name: 'playbook_promote',
      description: '改变一条 playbook 的状态：draft→active（转正，此后会作为 Skill 暴露）、active→deprecated（淘汰）、或退回 draft 重新修订。转正前必须先取得用户确认。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'status'],
        properties: {
          id: { type: 'string', description: 'playbook 的 id。' },
          status: { type: 'string', enum: STATUSES, description: '目标状态。' },
          note: { type: 'string', description: '可选备注，会写进文件的更新记录。' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'status', 'previous_status', 'file'],
          properties: {
            id: { type: 'string' },
            status: { type: 'string' },
            previous_status: { type: 'string' },
            file: { type: 'string' },
          },
        },
        render: (args, value) => textBlock(
          `playbook \`${value.id}\` 状态：${value.previous_status} → ${value.status}\n${value.file}`,
        ),
      },
      async execute(args, exec) {
        const id = requiredString(args.id, 'id');
        if (!STATUSES.includes(args.status)) {
          throw new Error(`status must be one of ${STATUSES.join(', ')}`);
        }
        const dir = dirOf(exec.agent);
        const entry = await findEntry(dir, id);
        if (entry === undefined) throw new Error(`no playbook "${id}" in ${dir}`);
        const previous = entry.status;
        entry.status = args.status;
        entry.updated = nowIso();
        if (typeof args.note === 'string' && args.note.trim() !== '') {
          entry.body = `${entry.body.trim()}\n\n<!-- status note: ${args.note.trim()} -->\n`;
        }
        const file = await writePlaybook(dir, entry);
        invalidateSkills();
        return { id: entry.id, status: entry.status, previous_status: previous, file };
      },
    }));

    disposers.push(ctx.tools.register({
      name: 'playbook_feedback',
      description: '记录一次「复用某条 playbook 之后的结果」，用于经验库自我淘汰。连续失败的条目会被自动降级（退回 draft 或标 deprecated）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'outcome'],
        properties: {
          id: { type: 'string', description: '被复用的 playbook id。' },
          outcome: { type: 'string', enum: ['ok', 'fail'], description: '这次复用是否奏效。' },
          note: { type: 'string', description: '可选说明：哪里奏效/哪里不适用。' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'status', 'uses', 'ok', 'fail', 'auto_demoted'],
          properties: {
            id: { type: 'string' },
            status: { type: 'string' },
            uses: { type: 'integer' },
            ok: { type: 'integer' },
            fail: { type: 'integer' },
            auto_demoted: { type: 'boolean' },
            file: { type: 'string' },
          },
        },
        render: (args, value) => textBlock(
          `playbook \`${value.id}\` 记一次 ${args.outcome}：uses ${value.uses} · ok ${value.ok} · fail ${value.fail} · status ${value.status}`
          + (value.auto_demoted ? '\n该条目连续失败，已自动降级，需要重新确认后才应继续复用。' : ''),
        ),
      },
      async execute(args, exec) {
        const id = requiredString(args.id, 'id');
        if (args.outcome !== 'ok' && args.outcome !== 'fail') {
          throw new Error('outcome must be "ok" or "fail"');
        }
        const dir = dirOf(exec.agent);
        const entry = await findEntry(dir, id);
        if (entry === undefined) throw new Error(`no playbook "${id}" in ${dir}`);
        entry.stats.uses += 1;
        if (args.outcome === 'ok') entry.stats.ok += 1;
        else entry.stats.fail += 1;
        entry.stats.lastUsed = nowIso();
        entry.stats.lastOutcome = args.outcome;
        const nextStatus = nextStatusAfterFeedback(entry.status, entry.stats);
        const autoDemoted = nextStatus !== entry.status;
        entry.status = nextStatus;
        if (typeof args.note === 'string' && args.note.trim() !== '') {
          entry.body = `${entry.body.trim()}\n\n<!-- reuse ${args.outcome}: ${args.note.trim()} -->\n`;
        }
        entry.updated = nowIso();
        const file = await writePlaybook(dir, entry);
        invalidateSkills();
        return {
          id: entry.id,
          status: entry.status,
          uses: entry.stats.uses,
          ok: entry.stats.ok,
          fail: entry.stats.fail,
          auto_demoted: autoDemoted,
          file,
        };
      },
    }));

    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose();
        } catch { /* teardown must not throw */ }
      }
    };
  }, 'playbook: tools');

  // ---------------------------------------------------------------------
  // /playbook slash command
  // ---------------------------------------------------------------------
  const commands = optionalService(ctx, 'commands');
  if (settings.slashCommand && commands !== undefined) {
    ctx.effect(() => commands.register({
      name: 'playbook',
      description: '经验库：列出/查看/转正 playbook 与交付闸门（可复用 SOP 与避坑清单）',
      input: { hint: 'list [status|all] | show <id> | promote <id> | deprecate <id> | draft <id> | stats | gates [id]' },
      async handler(invocation) {
        try {
          return await runPlaybookCommand(
            invocation.rawInput ?? '',
            dirOf(invocation.agent),
            invalidateSkills,
            gateDirPath(workspaceOf(invocation.agent), settings.gateDir),
          );
        } catch (error) {
          return { kind: 'error', text: `playbook: ${String(error?.message ?? error)}` };
        }
      },
    }), 'playbook: slash command');
  }

  // ---------------------------------------------------------------------
  // System prompt section
  // ---------------------------------------------------------------------
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'playbook:usage',
    order: settings.promptSectionOrder,
    text: () => usageSectionText(settings.dir),
  }), 'playbook: usage section');

  // ---------------------------------------------------------------------
  // Delivery gates: gate_* tools, the pre-execute guard and the gate section.
  // ---------------------------------------------------------------------
  registerGates(ctx, {
    workspaceOf,
    gateDirName: settings.gateDir,
    promptSectionOrder: settings.promptSectionOrder,
    textBlock,
    nowIso,
    optionalService,
    logger: ctx.logger,
  });
}

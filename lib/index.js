/**
 * Playbook for DeepSeek Harness.
 *
 * A host-plane plugin that turns a successful task into a reusable playbook
 * (SOP + pitfall list) and replays it on similar tasks. It contributes:
 *
 *   - six `playbook_*` tools into the shared `tools` registry (search, get,
 *     save, promote, feedback, sessions),
 *   - six `gate_*` tools plus a `tools/pre-execute` guard that enforces a
 *     user-confirmed delivery gate before a deliverable is written,
 *   - one `skills` provider, so every `active` playbook appears in the native
 *     skill catalog as `playbook-<id>` and can be loaded on demand,
 *   - one `/playbook` slash command,
 *   - usage + gate-status sections in the system prompt,
 *   - a `Config` schema (rendered as a form in the Plugin Manager) and six
 *     `/playbook/api/` routes that feed the Client dashboard.
 *
 * Storage is plain Markdown under `<workspace>/.dsh/playbooks/` and
 * `<workspace>/.dsh/gates/` — human editable, diffable, and shareable through
 * git. Nothing is written outside the session workspace.
 *
 * @module @yangyiqun747/dsh-plugin-playbook
 */
import { createRequire } from 'node:module';
import { hostname, userInfo } from 'node:os';
import { basename, join } from 'node:path';
import {
  STATUSES,
  freeId,
  listPlaybooks,
  playbookDir,
  readPlaybook,
  renderBody,
  slugify,
  touchUsage,
  writePlaybook,
} from './store.js';
import { MIN_SCORE, selectMatches } from './search.js';
import { usageSectionText } from './prompt.js';
import {
  assess,
  gateDir as gateDirPath,
  listGates,
} from './gates.js';
import { registerGates } from './gate-tools.js';
import { draftDirOf } from './gate-draft.js';
import { Config, DEFAULT_SETTINGS } from './config.js';
import { registerPlaybookApi } from './api.js';
import { listSessions, readSession, renderDigest, stateRoot as transcriptRoot } from './transcript.js';
import { exportBundle, importFile, verifyEntry } from './handover.js';

export const name = 'playbook';
export const inject = ['tools', 'systemPrompt'];

export { Config };

/** This package's version, echoed by the panel routes. */
const { version: PLUGIN_VERSION } = createRequire(import.meta.url)('../package.json');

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

/** Machine + login recorded in a handover bundle; never a secret, just provenance. */
function handoverIdentity() {
  let user;
  try {
    user = userInfo().username;
  } catch {
    user = undefined;
  }
  return { host: hostname(), user };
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
    `共 ${stats.total} 条 · draft ${stats.byStatus.draft ?? 0} · active ${stats.byStatus.active ?? 0} · deprecated ${stats.byStatus.deprecated ?? 0} · archived ${stats.byStatus.archived ?? 0}`,
    '',
    '用法：',
    '  /playbook                    显示本帮助',
    '  /playbook list [status|all|visible] 列出条目（默认 visible：不含归档）',
    '  /playbook show <id>          查看全文',
    '  /playbook promote <id>       转正为 active（此后作为 Skill 暴露）',
    '  /playbook deprecate <id>     标记为已淘汰',
    '  /playbook draft <id>         退回 draft 重新修订',
    '  /playbook archive <id>       退役归档（文件保留，检索默认跳过）',
    '  /playbook restore <id>       从归档恢复成 draft',
    '  /playbook stats              汇总统计',
    '  /playbook gates [id]         列出本工作区的交付闸门（给 id 看单个详情）',
    '  /playbook capture [session]  列出还没沉淀成经验的会话（给 id 看摘要，再 playbook_save 落库）',
    '  /playbook export [file]      把 playbooks 与闸门打包成可移植交接包',
    '  /playbook import <file> [keep|take|rename] 导入交接包（默认 keep）',
    '  /playbook verify [id]        接续检测：在本机实测条目里写死的路径与命令',
    '',
    '也可以直接在「设置 → 经验库」面板里操作：每行有转正/归档/删除，工作区那一行有导出交接包、导入交接包、接续检测三个按钮。',
    '子命令支持中文别名：导出/打包、导入、检测、沉淀、列表。',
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

/** Trim to one line and clip to `limit` characters. */
function clipText(value, limit) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

/**
 * Batch capture report: list finished sessions that have no playbook yet, or
 * render one session's digest so the model can distill it.
 *
 * The transcript is the durable record of what a session did, which is why
 * capture reads it instead of asking the model to remember. Sessions are matched
 * to playbooks through the `sourceSession` frontmatter field that
 * `playbook_save` writes automatically.
 */
export async function captureReport(entries, env = {}, options = {}) {
  const cwd = typeof env.cwd === 'string' ? env.cwd : '';
  if (cwd === '') return { kind: 'error', text: '拿不到当前工作区路径，无法定位会话记录（~/.dsh/sessions）' };
  const root = typeof env.stateRoot === 'string' && env.stateRoot !== '' ? env.stateRoot : transcriptRoot();
  const sessions = (await listSessions(root, cwd)).filter(item => item.id !== env.currentSession);
  if (sessions.length === 0) return { kind: 'success', text: `没有找到会话记录：${join(root, 'sessions')}` };

  const captured = new Map();
  for (const entry of entries) {
    if (typeof entry.sourceSession === 'string' && entry.sourceSession !== '') captured.set(entry.sourceSession, entry.id);
  }

  const wanted = options.sessionId;
  if (wanted !== undefined && String(wanted).trim() !== '') {
    const key = String(wanted).trim();
    const hit = sessions.find(item => item.id === key) ?? sessions.find(item => item.id.startsWith(key) || item.id.includes(key));
    if (hit === undefined) return { kind: 'error', text: `找不到会话 "${key}"（共 ${sessions.length} 个）` };
    const session = await readSession(root, cwd, hit.id);
    if (session === undefined) return { kind: 'error', text: `会话 ${hit.id} 里没有可读的用户消息` };
    const owner = captured.get(hit.id);
    return {
      kind: 'success',
      text: [
        renderDigest(session),
        '',
        owner === undefined ? '这个会话还没有沉淀成经验。' : `这个会话已经沉淀为 playbook \`${owner}\`。`,
        '拟好条目后用 playbook_save 落库（sourceSession 会自动记成这个会话）。',
      ].join('\n'),
    };
  }

  const pending = sessions.filter(item => !captured.has(item.id));
  const limit = Math.max(1, Math.min(20, Number.isFinite(options.limit) ? options.limit : 8));
  const lines = [
    `会话根目录 ${join(root, 'sessions')}`,
    `共 ${sessions.length} 个会话 · 已沉淀 ${sessions.length - pending.length} · 待沉淀 ${pending.length}`,
  ];
  if (pending.length === 0) {
    lines.push('没有待沉淀的会话。');
  } else {
    lines.push('');
    let shown = 0;
    for (const item of pending.slice(0, limit)) {
      const session = await readSession(root, cwd, item.id);
      // Sessions with no real user message (forks, seeds, aborted starts) carry
      // nothing worth distilling; skip them instead of padding the list.
      if (session === undefined || session.turns === 0) continue;
      const firstAsk = session.asks?.[0]?.text ?? '(没有真实用户消息)';
      const title = session.title ?? '';
      const when = new Date(item.mtime).toISOString().slice(0, 10);
      lines.push(`- ${item.id} · ${when} · ${session.turns} 轮${title === '' ? '' : ` · ${title}`}`);
      lines.push(`  ${clipText(firstAsk, 100)}`);
      shown += 1;
    }
    if (pending.length > shown) lines.push(`…另有 ${pending.length - shown} 个待沉淀会话（用 /playbook capture <id> 看单个）`);
  }
  return { kind: 'success', text: lines.join('\n') };
}

/**
 * Execute one `/playbook` invocation.
 *
 * Kept at module scope and free of plugin state on purpose: the whole command
 * surface is unit tested against a temporary store directory instead of being
 * verifiable only through the Web UI. `onMutate` is the skill-catalog
 * invalidation hook the plugin passes in.
 */
/** Chinese aliases, so nobody has to remember the English verbs. */
const SUBCOMMAND_ALIASES = new Map([
  ['导出', 'export'],
  ['打包', 'export'],
  ['导入', 'import'],
  ['检测', 'verify'],
  ['接续检测', 'verify'],
  ['沉淀', 'capture'],
  ['列表', 'list'],
  ['帮助', 'help'],
]);

export async function runPlaybookCommand(input, dir, onMutate = () => undefined, gatesDir = undefined, env = {}) {
  const parts = String(input ?? '').trim().split(/\s+/).filter(part => part !== '');
  const [raw = 'help', ...rest] = parts;
  const subcommand = SUBCOMMAND_ALIASES.get(raw) ?? raw;
  const { entries } = await listPlaybooks(dir);

  if (subcommand === 'help') return { kind: 'success', text: playbookHelp(dir, entries) };

  if (subcommand === 'capture') {
    return await captureReport(entries, env, { sessionId: rest[0], limit: Number(rest[1] ?? 8) });
  }

  if (subcommand === 'export') {
    const cwd = typeof env.cwd === 'string' ? env.cwd : '';
    if (cwd === '') return { kind: 'error', text: '拿不到当前工作区路径，无法导出' };
    const result = await exportBundle({
      workspace: cwd,
      dir,
      gatesDir,
      out: rest[0],
      producer: env.version,
      host: env.host,
      user: env.user,
    });
    return {
      kind: 'success',
      text: [
        `交接包已写出：${result.file}`,
        `${result.bytes} 字节 · playbook ${result.counts.playbooks} 条 · 闸门 ${result.counts.gates} 个`,
        `拿到另一台机器后：/playbook import ${basename(result.file)} [keep|take|rename]（默认 keep）`,
      ].join('\n'),
    };
  }

  if (subcommand === 'import') {
    const file = rest[0];
    if (file === undefined) return { kind: 'error', text: '用法：/playbook import <bundle.json> [keep|take|rename]' };
    const result = await importFile({ dir, gatesDir, file, strategy: rest[1] });
    if (!result.ok) return { kind: 'error', text: `导入失败：\n${result.problems.map(problem => `- ${problem}`).join('\n')}` };
    const report = result.report;
    return {
      kind: 'success',
      text: [
        `导入完成（策略 ${report.strategy}）· 来自 ${result.source?.workspace ?? '未知工作区'} @ ${result.exportedAt ?? '?'}`,
        `playbook：新增 ${report.added.length} · 覆盖 ${report.taken.length} · 改名 ${report.renamed.length} · 跳过 ${report.skipped.length}`,
        `闸门：新增 ${report.gatesAdded.length} · 改名 ${report.gatesRenamed.length} · 跳过 ${report.gatesSkipped.length}`,
        '导入的条目一律是 draft、闸门一律未确认——确认是本机、本人的事。',
      ].join('\n'),
    };
  }

  if (subcommand === 'verify') {
    const wanted = rest[0];
    const targets = wanted === undefined ? entries : entries.filter(entry => entry.id === wanted);
    if (targets.length === 0) return { kind: 'error', text: `找不到 playbook "${wanted}"` };
    const rows = [];
    for (const entry of targets) rows.push(await verifyEntry({ dir, entry, host: env.host }));
    const verified = rows.filter(row => row.status === 'verified').length;
    const broken = rows.filter(row => row.status === 'broken').length;
    const review = rows.length - verified - broken;
    const lines = [`接续检测 ${rows.length} 条：verified ${verified} · needs-review ${review} · broken ${broken}`];
    for (const row of rows) {
      lines.push(`- ${row.id} · ${row.status} · 检查 ${row.checks} 项`);
      for (const finding of row.findings.filter(item => !item.ok)) lines.push(`  ✗ ${finding.check}`);
    }
    if (broken > 0) lines.push('broken 的条目里写的环境在这台机器上不存在：先按坑位说明修环境，再复用。');
    if (review > 0) lines.push('needs-review 的条目没写可检查的环境假设（反引号里的路径/命令）：人工判断一次。');
    return { kind: 'success', text: lines.join('\n') };
  }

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
    const wanted = rest[0] ?? 'visible';
    const filtered = wanted === 'all'
      ? entries
      : wanted === 'visible'
        ? entries.filter(entry => entry.status !== 'archived')
        : entries.filter(entry => entry.status === wanted);
    if (filtered.length === 0) return { kind: 'success', text: `经验库里没有 ${wanted} 条目：${dir}` };
    return {
      kind: 'success',
      text: `经验库 ${dir}\n${filtered.map(entry => formatEntryLine(entry)).join('\n')}`,
    };
  }

  if (subcommand === 'archive' || subcommand === 'restore') {
    const id = rest[0];
    if (id === undefined) return { kind: 'error', text: `用法：/playbook ${subcommand} <id>` };
    const entry = findIn(entries, id);
    if (entry === undefined) return { kind: 'error', text: `找不到 playbook "${id}"（目录：${dir}）` };
    const next = subcommand === 'archive' ? 'archived' : 'draft';
    const previous = entry.status;
    if (previous === next) return { kind: 'success', text: `playbook \`${entry.id}\` 已经是 ${next}` };
    entry.status = next;
    entry.updated = nowIso();
    await writePlaybook(dir, entry);
    onMutate();
    return {
      kind: 'success',
      text: `playbook \`${entry.id}\` 状态：${previous} → ${next}${next === 'archived' ? '（文件保留，检索默认跳过）' : '（恢复成草稿，确认后再转正）'}`,
    };
  }

  if (subcommand === 'stats') {
    const stats = storeStats(entries);
    return {
      kind: 'success',
      text: `经验库 ${dir}\n总计 ${stats.total} 条 · draft ${stats.byStatus.draft ?? 0} · active ${stats.byStatus.active ?? 0} · deprecated ${stats.byStatus.deprecated ?? 0} · archived ${stats.byStatus.archived ?? 0}\n复用累计 ${stats.uses} 次（ok ${stats.ok} / fail ${stats.fail}）`,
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
    dir: typeof rawConfig?.dir === 'string' && rawConfig.dir !== '' ? rawConfig.dir : DEFAULT_SETTINGS.dir,
    gateDir: typeof rawConfig?.gateDir === 'string' && rawConfig.gateDir !== ''
      ? rawConfig.gateDir
      : DEFAULT_SETTINGS.gateDir,
    promptSectionOrder: Number.isFinite(rawConfig?.promptSectionOrder)
      ? rawConfig.promptSectionOrder
      : DEFAULT_SETTINGS.promptSectionOrder,
    slashCommand: typeof rawConfig?.slashCommand === 'boolean' ? rawConfig.slashCommand : DEFAULT_SETTINGS.slashCommand,
  };

  /** Last workspace observed from a live session; a fallback for `cwd`-less lookups. */
  let lastWorkspace;
  /** Workspaces seen in this process, most recent first; the panel lists them. */
  const workspaces = [];
  const rememberWorkspace = cwd => {
    if (typeof cwd !== 'string' || cwd === '') return;
    const previous = workspaces.indexOf(cwd);
    if (previous !== -1) workspaces.splice(previous, 1);
    workspaces.unshift(cwd);
    if (workspaces.length > 16) workspaces.length = 16;
  };
  const remember = session => {
    const cwd = session?.header?.cwd;
    if (typeof cwd === 'string' && cwd !== '') {
      lastWorkspace = cwd;
      rememberWorkspace(cwd);
    }
  };
  try {
    ctx.on('session/created', remember, { global: true });
  } catch (error) {
    ctx.logger?.warn?.(`playbook: could not watch session/created: ${String(error)}`);
  }
  // A session restored after a DSH restart never fires `session/created`, so the
  // panel used to fall back to the host's own cwd and show an empty card. Every
  // entered session does create an agent, including `resume`, so listen there
  // too; both hooks only remember a path, nothing is written.
  try {
    ctx.on('agent/created', payload => {
      remember(payload?.agent?.session);
    }, { global: true });
  } catch (error) {
    ctx.logger?.warn?.(`playbook: could not watch agent/created: ${String(error)}`);
  }

  const workspaceOf = agent => {
    const cwd = agent?.session?.header?.cwd;
    if (typeof cwd === 'string' && cwd !== '') {
      lastWorkspace = cwd;
      rememberWorkspace(cwd);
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
            duplicate: { type: 'boolean' },
          },
          required: ['id', 'title', 'status', 'file', 'updated_existing', 'duplicate'],
        },
        render: (args, value) => (value.duplicate
          ? textBlock(
            `库里已有同名经验「${value.title}」(id: \`${value.id}\`, status: ${value.status})，这次没有新建副本。\n`
            + `${value.file}\n`
            + '要更新它的内容请带 `overwrite: true` 重调；内容确实不同就换一个更具体的标题，避免库里出现两条同名经验。',
          )
          : textBlock(
            `已${value.updated_existing ? '更新' : '写入'} playbook 草稿「${value.title}」(id: \`${value.id}\`, status: ${value.status})\n`
            + `${value.file}\n`
            + '它现在是 draft：不会被当作 Skill 暴露。请向用户说明这条经验并请其确认，确认后用 `playbook_promote` 设为 active。',
          )),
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
        if (!overwrite) {
          const { entries: stored } = await listPlaybooks(dir);
          const twin = stored.find(item => item.title.trim().toLowerCase() === title.trim().toLowerCase());
          if (twin !== undefined) {
            return {
              id: twin.id,
              title: twin.title,
              status: twin.status,
              file: join(dir, `${twin.id}.md`),
              updated_existing: false,
              duplicate: true,
            };
          }
        }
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
        return { id, title, status: entry.status, file, updated_existing: overwrite, duplicate: false };
      },
    }));

    disposers.push(ctx.tools.register({
      name: 'playbook_search',
      description: '按标签+关键词检索经验库里的 playbook。默认把 draft 也算进来（active 只决定是否作为 Skill 暴露），归档（archived）条目默认不出现；开始一个可能做过同类的任务前先查，命中后用 playbook_get 读全文，或直接用 skill 工具加载 playbook-<id>。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string', description: '关键词，空格分隔。留空且不给 tags 时按更新时间列出最近的条目。' },
          tags: { type: 'array', items: { type: 'string' }, description: '标签筛选（命中加权，不做硬过滤）。' },
          status: {
            type: 'string',
            enum: ['active', 'draft', 'deprecated', 'any'],
            description: '要检索的状态，默认 any（draft 同样能命中；active 只决定是否作为 Skill 暴露）。',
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
            belowThreshold: { type: 'integer' },
            browsing: { type: 'boolean' },
            minScore: { type: 'number' },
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
            if (value.total === 0) {
              return textBlock(`经验库里没有可检索的条目（目录：${value.dir}）。这是新问题，正常按自己的判断做；成功收尾时再考虑用 playbook_save 沉淀。`);
            }
            return textBlock([
              `没有足够相关的条目（目录：${value.dir}）：共 ${value.total} 条候选，最高分低于相关度下限 ${value.minScore}${value.belowThreshold === 0 ? '' : `，已略去 ${value.belowThreshold} 条噪声`}。`,
              '这多半是新问题，按自己的判断做；如果这次踩到了值得记的坑，收尾时用 `playbook_save` 沉淀。',
            ].join('\n'));
          }
          const drafts = value.results.filter(item => item.status === 'draft').length;
          const head = value.browsing
            ? `最近更新的 ${value.results.length}/${value.total} 条（目录：${value.dir}）：`
            : `最相关 ${value.results.length}/${value.total} 条${drafts === 0 ? '' : `（其中 ${drafts} 条是草稿）`}${value.belowThreshold === 0 ? '' : `，另有 ${value.belowThreshold} 条相关度低于 ${value.minScore} 已略去`}（目录：${value.dir}）：`;
          return textBlock([
            head,
            ...value.results.map(item => `- ${item.id} · ${item.title} · ${item.status}${value.browsing ? '' : ` · 相关度 ${item.score}`}${item.whenToUse === '' ? '' : ` · 适用：${item.whenToUse}`}`),
            drafts === 0 ? '' : '草稿能读也能复用，只是不会出现在技能目录里；确认可靠后用 `playbook_promote` 转正。',
            '用 `playbook_get` 读全文（会记一次使用），或直接加载 Skill `playbook-<id>`。',
          ].filter(line => line !== '').join('\n'));
        },
      },
      async execute(args, exec) {
        const dir = dirOf(exec.agent);
        const status = typeof args.status === 'string' ? args.status : 'any';
        const limit = Number.isFinite(args.limit) ? Math.max(1, Math.min(50, Math.floor(args.limit))) : 5;
        const { entries, errors } = await listPlaybooks(dir);
        if (errors.length > 0) {
          ctx.logger?.warn?.(`playbook: ${errors.length} unreadable file(s) in ${dir}`);
        }
        const selection = selectMatches(entries, { query: args.query ?? '', tags: stringList(args.tags), status, limit });
        return {
          dir,
          total: selection.total,
          belowThreshold: selection.belowThreshold,
          browsing: selection.browsing,
          minScore: MIN_SCORE,
          results: selection.results.map(({ entry, score }) => ({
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
      name: 'playbook_sessions',
      description: '列出本工作区已经结束、但还没沉淀成经验库的会话（直接读会话转录，不靠记忆），或查看某个会话的摘要，用来决定该沉淀什么。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          session: { type: 'string', description: '会话 id（可以只给开头一段）；给了就看这个会话的摘要。' },
          limit: { type: 'integer', minimum: 1, maximum: 20, description: '最多列出多少个待沉淀会话，默认 8。' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { text: { type: 'string' } },
          required: ['text'],
        },
        render(args, value) {
          return textBlock(value.text);
        },
      },
      async execute(args, exec) {
        const dir = dirOf(exec.agent);
        const { entries } = await listPlaybooks(dir);
        const result = await captureReport(
          entries,
          {
            cwd: workspaceOf(exec.agent),
            stateRoot: transcriptRoot(),
            currentSession: exec.agent === undefined ? '' : String(exec.agent.id),
          },
          { sessionId: args.session, limit: Number.isFinite(args.limit) ? args.limit : 8 },
        );
        if (result.kind === 'error') throw new Error(result.text);
        return { text: result.text };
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
        // Handing the body to a model is the moment the experience is actually
        // reused, so it is also the moment `uses` has to move. Best effort: a
        // failed bookkeeping write must never cost the caller the content.
        try {
          touchUsage(entry, nowIso());
          await writePlaybook(dir, entry);
        } catch (error) {
          ctx.logger?.warn?.(`playbook: could not record usage of "${entry.id}": ${error instanceof Error ? error.message : String(error)}`);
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
      description: '改变一条 playbook 的状态：draft→active（转正，此后会作为 Skill 暴露）、active→deprecated（淘汰）、archived（退役归档：文件保留、不再参与检索，用于已结束的项目）、或退回 draft 重新修订。转正前必须先取得用户确认。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'status'],
        properties: {
          id: { type: 'string', description: 'playbook 的 id。' },
          status: { type: 'string', enum: STATUSES, description: '目标状态。archived = 归档，检索时默认跳过，可用 draft 恢复。' },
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
            suggest_promote: { type: 'boolean' },
            file: { type: 'string' },
          },
        },
        render: (args, value) => textBlock(
          `playbook \`${value.id}\` 记一次 ${args.outcome}：uses ${value.uses} · ok ${value.ok} · fail ${value.fail} · status ${value.status}`
          + (value.auto_demoted ? '\n该条目连续失败，已自动降级，需要重新确认后才应继续复用。' : '')
          + (value.suggest_promote ? '\n这条草稿已经复用成功 ' + value.ok + ' 次：可以问用户要不要用 `playbook_promote` 转正。' : ''),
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
        const suggestPromote = entry.status === 'draft' && entry.stats.ok >= 2;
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
          suggest_promote: suggestPromote,
          file,
        };
      },
    }));

    disposers.push(ctx.tools.register({
      name: 'playbook_export',
      description: '把当前工作区的全部 playbook 与交付闸门打包成一个可移植的 JSON 交接包（含来源、依赖、校验和）。交接给同事、换机器、或放进仓库都行，对方用 playbook_import 导入。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          cwd: { type: 'string', description: '工作区路径，缺省用当前会话的工作区。' },
          out: { type: 'string', description: '输出文件路径，缺省写到 <工作区>/.dsh/handover-<日期>.json。' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['file', 'bytes', 'playbooks', 'gates'],
          properties: {
            file: { type: 'string' },
            bytes: { type: 'integer' },
            playbooks: { type: 'integer' },
            gates: { type: 'integer' },
          },
        },
        render: (args, value) => textBlock(
          `交接包已写出：${value.file}\n${value.bytes} 字节 · playbook ${value.playbooks} 条 · 闸门 ${value.gates} 个`,
        ),
      },
      async execute(args, exec) {
        const cwd = typeof args.cwd === 'string' && args.cwd.trim() !== '' ? args.cwd.trim() : workspaceOf(exec.agent);
        const identity = handoverIdentity();
        const result = await exportBundle({
          workspace: cwd,
          dir: dirOfCwd(cwd),
          gatesDir: gateDirPath(cwd, settings.gateDir),
          out: typeof args.out === 'string' && args.out.trim() !== '' ? args.out.trim() : undefined,
          producer: PLUGIN_VERSION,
          host: identity.host,
          user: identity.user,
        });
        return {
          file: result.file,
          bytes: result.bytes,
          playbooks: result.counts.playbooks,
          gates: result.counts.gates,
        };
      },
    }));

    disposers.push(ctx.tools.register({
      name: 'playbook_import',
      description: '导入一个 playbook_export 生成的交接包。导入的条目一律落 draft、闸门一律未确认；id 冲突时策略：keep=保留本地跳过、take=用导入的覆盖、rename=导入的改名并存（默认 keep）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['file'],
        properties: {
          file: { type: 'string', description: '交接包 JSON 的路径。' },
          cwd: { type: 'string', description: '工作区路径，缺省用当前会话的工作区。' },
          strategy: { type: 'string', enum: ['keep', 'take', 'rename'], description: 'id 冲突策略，默认 keep。' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok', 'strategy', 'added', 'taken', 'renamed', 'skipped', 'gates_added', 'gates_skipped', 'problems'],
          properties: {
            ok: { type: 'boolean' },
            strategy: { type: 'string' },
            added: { type: 'integer' },
            taken: { type: 'integer' },
            renamed: { type: 'integer' },
            skipped: { type: 'integer' },
            gates_added: { type: 'integer' },
            gates_skipped: { type: 'integer' },
            problems: { type: 'array', items: { type: 'string' } },
          },
        },
        render: (args, value) => textBlock(
          value.ok
            ? `导入完成（策略 ${value.strategy}）· playbook 新增 ${value.added} · 覆盖 ${value.taken} · 改名 ${value.renamed} · 跳过 ${value.skipped} · 闸门新增 ${value.gates_added} / 跳过 ${value.gates_skipped}\n导入条目一律 draft、闸门未确认——确认是本机的事。`
            : `导入失败：\n${value.problems.map(problem => `- ${problem}`).join('\n')}`,
        ),
      },
      async execute(args, exec) {
        const file = requiredString(args.file, 'file');
        const cwd = typeof args.cwd === 'string' && args.cwd.trim() !== '' ? args.cwd.trim() : workspaceOf(exec.agent);
        const dir = dirOfCwd(cwd);
        const gatesDir = gateDirPath(cwd, settings.gateDir);
        const result = await importFile({ dir, gatesDir, file, strategy: args.strategy });
        invalidateSkills();
        if (!result.ok) {
          return {
            ok: false, strategy: String(args.strategy ?? 'keep'), added: 0, taken: 0, renamed: 0, skipped: 0,
            gates_added: 0, gates_skipped: 0, problems: result.problems,
          };
        }
        const report = result.report;
        return {
          ok: true,
          strategy: report.strategy,
          added: report.added.length,
          taken: report.taken.length,
          renamed: report.renamed.length,
          skipped: report.skipped.length,
          gates_added: report.gatesAdded.length,
          gates_skipped: report.gatesSkipped.length,
          problems: [],
        };
      },
    }));

    disposers.push(ctx.tools.register({
      name: 'playbook_verify',
      description: '接续检测：把某条（或全部）playbook 里写死的环境假设（反引号里的绝对路径、命令名）在本机实测一遍，给出 verified / needs-review / broken。verified 会写回 verifiedAt/verifiedBy，其它状态不会。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', description: '只检测这一条；缺省检测全部。' },
          cwd: { type: 'string', description: '工作区路径，缺省用当前会话的工作区。' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['verified', 'needs_review', 'broken', 'rows'],
          properties: {
            verified: { type: 'integer' },
            needs_review: { type: 'integer' },
            broken: { type: 'integer' },
            rows: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['id', 'status', 'checks'],
                properties: {
                  id: { type: 'string' },
                  status: { type: 'string' },
                  checks: { type: 'integer' },
                  failed: { type: 'array', items: { type: 'string' } },
                },
              },
            },
          },
        },
        render: (args, value) => textBlock([
          `接续检测：verified ${value.verified} · needs-review ${value.needs_review} · broken ${value.broken}`,
          ...value.rows.map(row => `- ${row.id} · ${row.status} · 检查 ${row.checks} 项${row.failed.length > 0 ? ` · 失败 ${row.failed.join('；')}` : ''}`),
        ].join('\n')),
      },
      async execute(args, exec) {
        const cwd = typeof args.cwd === 'string' && args.cwd.trim() !== '' ? args.cwd.trim() : workspaceOf(exec.agent);
        const dir = dirOfCwd(cwd);
        const { entries } = await listPlaybooks(dir);
        const wanted = typeof args.id === 'string' && args.id.trim() !== '' ? args.id.trim() : undefined;
        const targets = wanted === undefined ? entries : entries.filter(entry => entry.id === wanted);
        if (targets.length === 0) throw new Error(`no playbook "${String(wanted)}" in ${dir}`);
        const identity = handoverIdentity();
        const rows = [];
        for (const entry of targets) {
          const row = await verifyEntry({ dir, entry, host: identity.host });
          rows.push({
            id: row.id,
            status: row.status,
            checks: row.checks,
            failed: row.findings.filter(finding => !finding.ok).map(finding => finding.check),
          });
        }
        return {
          verified: rows.filter(row => row.status === 'verified').length,
          needs_review: rows.filter(row => row.status === 'needs-review').length,
          broken: rows.filter(row => row.status === 'broken').length,
          rows,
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
      input: { hint: 'list [status|all|visible] | show <id> | promote <id> | deprecate <id> | draft <id> | archive <id> | restore <id> | stats | gates [id] | capture [session] | export [file] | import <file> [keep|take|rename] | verify [id]' },
      async handler(invocation) {
        try {
          return await runPlaybookCommand(
            invocation.rawInput ?? '',
            dirOf(invocation.agent),
            invalidateSkills,
            gateDirPath(workspaceOf(invocation.agent), settings.gateDir),
            {
              cwd: workspaceOf(invocation.agent),
              stateRoot: transcriptRoot(),
              currentSession: invocation.agent === undefined ? '' : String(invocation.agent.id),
              host: handoverIdentity().host,
              user: handoverIdentity().user,
              version: PLUGIN_VERSION,
            },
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
    playbookDirOf: agent => draftDirOf(workspaceOf(agent), settings.dir),
    gateDirName: settings.gateDir,
    promptSectionOrder: settings.promptSectionOrder,
    textBlock,
    nowIso,
    optionalService,
    logger: ctx.logger,
  });

  // ---------------------------------------------------------------------
  // Panel routes: the Client dashboard reads these. Read-only except promote,
  // and skipped entirely when the profile has no web server.
  // ---------------------------------------------------------------------
  try {
    registerPlaybookApi(ctx, {
      dirOf: dirOfCwd,
      gateDirOf: cwd => gateDirPath(cwd, settings.gateDir),
      knownWorkspaces: () => workspaces,
      fallbackWorkspace: () => lastWorkspace ?? '',
      version: PLUGIN_VERSION,
      hostName: () => handoverIdentity().host,
      onMutate: () => invalidateSkills(),
      nowIso,
    });
  } catch (error) {
    ctx.logger?.warn?.(`playbook: could not register panel routes: ${String(error)}`);
  }
}

/**
 * Delivery gates: a confirmed, reusable "definition of done" for one task type.
 *
 * A playbook says *how* to do a task; a gate says *when that task is done*. The
 * gate is derived from a playbook, confirmed once by the user, and then enforced
 * on every later task of the same shape. Nothing here touches the runtime - the
 * enforcement lives in `gate-tools.js`; this module is pure bookkeeping so it can
 * be unit-tested without a host.
 *
 * On-disk shape is the same philosophy as the playbook store: Markdown with a
 * small frontmatter subset, human editable and diffable.
 *
 *   <workspace>/.dsh/gates/<id>.md
 *
 * Check items live in the body, one per line, so a gate stays readable:
 *
 *   - [required] tests-green :: 单元测试全绿 :: node --test "tests/*.test.mjs" 退出码 0
 *
 * @module playbook/gates
 */
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { parseDocument, slugify } from './store.js';

/** Default gate directory, relative to the session workspace. */
export const DEFAULT_GATE_DIR = '.dsh/gates';

/** Gate levels, weakest first. */
export const LEVELS = ['L0', 'L1', 'L2', 'L3'];

/** Levels that may block a tool call. */
export const HARD_LEVELS = ['L2', 'L3'];

const EXTENSION = '.md';

/** Resolve the gate directory for one workspace. */
export function gateDir(workspace, dirName = DEFAULT_GATE_DIR) {
  return join(workspace, dirName);
}

function clamp01(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(1, number));
}

function toInt(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : 0;
}

function scalar(value) {
  if (value === null || value === undefined) return '""';
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return String(value);
  return JSON.stringify(String(value));
}

function inlineArray(list) {
  return `[${(list ?? []).map(scalar).join(', ')}]`;
}

function stringList(value) {
  if (!Array.isArray(value)) return [];
  return value.map(item => String(item).trim()).filter(item => item !== '');
}

// ---------------------------------------------------------------------------
// Check items
// ---------------------------------------------------------------------------

/** `- [required] <id> :: <check> :: <evidence>` */
const ITEM_RE = /^\s*[-*]\s*\[(required|optional)\]\s*([A-Za-z0-9._-]+)\s*::\s*(.*?)\s*::\s*(.*?)\s*$/;

/** Parse one check line; `undefined` when the line is not a check item. */
export function parseItemLine(line) {
  const match = ITEM_RE.exec(String(line ?? ''));
  if (match === null) return undefined;
  return {
    id: match[2],
    required: match[1] === 'required',
    check: match[3].trim(),
    evidence: match[4].trim(),
  };
}

/** Every check item declared in a gate body. */
export function parseGateItems(body) {
  const items = [];
  for (const line of String(body ?? '').split(/\r?\n/)) {
    const item = parseItemLine(line);
    if (item !== undefined) items.push(item);
  }
  return items;
}

/** Render check items back into body lines. */
export function renderGateItems(items) {
  return (items ?? [])
    .map(item => `- [${item.required === false ? 'optional' : 'required'}] ${item.id} :: ${String(item.check ?? '').trim()} :: ${String(item.evidence ?? '').trim()}`)
    .join('\n');
}

/** History lines recorded under `## 历史`. */
export function parseGateHistory(body) {
  const lines = String(body ?? '').split(/\r?\n/);
  const out = [];
  let active = false;
  for (const line of lines) {
    if (/^##\s*历史/.test(line.trim())) {
      active = true;
      continue;
    }
    if (active && /^##\s/.test(line.trim())) break;
    if (!active) continue;
    const match = /^\s*[-*]\s*(.+?)\s*$/.exec(line);
    if (match !== null) out.push(match[1]);
  }
  return out;
}

/** Render a gate body from its structured fields. */
export function renderGateBody(gate) {
  const parts = [`# 闸门：${gate.title}`];
  if (gate.when !== undefined && String(gate.when).trim() !== '') {
    parts.push(`## 何时适用\n${String(gate.when).trim()}`);
  }
  parts.push(`## 检查项\n${renderGateItems(gate.items)}`);
  const history = Array.isArray(gate.history) ? gate.history : [];
  if (history.length > 0) {
    parts.push(`## 历史\n${history.map(line => `- ${line}`).join('\n')}`);
  }
  return `${parts.join('\n\n')}\n`;
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

/** Normalize a raw `factors` object (clamped numbers, strict booleans). */
export function normalizeFactors(input) {
  const factors = input !== null && typeof input === 'object' ? input : {};
  return {
    touchSurface: clamp01(factors.touchSurface),
    chainLength: clamp01(factors.chainLength),
    cognitiveLoad: clamp01(factors.cognitiveLoad),
    irreversible: factors.irreversible === true,
    objectiveCheck: factors.objectiveCheck === true,
  };
}

/** Normalize parsed frontmatter + body into one gate. */
export function normalizeGate(data, body, file) {
  const stats = data.stats !== null && typeof data.stats === 'object' ? data.stats : {};
  const applies = data.applies !== null && typeof data.applies === 'object' ? data.applies : {};
  const fallbackId = basename(file, EXTENSION);
  const tags = stringList(applies.tags).length > 0 ? stringList(applies.tags) : stringList(data.tags);
  return {
    id: String(data.id ?? '').trim() || fallbackId,
    title: String(data.title ?? '').trim() || fallbackId,
    level: LEVELS.includes(data.level) ? data.level : 'L1',
    confirmedByUser: data.confirmed_by_user === true,
    confirmedAt: String(data.confirmed_at ?? ''),
    updated: String(data.updated ?? ''),
    applies: { tags },
    sources: stringList(data.sources),
    factors: normalizeFactors(data.factors),
    stats: {
      runs: toInt(stats.runs),
      passed: toInt(stats.passed),
      failed: toInt(stats.failed),
      reworks: toInt(stats.reworks),
    },
    items: parseGateItems(body),
    history: parseGateHistory(body),
    when: gateWhenOf(body),
    body: String(body ?? '').trim(),
    file,
  };
}

/** The `## 何时适用` paragraph, if the body has one. */
function gateWhenOf(body) {
  const match = /^##\s*何时适用\s*\r?\n([\s\S]*?)(?=\r?\n##\s|\s*$)/m.exec(String(body ?? ''));
  return match === null ? '' : match[1].trim();
}

/** Serialize one gate back to a Markdown document. */
export function serializeGate(gate) {
  const lines = [
    '---',
    `id: ${scalar(gate.id)}`,
    `title: ${scalar(gate.title)}`,
    `level: ${scalar(gate.level)}`,
    `confirmed_by_user: ${gate.confirmedByUser === true}`,
    `confirmed_at: ${scalar(gate.confirmedAt ?? '')}`,
    `updated: ${scalar(gate.updated ?? '')}`,
    'applies:',
    `  tags: ${inlineArray(gate.applies?.tags ?? [])}`,
    `sources: ${inlineArray(gate.sources ?? [])}`,
    'factors:',
    `  touchSurface: ${clamp01(gate.factors?.touchSurface)}`,
    `  chainLength: ${clamp01(gate.factors?.chainLength)}`,
    `  cognitiveLoad: ${clamp01(gate.factors?.cognitiveLoad)}`,
    `  irreversible: ${gate.factors?.irreversible === true}`,
    `  objectiveCheck: ${gate.factors?.objectiveCheck === true}`,
    'stats:',
    `  runs: ${toInt(gate.stats?.runs)}`,
    `  passed: ${toInt(gate.stats?.passed)}`,
    `  failed: ${toInt(gate.stats?.failed)}`,
    `  reworks: ${toInt(gate.stats?.reworks)}`,
    '---',
    '',
  ];
  const body = typeof gate.body === 'string' && gate.body.trim() !== ''
    ? gate.body
    : renderGateBody(gate);
  return `${lines.join('\n')}${body.trim()}\n`;
}

/** Read and normalize one gate file; `undefined` when it is unreadable. */
export async function readGate(file) {
  try {
    const text = await readFile(file, 'utf8');
    const { data, body } = parseDocument(text);
    return normalizeGate(data, body, file);
  } catch {
    return undefined;
  }
}

/** List every gate in one directory. A damaged file never hides the healthy ones. */
export async function listGates(dir) {
  let names;
  try {
    names = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error !== null && typeof error === 'object' && error.code === 'ENOENT') {
      return { gates: [], errors: [] };
    }
    return { gates: [], errors: [{ file: dir, message: String(error) }] };
  }
  const gates = [];
  const errors = [];
  for (const dirent of names) {
    if (!dirent.isFile() || !dirent.name.toLowerCase().endsWith(EXTENSION)) continue;
    const file = join(dir, dirent.name);
    const gate = await readGate(file);
    if (gate === undefined) {
      errors.push({ file, message: 'unreadable or malformed gate document' });
      continue;
    }
    gates.push(gate);
  }
  gates.sort((left, right) => String(right.updated).localeCompare(String(left.updated)));
  return { gates, errors };
}

/** Write one gate atomically; returns the file path written. */
export async function writeGate(dir, gate) {
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${gate.id}${EXTENSION}`);
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, serializeGate(gate), 'utf8');
  await rename(temp, file);
  return file;
}

/** Gate id from a title - same ASCII kebab rules as playbook ids. */
export function gateId(title) {
  return slugify(title);
}

/** Replace check items on a gate, keeping the body in sync. */
export function withItems(gate, items, history) {
  const next = {
    ...gate,
    items,
    history: history ?? gate.history ?? [],
  };
  next.body = renderGateBody(next);
  return next;
}

// ---------------------------------------------------------------------------
// Risk -> level
// ---------------------------------------------------------------------------

/**
 * `D`: how hard it is to get this right.
 * `touchSurface` / `chainLength` / `cognitiveLoad` are 0..1 judgements; an
 * objective check discounts them, irreversibility is added as a hard surcharge.
 */
export function difficultyFactor(factors = {}) {
  const base = (
    clamp01(factors.touchSurface)
    + clamp01(factors.chainLength)
    + clamp01(factors.cognitiveLoad)
  ) / 3;
  const discounted = base * (factors.objectiveCheck ? 0.7 : 1);
  return clamp01(discounted + (factors.irreversible ? 0.3 : 0));
}

/** `P`: how often this task type has actually passed before. Unknown = neutral. */
export function successFactor(stats = {}, reworkWeight = 2) {
  const runs = toInt(stats.runs);
  if (runs === 0) return 0.5;
  const denominator = runs + toInt(stats.reworks) * reworkWeight;
  return clamp01(toInt(stats.passed) / (denominator === 0 ? 1 : denominator));
}

/** `R = 0.5·D + 0.5·(1−P)`. */
export function riskScore(difficulty, success) {
  return clamp01(0.5 * clamp01(difficulty) + 0.5 * (1 - clamp01(success)));
}

/** Map a risk score onto a gate level. */
export function levelFor(risk) {
  const value = clamp01(risk);
  if (value < 0.25) return 'L0';
  if (value < 0.5) return 'L1';
  if (value < 0.75) return 'L2';
  return 'L3';
}

/** Full risk breakdown, used by `gate_propose` so the numbers are visible. */
export function assess({ factors = {}, stats = {} } = {}) {
  const difficulty = difficultyFactor(factors);
  const success = successFactor(stats);
  const risk = riskScore(difficulty, success);
  return {
    difficulty: Number(difficulty.toFixed(3)),
    success: Number(success.toFixed(3)),
    risk: Number(risk.toFixed(3)),
    level: levelFor(risk),
  };
}

/** Relevance of one gate to a task; higher is better, 0 means "no signal". */
export function gateMatches(gate, { tags = [], query = '' } = {}) {
  const wanted = tags.map(tag => String(tag).trim().toLowerCase()).filter(tag => tag !== '');
  const gateTags = (gate.applies?.tags ?? []).map(tag => String(tag).toLowerCase());
  let score = 0;
  for (const tag of wanted) {
    if (gateTags.includes(tag)) {
      score += 6;
      continue;
    }
    if (gateTags.some(gateTag => gateTag.includes(tag) || tag.includes(gateTag))) score += 3;
  }
  const terms = String(query).toLowerCase().split(/[\s,，、;；]+/).filter(term => term !== '');
  if (terms.length > 0) {
    const haystack = `${gate.title} ${gateTags.join(' ')}`.toLowerCase();
    for (const term of terms) if (haystack.includes(term)) score += 2;
  }
  return score;
}

/** Stats after one recorded outcome. */
export function nextGateStats(stats = {}, outcome) {
  const next = {
    runs: toInt(stats.runs),
    passed: toInt(stats.passed),
    failed: toInt(stats.failed),
    reworks: toInt(stats.reworks),
  };
  if (outcome === 'pass') {
    next.runs += 1;
    next.passed += 1;
  } else if (outcome === 'fail') {
    next.runs += 1;
    next.failed += 1;
    next.reworks += 1;
  }
  return next;
}

/** Required items that still have no recorded evidence. */
export function missingEvidence(gate, recorded = new Map()) {
  return (gate?.items ?? [])
    .filter(item => item.required && !recorded.has(item.id))
    .map(item => item.id);
}

/** Required items whose recorded evidence is a failure. */
export function failedEvidence(gate, recorded = new Map()) {
  return (gate?.items ?? [])
    .filter(item => item.required && recorded.get(item.id)?.status === 'failed')
    .map(item => item.id);
}

/** Compact gate line for tool output and the prompt section. */
export function summarizeGate(gate, score) {
  return {
    id: gate.id,
    title: gate.title,
    level: gate.level,
    confirmed_by_user: gate.confirmedByUser === true,
    tags: gate.applies?.tags ?? [],
    factors: gate.factors,
    assessment: assess({ factors: gate.factors, stats: gate.stats }),
    stats: gate.stats,
    items: (gate.items ?? []).map(item => ({ id: item.id, required: item.required, check: item.check })),
    file: gate.file,
    ...(score === undefined ? {} : { score: Number(score.toFixed(2)) }),
  };
}

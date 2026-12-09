/**
 * Portable handover: carry a workspace's playbooks and gates to another machine.
 *
 * The point is the handover case: someone finishes a task, distills it into
 * playbooks and confirmed gates, then leaves. The next person opens the same
 * workspace on another machine and should get the distilled knowledge - not a
 * chat log they have to reread.
 *
 * A bundle is one self-contained JSON file (easy to commit, mail, or paste into
 * a chat): every playbook and gate document verbatim, plus where it came from,
 * what it needs, and a checksum so a truncated copy is caught instead of
 * imported half-way. Import never trusts the source blindly: everything lands
 * as `draft`, gates lose their confirmation, and environment assumptions are
 * verified separately by {@link verifyEntries} before anyone relies on them.
 *
 * @module playbook/handover
 */
import { createHash } from 'node:crypto';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { homedir } from 'node:os';
import {
  freeId,
  listPlaybooks,
  normalizeEntry,
  slugify,
  writePlaybook,
} from './store.js';
import { listGates, writeGate } from './gates.js';

/** Marker written into every bundle so a stray JSON file is rejected clearly. */
export const BUNDLE_KIND = 'dsh-playbook-handover';

/** Bundle layout version; bump only on a breaking change. */
export const SCHEMA_VERSION = 1;

/** Conflict strategies when an imported id already exists. */
export const STRATEGIES = ['keep', 'take', 'rename'];

/** Command words treated as runnable tools when scanning a playbook body. */
const COMMAND_WORDS = new Set([
  'bash', 'cargo', 'cmd', 'curl', 'docker', 'dotnet', 'git', 'go', 'java',
  'kubectl', 'make', 'node', 'npm', 'npx', 'pip', 'pip3', 'pnpm', 'powershell',
  'pwsh', 'python', 'python3', 'scp', 'sh', 'ssh', 'tar', 'tsx', 'uv', 'uvx',
  'where', 'which', 'yarn', 'zstd',
]);

/** Render one playbook as the plain object stored inside a bundle. */
function bundlePlaybook(entry) {
  return {
    id: entry.id,
    title: entry.title,
    status: entry.status,
    scope: entry.scope,
    tags: entry.tags,
    whenToUse: entry.whenToUse,
    created: entry.created,
    updated: entry.updated,
    sourceSession: entry.sourceSession,
    stats: entry.stats,
    body: entry.body,
  };
}

/** Render one gate as the plain object stored inside a bundle. */
function bundleGate(gate) {
  return {
    id: gate.id,
    title: gate.title,
    level: gate.level,
    applies: gate.applies,
    sources: gate.sources,
    factors: gate.factors,
    stats: gate.stats,
    items: gate.items,
    when: gate.when,
  };
}

/** Deterministic string the checksum is computed over. */
function canonical(bundle) {
  return JSON.stringify({
    kind: bundle.kind,
    schemaVersion: bundle.schemaVersion,
    source: bundle.source,
    requires: bundle.requires,
    playbooks: bundle.playbooks,
    gates: bundle.gates,
  });
}

/** SHA-256 of the bundle contents, hex. */
export function checksumOf(bundle) {
  return createHash('sha256').update(canonical(bundle), 'utf8').digest('hex');
}

/** Build the bundle object (no file I/O). */
export function buildBundle({ workspace, playbooks, gates, dshVersion, producer, host, user, at }) {
  const bundle = {
    kind: BUNDLE_KIND,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: at ?? new Date().toISOString(),
    source: { workspace, host: host ?? null, user: user ?? null, producer: producer ?? null },
    requires: { dshVersion: dshVersion ?? null, node: process.version },
    counts: { playbooks: playbooks.length, gates: gates.length },
    playbooks: playbooks.map(bundlePlaybook),
    gates: gates.map(bundleGate),
  };
  bundle.checksum = checksumOf(bundle);
  return bundle;
}

/**
 * Parse and validate a bundle.
 *
 * Returns `{ok: true, bundle}` or `{ok: false, problems}` - a half-valid bundle
 * is rejected entirely rather than imported partially.
 */
export function parseBundle(text) {
  const problems = [];
  let raw;
  try {
    raw = JSON.parse(String(text));
  } catch (error) {
    return { ok: false, problems: [`不是合法 JSON：${String(error.message ?? error)}`] };
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, problems: ['根节点必须是对象'] };
  }
  if (raw.kind !== BUNDLE_KIND) problems.push(`kind 不是 ${BUNDLE_KIND}（读到 ${String(raw.kind)}）`);
  if (raw.schemaVersion !== SCHEMA_VERSION) problems.push(`schemaVersion 不受支持：${String(raw.schemaVersion)}（本机 ${SCHEMA_VERSION}）`);
  if (!Array.isArray(raw.playbooks)) problems.push('playbooks 必须是数组');
  if (!Array.isArray(raw.gates)) problems.push('gates 必须是数组');
  if (problems.length === 0) {
    for (const [index, item] of raw.playbooks.entries()) {
      if (item === null || typeof item !== 'object') { problems.push(`playbooks[${index}] 不是对象`); continue; }
      if (typeof item.body !== 'string' || item.body.trim() === '') problems.push(`playbooks[${index}] 缺少 body`);
      if (String(item.id ?? '').trim() === '' && String(item.title ?? '').trim() === '') {
        problems.push(`playbooks[${index}] 既没有 id 也没有 title`);
      }
    }
    for (const [index, item] of raw.gates.entries()) {
      if (item === null || typeof item !== 'object') problems.push(`gates[${index}] 不是对象`);
      else if (typeof item.id !== 'string' || item.id.trim() === '') problems.push(`gates[${index}] 缺少 id`);
    }
  }
  if (problems.length === 0) {
    const expected = checksumOf(raw);
    if (typeof raw.checksum !== 'string' || raw.checksum !== expected) {
      problems.push(`校验和不匹配（文件里的 ${String(raw.checksum).slice(0, 12)}… / 重算的 ${expected.slice(0, 12)}…）`);
    }
  }
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, bundle: raw };
}

/** Export the workspace's playbooks and gates into one bundle file. */
export async function exportBundle({ workspace, dir, gatesDir, out, dshVersion, producer, host, user }) {
  const books = await listPlaybooks(dir);
  const gates = await listGates(gatesDir);
  const bundle = buildBundle({
    workspace,
    playbooks: books.entries,
    gates: gates.gates,
    dshVersion,
    producer,
    host,
    user,
  });
  const file = out ?? join(workspace, '.dsh', `handover-${bundle.exportedAt.slice(0, 10)}.json`);
  await mkdir(dirname(file), { recursive: true });
  const text = `${JSON.stringify(bundle, null, 2)}\n`;
  await writeFile(file, text, 'utf8');
  return { file, bytes: Buffer.byteLength(text, 'utf8'), counts: bundle.counts };
}

/**
 * Import a parsed bundle into a workspace.
 *
 * Every imported playbook lands as `draft` (never active - activation is a human
 * decision per machine), loses its verification stamp (a different machine is a
 * different environment), and keeps its usage counters so the history survives
 * the move. Gates come back unconfirmed.
 */
export async function importBundle({ dir, gatesDir, bundle, strategy, at }) {
  const mode = STRATEGIES.includes(strategy) ? strategy : 'keep';
  const stamp = at ?? new Date().toISOString();
  const existing = await listPlaybooks(dir);
  const taken = new Set(existing.entries.map(entry => entry.id));
  const report = { strategy: mode, added: [], taken: [], renamed: [], skipped: [], gatesAdded: [], gatesRenamed: [], gatesSkipped: [] };

  for (const item of bundle.playbooks) {
    const baseId = slugify(String(item.id ?? item.title ?? 'imported')) || 'imported';
    let id = baseId;
    const conflict = taken.has(baseId);
    if (conflict && mode === 'keep') { report.skipped.push(baseId); continue; }
    if (conflict && mode === 'rename') {
      id = freeId(baseId, taken);
      report.renamed.push({ from: baseId, to: id });
    } else if (conflict) {
      report.taken.push(baseId);
    } else {
      report.added.push(id);
    }
    const entry = normalizeEntry(
      {
        id,
        title: item.title ?? id,
        status: 'draft',
        scope: item.scope ?? 'project',
        tags: item.tags ?? [],
        whenToUse: item.whenToUse ?? '',
        created: item.created ?? stamp,
        updated: stamp,
        sourceSession: item.sourceSession,
        stats: item.stats,
      },
      item.body,
      `${id}.md`,
    );
    entry.verifiedAt = undefined;
    entry.verifiedBy = undefined;
    await writePlaybook(dir, entry);
    taken.add(id);
  }

  const existingGates = await listGates(gatesDir);
  const gateIds = new Set(existingGates.gates.map(gate => gate.id));
  for (const item of bundle.gates) {
    const baseId = slugify(String(item.id ?? item.title ?? 'imported')) || 'imported';
    let id = baseId;
    if (gateIds.has(baseId)) {
      if (mode === 'keep') { report.gatesSkipped.push(baseId); continue; }
      if (mode === 'rename') {
        id = freeId(baseId, gateIds);
        report.gatesRenamed.push({ from: baseId, to: id });
      }
    } else {
      report.gatesAdded.push(id);
    }
    const gate = {
      id,
      title: item.title ?? id,
      level: item.level ?? 'L1',
      confirmedByUser: false,
      confirmedAt: '',
      updated: stamp,
      applies: item.applies ?? { tags: [] },
      sources: item.sources ?? [],
      factors: item.factors,
      stats: item.stats ?? { runs: 0, passed: 0, failed: 0, reworks: 0 },
      items: Array.isArray(item.items) ? item.items : [],
      history: [],
      when: item.when ?? '',
    };
    await writeGate(gatesDir, gate);
    gateIds.add(id);
  }
  return report;
}

/** Expand `~/x` and normalise a backticked path from a playbook body. */
function resolveCheckPath(value) {
  if (value === '~' || value.startsWith('~/') || value.startsWith('~\\')) {
    return join(homedir(), value.slice(1));
  }
  return value;
}

/** A path or command mention is only checkable when it has no placeholder. */
function isConcrete(value) {
  return !/[<>*$%]/.test(value);
}

/**
 * First path segments that are plausibly real filesystem roots.
 *
 * Without this, prose like `/api/status` or a slash command spelled with a
 * leading slash turns into a "missing path" and the check cries wolf. A path is
 * only checked when its first segment is a known root or it uses a drive letter.
 */
const POSIX_ROOTS = new Set([
  'bin', 'boot', 'data', 'dev', 'etc', 'home', 'lib', 'media', 'mnt', 'opt',
  'private', 'proc', 'root', 'run', 'sbin', 'srv', 'sys', 'tmp', 'usr', 'var',
  'workspace', 'work',
]);

/** Segments that only ever appear as placeholders, never on a real machine. */
function hasPlaceholderSegment(value) {
  return value.split(/[\\/]+/).some(segment => /^(x{2,}|xxx+|foo|bar|baz|your[-_].*)$/i.test(segment));
}

/** True when a backticked span is worth turning into a filesystem check. */
function looksLikeCheckablePath(raw) {
  if (!isConcrete(raw)) return false;
  if (/^https?:\/\//i.test(raw) || /^localhost[:/]/i.test(raw)) return false;
  if (hasPlaceholderSegment(raw)) return false;
  if (/^[A-Za-z]:[\\/]/.test(raw)) return raw.replace(/[\\/]+$/, '').length > 2;
  if (!raw.startsWith('/')) return raw.startsWith('~/') || raw.startsWith('~\\');
  const first = raw.slice(1).split(/[\\/]/)[0];
  if (first === '') return false;
  return POSIX_ROOTS.has(first);
}

/**
 * Extract the environment assumptions written in a playbook body.
 *
 * Deliberately narrow: only backticked spans count, so prose cannot turn into a
 * false check. `~/...` is expanded; anything with a placeholder is skipped.
 */
export function extractChecks(body) {
  const text = String(body ?? '');
  const checks = [];
  const seen = new Set();
  for (const match of text.matchAll(/`([^`\n]{1,400})`/g)) {
    const raw = match[1].trim();
    if (raw === '') continue;
    if (looksLikeCheckablePath(raw)) {
      const resolved = resolveCheckPath(raw);
      const key = `path:${resolved}`;
      if (!seen.has(key)) { seen.add(key); checks.push({ kind: 'path', value: raw, resolved }); }
      continue;
    }
    // A glob (`tests/*.test.mjs`) or a flag is normal in a command line, so only
    // the command word itself has to be concrete.
    const first = raw.split(/\s+/)[0];
    if (!COMMAND_WORDS.has(first) || !isConcrete(first)) continue;
    const key = `command:${first}`;
    if (!seen.has(key)) { seen.add(key); checks.push({ kind: 'command', value: first }); }
  }
  return checks;
}

/** True when `name` resolves to an executable on PATH. */
export async function hasCommand(name) {
  const pathValue = process.env.PATH ?? '';
  const extensions = process.platform === 'win32'
    ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : [''];
  for (const dir of pathValue.split(delimiter)) {
    if (dir.trim() === '') continue;
    for (const extension of extensions) {
      try {
        await access(join(dir, name + extension), constants.X_OK);
        return true;
      } catch {
        // keep looking
      }
    }
  }
  return false;
}

/**
 * Verify one entry's environment assumptions and stamp the result.
 *
 * `verified` means every checkable assumption holds *on this machine*;
 * `needs-review` means nothing checkable was written, or only a command is
 * missing (a tool can be installed, and may simply belong to the target
 * machine); `broken` means a path the playbook depends on does not exist here.
 * Only `verified` stamps `verifiedAt`/`verifiedBy` - a failed check must not
 * look trustworthy.
 */
export async function verifyEntry({ dir, entry, host, at }) {
  const stamp = at ?? new Date().toISOString();
  const checks = extractChecks(entry.body);
  const findings = [];
  for (const check of checks) {
    if (check.kind === 'path') {
      let ok = true;
      try {
        await access(check.resolved, constants.F_OK);
      } catch {
        ok = false;
      }
      findings.push({ check: `path ${check.value}`, ok });
    } else {
      const ok = await hasCommand(check.value);
      findings.push({ check: `command ${check.value}`, ok });
    }
  }
  const failed = findings.filter(finding => !finding.ok);
  const pathFailed = failed.some(finding => finding.check.startsWith('path '));
  const status = findings.length === 0
    ? 'needs-review'
    : pathFailed
      ? 'broken'
      : failed.length > 0
        ? 'needs-review'
        : 'verified';
  const updated = {
    ...entry,
    verifiedAt: status === 'verified' ? stamp : undefined,
    verifiedBy: status === 'verified' ? (host ?? null) : undefined,
  };
  await writePlaybook(dir, updated);
  return { id: entry.id, title: entry.title, status, checks: findings.length, findings, verifiedAt: updated.verifiedAt ?? null };
}

/** Read a bundle file and import it. */
export async function importFile({ dir, gatesDir, file, strategy }) {
  const text = await readFile(file, 'utf8');
  const parsed = parseBundle(text);
  if (!parsed.ok) return { ok: false, problems: parsed.problems };
  const report = await importBundle({ dir, gatesDir, bundle: parsed.bundle, strategy });
  return { ok: true, source: parsed.bundle.source, exportedAt: parsed.bundle.exportedAt, report };
}

/**
 * Playbook store: one Markdown file per playbook, YAML frontmatter + body.
 *
 * The on-disk shape is deliberately human-editable: frontmatter carries the
 * machine fields (id/status/tags/whenToUse/stats), the body carries the SOP and
 * the pitfall list. Nothing here needs a YAML dependency - the frontmatter
 * subset we write and read is strings, numbers, booleans, inline string arrays
 * and one level of nesting (`stats`).
 *
 * @module playbook/store
 */
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';

/** Default store directory, relative to the session workspace. */
export const DEFAULT_DIR = '.dsh/playbooks';

/**
 * Allowed lifecycle states.
 *
 * `archived` is the retirement state for experience that no longer applies
 * (a finished project, a machine that is gone). The file stays on disk so the
 * knowledge can be restored instead of being lost to a hard delete.
 */
export const STATUSES = ['draft', 'active', 'deprecated', 'archived'];

/** Files the store owns. */
const EXTENSION = '.md';

/** Resolve the store directory for one workspace. */
export function playbookDir(workspace, dirName = DEFAULT_DIR) {
  return join(workspace, dirName);
}

/**
 * File-name-safe, ASCII, kebab-case id derived from a title.
 *
 * Skill names must be ASCII kebab-case, and a playbook id becomes one
 * (`playbook-<id>`), so a CJK title cannot carry its own script into the id.
 * The human-readable title still lives in the `title` frontmatter field; only
 * the id is normalized. A title with no ASCII alphanumerics at all falls back
 * to a short content hash so the id stays stable and unique.
 */
export function slugify(input) {
  const ascii = String(input ?? '')
    .replace(/['"`]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 60)
    .replace(/-+$/g, '');
  if (ascii !== '') return ascii;
  const source = String(input ?? '').trim();
  return `pb-${hash8(source === '' ? 'untitled' : source)}`;
}

/** Short deterministic content hash for ids that cannot be spelled in ASCII. */
function hash8(value) {
  return createHash('sha1').update(value).digest('hex').slice(0, 8);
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

function parseAtom(raw) {
  const value = raw.trim();
  if (value === '') return '';
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value);
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1);
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value === 'null' || value === '~') return null;
  if (/^-?\d+$/.test(value)) return Number(value);
  return value;
}

/** Split an inline array body on commas that are not inside quotes. */
function splitInline(body) {
  const parts = [];
  let current = '';
  let quote = '';
  for (const char of body) {
    if (quote !== '') {
      current += char;
      if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === ',') {
      parts.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts.filter(part => part.trim() !== '');
}

function parseValue(raw) {
  const value = raw.trim();
  if (value.startsWith('[') && value.endsWith(']')) {
    return splitInline(value.slice(1, -1)).map(parseAtom);
  }
  return parseAtom(value);
}

/** Parse the frontmatter subset: scalars, inline arrays, one nested block. */
export function parseFrontmatter(text) {
  const out = {};
  const lines = String(text).split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_-]*):(.*)$/.exec(line);
    if (match === null) continue;
    const rest = match[2].trim();
    if (rest !== '') {
      out[match[1]] = parseValue(rest);
      continue;
    }
    const nested = {};
    let cursor = index + 1;
    for (; cursor < lines.length; cursor += 1) {
      const child = lines[cursor];
      if (child.trim() === '') continue;
      const childMatch = /^\s+([A-Za-z_][A-Za-z0-9_-]*):(.*)$/.exec(child);
      if (childMatch === null) break;
      nested[childMatch[1]] = parseValue(childMatch[2]);
    }
    index = cursor - 1;
    out[match[1]] = nested;
  }
  return out;
}

/** Split one document into frontmatter data and body. */
export function parseDocument(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n?/.exec(String(text));
  if (match === null) return { data: {}, body: String(text) };
  return { data: parseFrontmatter(match[1]), body: String(text).slice(match[0].length) };
}

function toInt(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : 0;
}

function toStringList(value) {
  if (!Array.isArray(value)) return [];
  return value.map(item => String(item).trim()).filter(item => item !== '');
}

/** Normalize parsed frontmatter + body into one entry. */
export function normalizeEntry(data, body, file) {
  const stats = data.stats !== null && typeof data.stats === 'object' ? data.stats : {};
  const fallbackId = basename(file, EXTENSION);
  return {
    id: String(data.id ?? '').trim() || fallbackId,
    title: String(data.title ?? '').trim() || fallbackId,
    status: STATUSES.includes(data.status) ? data.status : 'draft',
    scope: String(data.scope ?? 'project').trim() || 'project',
    tags: toStringList(data.tags),
    whenToUse: String(data.whenToUse ?? '').trim(),
    created: String(data.created ?? '').trim(),
    updated: String(data.updated ?? '').trim(),
    sourceSession: data.sourceSession === undefined ? undefined : String(data.sourceSession),
    // Set by `playbook_verify`: when the environment assumptions of this entry
    // were last checked and by which machine. Absent means "never checked here".
    verifiedAt: data.verifiedAt === undefined ? undefined : String(data.verifiedAt),
    verifiedBy: data.verifiedBy === undefined ? undefined : String(data.verifiedBy),
    stats: {
      uses: toInt(stats.uses),
      ok: toInt(stats.ok),
      fail: toInt(stats.fail),
      lastUsed: stats.lastUsed === undefined ? undefined : String(stats.lastUsed),
      lastOutcome: stats.lastOutcome === undefined ? undefined : String(stats.lastOutcome),
    },
    body: `${String(body ?? '').trim()}\n`,
    file,
  };
}

/** Render the Markdown body from the structured capture fields. */
export function renderBody(entry) {
  const parts = [`# ${entry.title}`];
  if (entry.summary !== undefined && String(entry.summary).trim() !== '') {
    parts.push(String(entry.summary).trim());
  }
  if (entry.whenToUse !== undefined && String(entry.whenToUse).trim() !== '') {
    parts.push(`## 何时使用\n${String(entry.whenToUse).trim()}`);
  }
  const preconditions = toStringList(entry.preconditions);
  if (preconditions.length > 0) {
    parts.push(`## 前置条件\n${preconditions.map(item => `- ${item}`).join('\n')}`);
  }
  const steps = toStringList(entry.steps);
  if (steps.length > 0) {
    parts.push(`## SOP\n${steps.map((step, index) => `${index + 1}. ${step}`).join('\n')}`);
  }
  const pitfalls = Array.isArray(entry.pitfalls) ? entry.pitfalls : [];
  if (pitfalls.length > 0) {
    const blocks = pitfalls.map(pitfall => {
      const lines = [`### ${String(pitfall.symptom ?? '').trim()}`];
      if (pitfall.cause !== undefined && String(pitfall.cause).trim() !== '') {
        lines.push(`- 原因：${String(pitfall.cause).trim()}`);
      }
      if (pitfall.fix !== undefined && String(pitfall.fix).trim() !== '') {
        lines.push(`- 解决：${String(pitfall.fix).trim()}`);
      }
      return lines.join('\n');
    });
    parts.push(`## 坑\n${blocks.join('\n\n')}`);
  }
  const verification = toStringList(entry.verification);
  if (verification.length > 0) {
    parts.push(`## 验证\n${verification.map(item => `- ${item}`).join('\n')}`);
  }
  if (entry.evidence !== undefined && String(entry.evidence).trim() !== '') {
    parts.push(`## 证据\n${String(entry.evidence).trim()}`);
  }
  return `${parts.join('\n\n')}\n`;
}

/** Serialize one entry back to a Markdown document. */
export function serialize(entry) {
  const stats = entry.stats ?? {};
  const lines = [
    '---',
    `id: ${scalar(entry.id)}`,
    `title: ${scalar(entry.title)}`,
    `status: ${scalar(entry.status)}`,
    `scope: ${scalar(entry.scope ?? 'project')}`,
    `tags: ${inlineArray(entry.tags)}`,
    `whenToUse: ${scalar(entry.whenToUse ?? '')}`,
    `created: ${scalar(entry.created ?? '')}`,
    `updated: ${scalar(entry.updated ?? '')}`,
  ];
  if (entry.sourceSession !== undefined && entry.sourceSession !== '') {
    lines.push(`sourceSession: ${scalar(entry.sourceSession)}`);
  }
  if (entry.verifiedAt !== undefined && entry.verifiedAt !== '') {
    lines.push(`verifiedAt: ${scalar(entry.verifiedAt)}`);
  }
  if (entry.verifiedBy !== undefined && entry.verifiedBy !== '') {
    lines.push(`verifiedBy: ${scalar(entry.verifiedBy)}`);
  }
  lines.push(
    'stats:',
    `  uses: ${toInt(stats.uses)}`,
    `  ok: ${toInt(stats.ok)}`,
    `  fail: ${toInt(stats.fail)}`,
  );
  if (stats.lastUsed !== undefined && stats.lastUsed !== '') {
    lines.push(`  lastUsed: ${scalar(stats.lastUsed)}`);
  }
  if (stats.lastOutcome !== undefined && stats.lastOutcome !== '') {
    lines.push(`  lastOutcome: ${scalar(stats.lastOutcome)}`);
  }
  lines.push('---', '');
  const body = typeof entry.body === 'string' && entry.body.trim() !== ''
    ? entry.body
    : renderBody(entry);
  return `${lines.join('\n')}${body.trim()}\n`;
}

/** Read and normalize one playbook file; `undefined` when it is unreadable. */
export async function readPlaybook(file) {
  try {
    const text = await readFile(file, 'utf8');
    const { data, body } = parseDocument(text);
    return normalizeEntry(data, body, file);
  } catch {
    return undefined;
  }
}

/**
 * List every playbook in one store directory.
 * Returns `{ entries, errors }` - a damaged file never hides the healthy ones.
 */
export async function listPlaybooks(dir) {
  let names;
  try {
    names = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error !== null && typeof error === 'object' && error.code === 'ENOENT') {
      return { entries: [], errors: [] };
    }
    return { entries: [], errors: [{ file: dir, message: String(error) }] };
  }
  const entries = [];
  const errors = [];
  for (const dirent of names) {
    if (!dirent.isFile() || !dirent.name.toLowerCase().endsWith(EXTENSION)) continue;
    const file = join(dir, dirent.name);
    const entry = await readPlaybook(file);
    if (entry === undefined) {
      errors.push({ file, message: 'unreadable or malformed playbook document' });
      continue;
    }
    entries.push(entry);
  }
  entries.sort((left, right) => String(right.updated).localeCompare(String(left.updated)));
  return { entries, errors };
}

/** Write one entry atomically; returns the file path written. */
export async function writePlaybook(dir, entry) {
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${entry.id}${EXTENSION}`);
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, serialize(entry), 'utf8');
  await rename(temp, file);
  return file;
}

/**
 * Record one real use of an entry.
 *
 * `uses` has to be written by whoever hands the body to a model, otherwise the
 * demotion rules in `nextStatusAfterFeedback` never see the difference between
 * experience that keeps working and experience nobody ever reads.
 *
 * Mutation is in place (the caller already holds the entry and writes it back);
 * `updated` is deliberately untouched so browsing order stays a publication
 * order rather than a popularity order.
 */
export function touchUsage(entry, at) {
  entry.stats.uses += 1;
  entry.stats.lastUsed = at;
  return entry;
}

/** Ids the store accepts back from a request: no separators, no traversal. */
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/i;

/**
 * Remove one playbook file. Returns `false` when the id is unusable or the
 * file is already gone; throws only on a real filesystem failure.
 */
export async function deletePlaybook(dir, id) {
  const name = String(id ?? '');
  if (!ID_PATTERN.test(name) || name.includes('..')) return false;
  try {
    await unlink(join(dir, `${name}${EXTENSION}`));
    return true;
  } catch (error) {
    if (error !== null && typeof error === 'object' && error.code === 'ENOENT') return false;
    throw error;
  }
}

/** Pick a free id, suffixing `-2`, `-3`, ... when the slug is taken. */
export function freeId(slug, taken) {
  if (!taken.has(slug)) return slug;
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${slug}-${index}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${slug}-${Date.now()}`;
}

/**
 * Relevance of an entry to a query, without the track-record bonus.
 *
 * Kept separate from {@link scoreEntry} because the two answer different
 * questions: relevance decides *whether* an entry is worth showing, the
 * track-record bonus decides only the *order* of entries that already are.
 * A paid-off entry with no textual match must not sneak past a relevance floor.
 */
export function relevanceScore(entry, { query = '', tags = [] } = {}) {
  const wantedTags = tags.map(tag => String(tag).trim().toLowerCase()).filter(tag => tag !== '');
  const entryTags = entry.tags.map(tag => tag.toLowerCase());
  let score = 0;

  for (const wanted of wantedTags) {
    if (entryTags.includes(wanted)) {
      score += 6;
      continue;
    }
    if (entryTags.some(tag => tag.includes(wanted) || wanted.includes(tag))) score += 4;
  }

  const terms = String(query)
    .toLowerCase()
    .split(/[\s,，、;；]+/)
    .map(term => term.trim())
    .filter(term => term !== '');
  if (terms.length > 0) {
    const title = entry.title.toLowerCase();
    const whenToUse = entry.whenToUse.toLowerCase();
    const tagText = entryTags.join(' ');
    const body = entry.body.toLowerCase();
    for (const term of terms) {
      if (title.includes(term)) score += 5;
      if (tagText.includes(term)) score += 4;
      if (whenToUse.includes(term)) score += 3;
      if (body.includes(term)) score += 1;
    }
  }

  return score;
}

/**
 * Ranking score: relevance plus a small track-record bonus, so experience that
 * already paid off sorts above untested experience at equal relevance.
 */
export function scoreEntry(entry, { query = '', tags = [] } = {}) {
  // Experience that already paid off ranks above untested experience.
  return relevanceScore(entry, { query, tags })
    + Math.min(2, entry.stats.ok * 0.3)
    - Math.min(2, entry.stats.fail * 0.4);
}

/** Compact summary used by tools, commands and the skill provider. */
export function summarize(entry, score) {
  return {
    id: entry.id,
    title: entry.title,
    status: entry.status,
    tags: entry.tags,
    whenToUse: entry.whenToUse,
    stats: entry.stats,
    file: entry.file,
    ...(score === undefined ? {} : { score: Number(score.toFixed(2)) }),
  };
}

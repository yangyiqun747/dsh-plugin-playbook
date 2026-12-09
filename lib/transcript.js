/**
 * Session transcript reading: turn a finished session's JSONL log into a compact
 * digest the model can distill into a playbook.
 *
 * Why this exists: capture used to depend entirely on the model remembering to
 * call `playbook_save` at the end of a long task - which it almost never did
 * (13 saves over 77 sessions). The transcript is the only durable record of what
 * a session actually did, so batch capture starts here.
 *
 * Layout on disk (DSH >= 0.2):
 *   <stateRoot>/sessions/--<encoded cwd>--/<session-id>/session.v4.jsonl.zstd
 *
 * The file is a concatenation of zstd frames, one per append batch, so it has to
 * be split on the zstd magic number before decompressing frame by frame.
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd];

/** Messages DSH injects as `user/message` but which no human typed. */
const INJECTED_PREFIXES = [
  'The user changed the approval policy',
  'The user changed the ',
  'Time sampled while preparing turn',
  '[Compressed conversation section]',
  'Current runtime context.',
  'Current DSH file policy:',
  'You are the root agent.',
  'You are a coding agent',
  'A skill is a reusable',
  'The available skill catalog',
  'The available tools list',
  'The current working directory',
  'The user names a skill',
  '<system-reminder>',
  '[Plugin context from ',
];

const INJECTED_SOURCES = new Set(['user-approval', 'system', 'scheduled', 'model-change', 'session-seed']);

/**
 * Encode a workspace path the way DSH names its session directory:
 * separators become '-', non-ASCII characters become `~` + their UTF-16 code
 * unit in uppercase hex.
 */
export function encodeWorkspace(cwd) {
  return String(cwd ?? '')
    .replace(/[:\\/]+/g, '-')
    .replace(/[^\x00-\x7f]/gu, character => `~${character.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`);
}

/** Where session logs live for this DSH installation. */
export function stateRoot(explicit) {
  if (explicit !== undefined && explicit !== '') return String(explicit);
  if (typeof process !== 'undefined' && process.env?.DSH_HOME) return String(process.env.DSH_HOME);
  const home = typeof process !== 'undefined' ? process.env?.USERPROFILE || process.env?.HOME : undefined;
  return home === undefined ? '' : join(home, '.dsh');
}

/** Split a multi-frame zstd file and decode every frame to UTF-8 text. */
export function decodeTranscript(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const offsets = [];
  for (let index = 0; index + 4 <= bytes.length; index += 1) {
    if (
      bytes[index] === ZSTD_MAGIC[0] &&
      bytes[index + 1] === ZSTD_MAGIC[1] &&
      bytes[index + 2] === ZSTD_MAGIC[2] &&
      bytes[index + 3] === ZSTD_MAGIC[3]
    ) {
      offsets.push(index);
    }
  }
  if (offsets.length === 0) {
    // Not a zstd file: plain JSONL still parses below.
    return bytes.toString('utf8');
  }
  let text = '';
  for (let index = 0; index < offsets.length; index += 1) {
    const end = index + 1 < offsets.length ? offsets[index + 1] : bytes.length;
    text += zstdDecompressSync(bytes.subarray(offsets[index], end)).toString('utf8');
  }
  return text;
}

/** Parse decoded JSONL into records, ignoring truncated or malformed lines. */
export function parseTranscript(text) {
  const records = [];
  for (const line of String(text ?? '').split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    try {
      const record = JSON.parse(trimmed);
      if (record !== null && typeof record === 'object') records.push(record);
    } catch {
      // A partially written tail is normal; skip it.
    }
  }
  return records;
}

/** Session ids known for one workspace, newest first. */
export async function listSessions(root, cwd) {
  const directory = join(root, 'sessions', `--${encodeWorkspace(cwd)}--`);
  let names;
  try {
    names = await readdir(directory);
  } catch {
    return [];
  }
  const sessions = [];
  for (const name of names) {
    const file = join(directory, name, 'session.v4.jsonl.zstd');
    try {
      const info = await stat(file);
      if (info.isFile()) sessions.push({ id: name, dir: join(directory, name), file, bytes: info.size, mtime: info.mtimeMs });
    } catch {
      // Directory without a transcript: ignore.
    }
  }
  return sessions.sort((left, right) => right.mtime - left.mtime);
}

function textOf(value) {
  // Accepts a message object, a content-block array, or a bare string.
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  const content = Array.isArray(value) ? value : value.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
  }
  return parts.join('\n');
}

function isInjected(record) {
  const source = record?.data?.source;
  const kind = typeof source === 'object' && source !== null ? source.kind : undefined;
  if (typeof kind === 'string' && INJECTED_SOURCES.has(kind)) return true;
  const text = textOf(record?.data?.content ?? record?.data?.message).trimStart();
  return INJECTED_PREFIXES.some(prefix => text.startsWith(prefix));
}

/**
 * Reduce one session to what a playbook needs: the human's asks, the tools that
 * were used, and how it ended. Returns `undefined` when the log is unreadable.
 */
export function digestRecords(records, meta = {}) {
  let created;
  let ended;
  let title;
  let cwd;
  const asks = [];
  const replies = [];
  const tools = new Map();
  let turns = 0;
  let steps = 0;

  for (const record of records) {
    const time = typeof record.time === 'number' ? record.time : undefined;
    if (time !== undefined) {
      created = created === undefined ? time : Math.min(created, time);
      ended = ended === undefined ? time : Math.max(ended, time);
    }
    switch (record.type) {
      case 'session':
        created = created ?? record.createdAt;
        cwd = record.cwd;
        break;
      case 'session/title':
        title = typeof record.data?.title === 'string' ? record.data.title : title;
        break;
      case 'turn/start':
        turns += 1;
        break;
      case 'step/start':
        steps += 1;
        break;
      case 'user/message': {
        if (isInjected(record)) break;
        const ask = textOf(record.data?.content).trim();
        if (ask !== '') asks.push({ time: time ?? 0, text: ask });
        break;
      }
      case 'assistant/message': {
        // textOf already drops reasoning blocks, so any text here is a real reply.
        const reply = textOf(record.data?.message).trim();
        if (reply !== '') {
          const last = replies[replies.length - 1];
          if (last === undefined || last.text !== reply) replies.push({ time: time ?? 0, text: reply });
        }
        break;
      }
      case 'tool/call': {
        const name = String(record.data?.name ?? 'unknown');
        tools.set(name, (tools.get(name) ?? 0) + 1);
        break;
      }
      default:
        break;
    }
  }

  if (asks.length === 0) return undefined;
  return {
    id: meta.id,
    title,
    cwd: cwd ?? meta.cwd,
    createdAt: created,
    endedAt: ended,
    turns,
    steps,
    records: records.length,
    asks,
    replies,
    tools: [...tools.entries()].map(([name, count]) => ({ name, count })).sort((left, right) => right.count - left.count),
  };
}

/** Read and digest one session log. */
export async function readSession(root, cwd, sessionId) {
  const sessions = await listSessions(root, cwd);
  const target = sessions.find(entry => entry.id === sessionId);
  if (target === undefined) return undefined;
  const buffer = await readFile(target.file);
  return digestRecords(parseTranscript(decodeTranscript(buffer)), { id: target.id, cwd });
}

function clip(text, limit) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}

/** Human-readable digest used by the tool output and the `/playbook capture` command. */
export function renderDigest(session, { asks = 6, askChars = 160, replyChars = 600 } = {}) {
  const lines = [];
  const head = [`会话 ${session.id}`, `${session.turns} 轮 / ${session.records} 条记录`];
  if (session.title !== undefined && session.title !== '') lines.push(`标题：${session.title}`);
  lines.push(head.join(' · '));
  if (session.createdAt !== undefined && session.endedAt !== undefined) {
    lines.push(`时间：${new Date(session.createdAt).toISOString()} → ${new Date(session.endedAt).toISOString()}`);
  }
  if (session.tools.length > 0) {
    lines.push(`工具：${session.tools.slice(0, 8).map(tool => `${tool.name}×${tool.count}`).join(' ')}`);
  }
  const shown = session.asks.slice(0, asks);
  lines.push('用户诉求：');
  shown.forEach((ask, index) => lines.push(`  ${index + 1}. ${clip(ask.text, askChars)}`));
  if (session.asks.length > shown.length) lines.push(`  …另有 ${session.asks.length - shown.length} 条`);
  const lastReply = [...session.replies].reverse().find(reply => reply.text.trim() !== '');
  if (lastReply !== undefined) lines.push(`结束时回复：${clip(lastReply.text, replyChars)}`);
  return lines.join('\n');
}

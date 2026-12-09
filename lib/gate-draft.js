/**
 * Draft a playbook from a gate that just passed.
 *
 * Why only on a passed gate: a passing gate is the one moment in a session
 * where the evidence already exists in machine-checked form - the checklist,
 * the command and exit code of every item, and the history of what bounced.
 * That is exactly the "SOP + pitfalls" a playbook is for, so the draft can be
 * generated mechanically (no model call, no transcript decoding) and it is
 * precise: a gate that passed is a task that actually finished.
 *
 * The draft is deliberately `draft`: the parts a machine cannot know (why the
 * approach was chosen, what surprised the operator) still have to be written
 * by someone before it is worth reusing.
 *
 * @module playbook/gate-draft
 */
import { dirname, join } from 'node:path';

import { listPlaybooks, writePlaybook } from './store.js';

/** Playbook id for a gate; a gate maps onto at most one entry. */
export function gateDraftId(gateId) {
  return `gate-${String(gateId ?? '').trim()}`;
}

/**
 * The draft body for one passed gate.
 *
 * Every section maps onto something the gate recorded, so nothing here is
 * invented: steps are the checklist in order with the command that proved it,
 * pitfalls are the failed attempts from the gate history.
 */
export function bodyFromGate({ gate, evidence, at, workspace }) {
  const items = Array.isArray(gate.items) ? gate.items : [];
  const required = items.filter(item => item.required !== false);
  const record = id => (evidence instanceof Map ? evidence.get(id) : undefined);

  const steps = items.map(item => {
    const proof = record(item.id);
    const command = String(proof?.command ?? '').trim();
    if (command === '') return item.check;
    const code = Number.isFinite(proof?.exit_code) ? `（exit ${proof.exit_code}）` : '';
    return `${item.check} —— 验证：\`${command}\`${code}`;
  });

  const history = Array.isArray(gate.history) ? gate.history : [];
  // History lines look like `<iso> fail · note · 问题：a; b`. Match the outcome
  // token, not the word anywhere in the line - a passing run that says
  // "fail 0" in its note is not a failure.
  const clipper = (text, max) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);
  const pitfalls = history
    .filter(line => /^\S+\s+fail\b/.test(String(line)))
    .slice(-3)
    .map(line => {
      const raw = String(line).replace(/^\S+\s+fail\s*/, '').replace(/^·\s*/, '').trim();
      const [note, problems] = raw.split(/·\s*问题：/);
      return {
        symptom: clipper(note.trim() === '' ? '上一次闸门没有通过' : `闸门被打回过：${note.trim()}`, 180),
        // What the gate found is a cause we can state; how it was fixed is
        // knowledge only the person who fixed it has, so it stays empty.
        cause: problems === undefined ? '' : clipper(problems.trim(), 320),
        fix: '',
      };
    });

  const commands = items
    .map(item => String(record(item.id)?.command ?? '').trim())
    .filter(command => command !== '');

  return {
    summary:
      `由一次 ${gate.level} 交付闸门自动起草（${at.slice(0, 10)}）：${items.length} 个检查项、` +
      `${commands.length} 条验证命令来自当时的实测记录。转正前请补上「为什么这么做」和真正踩到的坑。`,
    whenToUse: `再做同类「${gate.title}」任务时：先按本页 SOP 逐项验证，通过后再交付，别凭印象放行。`,
    preconditions: [
      workspace === undefined ? '' : `工作区：${workspace}`,
      `闸门：${gate.id}（${gate.level}，必过项 ${required.length} 条）`,
      '检查项的命令要在本机可执行；路径/依赖变了就先改 SOP 再验证。',
    ].filter(item => item !== ''),
    steps,
    pitfalls,
    verification: [
      `按 SOP 重新执行全部命令，要求每项 exit 0；对应闸门 \`${gate.id}\` 可以用 gate_start 重新启用。`,
      `最近一次通过：${at}`,
    ],
    evidence: history.length === 0 ? '' : clipper(String(history[history.length - 1]), 400),
  };
}

/**
 * Create or refresh the draft for one passed gate.
 *
 * Returns `{ action, id, file }` where action is `created`, `updated` or
 * `kept`. `kept` means the entry was already promoted (status active): a
 * human-authored playbook is never overwritten by a machine draft.
 */
export async function draftFromGate({ dir, gate, evidence, at, sourceSession }) {
  const id = gateDraftId(gate.id);
  const { entries } = await listPlaybooks(dir);
  const existing = entries.find(entry => entry.id === id);
  if (existing !== undefined && existing.status === 'active') {
    return { action: 'kept', id, file: existing.file ?? '' };
  }
  // The workflow may already be documented: either by a hand-written entry that
  // keeps the gate id as a tag, or by one that simply carries the gate's own
  // name (dsh-host was saved both ways). Reusing it beats parking a second,
  // emptier draft next to it.
  const gateId = String(gate.id);
  const covered = entries.find(
    entry =>
      entry.id !== id &&
      entry.status === 'active' &&
      (String(entry.id) === gateId || (entry.tags ?? []).map(tag => String(tag)).includes(gateId)),
  );
  if (covered !== undefined) return { action: 'kept', id: covered.id, file: covered.file ?? '' };

  const body = bodyFromGate({ gate, evidence, at, workspace: dirname(dirname(String(dir))) });
  const entry = {
    id,
    title: `${gate.title} 的交付流程`,
    status: 'draft',
    scope: 'workspace',
    tags: ['gate', String(gate.id), String(gate.level).toLowerCase()],
    whenToUse: body.whenToUse,
    created: existing?.created ?? at,
    updated: at,
    sourceSession: existing?.sourceSession ?? (sourceSession === undefined ? '' : String(sourceSession)),
    stats: existing?.stats ?? { uses: 0, ok: 0, fail: 0 },
    ...body,
  };
  const file = await writePlaybook(dir, entry);
  return { action: existing === undefined ? 'created' : 'updated', id, file };
}

/** Where a workspace keeps its playbooks (matches the settings.dir default). */
export function draftDirOf(workspace, dirName = '.dsh/playbooks') {
  return join(workspace, ...String(dirName).split(/[\\/]/).filter(part => part !== ''));
}

/**
 * HTTP surface for the Playbook panel.
 *
 * The panel is a Client page, and a Client page cannot read the workspace, so
 * the Host publishes the same data the tools already read: one JSON route per
 * view. Mutations are the ones the panel buttons perform: `promote`,
 * `archive`/restore, `delete`, plus the handover trio `export`, `import`,
 * `verify` so a colleague never has to type a slash command.
 *
 * Routes are registered only when the profile has a `webServer` service (the
 * Web GUI does, a headless profile does not); a headless profile keeps the
 * tools, the slash command and the skill.
 *
 * @module playbook/api
 */
import { deletePlaybook, listPlaybooks, writePlaybook } from './store.js';
import { assess, listGates } from './gates.js';
import { exportBundle, importBundle, parseBundle, verifyEntry } from './handover.js';

/** Largest request body the promote route accepts, in bytes. */
const MAX_BODY_BYTES = 64 * 1024;

/** Largest handover bundle the import route accepts, in bytes. */
const MAX_IMPORT_BYTES = 8 * 1024 * 1024;

/** Longest workspace path or id echoed back, in characters. */
const MAX_TEXT = 1024;

/** Most workspaces one summary response describes. */
const MAX_WORKSPACES = 8;

function reply(res, status, value) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify(value));
}

function requestUrl(req, fallback) {
  return new URL(req.url ?? fallback, 'http://127.0.0.1');
}

function query(url, name) {
  return (url.searchParams.get(name) ?? '').trim().slice(0, MAX_TEXT);
}

function methodAllowed(req, res, allowed) {
  if (req.method === allowed) return true;
  res.writeHead(405, { allow: allowed });
  res.end();
  return false;
}

async function readJsonBody(req, limit = MAX_BODY_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('body too large');
    chunks.push(chunk);
  }
  if (size === 0) return {};
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('body must be a JSON object');
  }
  return value;
}

/** One playbook row: exactly what the panel table renders. */
export function playbookRow(entry) {
  return {
    id: entry.id,
    title: entry.title,
    status: entry.status,
    updated: entry.updated,
    tags: entry.tags,
    whenToUse: entry.whenToUse,
    uses: entry.stats.uses,
    ok: entry.stats.ok,
    fail: entry.stats.fail,
    // Only present once this machine has checked the entry: an empty stamp is
    // not worth a key, and the panel renders the badge off this field.
    ...(typeof entry.verifiedAt === 'string' && entry.verifiedAt !== ''
      ? { verifiedAt: entry.verifiedAt, verifiedBy: entry.verifiedBy ?? '' }
      : {}),
  };
}

/** One gate row: stored level, the level the data suggests, and the counters. */
export function gateRow(gate) {
  const assessment = assess({ factors: gate.factors, stats: gate.stats });
  return {
    id: gate.id,
    title: gate.title,
    level: gate.level,
    suggested: assessment.level,
    risk: assessment.risk,
    confirmed: gate.confirmedByUser === true,
    runs: gate.stats.runs,
    passed: gate.stats.passed,
    failed: gate.stats.failed,
    reworks: gate.stats.reworks,
    required: gate.items.filter(item => item.required).length,
    items: gate.items.length,
    updated: gate.updated,
  };
}

/**
 * Everything the panel shows for one workspace.
 *
 * @param options - `{dirOf, gateDirOf}` resolving store directories from a workspace path.
 * @param cwd - Absolute workspace path.
 */
export async function workspaceSummary(options, cwd) {
  const playbook = await listPlaybooks(options.dirOf(cwd));
  const gate = await listGates(options.gateDirOf(cwd));
  const playbooks = playbook.entries.map(playbookRow);
  const gates = gate.gates.map(gateRow);
  return {
    cwd,
    counts: {
      playbooks: playbooks.length,
      active: playbooks.filter(row => row.status === 'active').length,
      draft: playbooks.filter(row => row.status === 'draft').length,
      deprecated: playbooks.filter(row => row.status === 'deprecated').length,
      archived: playbooks.filter(row => row.status === 'archived').length,
      gates: gates.length,
      confirmedGates: gates.filter(row => row.confirmed).length,
    },
    playbooks,
    gates,
    unreadable: playbook.errors.length + gate.errors.length,
  };
}

/**
 * Register the panel routes.
 *
 * @param ctx - Plugin context.
 * @param options - Store resolvers and the small amount of state the routes echo.
 * @returns The disposer chain, so teardown unregisters every route.
 */
export function registerPlaybookApi(ctx, options) {
  return ctx.inject(['webServer'], ready => {
    ready.effect(() => {
      const disposers = [];
      const route = (path, handler) => {
        disposers.push(ready.webServer.register({ kind: 'exact', path, handler }));
      };

      const known = () => {
        const list = options.knownWorkspaces?.();
        if (!Array.isArray(list)) return [];
        return list.filter(item => typeof item === 'string' && item !== '').slice(0, MAX_WORKSPACES);
      };
      const fallback = () => {
        const cwd = options.fallbackWorkspace?.();
        return typeof cwd === 'string' ? cwd : '';
      };

      route('/playbook/api/workspaces', async (req, res) => {
        if (!methodAllowed(req, res, 'GET')) return;
        reply(res, 200, { version: options.version ?? '', workspaces: known() });
      });

      route('/playbook/api/summary', async (req, res) => {
        if (!methodAllowed(req, res, 'GET')) return;
        try {
          const url = requestUrl(req, '/playbook/api/summary');
          const requested = query(url, 'cwd');
          const list = requested !== ''
            ? [requested]
            : (known().length > 0 ? known() : [fallback()]);
          const workspaces = [];
          for (const cwd of list) {
            if (typeof cwd !== 'string' || cwd === '') continue;
            try {
              workspaces.push(await workspaceSummary(options, cwd));
            } catch (error) {
              workspaces.push({ cwd, error: String(error?.message ?? error) });
            }
          }
          reply(res, 200, { version: options.version ?? '', workspaces });
        } catch (error) {
          reply(res, 500, { error: String(error?.message ?? error) });
        }
      });

      route('/playbook/api/playbook', async (req, res) => {
        if (!methodAllowed(req, res, 'GET')) return;
        try {
          const url = requestUrl(req, '/playbook/api/playbook');
          const cwd = query(url, 'cwd') || fallback();
          const id = query(url, 'id');
          const { entries } = await listPlaybooks(options.dirOf(cwd));
          const entry = entries.find(item => item.id === id);
          if (entry === undefined) {
            reply(res, 404, { error: `no playbook "${id}"` });
            return;
          }
          reply(res, 200, { ...playbookRow(entry), body: entry.body, file: entry.file });
        } catch (error) {
          reply(res, 500, { error: String(error?.message ?? error) });
        }
      });

      route('/playbook/api/promote', async (req, res) => {
        if (!methodAllowed(req, res, 'POST')) return;
        try {
          const body = await readJsonBody(req);
          const url = requestUrl(req, '/playbook/api/promote');
          const cwd = String(body.cwd ?? '').slice(0, MAX_TEXT) || query(url, 'cwd') || fallback();
          const id = String(body.id ?? '').trim().slice(0, MAX_TEXT);
          const dir = options.dirOf(cwd);
          const { entries } = await listPlaybooks(dir);
          const entry = entries.find(item => item.id === id);
          if (entry === undefined) {
            reply(res, 404, { error: `no playbook "${id}"` });
            return;
          }
          if (entry.status === 'active') {
            reply(res, 200, { ok: true, changed: false, playbook: playbookRow(entry) });
            return;
          }
          entry.status = 'active';
          entry.updated = options.nowIso?.() ?? new Date().toISOString();
          await writePlaybook(dir, entry);
          options.onMutate?.();
          reply(res, 200, { ok: true, changed: true, playbook: playbookRow(entry) });
        } catch (error) {
          reply(res, 400, { error: String(error?.message ?? error) });
        }
      });

      route('/playbook/api/archive', async (req, res) => {
        if (!methodAllowed(req, res, 'POST')) return;
        try {
          const body = await readJsonBody(req);
          const url = requestUrl(req, '/playbook/api/archive');
          const cwd = String(body.cwd ?? '').slice(0, MAX_TEXT) || query(url, 'cwd') || fallback();
          const id = String(body.id ?? '').trim().slice(0, MAX_TEXT);
          const restore = body.restore === true;
          const dir = options.dirOf(cwd);
          const { entries } = await listPlaybooks(dir);
          const entry = entries.find(item => item.id === id);
          if (entry === undefined) {
            reply(res, 404, { error: `no playbook "${id}"` });
            return;
          }
          const next = restore ? 'draft' : 'archived';
          if (entry.status === next) {
            reply(res, 200, { ok: true, changed: false, playbook: playbookRow(entry) });
            return;
          }
          entry.status = next;
          entry.updated = options.nowIso?.() ?? new Date().toISOString();
          await writePlaybook(dir, entry);
          options.onMutate?.();
          reply(res, 200, { ok: true, changed: true, playbook: playbookRow(entry) });
        } catch (error) {
          reply(res, 400, { error: String(error?.message ?? error) });
        }
      });

      route('/playbook/api/delete', async (req, res) => {
        if (!methodAllowed(req, res, 'POST')) return;
        try {
          const body = await readJsonBody(req);
          const url = requestUrl(req, '/playbook/api/delete');
          const cwd = String(body.cwd ?? '').slice(0, MAX_TEXT) || query(url, 'cwd') || fallback();
          const id = String(body.id ?? '').trim().slice(0, MAX_TEXT);
          if (id === '') {
            reply(res, 400, { ok: false, error: 'id is required' });
            return;
          }
          const dir = options.dirOf(cwd);
          const { entries } = await listPlaybooks(dir);
          const entry = entries.find(item => item.id === id);
          if (entry === undefined) {
            reply(res, 404, { ok: false, error: `no playbook "${id}"` });
            return;
          }
          // An active playbook is live knowledge for the model: retire it with
          // playbook_promote/status first instead of deleting it behind its back.
          if (entry.status === 'active') {
            reply(res, 409, { ok: false, error: `"${id}" is active; mark it deprecated before deleting` });
            return;
          }
          const removed = await deletePlaybook(dir, id);
          if (!removed) {
            reply(res, 404, { ok: false, error: `no playbook "${id}"` });
            return;
          }
          options.onMutate?.();
          reply(res, 200, { ok: true, removed: true, id });
        } catch (error) {
          reply(res, 400, { ok: false, error: String(error?.message ?? error) });
        }
      });

      route('/playbook/api/export', async (req, res) => {
        if (!methodAllowed(req, res, 'POST')) return;
        try {
          const body = await readJsonBody(req);
          const url = requestUrl(req, '/playbook/api/export');
          const cwd = String(body.cwd ?? '').slice(0, MAX_TEXT) || query(url, 'cwd') || fallback();
          const out = String(body.out ?? '').slice(0, 2 * MAX_TEXT);
          const result = await exportBundle({
            workspace: cwd,
            dir: options.dirOf(cwd),
            gatesDir: options.gateDirOf?.(cwd) ?? '',
            out: out === '' ? undefined : out,
            producer: options.version,
          });
          reply(res, 200, {
            ok: true,
            file: result.file,
            bytes: result.bytes,
            playbooks: result.counts.playbooks,
            gates: result.counts.gates,
          });
        } catch (error) {
          reply(res, 400, { ok: false, error: String(error?.message ?? error) });
        }
      });

      route('/playbook/api/import', async (req, res) => {
        if (!methodAllowed(req, res, 'POST')) return;
        try {
          const body = await readJsonBody(req, MAX_IMPORT_BYTES);
          const url = requestUrl(req, '/playbook/api/import');
          const cwd = String(body.cwd ?? '').slice(0, MAX_TEXT) || query(url, 'cwd') || fallback();
          const strategy = typeof body.strategy === 'string' ? body.strategy : 'keep';
          if (typeof body.text !== 'string' || body.text.trim() === '') {
            reply(res, 400, { ok: false, error: 'bundle text is required' });
            return;
          }
          const parsed = parseBundle(body.text);
          if (!parsed.ok) {
            reply(res, 400, { ok: false, error: 'bundle rejected', problems: parsed.problems });
            return;
          }
          const report = await importBundle({
            dir: options.dirOf(cwd),
            gatesDir: options.gateDirOf?.(cwd) ?? '',
            bundle: parsed.bundle,
            strategy,
            at: options.nowIso?.(),
          });
          options.onMutate?.();
          reply(res, 200, { ok: true, ...report });
        } catch (error) {
          reply(res, 400, { ok: false, error: String(error?.message ?? error) });
        }
      });

      route('/playbook/api/verify', async (req, res) => {
        if (!methodAllowed(req, res, 'POST')) return;
        try {
          const body = await readJsonBody(req);
          const url = requestUrl(req, '/playbook/api/verify');
          const cwd = String(body.cwd ?? '').slice(0, MAX_TEXT) || query(url, 'cwd') || fallback();
          const only = String(body.id ?? '').trim().slice(0, MAX_TEXT);
          const dir = options.dirOf(cwd);
          const { entries } = await listPlaybooks(dir);
          const targets = only === '' ? entries : entries.filter(entry => entry.id === only);
          if (targets.length === 0) {
            reply(res, 404, { ok: false, error: only === '' ? 'no playbooks' : `no playbook "${only}"` });
            return;
          }
          const at = options.nowIso?.() ?? new Date().toISOString();
          const host = options.hostName?.() ?? null;
          const rows = [];
          for (const entry of targets) {
            const result = await verifyEntry({ dir, entry, host, at });
            rows.push({
              id: entry.id,
              status: result.status,
              checked: result.checks,
              verifiedAt: result.verifiedAt ?? '',
              findings: result.findings,
            });
          }
          options.onMutate?.();
          reply(res, 200, { ok: true, rows });
        } catch (error) {
          reply(res, 400, { ok: false, error: String(error?.message ?? error) });
        }
      });

      return () => {
        for (const dispose of disposers.reverse()) {
          try {
            dispose();
          } catch { /* teardown must not throw */ }
        }
      };
    }, 'playbook: panel routes');
  });
}

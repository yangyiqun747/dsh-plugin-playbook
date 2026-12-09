# Changelog

All notable changes to `@yangyiqun747/dsh-plugin-playbook` are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/).

## Unreleased

## 0.14.1 — 2026-12-09

- Fixed: `gate_status` looked the live gate session up by agent id while sessions
  are keyed by the workspace gate directory, so an open gate was reported as
  "this session has no active gate". It now uses the same lookup as the guard
  and the prompt section.
- Fixed: the in-flight gate session map was allocated inside `registerGates`, so
  `set_bundle` off/on or `remove_bundle` + `install_bundle` wiped every recorded
  evidence of an open gate. The map is module-scoped now (the ESM module is not
  re-imported on a re-apply) and a regression test re-applies the plugin over an
  open gate, then asserts the guard still denies `edit` and `gate_status` still
  reports the same `active_id`.
- Docs: README and CHANGELOG reference the scoped package name
  `@yangyiqun747/dsh-plugin-playbook`; the gate-verification table records the
  new results.
- Tests: 144/144.

## 0.14.0 — 2026-12-09

Release preparation. No behavior change.

- Added: `LICENSE` (MIT), `bugs` / `author` / `keywords` metadata, `engines.dsh` (`>=0.2.0-rc.2`).
- Changed: `@deepseek-ai/schemastery` is a real dependency with a range (`^3.19.0`)
  instead of an exact pin — same shape as `dsh-remote`; `dshmarket` instead declares
  it as a peer, both patterns work in this profile.
- Added: `prepublishOnly` runs the test suite; `publishConfig.registry` pins the
  official npm registry so a local mirror (`npmmirror`) cannot swallow a publish.
- Docs: `docs/PUBLISHING.md` records the npm name situation and the release steps.

## 0.13.2 — 2026-12-09

- Fixed: after a DSH restart the panel could render one bogus workspace with zero
  entries. The workspace list is process-local and was only filled by
  `session/created`, which an existing session never re-fires; `fallbackWorkspace`
  then fell back to the host's own `process.cwd()`.
  - Now also listens to `agent/created` (fires on `source: 'resume'`), and the
    fallback is `lastWorkspace ?? ''` — no more invented workspace.
  - The panel shows "no workspace recorded yet" instead of an empty table.
  - Tests: 143/143.

## 0.13.1 — 2026-12-09

- Fixed: the `no-native-import` gate check rejected legitimate published
  dependencies such as `@deepseek-ai/schemastery`; it now requires a published
  dependency, a `dependencies`/`peerDependencies` declaration, and a resolvable
  import.
- Fixed: a `gate_check` command containing `| tail` recorded `tail`'s exit code
  instead of the real command's; the gate draft now records redirections.
- Added: end-to-end demonstration of "gate pass → auto draft" on a live host.

## 0.13.0 — 2026-12-09

- Added: `gate_finish(outcome="pass")` drafts (or refreshes) a playbook from the
  gate's check list, recorded evidence, and failed rounds (`lib/gate-draft.js`).
  - Only `pass` drafts; `fail` / `exempt` write nothing.
  - Steps come from the gate items and their `command` / `exit_code`; the pitfall
    list comes from failed rounds. Nothing is invented.
  - Idempotent: the same gate produces one entry (`created` → `updated`).
  - Never overwrites an `active` entry with the same id or matching gate tag (`kept`).
  - Drafting failures only `logger.warn`; the gate conclusion is still written.
- Tests: 142/142.

## 0.12.1 — 2026-12-09

- Added: panel "verified only" filter and a stale badge for entries whose
  `verifiedAt` is older than 30 days.
- Tests: 133/133.

## 0.12.0 — 2026-12-08

- Added: panel buttons for the handover flow — export bundle, import bundle
  (keep / take / rename), and continuation check — next to each workspace.
- Added: Chinese subcommand aliases (`/playbook 导出`, `导入`, `检测`, `沉淀`, `列表`).
- Tests: 132/132.

## 0.11.0 — 2026-12-08

- Added: `playbook_export` / `playbook_import` — a portable handover bundle
  (playbooks + gates + source + requirements + checksum) for a colleague or
  another machine. Imported entries always land as drafts; gates as unconfirmed.
- Added: `playbook_verify` — re-runs the absolute paths and commands written in a
  playbook against this machine and reports `verified` / `needs-review` / `broken`,
  writing `verifiedAt` / `verifiedBy` back only for `verified`.
- Tests: 129/129.

## 0.10.0 — 2026-12-08

- Added: `playbook_sessions` — lists finished sessions in the current workspace that
  have not been captured yet, so the model can propose what to promote.
- Added: `/playbook capture` can draft from a recorded session.
- Tests: 113/113.

## 0.9.0 — 2026-12-08

- Added: `archived` status. Archived entries leave recall and the skill catalog but
  keep their file; `/playbook archive` and `/playbook restore` switch status.
- Added: panel delete action (two-step confirm) and `/playbook/api/delete`.
- Tests: 102/102.

## 0.8.0 — 2026-12-08

- Added: duplicate detection on save — saving a title that already exists suggests
  `overwrite` instead of silently creating a twin.
- Added: promotion hint when a draft has two or more successful uses; the panel
  shows the same badge.
- Tests: 100/100.

## 0.7.0 — 2026-12-08

- Fixed: recall only searched `active` entries. `playbook_search` now defaults to
  `status: 'any'` and returns up to five above a relevance threshold, reporting how
  many results were below it and how many are drafts.
- Added: usage touch — `playbook_get` records `uses` / `lastUsed`; success and
  failure rates feed the ranking through `playbook_feedback`.
- Tests: 96/96.

## 0.6.2 — 2026-12-07

- Added: panel search, status filter pills, relative timestamps, two-step confirm,
  and delete.

## 0.6.1 — 2026-12-07

- Changed: the panel moved from an entry inside "Built-in plugins" to its own
  settings section page (`settings.section` + `settings.section.icon`).

## 0.6.0 — 2026-12-07

- Added: `Config` schema (dir / gateDir / promptSectionOrder / slashCommand), the
  `/playbook/api` routes, and the client dashboard entry point (`client.js`).
- Tests: 82/82 at the time.

## 0.5.0 — 2026-12-07

- Added: `icon.svg`, `locale/{en,zh}.json` (`meta.title` / `description` / `detail`),
  `docs/DETAIL.md`, `docs/DETAIL.zh.md`, and `docs/preview.svg`.

## 0.4.0 — 2026-11-05

First commit: `playbook_*` tools, the playbook store, delivery gates, the automatic
skill provider, the `/playbook` command, and the system-prompt usage section.

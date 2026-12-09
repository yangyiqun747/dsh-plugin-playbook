// @yangyiqun747/dsh-plugin-playbook: DeepSeek Harness plugin (Client half).
//
// The dashboard is its own page in Settings (`settings.section`, with a
// `settings.section.icon` entry for the nav glyph). The Client cannot read the
// workspace, so the Host publishes the same data through `/playbook/api/*`
// (see lib/api.js). Everything here is presentation: rows, pills, filters, a
// detail pane, and two mutating calls (promote a draft, delete an entry).
//
// Text is picked from the browser language; the panel renders numbers and
// user-authored titles only otherwise.
window.__ModuleLoader__.load({
  id: '@yangyiqun747/dsh-plugin-playbook',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const isZh = typeof navigator !== 'undefined' && /^zh/i.test(String(navigator.language || ''));
    const copy = isZh
      ? {
          tab: '经验库',
          title: '经验库',
          refresh: '刷新',
          loading: '读取中…',
          empty: '还没有经验库条目。跑完一个任务后，让模型用 playbook_save 沉淀一条。',
          noWorkspace: '还没有记录到工作区。先在任意会话里用一次 playbook 工具，或在这里打开一个会话，面板就会记住它。',
          emptyFiltered: '没有匹配的条目。',
          failed: '读取失败：',
          workspaces: '工作区',
          playbooks: '经验库',
          gates: '交付闸门',
          title0: '标题',
          status: '状态',
          updated: '更新时间',
          tags: '标签',
          actions: '操作',
          promote: '转正',
          confirmPromote: '确认转正',
          suggestPromote: '建议转正',
          remove: '删除',
          confirmRemove: '确认删除',
          archive: '归档',
          confirmArchive: '确认归档',
          restore: '恢复',
          cancel: '取消',
          search: '搜索标题、id 或标签…',
          all: '全部',
          uses: '使用',
          success: '成功',
          failure: '失败',
          level: '等级',
          confirmed: '已确认',
          pending: '待确认',
          runs: '跑',
          passRate: '通过率',
          noGates: '这个工作区还没有交付闸门。',
          body: '内容',
          back: '收起',
          countActive: '已转正',
          countDraft: '草稿',
          countDeprecated: '已废弃',
          countArchived: '已归档',
          countGates: '闸门',
          active: 'active',
          draft: 'draft',
          deprecated: 'deprecated',
          archived: 'archived',
          justNow: '刚刚',
          minutesAgo: ' 分钟前',
          hoursAgo: ' 小时前',
          daysAgo: ' 天前',
          promoteFailed: '转正失败：',
          removeFailed: '删除失败：',
          archiveFailed: '归档失败：',
          exportLabel: '导出交接包',
          exportFailed: '导出失败：',
          exportDone: '交接包已导出',
          importLabel: '导入交接包',
          importFailed: '导入失败：',
          importDone: '导入完成',
          verifyLabel: '接续检测',
          verifyFailed: '检测失败：',
          verifyDone: '接续检测完成',
          strategy: '冲突时',
          strategyKeep: '保留本地',
          strategyTake: '覆盖本地',
          strategyRename: '改名并存',
          verifiedBadge: '本机已验证',
          verifiedOnly: '只看本机已验证的条目',
          countVerified: '已验证',
          staleBadge: '待复查',
          staleHint: '验证之后这条被改过，建议重新检测一次',
          verifyVerified: '本机成立',
          verifyReview: '待复核',
          verifyBroken: '本机不成立',
          noAssumption: '条目里没写可检查的假设',
        }
      : {
          tab: 'Playbook',
          title: 'Playbook',
          refresh: 'Refresh',
          loading: 'Loading…',
          empty: 'No playbooks yet. After a task succeeds, ask the model to save one with playbook_save.',
          noWorkspace: 'No workspace recorded yet. Run any playbook tool in a session (or open one here) and this panel will remember it.',
          emptyFiltered: 'Nothing matches this filter.',
          failed: 'Could not load: ',
          workspaces: 'Workspace',
          playbooks: 'Playbooks',
          gates: 'Delivery gates',
          title0: 'Title',
          status: 'Status',
          updated: 'Updated',
          tags: 'Tags',
          actions: 'Actions',
          promote: 'Promote',
          confirmPromote: 'Confirm promote',
          suggestPromote: 'Ready to promote',
          remove: 'Delete',
          confirmRemove: 'Confirm delete',
          archive: 'Archive',
          confirmArchive: 'Confirm archive',
          restore: 'Restore',
          cancel: 'Cancel',
          search: 'Search title, id or tag…',
          all: 'All',
          uses: 'uses',
          success: 'ok',
          failure: 'fail',
          level: 'Level',
          confirmed: 'Confirmed',
          pending: 'Pending',
          runs: 'runs',
          passRate: 'Pass rate',
          noGates: 'No delivery gates in this workspace yet.',
          body: 'Content',
          back: 'Close',
          countActive: 'active',
          countDraft: 'draft',
          countDeprecated: 'deprecated',
          countArchived: 'archived',
          countGates: 'gates',
          active: 'active',
          draft: 'draft',
          deprecated: 'deprecated',
          archived: 'archived',
          justNow: 'just now',
          minutesAgo: ' min ago',
          hoursAgo: ' h ago',
          daysAgo: ' d ago',
          promoteFailed: 'Could not promote: ',
          removeFailed: 'Could not delete: ',
          archiveFailed: 'Could not archive: ',
          exportLabel: 'Export bundle',
          exportFailed: 'Could not export: ',
          exportDone: 'Bundle written',
          importLabel: 'Import bundle',
          importFailed: 'Could not import: ',
          importDone: 'Imported',
          verifyLabel: 'Check environment',
          verifyFailed: 'Could not verify: ',
          verifyDone: 'Environment check finished',
          strategy: 'On conflict',
          strategyKeep: 'keep local',
          strategyTake: 'take imported',
          strategyRename: 'rename imported',
          verifiedBadge: 'verified here',
          verifiedOnly: 'Only entries verified on this machine',
          countVerified: 'verified',
          staleBadge: 'recheck',
          staleHint: 'Edited after it was verified — run the check again',
          verifyVerified: 'holds here',
          verifyReview: 'needs review',
          verifyBroken: 'broken here',
          noAssumption: 'no checkable assumption',
        };

    const CSS = [
      '.pb-root{display:flex;flex-direction:column;gap:14px;padding:4px 0 12px;font-size:13px;color:var(--dsw-alias-label-primary,#1f2328)}',
      '.pb-head{display:flex;align-items:center;gap:8px}',
      '.pb-title{font-size:15px;font-weight:600}',
      '.pb-muted{color:var(--dsw-alias-label-secondary,#6b7280);font-size:12px}',
      '.pb-spacer{flex:1}',
      '.pb-btn{appearance:none;border:1px solid var(--dsw-alias-border-l2,#d0d7de);background:var(--dsw-alias-bg-layer-2,#fff);color:inherit;border-radius:8px;padding:4px 10px;font-size:12px;cursor:pointer}',
      '.pb-btn:hover{background:var(--dsw-alias-bg-layer-1,rgba(0,0,0,.04))}',
      '.pb-btn:disabled{opacity:.5;cursor:default}',
      '.pb-btn-danger{color:var(--dsw-alias-state-error-primary,#c0392b);border-color:var(--dsw-alias-state-error-primary,#c0392b)}',
      '.pb-actions{display:flex;gap:6px;flex-wrap:wrap}',
      '.pb-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '.pb-tools{display:flex;align-items:center;gap:6px;margin-left:auto;flex-wrap:wrap}',
      '.pb-select{font:inherit;font-size:12px;padding:3px 6px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));background:transparent;color:inherit}',
      '.pb-notice{font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280)}',
      '.pb-verified{color:var(--dsw-alias-state-success-primary,#1a7f37)}',
      '.pb-stale{color:var(--dsw-alias-state-warn-primary,#9a6700)}',
      '.pb-pill.pb-on{outline:2px solid var(--dsw-alias-brand-primary,#3e67a8);outline-offset:1px}',
      'button.pb-pill{cursor:pointer;font:inherit}',
      '.pb-verify{font-size:11px;margin-left:6px;padding:1px 6px;border-radius:999px;border:1px solid currentColor}',
      '.pb-verify-ok{color:var(--dsw-alias-state-success-primary,#1a7f37)}',
      '.pb-verify-review{color:var(--dsw-alias-state-warn-primary,#9a6700)}',
      '.pb-verify-broken{color:var(--dsw-alias-state-error-primary,#cf222e)}',
      '.pb-input{appearance:none;border:1px solid var(--dsw-alias-border-l2,#d0d7de);background:var(--dsw-alias-bg-layer-2,#fff);color:inherit;border-radius:8px;padding:4px 10px;font-size:12px;min-width:200px;outline:none}',
      '.pb-input:focus{border-color:var(--dsw-alias-brand-primary,#2f6fed)}',
      '.pb-filters{display:flex;gap:6px;flex-wrap:wrap}',
      '.pb-filter{appearance:none;border:1px solid var(--dsw-alias-border-l2,#d0d7de);background:transparent;color:inherit;border-radius:999px;padding:2px 10px;font-size:12px;cursor:pointer}',
      '.pb-filter:hover{background:var(--dsw-alias-bg-layer-1,rgba(0,0,0,.04))}',
      '.pb-filter-on{background:var(--dsw-alias-bg-layer-2,#fff);border-color:var(--dsw-alias-brand-primary,#2f6fed);color:var(--dsw-alias-brand-primary,#2f6fed);font-weight:600}',
      '.pb-group{border:1px solid var(--dsw-alias-border-l2,#d0d7de);border-radius:10px;background:var(--dsw-alias-bg-layer-2,#fff);overflow:hidden}',
      '.pb-group-head{display:flex;align-items:center;gap:10px;padding:10px 12px;border-bottom:1px solid var(--dsw-alias-border-l1,#eef0f2)}',
      '.pb-name{font-weight:600;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:180px}',
      '.pb-path{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:55%}',
      '.pb-counts{display:flex;gap:6px;margin-left:auto;flex-wrap:wrap}',
      '.pb-table{width:100%;border-collapse:collapse}',
      '.pb-table th{text-align:left;font-weight:500;font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280);padding:6px 12px;border-bottom:1px solid var(--dsw-alias-border-l1,#eef0f2)}',
      '.pb-table td{padding:8px 12px;border-bottom:1px solid var(--dsw-alias-border-l1,#eef0f2);vertical-align:top}',
      '.pb-table tr:last-child td{border-bottom:none}',
      '.pb-row{cursor:pointer}',
      '.pb-row:hover td{background:var(--dsw-alias-bg-layer-1,rgba(0,0,0,.03))}',
      '.pb-pill{display:inline-block;padding:0 8px;border-radius:999px;font-size:11px;line-height:18px;border:1px solid currentColor;white-space:nowrap}',
      '.pb-active{color:var(--dsw-alias-state-success-primary,#1e7b34)}',
      '.pb-draft{color:var(--dsw-alias-state-warn-primary,#a15c00)}',
      '.pb-deprecated{color:var(--dsw-alias-label-secondary,#6b7280)}',
      '.pb-archived{color:var(--dsw-alias-label-secondary,#8b949e);border-style:dashed}',
      '.pb-row-archived td{opacity:.7}',
      '.pb-business{color:var(--dsw-alias-brand-primary,#2f6fed)}',
      '.pb-tags{display:flex;gap:4px;flex-wrap:wrap;margin-top:2px}',
      '.pb-tag{font-size:11px;color:var(--dsw-alias-label-secondary,#6b7280);background:var(--dsw-alias-bg-base,#f6f8fa);border-radius:6px;padding:0 6px;line-height:18px}',
      '.pb-hint{font-size:11px;margin-left:6px;color:var(--dsw-alias-state-success-primary,#1a7f37)}',
      '.pb-detail{padding:10px 12px;border-bottom:1px solid var(--dsw-alias-border-l1,#eef0f2);background:var(--dsw-alias-bg-base,#f6f8fa)}',
      '.pb-body{margin:0;white-space:pre-wrap;word-break:break-word;font-size:12px;line-height:1.55;max-height:320px;overflow:auto;color:var(--dsw-alias-label-primary,#1f2328)}',
      '.pb-empty{padding:18px 12px;color:var(--dsw-alias-label-secondary,#6b7280)}',
      '.pb-error{color:var(--dsw-alias-state-error-primary,#c0392b);padding:8px 0}',
    ].join('');

    function num(value) {
      return typeof value === 'number' && Number.isFinite(value) ? String(value) : '0';
    }

    function statusClass(status) {
      if (status === 'active') return 'pb-active';
      if (status === 'draft') return 'pb-draft';
      if (status === 'archived') return 'pb-archived';
      return 'pb-deprecated';
    }

    function statusLabel(status) {
      if (status === 'active') return copy.active;
      if (status === 'draft') return copy.draft;
      if (status === 'deprecated') return copy.deprecated;
      if (status === 'archived') return copy.archived;
      return String(status);
    }

    function shortPath(path) {
      if (typeof path !== 'string' || path === '') return '';
      const parts = path.split(/[\\/]+/).filter(Boolean);
      return parts.length <= 3 ? path : '…' + path.slice(path.length - 42);
    }

    function basename(path) {
      if (typeof path !== 'string' || path === '') return '';
      const parts = path.split(/[\\/]+/).filter(Boolean);
      return parts.length === 0 ? path : parts[parts.length - 1];
    }

    /** Absolute stamp, used as the tooltip behind every relative time. */
    function stamp(iso) {
      return typeof iso === 'string' && iso !== '' ? iso.slice(0, 16).replace('T', ' ') : '';
    }

    function relTime(iso) {
      if (typeof iso !== 'string' || iso === '') return '';
      const then = Date.parse(iso);
      if (!Number.isFinite(then)) return stamp(iso);
      const diff = Date.now() - then;
      const minute = 60 * 1000;
      const hour = 60 * minute;
      const day = 24 * hour;
      if (diff < minute) return copy.justNow;
      if (diff < hour) return Math.floor(diff / minute) + copy.minutesAgo;
      if (diff < day) return Math.floor(diff / hour) + copy.hoursAgo;
      if (diff < 30 * day) return Math.floor(diff / day) + copy.daysAgo;
      return stamp(iso).slice(0, 10);
    }

    function matches(row, query, filter) {
      // `all` is the working view: retired experience stays out of the way and
      // is reachable through its own filter.
      if (filter === 'all' && row.status === 'archived') return false;
      if (filter !== 'all' && row.status !== filter) return false;
      if (query === '') return true;
      const needle = query.toLowerCase();
      const haystack = [row.title, row.id, row.whenToUse]
        .concat(Array.isArray(row.tags) ? row.tags : [])
        .map(value => String(value === undefined || value === null ? '' : value).toLowerCase())
        .join('\n');
      return haystack.includes(needle);
    }

    /** POST one of the two mutating routes; resolves to an error text or ''. */
    async function mutate(path, body) {
      try {
        const response = await fetch(path, {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (response.ok) return '';
        let message = 'HTTP ' + response.status;
        try {
          const payload = await response.json();
          if (payload && typeof payload.error === 'string' && payload.error !== '') message = payload.error;
        } catch { /* keep the status line */ }
        return message;
      } catch (error) {
        return String(error && error.message ? error.message : error);
      }
    }

    /** POST JSON and resolve the parsed body; rejects with a readable text. */
    async function postJson(path, body) {
      const response = await fetch(path, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      let payload = null;
      try {
        payload = await response.json();
      } catch { /* keep null: an empty or non-JSON body is still a failure */ }
      if (!response.ok) {
        const message = payload && typeof payload.error === 'string' ? payload.error : 'HTTP ' + response.status;
        const problems = payload && Array.isArray(payload.problems) ? payload.problems.join('; ') : '';
        throw new Error(problems === '' ? message : message + ' · ' + problems);
      }
      return payload === null ? {} : payload;
    }

    /** Colour class of one environment-check verdict. */
    function verifyClass(status) {
      if (status === 'verified') return 'pb-verify-ok';
      if (status === 'broken') return 'pb-verify-broken';
      return 'pb-verify-review';
    }

    function verifyLabel(status) {
      if (status === 'verified') return copy.verifyVerified;
      if (status === 'broken') return copy.verifyBroken;
      return copy.verifyReview;
    }

    /** Tooltip listing every check behind one verdict. */
    function checksTitle(result) {
      const findings = Array.isArray(result && result.findings) ? result.findings : [];
      if (findings.length === 0) return copy.noAssumption;
      return findings.map(item => (item.ok ? '✓ ' : '✗ ') + String(item.check || '')).join(NL);
    }

    function useSummary() {
      const [state, setState] = React.useState({ loading: true, error: '', version: '', workspaces: [] });
      const tick = React.useRef(0);
      const load = React.useCallback(async () => {
        const run = ++tick.current;
        setState(previous => ({ ...previous, loading: true, error: '' }));
        try {
          const response = await fetch('/playbook/api/summary', {
            headers: { accept: 'application/json' },
            cache: 'no-store',
          });
          if (!response.ok) throw new Error('HTTP ' + response.status);
          const payload = await response.json();
          if (run !== tick.current) return;
          setState({
            loading: false,
            error: '',
            version: payload && typeof payload.version === 'string' ? payload.version : '',
            workspaces: payload && Array.isArray(payload.workspaces) ? payload.workspaces : [],
          });
        } catch (error) {
          if (run !== tick.current) return;
          setState(previous => ({
            ...previous,
            loading: false,
            error: copy.failed + String(error && error.message ? error.message : error),
          }));
        }
      }, []);
      React.useEffect(() => {
        load();
        return () => {
          tick.current += 1;
        };
      }, [load]);
      return { state, reload: load };
    }

    function Row({ workspace, row, open, onToggle, onChanged, verify }) {
      const [detail, setDetail] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [armed, setArmed] = React.useState(null);
      const [failure, setFailure] = React.useState('');

      React.useEffect(() => {
        if (!open) return undefined;
        let alive = true;
        const url = '/playbook/api/playbook?cwd=' + encodeURIComponent(workspace) + '&id=' + encodeURIComponent(row.id);
        fetch(url, { headers: { accept: 'application/json' }, cache: 'no-store' })
          .then(response => (response.ok ? response.json() : Promise.reject(new Error('HTTP ' + response.status))))
          .then(payload => {
            if (alive) setDetail({ body: String(payload.body || ''), file: String(payload.file || '') });
          })
          .catch(error => {
            if (alive) setDetail({ body: '', file: copy.failed + String(error && error.message ? error.message : error) });
          });
        return () => {
          alive = false;
        };
      }, [open, workspace, row.id]);

      // Two-step confirm: the first click only arms the action.
      const run = async (action, event) => {
        event.stopPropagation();
        if (armed !== action) {
          setArmed(action);
          setFailure('');
          return;
        }
        setBusy(true);
        const route = action === 'promote'
          ? '/playbook/api/promote'
          : action === 'delete'
            ? '/playbook/api/delete'
            : '/playbook/api/archive';
        const body = action === 'restore'
          ? { cwd: workspace, id: row.id, restore: true }
          : { cwd: workspace, id: row.id };
        const message = await mutate(route, body);
        setBusy(false);
        setArmed(null);
        if (message !== '') {
          const prefix = action === 'promote' ? copy.promoteFailed : action === 'delete' ? copy.removeFailed : copy.archiveFailed;
          setFailure(prefix + message);
          return;
        }
        onChanged?.();
      };

      const actions = [];
      if (row.status === 'archived') {
        actions.push(
          h(
            'button',
            { key: 'r', className: 'pb-btn', type: 'button', disabled: busy, onClick: event => run('restore', event) },
            copy.restore,
          ),
        );
        actions.push(
          h(
            'button',
            { key: 'd', className: 'pb-btn pb-btn-danger', type: 'button', disabled: busy, onClick: event => run('delete', event) },
            armed === 'delete' ? copy.confirmRemove : copy.remove,
          ),
        );
      } else {
        if (row.status !== 'active') {
          actions.push(
            h(
              'button',
              { key: 'p', className: 'pb-btn', type: 'button', disabled: busy, onClick: event => run('promote', event) },
              armed === 'promote' ? copy.confirmPromote : copy.promote,
            ),
          );
        }
        actions.push(
          h(
            'button',
            { key: 'a', className: 'pb-btn', type: 'button', disabled: busy, onClick: event => run('archive', event) },
            armed === 'archive' ? copy.confirmArchive : copy.archive,
          ),
        );
      }
      if (armed !== null) {
        actions.push(
          h(
            'button',
            {
              key: 'c',
              className: 'pb-btn',
              type: 'button',
              onClick: event => {
                event.stopPropagation();
                setArmed(null);
                setFailure('');
              },
            },
            copy.cancel,
          ),
        );
      }

      return h(
        React.Fragment,
        null,
        h(
          'tr',
          { className: 'pb-row' + (row.status === 'archived' ? ' pb-row-archived' : ''), onClick: () => onToggle(row.id, !open) },
          h(
            'td',
            null,
            h('div', null, row.title || row.id),
            Array.isArray(row.tags) && row.tags.length > 0
              ? h('div', { className: 'pb-tags' }, row.tags.slice(0, 6).map(tag => h('span', { className: 'pb-tag', key: tag }, tag)))
              : null,
          ),
          h('td', { className: 'pb-muted' }, row.id),
          h(
            'td',
            null,
            h('span', { className: 'pb-pill ' + statusClass(row.status) }, statusLabel(row.status)),
            row.status === 'draft' && row.ok >= 2
              ? h('span', { className: 'pb-hint' }, copy.suggestPromote)
              : null,
            row.verifiedAt !== undefined && row.verifiedAt !== ''
              ? h(
                  'span',
                  {
                    className: 'pb-hint pb-verified',
                    title: copy.verifiedBadge + ' · ' + stamp(row.verifiedAt) + (row.verifiedBy ? ' · ' + row.verifiedBy : ''),
                  },
                  '✓ ' + copy.verifiedBadge,
                )
              : null,
            row.verifiedAt !== undefined && row.verifiedAt !== '' &&
            row.updated !== undefined && String(row.updated) > String(row.verifiedAt)
              ? h('span', { className: 'pb-hint pb-stale', title: copy.staleHint }, '⚠ ' + copy.staleBadge)
              : null,
            verify
              ? h('span', { className: 'pb-verify ' + verifyClass(verify.status), title: checksTitle(verify) }, verifyLabel(verify.status))
              : null,
          ),
          h('td', { className: 'pb-muted', title: stamp(row.updated) }, relTime(row.updated)),
          h(
            'td',
            { className: 'pb-muted' },
            copy.uses + ' ' + num(row.uses) + ' · ' + copy.success + ' ' + num(row.ok) + ' · ' + copy.failure + ' ' + num(row.fail),
          ),
          h('td', null, h('div', { className: 'pb-actions', onClick: event => event.stopPropagation() }, actions)),
        ),
        failure !== ''
          ? h('tr', null, h('td', { colSpan: 6, className: 'pb-detail' }, h('div', { className: 'pb-error' }, failure)))
          : null,
        open
          ? h(
              'tr',
              null,
              h(
                'td',
                { colSpan: 6, className: 'pb-detail' },
                h('pre', { className: 'pb-body' }, detail === null ? copy.loading : detail.body),
                detail && detail.file ? h('div', { className: 'pb-muted' }, detail.file) : null,
              ),
            )
          : null,
      );
    }

    function GateTable({ gates }) {
      if (!Array.isArray(gates) || gates.length === 0) {
        return h('div', { className: 'pb-empty' }, copy.noGates);
      }
      return h(
        'table',
        { className: 'pb-table' },
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            h('th', null, copy.title0),
            h('th', null, 'id'),
            h('th', null, copy.level),
            h('th', null, copy.confirmed),
            h('th', null, copy.runs),
            h('th', null, copy.passRate),
          ),
        ),
        h(
          'tbody',
          null,
          gates.map(gate =>
            h(
              'tr',
              { key: gate.id + '@' + gate.updated },
              h('td', null, gate.title || gate.id),
              h('td', { className: 'pb-muted' }, gate.id),
              h(
                'td',
                null,
                h('span', { className: 'pb-pill pb-business' }, String(gate.level || '')),
                gate.suggested && gate.suggested !== gate.level
                  ? h('span', { className: 'pb-muted' }, ' → ' + gate.suggested)
                  : null,
              ),
              h(
                'td',
                null,
                h(
                  'span',
                  { className: 'pb-pill ' + (gate.confirmed ? 'pb-active' : 'pb-draft') },
                  gate.confirmed ? copy.confirmed : copy.pending,
                ),
              ),
              h('td', { className: 'pb-muted' }, num(gate.runs)),
              h(
                'td',
                { className: 'pb-muted' },
                gate.runs > 0 ? Math.round((gate.passed / gate.runs) * 100) + '%' : '—',
              ),
            ),
          ),
        ),
      );
    }

    function Workspace({ point, reload, query, filter }) {
      const [open, setOpen] = React.useState(null);
      const [notice, setNotice] = React.useState('');
      const [busy, setBusy] = React.useState('');
      const [verifyMap, setVerifyMap] = React.useState({});
      const [strategy, setStrategy] = React.useState('keep');
      const [onlyVerified, setOnlyVerified] = React.useState(false);
      const fileRef = React.useRef(null);
      if (!point) return null;
      const toggle = id => setOpen(current => (current === id ? null : id));
      const every = Array.isArray(point.playbooks) ? point.playbooks : [];
      const verifiedRows = every.filter(row => row.verifiedAt !== undefined && row.verifiedAt !== '');
      const playbooks = every.filter(
        row => matches(row, query, filter) && (!onlyVerified || (row.verifiedAt !== undefined && row.verifiedAt !== '')),
      );
      const gates = Array.isArray(point.gates) ? point.gates : [];
      const counts = point.counts || {};
      const cwd = point.cwd || '';

      // The three handover actions live on the workspace row so nobody has to
      // remember a slash command: export writes the bundle, import reads a file
      // the user picks, verify re-checks the entries against this machine.
      const runExport = async () => {
        setBusy('export');
        setNotice('');
        try {
          const payload = await postJson('/playbook/api/export', { cwd });
          const kb = Math.max(1, Math.round((payload.bytes || 0) / 1024));
          setNotice(
            copy.exportDone + ' · ' + String(payload.file || '') + ' · ' + kb + ' KB · ' +
              copy.playbooks + ' ' + num(payload.playbooks) + ' · ' + copy.gates + ' ' + num(payload.gates),
          );
        } catch (error) {
          setNotice(copy.exportFailed + String(error && error.message ? error.message : error));
        }
        setBusy('');
      };

      const runVerify = async () => {
        setBusy('verify');
        setNotice('');
        try {
          const payload = await postJson('/playbook/api/verify', { cwd });
          const next = {};
          const tally = { verified: 0, needsReview: 0, broken: 0 };
          for (const row of Array.isArray(payload.rows) ? payload.rows : []) {
            next[row.id] = row;
            if (row.status === 'verified') tally.verified += 1;
            else if (row.status === 'broken') tally.broken += 1;
            else tally.needsReview += 1;
          }
          setVerifyMap(next);
          setNotice(
            copy.verifyDone + ' · ' + copy.verifyVerified + ' ' + tally.verified + ' · ' +
              copy.verifyReview + ' ' + tally.needsReview + ' · ' + copy.verifyBroken + ' ' + tally.broken,
          );
          reload?.();
        } catch (error) {
          setNotice(copy.verifyFailed + String(error && error.message ? error.message : error));
        }
        setBusy('');
      };

      const pickImport = async event => {
        const file = event.target.files && event.target.files[0];
        event.target.value = '';
        if (!file) return;
        setBusy('import');
        setNotice('');
        try {
          const text = await file.text();
          const payload = await postJson('/playbook/api/import', { cwd, text, strategy });
          const added = Array.isArray(payload.added) ? payload.added.length : 0;
          const renamed = Array.isArray(payload.renamed) ? payload.renamed.length : 0;
          const skipped = Array.isArray(payload.skipped) ? payload.skipped.length : 0;
          setNotice(copy.importDone + ' · +' + added + ' · rename ' + renamed + ' · skip ' + skipped);
          reload?.();
        } catch (error) {
          setNotice(copy.importFailed + String(error && error.message ? error.message : error));
        }
        setBusy('');
      };
      return h(
        'div',
        { className: 'pb-group' },
        h(
          'div',
          { className: 'pb-group-head' },
          h('span', { className: 'pb-name', title: point.cwd || '' }, basename(point.cwd || '') || copy.workspaces),
          h('span', { className: 'pb-path', title: point.cwd || '' }, shortPath(point.cwd || '')),
          h(
            'div',
            { className: 'pb-counts' },
            h('span', { className: 'pb-pill pb-active' }, copy.countActive + ' ' + num(counts.active)),
            h('span', { className: 'pb-pill pb-draft' }, copy.countDraft + ' ' + num(counts.draft)),
            h('span', { className: 'pb-pill pb-deprecated' }, copy.countDeprecated + ' ' + num(counts.deprecated)),
            h('span', { className: 'pb-pill pb-archived' }, copy.countArchived + ' ' + num(counts.archived)),
            h(
              'button',
              {
                type: 'button',
                className: 'pb-pill pb-business' + (onlyVerified ? ' pb-on' : ''),
                title: copy.verifiedOnly,
                onClick: () => setOnlyVerified(current => !current),
              },
              copy.countVerified + ' ' + num(verifiedRows.length),
            ),
            h('span', { className: 'pb-pill pb-business' }, copy.countGates + ' ' + num(counts.gates)),
          ),
          h(
            'div',
            { className: 'pb-tools' },
            h(
              'select',
              {
                className: 'pb-select',
                value: strategy,
                title: copy.strategy,
                onChange: event => setStrategy(event.target.value),
              },
              h('option', { value: 'keep' }, copy.strategyKeep),
              h('option', { value: 'take' }, copy.strategyTake),
              h('option', { value: 'rename' }, copy.strategyRename),
            ),
            h(
              'button',
              {
                className: 'pb-btn',
                type: 'button',
                disabled: busy !== '',
                onClick: () => fileRef.current && fileRef.current.click(),
              },
              copy.importLabel,
            ),
            h('input', {
              ref: fileRef,
              type: 'file',
              accept: '.json,application/json',
              style: { display: 'none' },
              onChange: pickImport,
            }),
            h('button', { className: 'pb-btn', type: 'button', disabled: busy !== '', onClick: runExport }, copy.exportLabel),
            h('button', { className: 'pb-btn', type: 'button', disabled: busy !== '', onClick: runVerify }, copy.verifyLabel),
          ),
        ),
        notice === '' ? null : h('div', { className: 'pb-notice' }, notice),
        every.length === 0
          ? h('div', { className: 'pb-empty' }, copy.empty)
          : playbooks.length === 0
            ? h('div', { className: 'pb-empty' }, copy.emptyFiltered)
            : h(
                'table',
                { className: 'pb-table' },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    h('th', null, copy.title0),
                    h('th', null, 'id'),
                    h('th', null, copy.status),
                    h('th', null, copy.updated),
                    h('th', null, copy.uses),
                    h('th', null, copy.actions),
                  ),
                ),
                h(
                  'tbody',
                  null,
                  playbooks.map(row =>
                    h(Row, {
                      key: row.id + '@' + row.updated,
                      workspace: point.cwd || '',
                      row,
                      open: open === row.id,
                      verify: verifyMap[row.id],
                      onChanged: reload,
                      onToggle: (id, next) => {
                        setOpen(next ? id : null);
                      },
                    }),
                  ),
                ),
              ),
        h('div', { className: 'pb-group-head' }, h('span', { className: 'pb-muted' }, copy.gates)),
        h(GateTable, { gates }),
      );
    }

    function Dashboard() {
      const { state, reload } = useSummary();
      const [query, setQuery] = React.useState('');
      const [filter, setFilter] = React.useState('all');
      const points = state.workspaces.filter(point => point && point.cwd);
      const total = { all: 0, active: 0, draft: 0, deprecated: 0, archived: 0 };
      for (const point of points) {
        for (const row of Array.isArray(point.playbooks) ? point.playbooks : []) {
          if (row.status === 'archived') total.archived += 1;
          else total.all += 1;
          if (row.status === 'active') total.active += 1;
          else if (row.status === 'draft') total.draft += 1;
          else if (row.status === 'deprecated') total.deprecated += 1;
        }
      }
      const chip = (key, label) =>
        h(
          'button',
          {
            key,
            type: 'button',
            className: 'pb-filter' + (filter === key ? ' pb-filter-on' : ''),
            onClick: () => setFilter(key),
          },
          label + ' ' + num(total[key]),
        );
      return h(
        React.Fragment,
        null,
        h('style', null, CSS),
        h(
          'div',
          { className: 'pb-root' },
          h(
            'div',
            { className: 'pb-head' },
            h('span', { className: 'pb-title' }, copy.title),
            state.version ? h('span', { className: 'pb-version pb-muted' }, 'v' + state.version) : null,
            h('span', { className: 'pb-spacer' }),
            h('button', { className: 'pb-btn', type: 'button', disabled: state.loading, onClick: reload }, copy.refresh),
          ),
          h(
            'div',
            { className: 'pb-toolbar' },
            h('input', {
              className: 'pb-input',
              type: 'search',
              value: query,
              placeholder: copy.search,
              onChange: event => setQuery(event.target.value),
            }),
            h(
              'div',
              { className: 'pb-filters' },
              chip('all', copy.all),
              chip('active', copy.active),
              chip('draft', copy.draft),
              chip('deprecated', copy.deprecated),
              chip('archived', copy.archived),
            ),
          ),
          state.loading && points.length === 0 ? h('div', { className: 'pb-muted' }, copy.loading) : null,
          state.error ? h('div', { className: 'pb-error' }, state.error) : null,
          points.length === 0 && !state.loading && !state.error
            ? h('div', { className: 'pb-empty' }, state.workspaces.length === 0 ? copy.noWorkspace : copy.empty)
            : points.map(point => h(Workspace, { key: point.cwd, point, reload, query, filter })),
        ),
      );
    }

    // Navigation icon for the settings row: the same two folded pages as
    // icon.svg, drawn inline so the row needs no image request.
    function Icon({ size = 18, active = false }) {
      const edge = active
        ? 'var(--dsw-alias-brand-primary, #3e67a8)'
        : 'var(--dsw-alias-label-secondary, #7d8aa0)';
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 36 36', role: 'img', 'aria-hidden': 'true' },
        h('rect', {
          x: 11,
          y: 4,
          width: 20,
          height: 24,
          rx: 4,
          fill: 'none',
          stroke: edge,
          strokeWidth: 2.5,
          opacity: 0.5,
        }),
        h('rect', {
          x: 5,
          y: 8,
          width: 20,
          height: 24,
          rx: 4,
          fill: 'none',
          stroke: edge,
          strokeWidth: 2.5,
        }),
        h('path', {
          d: 'M10 21 L14 25 L21 16',
          fill: 'none',
          stroke: edge,
          strokeWidth: 2.5,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: 'playbook',
              order: 30,
              label: copy.tab,
            },
            Dashboard,
          ),
        );
        ctx.slots.inject('settings.section.icon', () =>
          ctx.slots.register({ name: 'settings.section.icon', id: 'playbook', order: 30 }, Icon),
        );
      },
    };
  },
});

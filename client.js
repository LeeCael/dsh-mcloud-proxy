/**
 * 中国移动云盘 AI 代理 — DSH Settings section.
 * Exposes the deployment configuration and runtime status in Settings, plus
 * action buttons for start/stop, credential capture, health check and reasoning check.
 * All data goes through the same-origin /api/mcloud-proxy/* Host routes; no secrets are displayed.
 */
window.__ModuleLoader__.load({
  id: 'dsh-mcloud-proxy',
  factory(require) {
    const module = { exports: {} };
    const exports = module.exports;
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback } = React;
    const NS = 'settings.mcloudProxy';
    // Only slots is a hard dependency; locale is picked up opportunistically in
    // apply() so hosts without a locale service still load the settings page.
    const inject = ['slots'];

    const DICT = {
      zh: {
        nav: '中国移动云盘',
        title: '中国移动云盘 AI 代理',
        subtitle: 'mc-loud-proxy 运行时 · 登录凭据 · 深度思考自检',
        refresh: '刷新',
        loading: '正在读取…',
        loadFailed: '无法连接插件后端',
        config: '部署配置',
        runtime: '运行状态',
        credential: '登录凭据',
        actions: '操作',
        running: '运行中',
        stopped: '未运行',
        configured: '已配置',
        missing: '未配置',
        expiresAt: '到期时间',
        account: '账号',
        lastCheck: '最近检查',
        lastCapture: '最近捕获',
        start: '启动代理',
        restart: '重启代理',
        stop: '停止代理',
        check: '检查凭据',
        capture: '捕获登录凭据',
        stopCapture: '关闭捕获窗口',
        reasoning: '深度思考自检',
        logout: '退出登录',
        logoutConfirm: '确定要退出登录吗？',
        logoutConfirmDetail: '将清除本地代理中的账号与令牌，并从 DSH 模型选择器移除「中国移动」。你在日常浏览器里其它网站的登录状态不受影响。',
        logoutCancel: '取消',
        logoutOk: '确认退出登录',
        syncModels: '获取模型并同步到 DSH',
        loginState: '登录状态',
        loggedIn: '已登录',
        loggedOut: '未登录',
        loginTitle: '登录中国移动云盘',
        loginDesc: '点击后会打开一个独立的浏览器窗口（与你的日常浏览器完全隔离，不影响其账号与数据）。在该窗口完成手机号验证码或扫码登录后，插件自动捕获凭据并关闭窗口。',
        loginBtn: '登录',
        copyLoginLink: '复制登录链接',
        copyLoginLinkDone: '已复制登录链接到剪贴板，可直接粘贴到已打开的浏览器标签页中打开：',
        copyLoginLinkFail: '复制失败，请手动复制此链接：',
        copyLoginLinkHint: '如果你不想让插件操作浏览器，也可以点「复制登录链接」后手动粘贴到你日常使用的浏览器新标签页里打开。',
        loginOpening: '正在打开浏览器…',
        loginWaiting: '已在独立窗口打开中国移动云盘，请在该窗口完成登录…',
        loginSuccess: '登录成功',
        loginSynced: '已捕获并校验凭据，模型已同步到 DSH 模型选择器。',
        loginFailed: '登录未完成',
        loginIdleHint: '登录完成后窗口自动关闭，模型同步自动进行。',
        loginIdleTip: '首次使用需要登录一次；登录成功后这里会显示运行状态和全部操作。',
        modelRoute: '模型选择器中的路由',
        providerCard: '模型选择器状态',
        providerRegistered: '已注册到 DSH',
        providerMissing: '尚未同步到 DSH（点击上方「获取模型并同步到 DSH」）',
        providerModels: 'DSH 模型目录中的「中国移动」模型',
        providerAuto: '登录成功后会自动同步；也可手动重新同步。',
        modelSelectTitle: '选择在 DSH 中显示的模型',
        modelSelectHint: '默认全部勾选。取消勾选可隐藏不需要的模型，点击「保存模型选择」后立即生效。',
        modelSelectAll: '全选',
        modelSelectInvert: '反选',
        modelSelectSave: '保存模型选择',
        modelSelectSaved: '已保存模型选择并同步到 DSH 模型选择器',
        effort: '档位',
        model: '模型',
        busy: '执行中…',
        ok: '完成',
        failed: '失败',
        fields: {
          runtimeDir: '运行时目录',
          base: '本地代理地址',
          apiKeyEnv: '密钥引用',
          model: '默认模型',
          reasoningEffort: '默认思考档位',
          autoStart: '自动启动',
          autoCapture: '自动捕获凭据',
          healthIntervalSec: '健康检查间隔（秒）',
          refreshLeadDays: '到期前续期（天）',
          captureWaitSeconds: '捕获等待（秒）',
          captureUrl: '捕获页面',
          dataDir: '状态目录',
          browserPath: '浏览器路径',
          browserMode: '浏览器模式',
          browserUserDataDir: '日常浏览器数据目录',
          browserProfileDirectory: '浏览器配置目录',
          nodePath: 'Node 路径',
          debugPort: '调试端口',
        },
        hint: '「登录」会打开一个独立的隔离浏览器窗口完成云盘登录，捕获时插件只在该窗口的页面主世界观察页面自己发出的登录凭据，不读取密码或其它数据；明文只写入代理自己的 config.json。登录成功后窗口自动关闭。',
        models: '可用模型',
        updateTitle: '插件版本与更新',
        currentVersion: '当前版本',
        checkUpdate: '检查更新',
        checkingUpdate: '正在检查…',
        updateHint: '只在点击时联网读取 GitHub 仓库 main 分支的版本号，不会自动下载或执行代码。',
        copyInstallTarget: '复制更新安装目标',
        copyInstallTargetDone: '已复制更新安装目标：',
        copyInstallTargetFail: '复制失败，请手动复制：',
        repoLink: '打开 GitHub 仓库',
      },
      en: {
        nav: 'MCloud AI proxy',
        title: 'MCloud AI proxy',
        subtitle: 'mc-loud-proxy runtime · credentials · reasoning check',
        refresh: 'Refresh',
        loading: 'Loading…',
        loadFailed: 'Cannot reach plugin backend',
        config: 'Deployment configuration',
        runtime: 'Runtime status',
        credential: 'Login credential',
        actions: 'Actions',
        running: 'Running',
        stopped: 'Stopped',
        configured: 'Configured',
        missing: 'Missing',
        expiresAt: 'Expires at',
        account: 'Account',
        lastCheck: 'Last check',
        lastCapture: 'Last capture',
        start: 'Start proxy',
        restart: 'Restart proxy',
        stop: 'Stop proxy',
        check: 'Check credential',
        capture: 'Capture login credential',
        stopCapture: 'Close capture window',
        reasoning: 'Reasoning check',
        logout: 'Log out',
        logoutConfirm: 'Log out of MCloud?',
        logoutConfirmDetail: 'This clears the MCloud account and token from the local proxy and removes MCloud from the DSH model selector. Your sign-ins to other sites in your daily browser are not affected.',
        logoutCancel: 'Cancel',
        logoutOk: 'Log out',
        syncModels: 'Fetch & sync models to DSH',
        loginState: 'Login status',
        loggedIn: 'Signed in',
        loggedOut: 'Signed out',
        loginTitle: 'Sign in to MCloud',
        loginDesc: 'Click to open an isolated browser window (fully separate from your daily browser). Sign in there with SMS or QR; the plugin captures the credential automatically and closes the window.',
        loginBtn: 'Sign in',
        copyLoginLink: 'Copy sign-in link',
        copyLoginLinkDone: 'Sign-in link copied. Paste it into a new tab of your open browser: ',
        copyLoginLinkFail: 'Copy failed — copy this link manually: ',
        copyLoginLinkHint: 'You can also copy the sign-in link and paste it into a new tab of your daily browser yourself.',
        loginOpening: 'Opening browser…',
        loginWaiting: 'MCloud is open in the isolated window — finish signing in there…',
        loginSuccess: 'Signed in',
        loginSynced: 'Credential captured and verified; models synced to the DSH model selector.',
        loginFailed: 'Sign-in not completed',
        loginIdleHint: 'The window closes itself once the credential is captured; model sync runs automatically.',
        loginIdleTip: 'First use needs one sign-in. After that this page shows runtime status and all actions.',
        modelRoute: 'Route in model selector',
        providerCard: 'Model selector',
        providerRegistered: 'Registered in DSH',
        providerMissing: 'Not synced to DSH yet (click "Fetch & sync models to DSH" above)',
        providerModels: 'MCloud models in the DSH catalog',
        providerAuto: 'Synced automatically after sign-in; you can re-sync manually.',
        modelSelectTitle: 'Choose models shown in DSH',
        modelSelectHint: 'All selected by default. Uncheck models to hide them, then click "Save model selection".',
        modelSelectAll: 'Select all',
        modelSelectInvert: 'Invert',
        modelSelectSave: 'Save model selection',
        modelSelectSaved: 'Model selection saved and synced to DSH',
        effort: 'Effort',
        model: 'Model',
        busy: 'Working…',
        ok: 'Done',
        failed: 'Failed',
        fields: {
          runtimeDir: 'Runtime directory',
          base: 'Local proxy URL',
          apiKeyEnv: 'API key ref',
          model: 'Default model',
          reasoningEffort: 'Default effort',
          autoStart: 'Auto start',
          autoCapture: 'Auto capture',
          healthIntervalSec: 'Health interval (s)',
          refreshLeadDays: 'Renew lead (days)',
          captureWaitSeconds: 'Capture wait (s)',
          captureUrl: 'Capture URL',
          dataDir: 'State directory',
          browserPath: 'Browser path',
          browserMode: 'Browser mode',
          browserUserDataDir: 'Daily browser data dir',
          browserProfileDirectory: 'Browser profile dir',
          nodePath: 'Node path',
          debugPort: 'Debug port',
        },
        hint: 'Sign-in opens the MCloud page in a new tab of your system default browser without restarting it or signing you out. After signing in, click "Capture login credential" to save the token. The hook only observes credentials the page itself sends in that tab; plaintext is written only to the proxy config.json.',
        models: 'Available models',
        updateTitle: 'Plugin version & updates',
        currentVersion: 'Current version',
        checkUpdate: 'Check for updates',
        checkingUpdate: 'Checking…',
        updateHint: 'Only contacts GitHub when clicked, to read the version on the main branch. Nothing is downloaded or executed automatically.',
        copyInstallTarget: 'Copy update install target',
        copyInstallTargetDone: 'Update install target copied: ',
        copyInstallTargetFail: 'Copy failed — copy manually: ',
        repoLink: 'Open GitHub repo',
      },
    };

    const API = (() => {
      try { return new URL('mcloud-proxy', document.baseURI).pathname; }
      catch { return '/mcloud-proxy'; }
    })();

    async function api(path, options = {}) {
      const { timeout = 12000, ...rest } = options;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeout);
      try {
        const r = await fetch(`${API}${path}`, { ...rest, redirect: 'error', signal: ctrl.signal });
        const text = await r.text();
        let payload;
        try { payload = text ? JSON.parse(text) : {}; }
        catch { payload = { error: text.slice(0, 200) }; }
        if (!r.ok) throw new Error(payload && payload.error ? payload.error : `HTTP ${r.status}`);
        return payload;
      } finally { clearTimeout(timer); }
    }

    const css = `
.mcp_root{font:14px/1.55 inherit;color:var(--dsw-alias-label-primary,#e5e7eb);max-width:920px}
.mcp_head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:14px}
.mcp_head h2{margin:0;font-size:19px;font-weight:650}
.mcp_sub{font-size:12px;color:var(--dsw-alias-label-secondary,#9ca3af);margin-top:3px}
.mcp_btn{appearance:none;border:1px solid var(--dsw-alias-border-l1,#ffffff14);background:var(--dsw-alias-bg-layer-1,#1a1d24);color:var(--dsw-alias-label-primary,#e5e7eb);border-radius:8px;padding:7px 12px;font:inherit;font-size:13px;cursor:pointer}
.mcp_btn:hover:not(:disabled){filter:brightness(.97)}
.mcp_btn:disabled{opacity:.5;cursor:default}
.mcp_primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary,#3b82f6));border-color:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary,#3b82f6));color:var(--dsw-alias-label-primary-inverted,#fff)}
.mcp_danger{color:var(--dsw-alias-state-error-primary,#f87171);border-color:var(--dsw-alias-state-error-primary,#f87171)}
.mcp_card{border:1px solid var(--dsw-alias-border-l1,#ffffff14);border-radius:10px;padding:14px 16px;margin:12px 0;background:var(--dsw-alias-bg-layer-1,#1a1d24)}
.mcp_card h3{margin:0 0 10px;font-size:14px;font-weight:650}
.mcp_grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:8px 18px}
.mcp_row{display:flex;gap:8px;align-items:baseline;font-size:13px;min-width:0}
.mcp_key{color:var(--dsw-alias-label-secondary,#9ca3af);flex:0 0 146px}
.mcp_val{font:12px/1.5 Consolas,monospace;word-break:break-all;min-width:0}
.mcp_ok{color:var(--dsw-alias-state-success-primary,#4ade80);font-weight:600}
.mcp_bad{color:var(--dsw-alias-state-error-primary,#f87171);font-weight:600}
.mcp_msg{margin-top:10px;padding:8px 10px;border-radius:7px;font-size:13px;background:var(--dsw-alias-bg-layer-2,#232730);white-space:pre-wrap}
.mcp_msg.err{color:var(--dsw-alias-state-error-primary,#f87171)}
.mcp_msg.ok{color:var(--dsw-alias-state-success-primary,#4ade80)}
.mcp_actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.mcp_select{border:1px solid var(--dsw-alias-border-l1,#ffffff14);border-radius:7px;padding:6px 8px;background:var(--dsw-alias-bg-layer-1,#1a1d24);color:var(--dsw-alias-label-primary,#e5e7eb);font:inherit;font-size:13px}
.mcp_hint{font-size:12px;color:var(--dsw-alias-label-secondary,#9ca3af);margin:10px 0 0}
.mcp_pill{display:inline-block;padding:1px 7px;border-radius:999px;font-size:11px;font-weight:600;background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#4ade80) 16%,transparent);color:var(--dsw-alias-state-success-primary,#4ade80)}
.mcp_pill.off{background:color-mix(in srgb,var(--dsw-alias-label-secondary,#9ca3af) 16%,transparent);color:var(--dsw-alias-label-secondary,#9ca3af)}
.mcp_modal{position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.5);padding:24px}
.mcp_modal_card{background:var(--dsw-alias-bg-layer-1,#1a1d24);color:var(--dsw-alias-label-primary,#e5e7eb);border:1px solid var(--dsw-alias-border-l1,#ffffff14);border-radius:12px;padding:20px 22px 16px;max-width:440px;width:100%;box-shadow:0 18px 50px rgba(0,0,0,.35);font:14px/1.6 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
.mcp_modal_title{margin:0 0 8px;font-size:17px;font-weight:650;color:var(--dsw-alias-label-primary,#e5e7eb)}
.mcp_modal_text{margin:0 0 16px;font-size:13px;color:var(--dsw-alias-label-secondary,#9ca3af);white-space:pre-wrap}
.mcp_modal_actions{display:flex;justify-content:flex-end;gap:10px}
.mcp_modal .mcp_btn{background:var(--dsw-alias-bg-layer-2,#232730);color:var(--dsw-alias-label-primary,#e5e7eb);border-color:var(--dsw-alias-border-l1,#ffffff14)}
.mcp_modal .mcp_btn.mcp_danger_solid{background:var(--dsw-alias-state-error-primary,#f87171);border-color:var(--dsw-alias-state-error-primary,#f87171);color:var(--dsw-alias-label-primary-inverted,#fff)}
`;

    function fmtTime(v) {
      if (!v) return '-';
      const d = new Date(v);
      return isNaN(d.getTime()) ? String(v) : d.toLocaleString();
    }
    function bool(v) { return v ? 'true' : 'false'; }

    function SettingsPage() {
      const lang = typeof document !== 'undefined' && document.documentElement.lang ? document.documentElement.lang : 'zh';
      const t = (key) => {
        const dict = DICT[lang] || DICT.zh;
        if (key.includes('.')) {
          const [a, b] = key.split('.');
          return (dict[a] && dict[a][b]) || DICT.zh[a][b] || key;
        }
        return dict[key] || DICT.zh[key] || key;
      };
      const [data, setData] = useState(null);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState('');
      // Feedback lives in its own slot per action group, rendered right under that group's buttons.
      const [feedback, setFeedback] = useState({});
      const [effort, setEffort] = useState('high');
      const [model, setModel] = useState('deepseek-v4.1-flash');
      const [confirmLogout, setConfirmLogout] = useState(false);
      const [loginBusy, setLoginBusy] = useState(false);
      const [loginNote, setLoginNote] = useState('');
      const [copyNote, setCopyNote] = useState('');
      const [selectedModels, setSelectedModels] = useState(null);
      const [updateBusy, setUpdateBusy] = useState(false);
      const [updateResult, setUpdateResult] = useState(null);
      const [updateCopyNote, setUpdateCopyNote] = useState('');
      const [modelsDirty, setModelsDirty] = useState(false);

      const load = useCallback(async () => {
        setError('');
        try {
          const j = await api('/summary');
          if (j.config) {
            setEffort(j.config.reasoningEffort || 'high');
            setModel(j.config.model || 'deepseek-v4.1-flash');
            if (j.modelSelection && !modelsDirty) setSelectedModels(j.modelSelection.filter((m) => m.enabled).map((m) => m.id));
          }
          setData(j);
        } catch (e) { setError(t('loadFailed') + ': ' + e.message); }
      }, []);

      useEffect(() => { load(); }, [load]);

      // While a login is in progress (browser open, waiting for credentials) poll for completion.
      const loggedIn = !!(data && data.health && data.health.loggedIn);
      // Trust the backend's captureRunning flag: an open-only "登录" leaves state.capture.ok === null
      // as a pending note, but no capture process is running, so the button must NOT stay busy.
      const captureRunning = !!(data && data.state && data.state.captureRunning);
      useEffect(() => {
        if (!loginBusy && !captureRunning) return undefined;
        const timer = setInterval(async () => {
          try {
            const j = await api('/summary');
            setData(j);
            if (j.health && j.health.loggedIn) {
              setLoginBusy(false);
              setLoginNote(t('loginSuccess'));
            } else if (!(j.state && j.state.captureRunning)) {
              // The capture finished without a credential (window closed or timed out).
              setLoginBusy(false);
              const cap = j.state && j.state.capture;
              setLoginNote((cap && cap.message) ? (t('loginFailed') + '：' + cap.message) : '');
            }
          } catch { /* keep polling quietly */ }
        }, 2000);
        return () => clearInterval(timer);
      }, [loginBusy, captureRunning, loggedIn]);

      // If the browser finished and captured but the page state has not flipped yet, reflect it.
      useEffect(() => {
        if (loggedIn && loginBusy) { setLoginBusy(false); setLoginNote(t('loginSuccess')); }
        // Capture ended without a credential (window closed / timed out): stop showing "处理中".
        if (!loggedIn && !captureRunning && loginBusy) {
          setLoginBusy(false);
          const cap = data && data.state && data.state.capture;
          if (cap && cap.message && cap.ok === false) setLoginNote(t('loginFailed') + '：' + cap.message);
        }
      }, [loggedIn, captureRunning, loginBusy]);

      // Logged out: clear any stale note when the user has not started a login.
      useEffect(() => {
        if (!loggedIn && !loginBusy && !captureRunning && loginNote && loginNote !== t('loginFailed')) {
          if (loginNote.startsWith(t('loginFailed'))) setLoginNote('');
        }
      }, [loggedIn, loginBusy, captureRunning]);

      const setGroupFeedback = (group, fb) => setFeedback((prev) => ({ ...prev, [group]: fb }));
      const renderFeedback = (group) => {
        const fb = feedback[group];
        if (!fb) return null;
        return h('div', { className: 'mcp_msg ' + (fb.ok ? 'ok' : 'err'), 'data-feedback-group': group },
          h('div', null, fb.text),
          fb.metrics ? h('div', { style: { marginTop: 6, fontSize: 12, opacity: 0.92 } },
            `HTTP ${fb.metrics.httpStatus || '-'} · ${fb.metrics.elapsedMs || 0}ms · reasoning ${fb.metrics.reasoningChars || 0} chars · content ${fb.metrics.contentChars || 0} chars · attempts ${fb.metrics.attempts || 1}`,
          ) : null,
        );
      };

      const groupOf = (action) => (
        action === 'checkUpdate' ? 'update' :
        action === 'reasoning' ? 'reasoning'
          : (action === 'syncModels' || action === 'setModels' ? 'sync'
            : (action === 'logout' ? 'logout'
              : (['capture', 'stopCapture', 'check'].includes(action) ? 'credential' : 'proxy')))
      );

      const run = async (action, extra = {}) => {
        const group = groupOf(action);
        setBusy(action);
        setGroupFeedback(group, null);
        try {
          const r = await api('/action', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action, ...extra }),
            timeout: (action === 'capture' || action === 'logout') ? 360000 : 180000,
          });
          setGroupFeedback(group, {
            ok: r.ok !== false,
            text: r.message || (r.ok ? t('ok') : t('failed')),
            metrics: action === 'reasoning' ? (r.result || null) : null,
          });
        } catch (e) {
          setGroupFeedback(group, { ok: false, text: t('failed') + ': ' + e.message });
        } finally {
          setBusy('');
          load();
        }
      };

      const startLogin = async () => {
        if (loginBusy) return;
        setLoginBusy(true);
        setLoginNote(t('loginOpening'));
        try {
          const r = await api('/action', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'login' }),
            timeout: 20000,
          });
          if (r && r.message) setLoginNote(r.message);
          if (r && r.waiting === false) setLoginBusy(false);
        } catch (e) {
          setLoginNote(t('failed') + ': ' + e.message);
          setLoginBusy(false);
        }
        try { await load(); } catch {}
      };

      // Copy the MCloud sign-in URL to the clipboard. Works in the DSH desktop shell where the
      // async Clipboard API may be unavailable: falls back to a temporary textarea + execCommand.
      const copyLoginLink = async () => {
        const link = String((data && data.config && data.config.captureUrl) || 'https://yun.139.com/w/#/');
        let ok = false;
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(link);
            ok = true;
          }
        } catch (e) { ok = false; }
        if (!ok) {
          try {
            const ta = document.createElement('textarea');
            ta.value = link;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.left = '-9999px';
            document.body.appendChild(ta);
            ta.select();
            ok = document.execCommand('copy');
            document.body.removeChild(ta);
          } catch (e) { ok = false; }
        }
        setCopyNote(ok ? (t('copyLoginLinkDone') + link) : (t('copyLoginLinkFail') + link));
      };

      const runCheckUpdate = async () => {
        if (updateBusy) return;
        setUpdateBusy(true);
        setUpdateResult(null);
        setUpdateCopyNote('');
        try {
          const r = await api('/action', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'checkUpdate' }),
            timeout: 30000,
          });
          setUpdateResult(r);
        } catch (e) {
          setUpdateResult({ ok: false, message: t('failed') + ': ' + e.message });
        } finally { setUpdateBusy(false); }
      };

      const copyInstallTarget = async () => {
        const target = String((updateResult && updateResult.installTarget) || '');
        if (!target) return;
        let ok = false;
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(target);
            ok = true;
          }
        } catch (e) { ok = false; }
        if (!ok) {
          try {
            const ta = document.createElement('textarea');
            ta.value = target;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.left = '-9999px';
            document.body.appendChild(ta);
            ta.select();
            ok = document.execCommand('copy');
            document.body.removeChild(ta);
          } catch (e) { ok = false; }
        }
        setUpdateCopyNote(ok ? (t('copyInstallTargetDone') + target) : (t('copyInstallTargetFail') + target));
      };

      const cfg = data && data.config;
      const health = data && data.health;
      const st = data && data.state;
      const llmCatalog = data && data.llmCatalog;
      const fieldLabels = t('fields');
      const configRows = cfg ? Object.keys(fieldLabels).map((k) => [fieldLabels[k], cfg[k] === '' ? '-' : String(cfg[k])]) : [];
      const statusRows = health ? [
        [t('running'), h('span', { className: health.running ? 'mcp_ok' : 'mcp_bad' }, health.running ? t('running') : t('stopped'))],
        [t('loginState'), h('span', { className: health.loggedIn ? 'mcp_ok' : 'mcp_bad' }, health.loggedIn ? t('loggedIn') : t('loggedOut'))],
        ['PID', String(health.pid || '-')],
        ['Version', String(health.pkgVersion || '-')],
        ['srcSha', String(health.srcSha || '-')],
        ['Uptime', health.uptimeSec != null ? health.uptimeSec + 's' : '-'],
        [t('account'), String(health.accountMasked || '-')],
        [t('expiresAt'), fmtTime(health.tokenExpiresAt)],
        ['apiKey', h('span', { className: health.apiKeyConfigured ? 'mcp_ok' : 'mcp_bad' }, health.apiKeyConfigured ? t('configured') : t('missing'))],
        ['Upstream', health.upstream ? h('span', { className: health.upstream.ok ? 'mcp_ok' : 'mcp_bad' }, health.upstream.ok ? (`OK · ${health.upstream.count}`) : (health.upstream.error || t('failed'))) : '-'],
        [t('lastCheck'), st && st.lastCheckAt ? fmtTime(st.lastCheckAt) : '-'],
        [t('lastCapture'), st && st.capture ? ((st.capture.ok === null ? st.capture.message : ((st.capture.ok ? 'OK · ' : 'ERR · ') + (st.capture.message || ''))) + ' · ' + fmtTime(st.capture.at)) : '-'],
      ] : [];

      return h('div', { className: 'mcp_root' },
        h('style', null, css),
        h('div', { className: 'mcp_head' },
          h('div', null,
            h('h2', null, t('title')),
            h('div', { className: 'mcp_sub' }, health && health.loggedIn ? t('subtitle') : t('loginIdleTip')),
          ),
          health && health.loggedIn ? h('button', { className: 'mcp_btn', type: 'button', disabled: !!busy || loginBusy, onClick: load }, t('refresh')) : null,
        ),
        error ? h('div', { className: 'mcp_msg err' }, error) : null,
        !data ? h('div', null, t('loading')) : null,
        data && !(health && health.loggedIn) ? h('section', { className: 'mcp_card mcp_login', 'data-card': 'login' },
          h('h3', null, t('loginTitle')),
          h('p', { className: 'mcp_hint', style: { marginTop: 0 } }, t('loginDesc')),
          h('div', { className: 'mcp_actions', style: { marginTop: 12 } },
            h('button', { className: 'mcp_btn mcp_primary mcp_login_btn', type: 'button', disabled: loginBusy || captureRunning, onClick: startLogin },
              (loginBusy || captureRunning) ? t('busy') : t('loginBtn')),
            h('button', { className: 'mcp_btn mcp_copy_link_btn', type: 'button', 'data-action': 'copy-login-link', onClick: copyLoginLink }, t('copyLoginLink')),
          ),
          copyNote ? h('div', { className: 'mcp_msg', 'data-feedback-group': 'copy-link' }, copyNote) : null,
          h('p', { className: 'mcp_hint' }, t('copyLoginLinkHint')),
          h('p', { className: 'mcp_hint' }, t('loginIdleHint')),
          (loginNote || captureRunning) ? h('div', { className: 'mcp_msg ' + ((loginNote === t('loginSuccess')) ? 'ok' : (loginNote && loginNote !== t('loginOpening') && loginNote !== t('loginWaiting') && loginNote !== t('loginSuccess') ? 'err' : '')), 'data-feedback-group': 'login' }, loginNote || t('loginWaiting')) : null,
        ) : null,
        data && health && health.loggedIn ? h('div', { 'data-card': 'signed-in' },
          (loginNote === t('loginSuccess')) ? h('div', { className: 'mcp_msg ok', 'data-feedback-group': 'login-success' }, t('loginSuccess') + '：' + t('loginSynced')) : null,
          h('section', { className: 'mcp_card' },
            h('h3', null, t('runtime'),
              health && health.running ? h('span', { className: 'mcp_pill', style: { marginLeft: 8 } }, 'ON') : h('span', { className: 'mcp_pill off', style: { marginLeft: 8 } }, 'OFF')),
            h('div', { className: 'mcp_grid' }, statusRows.map(([k, v]) => h('div', { className: 'mcp_row', key: k }, h('span', { className: 'mcp_key' }, k), h('span', { className: 'mcp_val' }, v)))),
          ),
          h('section', { className: 'mcp_card' },
            h('h3', null, t('actions')),
            h('div', { className: 'mcp_actions' },
              h('button', { className: 'mcp_btn mcp_primary', type: 'button', disabled: !!busy, onClick: () => run('start') }, busy === 'start' ? t('busy') : t('start')),
              h('button', { className: 'mcp_btn', type: 'button', disabled: !!busy, onClick: () => run('restart') }, t('restart')),
              h('button', { className: 'mcp_btn mcp_danger', type: 'button', disabled: !!busy, onClick: () => run('stop') }, t('stop')),
            ),
            renderFeedback('proxy'),
            h('div', { className: 'mcp_actions', style: { marginTop: 8 } },
              h('button', { className: 'mcp_btn', type: 'button', disabled: !!busy, onClick: () => run('check') }, t('check')),
              h('button', { className: 'mcp_btn mcp_primary', type: 'button', disabled: !!busy, onClick: () => run('capture') }, busy === 'capture' ? t('busy') : t('capture')),
              st && st.captureRunning ? h('button', { className: 'mcp_btn', type: 'button', disabled: !!busy, onClick: () => run('stopCapture') }, t('stopCapture')) : null,
              h('button', { className: 'mcp_btn mcp_danger', type: 'button', disabled: !!busy, onClick: () => setConfirmLogout(true) }, t('logout')),
            ),
            renderFeedback('credential'),
            renderFeedback('logout'),
            h('p', { className: 'mcp_hint' }, t('hint')),
          ),
          h('section', { className: 'mcp_card' },
            h('h3', null, t('providerCard')),
            h('p', { className: 'mcp_hint', style: { margin: '0 0 10px' } },
              (llmCatalog && llmCatalog.registered)
                ? (t('providerRegistered') + ` · ${((llmCatalog.models || []).length)} models · mclould`)
                : t('providerMissing')),
            (llmCatalog && llmCatalog.registered && (llmCatalog.models || []).length)
              ? h('div', { className: 'mcp_grid', 'data-catalog': 'models' },
                  llmCatalog.models.map((m) => h('div', { className: 'mcp_row', key: m.id }, h('span', { className: 'mcp_key' }, m.id), h('span', { className: 'mcp_val' }, m.name)))
                )
              : null,
            h('p', { className: 'mcp_hint', style: { margin: '8px 0 10px' } }, t('providerAuto')),
            h('div', { className: 'mcp_actions' },
              h('button', { className: 'mcp_btn mcp_primary', type: 'button', disabled: !!busy, onClick: () => run('syncModels') }, busy === 'syncModels' ? t('busy') : t('syncModels')),
            ),
            renderFeedback('sync'),
          ),
          data && data.modelSelection && data.modelSelection.length
            ? h('section', { className: 'mcp_card', 'data-card': 'model-selection' },
                h('h3', null, t('modelSelectTitle')),
                h('p', { className: 'mcp_hint', style: { margin: '0 0 10px' } }, t('modelSelectHint')),
                h('div', { className: 'mcp_grid', 'data-model-selection': 'true' },
                  data.modelSelection.map((m) => {
                    const checked = selectedModels === null ? m.enabled : selectedModels.includes(m.id);
                    return h('label', { className: 'mcp_row', key: m.id, style: { cursor: 'pointer' } },
                      h('input', { type: 'checkbox', checked, onChange: (e) => {
                        const cur = selectedModels === null ? data.modelSelection.filter((x) => x.enabled).map((x) => x.id) : [...selectedModels];
                        const next = e.target.checked ? [...new Set([...cur, m.id])] : cur.filter((x) => x !== m.id);
                        setSelectedModels(next);
                        setModelsDirty(true);
                      } }),
                      h('span', { className: 'mcp_key' }, m.id),
                      h('span', { className: 'mcp_val' }, m.name),
                    );
                  }),
                ),
                h('div', { className: 'mcp_actions', style: { marginTop: 10 } },
                  h('button', { className: 'mcp_btn', type: 'button', disabled: !!busy || !selectedModels || !selectedModels.length, onClick: () => {
                    const all = data.modelSelection.map((m) => m.id);
                    const cur = selectedModels || [];
                    const next = cur.length === all.length ? [] : all;
                    setSelectedModels(next);
                    setModelsDirty(true);
                  } }, t('modelSelectInvert')),
                  h('button', { className: 'mcp_btn mcp_primary', type: 'button', disabled: !!busy || !selectedModels || !selectedModels.length, onClick: async () => {
                    await run('setModels', { models: selectedModels });
                    setModelsDirty(false);
                  } }, busy === 'setModels' ? t('busy') : t('modelSelectSave')),
                ),
                renderFeedback('sync'),
              )
            : null,
          h('section', { className: 'mcp_card' },
            h('h3', null, t('reasoning')),
            h('div', { className: 'mcp_actions' },
              h('label', { className: 'mcp_row' }, h('span', { className: 'mcp_key' }, t('effort')),
                h('select', { className: 'mcp_select', value: effort, onChange: (e) => setEffort(e.target.value) },
                  ['off', 'low', 'medium', 'high', 'xhigh', 'max'].map((v) => h('option', { key: v, value: v }, v)))),
              h('label', { className: 'mcp_row' }, h('span', { className: 'mcp_key' }, t('model')),
                h('select', { className: 'mcp_select', value: model, onChange: (e) => setModel(e.target.value) },
                  [model, 'deepseek-v4.1-flash', 'qwen3.8-max', 'glm-5.3', 'deepseek-v4-pro'].filter((v, i, a) => a.indexOf(v) === i).map((v) => h('option', { key: v, value: v }, v)))),
              h('button', { className: 'mcp_btn mcp_primary', type: 'button', disabled: !!busy, onClick: () => run('reasoning', { effort, model }) }, busy === 'reasoning' ? t('busy') : t('reasoning')),
            ),
            renderFeedback('reasoning'),
          ),
          h('section', { className: 'mcp_card' },
            h('h3', null, t('config')),
            h('div', { className: 'mcp_grid' }, configRows.map(([k, v]) => h('div', { className: 'mcp_row', key: k }, h('span', { className: 'mcp_key' }, k), h('span', { className: 'mcp_val' }, v)))),
          ),
        ) : null,
        data ? h('section', { className: 'mcp_card', 'data-card': 'update' },
          h('h3', null, t('updateTitle')),
          h('div', { className: 'mcp_row' },
            h('span', { className: 'mcp_key' }, t('currentVersion')),
            h('span', { className: 'mcp_val', 'data-plugin-version': 'true' }, String(data.pluginVersion || (health && health.pkgVersion) || '-'))),
          h('div', { className: 'mcp_actions', style: { marginTop: 10 } },
            h('button', { className: 'mcp_btn mcp_primary', type: 'button', 'data-action': 'check-update', disabled: updateBusy, onClick: runCheckUpdate },
              updateBusy ? t('checkingUpdate') : t('checkUpdate')),
            updateResult && updateResult.updateAvailable && updateResult.installTarget
              ? h('button', { className: 'mcp_btn', type: 'button', 'data-action': 'copy-install-target', onClick: copyInstallTarget }, t('copyInstallTarget'))
              : null,
            h('a', { className: 'mcp_btn', href: 'https://github.com/LeeCael/dsh-mcloud-proxy', target: '_blank', rel: 'noreferrer', style: { textDecoration: 'none' } }, t('repoLink')),
          ),
          updateResult ? h('div', { className: 'mcp_msg ' + (updateResult.ok ? (updateResult.updateAvailable ? '' : 'ok') : 'err'), 'data-feedback-group': 'update' }, updateResult.message || '') : null,
          updateCopyNote ? h('div', { className: 'mcp_msg', 'data-feedback-group': 'update-copy' }, updateCopyNote) : null,
          h('p', { className: 'mcp_hint' }, t('updateHint')),
        ) : null,
        confirmLogout ? h('div', { className: 'mcp_modal', role: 'dialog', 'aria-modal': 'true', 'data-dialog': 'logout-confirm',
          onClick: (e) => { if (e && e.target === e.currentTarget) setConfirmLogout(false); } },
          h('div', { className: 'mcp_modal_card' },
            h('h3', { className: 'mcp_modal_title' }, t('logoutConfirm')),
            h('p', { className: 'mcp_modal_text' }, t('logoutConfirmDetail')),
            h('div', { className: 'mcp_modal_actions' },
              h('button', { className: 'mcp_btn', type: 'button', 'data-dialog-action': 'cancel', onClick: () => setConfirmLogout(false) }, t('logoutCancel')),
              h('button', { className: 'mcp_btn mcp_danger_solid', type: 'button', 'data-dialog-action': 'confirm', onClick: () => { setConfirmLogout(false); run('logout'); } }, t('logoutOk')),
            ),
          ),
        ) : null,
      );
    }

    function apply(ctx) {
      // Capability-detected across host generations: locale is optional (the page
      // carries its own dict), slots may arrive via ctx.slots or ctx.get('slots'),
      // and slots.inject may not exist on older hosts (register directly then).
      const getSvc = (name) => {
        try { if (ctx && typeof ctx.get === 'function' && ctx.get(name)) return ctx.get(name); } catch {}
        try { return ctx ? ctx[name] : undefined; } catch { return undefined; }
      };
      const locale = getSvc('locale');
      let t = (key) => DICT.zh[key] || key;
      if (locale && typeof locale.bind === 'function') {
        try { t = locale.bind(NS); } catch {}
      }
      if (locale && typeof locale.register === 'function') {
        const registerDict = () => locale.register(NS, { zh: DICT.zh, en: DICT.en });
        try {
          if (ctx && typeof ctx.effect === 'function') ctx.effect(registerDict, 'mcloud-proxy: locale');
          else registerDict();
        } catch {}
      }
      const slots = getSvc('slots');
      if (!slots || typeof slots.register !== 'function') return;
      const registerSection = () => slots.register({
        name: 'settings.section',
        id: 'mcloud-proxy',
        order: 40,
        label: () => t('nav'),
        locale: NS,
      }, () => h(SettingsPage));
      try {
        if (typeof slots.inject === 'function') slots.inject('settings.section', registerSection);
        else registerSection();
      } catch {
        try { registerSection(); } catch {}
      }
    }
    exports.apply = apply;
    exports.inject = inject;
    exports.name = 'dsh-mcloud-proxy';
    return module.exports;
  },
});

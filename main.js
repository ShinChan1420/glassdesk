const { app, BrowserWindow, ipcMain, shell, safeStorage, screen, nativeTheme, dialog, protocol, net } = require('electron');
const { pathToFileURL } = require('url');
const { spawn, execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const IS_WIN = process.platform === 'win32', IS_MAC = process.platform === 'darwin';
// Started from the Dock, Finder or a Linux launcher, the app gets a bare PATH (/usr/bin:/bin...), so the
// Claude, Codex and Copilot CLIs (Homebrew, npm, ~/.local/bin) aren't found: take PATH from the login shell.
if (!IS_WIN) {
  let shellPath = '';
  try { shellPath = execFileSync(process.env.SHELL || '/bin/sh', ['-ilc', 'printf %s "$PATH"'], { encoding: 'utf8', timeout: 4000 }); } catch {}
  const extra = [shellPath, path.join(os.homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  process.env.PATH = [...new Set([...extra.join(':').split(':'), ...(process.env.PATH || '').split(':')].filter(Boolean))].join(':');
}
const ai = require('./ai');
const services = require('./services');
// The app was called GlassDesk: keep its data folder (sign-ins, links, settings) under the new name.
// WORKMATE_DATA_DIR lets tests run beside a real copy without touching (or locking) its data.
app.setPath('userData', process.env.WORKMATE_DATA_DIR || path.join(app.getPath('appData'), 'glassdesk'));

// Only one Workmate Desk at a time. A second launch (e.g. the desktop shortcut while it's already open)
// must exit right here: it used to get far enough to start its own local server on the next port and
// overwrite the dock's connection file before quitting, leaving the dock pointing at nothing.
if (!app.requestSingleInstanceLock()) { app.exit(0); return; }
const bridgeLib = require('./bridge');

const ASANA_API = 'https://app.asana.com/api/1.0';
// Smallest sizes that still show every title-bar button plus the Windows caption buttons (~140px)
const WIDGET_SIZE = { width: 440, height: 720 };
const MIN = { widget: [440, 520], full: [900, 560] };
const fit = (b, [w, h]) => ({ ...b, width: Math.max(b.width || w, w), height: Math.max(b.height || h, h) });

// ---------- config (secrets encrypted by safeStorage: DPAPI on Windows, Keychain on macOS, the keyring on Linux) ----------
const cfgPath = () => path.join(app.getPath('userData'), 'config.json');
let cfg = { google: {}, microsoft: {}, jira: {}, salesforce: {}, asana: {}, ai: {}, ui: {}, links: {}, urgency: { threads: {}, senders: {} }, muted: ['asana.com', 'everhour.com'] };
const AI_ORDER = ['claude', 'codex', 'copilot']; // auto-route order for email reads
const loadCfg = () => {
  try { cfg = { ...cfg, ...JSON.parse(fs.readFileSync(cfgPath(), 'utf8')) }; } catch {}
  if (cfg.ai.mode || cfg.ai.key) cfg.ai = { claude: { mode: cfg.ai.mode || 'key', key: cfg.ai.key, version: cfg.ai.version } }; // before Codex and Copilot, ai was Claude only
};
const saveCfg = () => fs.writeFileSync(cfgPath(), JSON.stringify(cfg, null, 2));
const enc = (s) => safeStorage.encryptString(s).toString('base64');
const dec = (s) => (s ? safeStorage.decryptString(Buffer.from(s, 'base64')) : '');

const publicCfg = () => ({
  accounts: (cfg.accounts || []).map((a) => ({
    id: a.id, provider: a.provider, email: a.email, needsReconnect: !!a.needsReconnect,
    canModify: a.provider !== 'google' || (a.scope || '').includes('gmail.modify'),
  })),
  google: { clientId: cfg.google.clientId || '', hasSecret: !!cfg.google.secret },
  microsoft: { clientId: cfg.microsoft?.clientId || '', tenant: cfg.microsoft?.tenant || '' },
  jira: { connected: !!cfg.jira?.token, site: cfg.jira?.site || '', email: cfg.jira?.email || '', user: cfg.jira?.user || null },
  salesforce: {
    connected: !!cfg.salesforce?.refresh, clientId: cfg.salesforce?.clientId || '', loginUrl: cfg.salesforce?.loginUrl || '',
    instanceUrl: cfg.salesforce?.instanceUrl || '', user: cfg.salesforce?.user || null, port: services.SF_PORT,
  },
  asana: { connected: !!cfg.asana.pat, user: cfg.asana.user || null, workspaces: cfg.asana.workspaces || [], workspaceGid: cfg.asana.workspaceGid || '' },
  everhour: { connected: !!cfg.everhour?.key, user: cfg.everhour?.user || null },
  mcp: { enabled: !!cfg.mcp?.enabled, running: bridge.running(), port: cfg.mcp?.port || null },
  ai: {
    connected: AI_ORDER.some((p) => cfg.ai[p]), order: AI_ORDER.filter((p) => cfg.ai[p]),
    claude: cfg.ai.claude && { mode: cfg.ai.claude.mode, version: cfg.ai.claude.version || '' },
    codex: cfg.ai.codex && { version: cfg.ai.codex.version }, copilot: cfg.ai.copilot && { version: cfg.ai.copilot.version },
    cli: !cfg.ai.claude || cfg.ai.claude.mode === 'claude-code', // the first assistant runs as a local process: read one email at a time
  },
  ui: { theme: theme(), closeAction: cfg.ui.closeAction || 'ask', pinned: !!cfg.ui.pinned, widget: !!cfg.ui.widget, openAtLogin: !!cfg.ui.openAtLogin },
});

const svc = services.create({ getCfg: () => cfg, saveCfg: () => saveCfg(), enc, dec, open: (u) => shell.openExternal(u) });

async function asanaFetch(p, init = {}, pat = dec(cfg.asana.pat)) {
  if (!p.startsWith('/')) throw new Error('Bad Asana path');
  const r = await fetch(ASANA_API + p, {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${pat}`, Accept: 'application/json', 'Content-Type': 'application/json' },
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.errors?.[0]?.message || `Asana API ${r.status}`);
  return body;
}

// Everhour (time tracking): personal API key from the Everhour profile page
// Today's date on this PC. Everhour files a timer under `userDate`; without it, it uses its own (UTC)
// date, which for UTC+ time zones is still yesterday in the morning.
const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function everhourFetch(p, init = {}, key = dec(cfg.everhour?.key)) {
  if (!p.startsWith('/')) throw new Error('Bad Everhour path');
  // every timer start (app, dock, Claude Code) goes through here: always file it under today's local date
  if (p === '/timers' && init.method === 'POST') {
    const body = JSON.parse(init.body || '{}');
    init = { ...init, body: JSON.stringify({ ...body, userDate: body.userDate || localDate() }) };
  }
  const r = await fetch('https://api.everhour.com' + p, {
    ...init, headers: { ...init.headers, 'X-Api-Key': key, 'Content-Type': 'application/json' },
  });
  const body = await r.json().catch(() => ({}));
  if (r.status === 404) throw new Error('NOT_IN_EVERHOUR');
  if (!r.ok) throw new Error(body.message || `Everhour API ${r.status}`);
  return body;
}

// ---------- appearance ----------
// bg: aurora | morandi | mist | graphite | picture; mode: system | light | dark
const BGS = ['aurora', 'morandi', 'mist', 'graphite', 'picture'];
const bgColor = () => (nativeTheme.shouldUseDarkColors ? '#060a1a' : '#dde8ff');
const theme = () => {
  const t = { bg: 'aurora', mode: 'system', dim: 35, ...(cfg.ui.theme || {}) };
  return BGS.includes(t.bg) ? t : { ...t, bg: 'aurora' }; // the old 'transparent' (Windows acrylic) was dropped: too heavy on the GPU
};
const picPath = () => cfg.ui.theme?.pic && path.join(app.getPath('userData'), cfg.ui.theme.pic);

function applyTheme() {
  const t = theme();
  nativeTheme.themeSource = t.mode;
  if (win) win.setBackgroundColor(bgColor());
}

// a picked picture is copied into Workmate Desk's own folder, so moving or deleting the original doesn't break it
function picDataUrl() {
  const f = picPath();
  if (!f || !fs.existsSync(f)) return '';
  const ext = path.extname(f).slice(1).toLowerCase().replace('jpg', 'jpeg');
  return `data:image/${ext};base64,${fs.readFileSync(f).toString('base64')}`;
}

// ---------- Asana attachments ----------
// Images are cached per task in userData/attachments/<task>/ ; a task's folder is deleted
// when the task hasn't been opened for 14 days (".opened" is touched on every open).
const ATT_ROOT = () => path.join(app.getPath('userData'), 'attachments');
const IMAGE = /\.(png|jpe?g|gif|webp|bmp)$/i;
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' };
const KEEP_DAYS = 14;

function cleanAttachmentCache() {
  const root = ATT_ROOT();
  if (!fs.existsSync(root)) return;
  const cutoff = Date.now() - KEEP_DAYS * 86400000;
  for (const d of fs.readdirSync(root)) {
    const marker = path.join(root, d, '.opened');
    const last = fs.existsSync(marker) ? fs.statSync(marker).mtimeMs : 0;
    if (last < cutoff) fs.rmSync(path.join(root, d), { recursive: true, force: true });
  }
}

async function taskAttachments(taskGid) {
  if (!/^\d+$/.test(taskGid)) throw new Error('Bad task id');
  const dir = path.join(ATT_ROOT(), taskGid);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.opened'), new Date().toISOString()); // keep this task's pictures another 14 days
  const r = await asanaFetch(`/attachments?parent=${taskGid}&opt_fields=name,size,host,download_url,view_url,permanent_url,created_at`);
  const out = [];
  for (const a of r.data) {
    const ext = (a.name.match(IMAGE)?.[1] || '').toLowerCase();
    const item = { gid: a.gid, name: a.name, size: a.size || 0, url: a.permanent_url || a.view_url, isImage: !!ext };
    // ponytail: images over 8 MB stay links instead of previews
    if (ext && a.download_url && (a.size || 0) <= 8 * 1024 * 1024) {
      const file = path.join(dir, `${a.gid}.${ext}`);
      try {
        if (!fs.existsSync(file)) {
          const res = await fetch(a.download_url); // short-lived signed link from Asana, no auth header needed
          if (!res.ok) throw new Error(String(res.status));
          fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
        }
        item.dataUrl = `data:${MIME[ext]};base64,${fs.readFileSync(file).toString('base64')}`;
      } catch { /* preview unavailable; the chip still links to Asana */ }
    }
    out.push(item);
  }
  return out;
}

// upload a pasted/dropped file to the task (multipart, so not through asanaFetch's JSON headers)
async function uploadAttachment(taskGid, { name, type, base64 }) {
  if (!/^\d+$/.test(taskGid)) throw new Error('Bad task id');
  const buf = Buffer.from(base64, 'base64');
  if (buf.length > 25 * 1024 * 1024) throw new Error(`${name} is over 25 MB`);
  const form = new FormData();
  form.append('parent', taskGid);
  form.append('file', new Blob([buf], { type: type || 'application/octet-stream' }), name);
  const r = await fetch(`${ASANA_API}/attachments?opt_fields=name,permanent_url`, { method: 'POST', headers: { Authorization: `Bearer ${dec(cfg.asana.pat)}` }, body: form });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.errors?.[0]?.message || `Upload failed (${r.status})`);
  // cache our own image straight away so it shows without downloading it back
  const ext = (name.match(IMAGE)?.[1] || '').toLowerCase();
  if (ext) { const dir = path.join(ATT_ROOT(), taskGid); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, `${body.data.gid}.${ext}`), buf); }
  return body.data;
}

// ---------- Claude Code bridge ----------
const bridge = bridgeLib.create({
  mail: (id, u, i) => svc.mailFetch(id, u, i), asana: (p, i) => asanaFetch(p, i), everhour: (p, i) => everhourFetch(p, i),
  getCfg: () => cfg, saveCfg: () => saveCfg(),
  notify: (ch, data) => {
    if (!win) return;
    if (ch === 'open-task') { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
    win.webContents.send(ch, data);
  },
});

const run = (exe, args) => new Promise((resolve) => {
  const p = spawn(exe, args, { windowsHide: true });
  let out = '';
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  p.on('error', (e) => resolve({ code: -1, out: e.message }));
  p.on('close', (code) => resolve({ code, out: out.trim() }));
});

// The Command Palette extension is a packaged app: Windows gives it a private copy of AppData, so it can't
// see our config. Put just the local port and key where it can read them (the user's profile, outside AppData).
function writeDockFile(port) {
  try {
    const dir = path.join(app.getPath('home'), '.workmate-desk');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'dock.json'), JSON.stringify({ port, token: cfg.mcp.token }));
  } catch (e) { console.error('dock file:', e.message); }
}

// local MCP server on the first free port from 47823; the token keeps other programs out
async function startBridge() {
  cfg.mcp.token ||= crypto.randomBytes(24).toString('hex');
  for (let port = 47823; port < 47843; port++) {
    try { await bridge.start(port, cfg.mcp.token); cfg.mcp.port = port; saveCfg(); writeDockFile(port); bridge.startPolling(); return port; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  throw new Error('No free local port for the Claude Code connection');
}

// register (or re-register) Workmate Desk as an MCP server for every Claude Code session of this Windows user
async function registerWithClaude() {
  const { exe } = await ai.findClaude().catch(() => { throw new Error('Claude Code is not installed on this PC'); });
  for (const old of ['glassdesk', 'workmate-desk']) await run(exe, ['mcp', 'remove', old, '-s', 'user']);
  const r = await run(exe, ['mcp', 'add', '--transport', 'http', '-s', 'user', 'workmate-desk', `http://127.0.0.1:${cfg.mcp.port}/mcp`, '--header', `Authorization: Bearer ${cfg.mcp.token}`]);
  if (r.code !== 0) throw new Error(`Claude Code refused: ${r.out.split('\n').pop()}`);
  cfg.mcp.registeredPort = cfg.mcp.port; saveCfg();
}

// "Work on this in Claude Code": write the task brief into its own folder and open Claude Code there
async function handoffTask(gid) {
  const md = await bridge.taskMarkdown(gid);
  // the task name comes from Asana (anyone on the project can set it): keep only plain characters for the folder
  const name = (md.match(/^# (.+)$/m)?.[1] || '').replace(/[^\p{L}\p{N} _.,()-]/gu, ' ').replace(/\s+/g, ' ').replace(/^[ .]+|[ .]+$/g, '').slice(0, 60) || `Task ${gid}`;
  const dir = path.join(app.getPath('documents'), 'Workmate Desk', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'TASK.md'), md);
  const { exe } = await ai.findClaude().catch(() => { throw new Error('Claude Code is not installed on this PC'); });
  const prompt = 'Read TASK.md in this folder. It has the full context of my Asana task, including comments, blockers and linked emails. Help me work on it, and use the workmate-desk tools for anything newer.';
  // a tiny launcher script avoids every terminal's quoting rules (Windows Terminal splits on ';' and re-quotes args)
  if (IS_WIN) {
    const title = name.replace(/[&|<>^%"]/g, ' ');
    fs.writeFileSync(path.join(dir, 'launch.cmd'), `@echo off\r\ntitle Workmate Desk: ${title}\r\n"${exe}" "${prompt}"\r\n`);
    const wt = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps', 'wt.exe');
    if (fs.existsSync(wt)) spawn(wt, ['-w', 'new', '-d', dir, 'cmd', '/k', 'launch.cmd'], { detached: true, stdio: 'ignore' }).unref();
    else spawn('cmd.exe', ['/c', 'start', 'Workmate Desk', '/D', dir, 'cmd', '/k', 'launch.cmd'], { detached: true, stdio: 'ignore' }).unref();
    return dir;
  }
  // Some terminals re-parse their -e argument as a shell line, so the script itself has a random, plain name
  // in the temp folder; the task folder only appears inside it, shell-quoted.
  const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
  const script = path.join(os.tmpdir(), `workmate-${crypto.randomBytes(6).toString('hex')}.${IS_MAC ? 'command' : 'sh'}`); // macOS opens .command files in Terminal
  fs.writeFileSync(script, `#!/bin/sh\nrm -f "$0"\ncd ${q(dir)} || exit 1\nexec ${q(exe)} ${q(prompt)}\n`, { mode: 0o700 });
  if (IS_MAC) { spawn('open', ['-a', 'Terminal', script], { detached: true, stdio: 'ignore' }).unref(); return dir; }
  // Linux: the desktop's default terminal if Debian/Ubuntu set one, else the common ones
  const terms = [['x-terminal-emulator', '-e'], ['gnome-terminal', '--'], ['konsole', '-e'], ['xfce4-terminal', '-x'], ['xterm', '-e']];
  const found = terms.find(([t]) => (process.env.PATH || '').split(':').some((d) => d && fs.existsSync(path.join(d, t))));
  if (!found) { fs.rmSync(script, { force: true }); throw new Error(`No terminal found. Open one in ${dir} and run claude`); }
  spawn(found[0], [found[1], script], { cwd: os.tmpdir(), detached: true, stdio: 'ignore' }).unref();
  return dir;
}

// ---------- window ----------
let win;
let quitting = false;
function widgetBounds() {
  const wa = screen.getPrimaryDisplay().workArea;
  return { x: wa.x + wa.width - WIDGET_SIZE.width - 16, y: wa.y + 16, ...WIDGET_SIZE };
}

const overlayStyle = (widget) => ({
  color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#f5f5f7' : '#1d1d1f', height: widget ? 44 : 52,
});

function setWidget(on) {
  if (on && !cfg.ui.widget) cfg.ui.bounds = win.getBounds();
  cfg.ui.widget = on;
  if (win.isMaximized()) win.unmaximize();
  win.setMinimumSize(...MIN[on ? 'widget' : 'full']);
  win.setBounds(on ? fit(cfg.ui.widgetBounds || widgetBounds(), MIN.widget) : fit(cfg.ui.bounds || { width: 1320, height: 840 }, MIN.full));
  if (!IS_MAC) win.setTitleBarOverlay(overlayStyle(on));
  if (!on) win.center();
  saveCfg();
  win.webContents.send('ui:changed', publicCfg().ui);
}

// The UI is a static Next.js export served as app://desk/…; file:// would break its absolute /_next/ paths.
// `electron . --dev` loads the Next dev server instead (npm run dev:ui).
const UI_DIR = path.join(__dirname, 'ui', 'out');
const DEV_UI = !app.isPackaged && process.argv.includes('--dev');
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
function serveUi() {
  const notFound = () => new Response('Not found', { status: 404 });
  protocol.handle('app', (req) => {
    let file;
    try { file = path.normalize(path.join(UI_DIR, decodeURIComponent(new URL(req.url).pathname))); } catch { return notFound(); }
    if (!file.startsWith(UI_DIR + path.sep)) return notFound();
    return net.fetch(pathToFileURL(file).toString()).catch(notFound);
  });
}

// One-time: the UI used to run from file://, and localStorage is per origin, so the settings it kept there
// (default board, hidden events, panel sizes, notification opt-out…) are copied to app://desk.
// Returns the hidden helper window for the caller to destroy after the main window exists:
// closing the last window quits the app (window-all-closed). A failed move is retried next start.
async function moveSavedSettings() {
  if (DEV_UI || cfg.ui.storageMoved) return null;
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  try {
    await w.loadURL(pathToFileURL(path.join(UI_DIR, '404.html')).toString()); // any html page: all file:// pages share one storage
    const old = await w.webContents.executeJavaScript('JSON.stringify({ ...localStorage })');
    if (old !== '{}') {
      await w.loadURL('app://desk/404.html'); // a page of the new origin that doesn't start the app
      await w.webContents.executeJavaScript(`(() => { const o = ${old}; for (const k in o) if (localStorage.getItem(k) === null) localStorage.setItem(k, o[k]); })()`);
    }
    // a source run (npm start) copies but doesn't mark it done, so the installed app still moves what you change meanwhile
    if (app.isPackaged) { cfg.ui.storageMoved = true; saveCfg(); }
  } catch (e) { console.error('Moving saved settings:', e.message); }
  return w;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 840, minWidth: MIN.full[0], minHeight: MIN.full[1],
    // Native window buttons over our own title bar: caption buttons (with snap layouts) on Windows and Linux,
    // traffic lights on macOS.
    titleBarStyle: 'hidden', show: false,
    ...(IS_MAC ? { trafficLightPosition: { x: 18, y: 19 } } : { titleBarOverlay: overlayStyle(cfg.ui.widget) }),
    backgroundColor: bgColor(),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, spellcheck: false, backgroundThrottling: true },
  });
  if (cfg.ui.widget) { win.setMinimumSize(...MIN.widget); win.setBounds(fit(cfg.ui.widgetBounds || widgetBounds(), MIN.widget)); }
  win.setAlwaysOnTop(!!cfg.ui.pinned, 'floating');
  nativeTheme.on('updated', () => {
    if (!IS_MAC) win.setTitleBarOverlay(overlayStyle(cfg.ui.widget));
    win.setBackgroundColor(bgColor());
  });
  win.loadURL(DEV_UI ? 'http://localhost:3000' : 'app://desk/index.html');
  win.once('ready-to-show', () => win.show());
  // remember where the user parks the widget
  // Close button: widget -> back to the full window; full window -> ask (or do the remembered choice).
  // Real quits (Quit in the dialog, Windows shutdown/sign-out) set `quitting` and go straight through.
  win.on('session-end', () => { quitting = true; });
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    if (cfg.ui.widget) return setWidget(false);
    if (cfg.ui.closeAction === 'widget') return setWidget(true);
    if (cfg.ui.closeAction === 'quit') { quitting = true; return app.quit(); }
    if (win.isMinimized()) win.restore();
    win.show();
    win.webContents.send('close-request');
  });

  const keepWidget = () => { if (cfg.ui.widget) { cfg.ui.widgetBounds = win.getBounds(); saveCfg(); } };
  win.on('moved', keepWidget);
  win.on('resized', keepWidget);
  // links inside emails / Asana / Meet open in the default browser, never inside the app
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

// ---------- IPC ----------
const handle = (ch, fn) => ipcMain.handle(ch, (_e, ...a) => fn(...a));

handle('config:get', () => publicCfg());

const pub = (fn) => async (...a) => { await fn(...a); return publicCfg(); };
handle('google:connect', pub((id, secret) => svc.connectGoogle(id, secret)));
handle('ms:connect', pub((id, tenant) => svc.connectMicrosoft(id, tenant)));
handle('account:reconnect', pub((id) => svc.reconnect(id)));
handle('account:remove', pub((id) => svc.removeAccount(id)));
handle('mail:fetch', (id, url, init) => svc.mailFetch(id, url, init));
handle('jira:connect', pub((site, email, token) => svc.connectJira(site, email, token)));
handle('jira:disconnect', pub(() => { cfg.jira = { site: cfg.jira?.site, email: cfg.jira?.email }; saveCfg(); }));
handle('jira:fetch', (p, init) => svc.jiraFetch(p, init));
handle('sf:connect', pub((id, loginUrl) => svc.connectSalesforce(id, loginUrl)));
handle('sf:disconnect', pub(() => svc.disconnectSalesforce()));
handle('sf:fetch', (p, init) => svc.sfFetch(p, init));

handle('asana:connect', async (pat) => {
  pat = (pat || '').trim();
  if (!pat) throw new Error('Paste an Asana personal access token');
  const me = (await asanaFetch('/users/me?opt_fields=name,email,workspaces.name', {}, pat)).data;
  cfg.asana = {
    pat: enc(pat), user: { gid: me.gid, name: me.name, email: me.email },
    workspaces: me.workspaces.map((w) => ({ gid: w.gid, name: w.name })), workspaceGid: me.workspaces[0]?.gid || '',
  };
  saveCfg();
  return publicCfg();
});

handle('asana:workspace', (gid) => { cfg.asana.workspaceGid = gid; saveCfg(); return publicCfg(); });
handle('asana:disconnect', () => { cfg.asana = {}; saveCfg(); return publicCfg(); });

handle('ai:connect', async (key) => {
  key = (key || '').trim();
  if (!key) throw new Error('Paste an Anthropic API key');
  await ai.testKey(key);
  cfg.ai.claude = { mode: 'key', key: enc(key) };
  saveCfg();
  return publicCfg();
});
// Claude Platform login: reuse an existing `ant` profile, or run `ant auth login` (opens the browser)
handle('ai:platform', async () => {
  try { await ai.testKey(); } catch {
    await new Promise((resolve, reject) => {
      const p = spawn('ant', ['auth', 'login'], { stdio: 'ignore', windowsHide: true });
      const timer = setTimeout(() => { p.kill(); reject(new Error('Claude Platform sign-in timed out')); }, 5 * 60 * 1000);
      p.on('error', () => { clearTimeout(timer); reject(new Error('ANT_MISSING')); });
      p.on('exit', (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error('Claude Platform sign-in was cancelled')); });
    });
    await ai.testKey();
  }
  cfg.ai.claude = { mode: 'platform' };
  saveCfg();
  return publicCfg();
});
// Claude Code mode: reuse the Claude Code CLI already signed in on this PC
handle('ai:claudecode', async () => {
  const version = await ai.claudeCodeVersion();
  cfg.ai.claude = { mode: 'claude-code', version };
  saveCfg();
  return publicCfg();
});
// Codex / Copilot: reuse the CLI already signed in on this PC (ChatGPT or GitHub account)
handle('ai:cli', async (name) => {
  if (!['codex', 'copilot'].includes(name)) throw new Error('Unknown assistant');
  cfg.ai[name] = { version: await ai.cliVersion(name) };
  saveCfg();
  return publicCfg();
});
// one click: turn on every assistant CLI found on this PC (keeps a Claude key or Platform sign-in as it is)
handle('ai:detect', async () => {
  const [claude, codex, copilot] = await Promise.all([
    cfg.ai.claude ? null : ai.claudeCodeVersion().catch(() => null), ai.cliVersion('codex').catch(() => null), ai.cliVersion('copilot').catch(() => null)]);
  if (claude) cfg.ai.claude = { mode: 'claude-code', version: claude };
  if (codex) cfg.ai.codex = { version: codex };
  if (copilot) cfg.ai.copilot = { version: copilot };
  saveCfg();
  return publicCfg();
});
handle('ai:disconnect', (name) => { if (AI_ORDER.includes(name)) delete cfg.ai[name]; saveCfg(); return publicCfg(); });

// Auto route: the first assistant that's set up answers (Claude, then Codex, then Copilot). One that fails
// (signed out, out of quota, too slow) is rested for 10 minutes and the next one answers instead.
const AI_LABEL = { claude: 'Claude', codex: 'Codex', copilot: 'Copilot' };
const resting = {};
const AI_RUN = {
  claude: (input) => (cfg.ai.claude.mode === 'claude-code' ? ai.analyzeWithClaudeCode(input) : ai.analyzeEmail(cfg.ai.claude.key ? dec(cfg.ai.claude.key) : undefined, input)),
  codex: ai.analyzeWithCodex,
  copilot: ai.analyzeWithCopilot,
};
const MISSING_HINT = { CLAUDE_MISSING: 'Claude Code is not installed', CODEX_MISSING: 'Codex is not installed', COPILOT_MISSING: 'Copilot CLI is not installed' };
async function routeAnalysis(input) {
  const ready = AI_ORDER.filter((p) => cfg.ai[p]);
  const awake = ready.filter((p) => !(resting[p] > Date.now()));
  const errors = [];
  for (const p of awake.length ? awake : ready) {
    try {
      const result = await AI_RUN[p](input);
      delete resting[p];
      return { ...result, by: AI_LABEL[p] };
    } catch (e) {
      resting[p] = Date.now() + 10 * 60 * 1000;
      errors.push(`${AI_LABEL[p]}: ${MISSING_HINT[e.message] || e.message}`);
    }
  }
  throw new Error(errors.join(' · '));
}

// Saved AI reads, keyed by thread + newest message: an email is only read again when a new message
// arrives in its thread, or when you ask ("Analyse again"). Entries older than 90 days are dropped.
const aiCachePath = () => path.join(app.getPath('userData'), 'ai-cache.json');
let aiCache = null;
const aiStore = () => { if (!aiCache) { try { aiCache = JSON.parse(fs.readFileSync(aiCachePath(), 'utf8')); } catch { aiCache = {}; } } return aiCache; };
function saveAiStore() {
  const cutoff = Date.now() - 90 * 86400000;
  for (const [k, v] of Object.entries(aiCache)) if (!v?.at || v.at < cutoff) delete aiCache[k];
  fs.writeFileSync(aiCachePath(), JSON.stringify(aiCache));
}
handle('ai:save', (key, result) => { if (key && result) { aiStore()[key] = { at: Date.now(), result }; saveAiStore(); } });
handle('ai:cached', (keys) => {
  const c = aiStore();
  return Object.fromEntries((keys || []).filter((k) => c[k]).map((k) => [k, c[k].result]));
});
handle('ai:analyze', async (input) => {
  const key = input.cacheKey, c = aiStore();
  if (key && !input.force && c[key]) return c[key].result; // already read: no Claude call
  if (!publicCfg().ai.connected) throw new Error('AI is not connected');
  const result = await routeAnalysis(input);
  if (key) { c[key] = { at: Date.now(), result }; saveAiStore(); }
  return result;
});

handle('everhour:connect', async (key) => {
  key = (key || '').trim();
  if (!key) throw new Error('Paste your Everhour API key');
  const me = await everhourFetch('/users/me', {}, key);
  cfg.everhour = { key: enc(key), user: { id: me.id, name: me.name } };
  saveCfg();
  return publicCfg();
});
handle('everhour:disconnect', () => { cfg.everhour = {}; saveCfg(); return publicCfg(); });
handle('everhour:fetch', async (p, init) => {
  const r = await everhourFetch(p, init);
  if (p.startsWith('/timers') && init?.method && init.method !== 'GET') bridge.refreshTimer();
  return r;
});

handle('asana:fetch', (p, init) => asanaFetch(p, init));

handle('links:get', () => cfg.links);
handle('links:set', (threadId, gids) => {
  if (gids.length) cfg.links[threadId] = [...new Set(gids)]; else delete cfg.links[threadId];
  saveCfg();
  return cfg.links;
});

// manual urgency: kind 'threads' (one email), 'senders' (rule by address) or 'tasks' (Asana gid / jira:KEY); level '' = back to auto
handle('urgency:get', () => cfg.urgency);
handle('urgency:set', (kind, key, level) => {
  if (!['threads', 'senders', 'tasks'].includes(kind) || !['', 'urgent', 'high', 'normal'].includes(level)) throw new Error('Bad urgency value');
  const map = (cfg.urgency[kind] ||= {}); // saved settings from before 'tasks' existed don't have it
  if (level) map[key] = level; else delete map[key];
  saveCfg();
  return cfg.urgency;
});

// muted senders: full addresses or domains, lower-case, no duplicates
handle('filters:get', () => cfg.muted);
handle('filters:set', (list) => {
  cfg.muted = [...new Set(list.map((p) => String(p).trim().toLowerCase()).filter((p) => /^[^\s]+\.[^\s]+$/.test(p)))];
  saveCfg();
  return cfg.muted;
});

handle('open:external', (url) => { if (/^https:\/\//i.test(url)) shell.openExternal(url); });

handle('ui:pin', (on) => { cfg.ui.pinned = on; win.setAlwaysOnTop(on, 'floating'); saveCfg(); return publicCfg().ui; });
handle('ui:widget', (on) => { setWidget(on); return publicCfg().ui; });
function setOpenAtLogin(on) {
  cfg.ui.openAtLogin = on;
  if (process.platform === 'linux') linuxAutostart(on);
  else app.setLoginItemSettings({
    openAtLogin: on,
    path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
    args: app.isPackaged ? [] : [app.getAppPath()],
  });
  saveCfg();
  return publicCfg().ui;
}
// Electron has no login items on Linux: the desktop's autostart folder does the same job
function linuxAutostart(on) {
  const file = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart', 'workmate-desk.desktop');
  if (!on) return fs.rmSync(file, { force: true });
  const exec = process.env.APPIMAGE || process.execPath; // an AppImage runs from a temporary mount: start the AppImage file itself
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `[Desktop Entry]\nType=Application\nName=Workmate Desk\nExec="${exec}"${app.isPackaged ? '' : ` "${app.getAppPath()}"`}\nX-GNOME-Autostart-enabled=true\n`);
}
handle('ui:openAtLogin', setOpenAtLogin);
handle('win:quit', () => { quitting = true; app.quit(); });
handle('ui:closeAction', (a) => {
  if (!['ask', 'widget', 'quit'].includes(a)) throw new Error('Bad close action');
  cfg.ui.closeAction = a; saveCfg(); return publicCfg().ui;
});
handle('ui:theme', (patch) => {
  const t = { ...theme(), ...patch };
  if (!BGS.includes(t.bg) || !['system', 'light', 'dark'].includes(t.mode)) throw new Error('Bad theme');
  t.dim = Math.max(0, Math.min(80, +t.dim || 0));
  cfg.ui.theme = t; saveCfg(); applyTheme();
  return publicCfg().ui;
});
handle('wallpaper:pick', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose a background picture', properties: ['openFile'], filters: [{ name: 'Pictures', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  const src = r.filePaths[0];
  if (fs.statSync(src).size > 15 * 1024 * 1024) throw new Error('Pick a picture under 15 MB');
  if (cfg.ui.theme?.pic) fs.rmSync(picPath(), { force: true });
  const name = 'wallpaper' + path.extname(src).toLowerCase();
  fs.copyFileSync(src, path.join(app.getPath('userData'), name));
  cfg.ui.theme = { ...theme(), bg: 'picture', pic: name }; saveCfg(); applyTheme();
  return { ui: publicCfg().ui, url: picDataUrl() };
});
handle('wallpaper:get', () => picDataUrl());
handle('mcp:enable', async () => {
  cfg.mcp = { ...(cfg.mcp || {}), enabled: true };
  if (!bridge.running()) await startBridge();
  await registerWithClaude();
  return publicCfg();
});
handle('mcp:disable', async () => {
  cfg.mcp = { ...(cfg.mcp || {}), enabled: false }; saveCfg(); // the local server keeps running for the dock
  const c = await ai.findClaude().catch(() => null);
  if (c) for (const old of ['glassdesk', 'workmate-desk']) await run(c.exe, ['mcp', 'remove', old, '-s', 'user']);
  return publicCfg();
});
handle('handoff:task', (gid) => handoffTask(gid));
handle('asana:attachments', (gid) => taskAttachments(gid));
handle('asana:upload', (gid, file) => uploadAttachment(gid, file));
handle('win:show', () => { if (win.isMinimized()) win.restore(); win.show(); win.focus(); });

// a second launch just brings this window forward
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
// Windows only shows an app's notifications if a Start menu shortcut carries its AppUserModelID
const APP_ID = 'io.workmatedesk.app';
if (IS_WIN) app.setAppUserModelId(APP_ID);
function ensureStartMenuShortcut() {
  const dir = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  fs.rmSync(path.join(dir, 'GlassDesk.lnk'), { force: true }); // shortcut from before the rename
  const lnk = path.join(dir, 'Workmate Desk.lnk');
  shell.writeShortcutLink(lnk, fs.existsSync(lnk) ? 'replace' : 'create', { target: process.execPath, appUserModelId: APP_ID });
}

app.whenReady().then(async () => {
  loadCfg();
  if (services.migrate(cfg, aiStore())) { saveCfg(); saveAiStore(); }
  if (app.isPackaged && IS_WIN) ensureStartMenuShortcut();
  nativeTheme.themeSource = theme().mode;
  try { cleanAttachmentCache(); } catch {}
  setInterval(() => { try { cleanAttachmentCache(); } catch {} }, 6 * 3600 * 1000);
  cfg.mcp ||= {};
  // bring the Claude Code connection back up; re-register if the port had to change
  startBridge().then((port) => (cfg.mcp.enabled && port !== cfg.mcp.registeredPort ? registerWithClaude() : null)).catch((e) => console.error('Local bridge:', e.message));
  // start-up app by default for installed builds; the Settings toggle turns it off
  if (app.isPackaged) {
    if (IS_WIN) for (const old of ['electron.app.GlassDesk', 'io.glassdesk.app']) app.setLoginItemSettings({ openAtLogin: false, name: old });
    setOpenAtLogin(cfg.ui.openAtLogin ?? true);
  }
  serveUi();
  const helper = await moveSavedSettings();
  createWindow();
  helper?.destroy();
});
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => app.quit());
// macOS: clicking the Dock icon after the window was hidden brings it back
app.on('activate', () => { if (win) { win.show(); win.focus(); } });

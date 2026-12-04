const { app, BrowserWindow, ipcMain, shell, safeStorage, screen, nativeTheme, dialog, protocol, net, Notification, powerMonitor } = require('electron');
const { pathToFileURL } = require('url');
const { spawn, execFileSync } = require('child_process');
const crypto = require('crypto');
const fileSystem = require('fs');
const path = require('path');
const operatingSystem = require('os');
const IS_WINDOWS = process.platform === 'win32', IS_MAC = process.platform === 'darwin';
// Started from the Dock, Finder or a Linux launcher, the app gets a bare PATH (/usr/bin:/bin...), so the
// Claude, Codex and Copilot CLIs (Homebrew, npm, ~/.local/bin) aren't found: take PATH from the login shell.
if (!IS_WINDOWS) {
  let shellPath = '';
  try { shellPath = execFileSync(process.env.SHELL || '/bin/sh', ['-ilc', 'printf %s "$PATH"'], { encoding: 'utf8', timeout: 4000 }); } catch {}
  const extra = [shellPath, path.join(operatingSystem.homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  process.env.PATH = [...new Set([...extra.join(':').split(':'), ...(process.env.PATH || '').split(':')].filter(Boolean))].join(':');
}
const AiConnectors = require('./connector/ai/AiConnectors');
const { createAiService } = require('./services/AiService');
const { openInTerminal } = require('./services/TerminalLauncher');
const { createAttachments } = require('./services/AttachmentService');
const { createReview, plain } = require('./services/ReviewService');
const TeamSetup = require('./models/TeamSetup');
const { createAssembler } = require('./services/ContextAssembler');
const { createContextService } = require('./services/ContextService');
const { createHandoffService } = require('./services/HandoffService');
const HandoffModel = require('./models/Handoff');
const { createAutomationService } = require('./services/AutomationEngine');
const { createTaskActions } = require('./connector/TaskActions');
const AutomationModel = require('./models/Automation');
const { createTriggers } = require('./services/AutomationTriggers');
const AutomationApi = require('./api/AutomationApi');
const AutomationSchedule = require('./models/Schedule');
const AutomationEvents = require('./models/AutomationEvent');
const { createAutomationBuilder } = require('./services/AutomationBuilder');
const Sources = require('../../ui/lib/sources');
const services = require('./connector/AccountConnectors');
const Storage = require('./models/Database');
// The app was called GlassDesk: keep its data folder (sign-ins, links, settings) under the new name.
// WORKMATE_DATA_DIR lets tests run beside a real copy without touching (or locking) its data.
app.setPath('userData', process.env.WORKMATE_DATA_DIR || path.join(app.getPath('appData'), 'glassdesk'));

// Only one Workmate Desk at a time. A second launch (e.g. the desktop shortcut while it's already open)
// must exit right here: it used to get far enough to start its own local server on the next port and
// overwrite the dock's connection file before quitting, leaving the dock pointing at nothing.
if (!app.requestSingleInstanceLock()) { app.exit(0); return; }
const bridgeLib = require('./api/BridgeServer');
const Dates = require('./util/Dates');

const ASANA_API = 'https://app.asana.com/api/1.0';
// Smallest sizes that still show every title-bar button plus the Windows caption buttons (~140px)
const WIDGET_SIZE = { width: 440, height: 720 };
const MINIMUM_SIZE = { widget: [440, 520], full: [900, 560] };
const fitToMinimumSize = (bounds, [minimumWidth, minimumHeight]) => ({ ...bounds, width: Math.max(bounds.width || minimumWidth, minimumWidth), height: Math.max(bounds.height || minimumHeight, minimumHeight) });

// ---------- config: kept in the encrypted SQLite database (storage.js); tokens inside it are encrypted again on their own ----------
const configPath = () => path.join(app.getPath('userData'), 'config.json'); // before SQLite; imported once, then deleted
let storage = null;
let config = { google: {}, microsoft: {}, jira: {}, salesforce: {}, asana: {}, ai: {}, ui: {}, links: {}, urgency: { threads: {}, senders: {} }, muted: ['asana.com', 'everhour.com'] };
const loadConfig = () => {
  config = { ...config, ...storage.readSettings() };
  // code links first lived in the email links under a code: prefix
  config.codeLinks ||= {};
  for (const linkKey of Object.keys(config.links || {}).filter((candidate) => candidate.startsWith('code:'))) { config.codeLinks[linkKey.slice(5)] = config.links[linkKey]; delete config.links[linkKey]; }
  if (config.ai.mode || config.ai.key) config.ai = { claude: { mode: config.ai.mode || 'key', key: config.ai.key, version: config.ai.version } }; // before Codex and Copilot, ai was Claude only
};
const saveConfig = () => storage.writeSettings(config);
const encrypt = (plainText) => safeStorage.encryptString(plainText).toString('base64');
const decrypt = (encryptedText) => (encryptedText ? safeStorage.decryptString(Buffer.from(encryptedText, 'base64')) : '');

const publicConfig = () => ({
  accounts: (config.accounts || []).map((account) => ({
    id: account.id, provider: account.provider, email: account.email, needsReconnect: !!account.needsReconnect,
    canModify: account.provider !== 'google' || (account.scope || '').includes('gmail.modify'),
  })),
  google: { clientId: config.google.clientId || '', hasSecret: !!config.google.secret },
  microsoft: { clientId: config.microsoft?.clientId || '', tenant: config.microsoft?.tenant || '' },
  jira: { connected: !!config.jira?.token, site: config.jira?.site || '', email: config.jira?.email || '', user: config.jira?.user || null },
  salesforce: {
    connected: !!config.salesforce?.refresh, clientId: config.salesforce?.clientId || '', loginUrl: config.salesforce?.loginUrl || '',
    instanceUrl: config.salesforce?.instanceUrl || '', user: config.salesforce?.user || null, port: services.SALESFORCE_PORT,
  },
  asana: { connected: !!config.asana.pat, user: config.asana.user || null, workspaces: config.asana.workspaces || [], workspaceGid: config.asana.workspaceGid || '' },
  everhour: { connected: !!config.everhour?.key, user: config.everhour?.user || null },
  github: { connected: !!config.github?.token, user: config.github?.user || null },
  bitbucket: { connected: !!config.bitbucket?.token, email: config.bitbucket?.email || '', user: config.bitbucket?.user || null },
  azure: { connected: !!config.azure?.token, org: config.azure?.org || '', user: config.azure?.user || null },
  mcp: { enabled: !!config.mcp?.enabled, running: bridge.running(), port: config.mcp?.port || null, share: { email: true, tasks: true, calendar: true, ...(config.mcp?.share || {}) }, audit: (config.mcp?.audit || []).slice(-20).reverse() },
  ai: aiService.publicState(),
  ui: { theme: theme(), closeAction: config.ui.closeAction || 'ask', pinned: !!config.ui.pinned, widget: !!config.ui.widget, openAtLogin: !!config.ui.openAtLogin },
});

const serviceClients = services.create({ getConfig: () => config, saveConfig: () => saveConfig(), encrypt, decrypt, open: (url) => shell.openExternal(url) });

async function asanaFetch(apiPath, requestOptions = {}, accessToken = decrypt(config.asana.pat)) {
  if (!apiPath.startsWith('/')) throw new Error('Bad Asana path');
  const response = await fetch(ASANA_API + apiPath, {
    ...requestOptions,
    headers: { ...requestOptions.headers, Authorization: `Bearer ${accessToken}`, Accept: 'application/json', 'Content-Type': 'application/json' },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(body.errors?.[0]?.message || `Asana API ${response.status}`), { status: response.status }); // status: the service answered
  return body;
}

// Everhour (time tracking): personal API key from the Everhour profile page
// Today's date on this PC. Everhour files a timer under `userDate`; without it, it uses its own (UTC)
// date, which for UTC+ time zones is still yesterday in the morning.

async function everhourFetch(apiPath, requestOptions = {}, key = decrypt(config.everhour?.key)) {
  if (!apiPath.startsWith('/')) throw new Error('Bad Everhour path');
  // every timer start (app, dock, Claude Code) goes through here: always file it under today's local date
  if (apiPath === '/timers' && requestOptions.method === 'POST') {
    const body = JSON.parse(requestOptions.body || '{}');
    requestOptions = { ...requestOptions, body: JSON.stringify({ ...body, userDate: body.userDate || Dates.localDay() }) };
  }
  const response = await fetch('https://api.everhour.com' + apiPath, {
    ...requestOptions, headers: { ...requestOptions.headers, 'X-Api-Key': key, 'Content-Type': 'application/json' },
  });
  const body = await response.json().catch(() => ({}));
  if (response.status === 404) throw new Error('NOT_IN_EVERHOUR');
  if (!response.ok) throw new Error(body.message || `Everhour API ${response.status}`);
  return body;
}

// ---------- appearance ----------
// bg: aurora | morandi | mist | graphite | picture; mode: system | light | dark
const BACKGROUNDS = ['aurora', 'morandi', 'mist', 'graphite', 'picture'];
const windowBackgroundColor = () => (nativeTheme.shouldUseDarkColors ? '#060a1a' : '#dde8ff');
const theme = () => {
  const currentTheme = { bg: 'aurora', mode: 'system', dim: 35, glass: 82, text: '', ...(config.ui.theme || {}) };
  return BACKGROUNDS.includes(currentTheme.bg) ? currentTheme : { ...currentTheme, bg: 'aurora' }; // the old 'transparent' (Windows acrylic) was dropped: too heavy on the GPU
};
const picPath = () => config.ui.theme?.pic && path.join(app.getPath('userData'), config.ui.theme.pic);

function applyTheme() {
  const currentTheme = theme();
  nativeTheme.themeSource = currentTheme.mode;
  if (mainWindow) mainWindow.setBackgroundColor(windowBackgroundColor());
}

// a picked picture is copied into Workmate Desk's own folder, so moving or deleting the original doesn't break it
function picDataUrl() {
  const picturePath = picPath();
  if (!picturePath || !fileSystem.existsSync(picturePath)) return '';
  const extension = path.extname(picturePath).slice(1).toLowerCase().replace('jpg', 'jpeg');
  return `data:image/${extension};base64,${fileSystem.readFileSync(picturePath).toString('base64')}`;
}

// ---------- Claude Code bridge ----------
// Every change Claude Code asks for through the connection (comment, link, timer) waits for your yes here,
// whatever the client decided. One question at a time; no window means no.
let bridgeQuestion = Promise.resolve();
function approveBridgeWrite({ tool, summary }) {
  const ask = async () => {
    if (!mainWindow) return false;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show(); mainWindow.focus();
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'question', title: 'Claude Code is asking', buttons: ['Don\'t allow', 'Allow'], defaultId: 0, cancelId: 0, noLink: true,
      // the whole payload, exactly as it will be sent (the bridge refuses anything too long to show in full)
      message: `Claude Code wants to ${tool.replace(/_/g, ' ')}`, detail: `${summary}\n\nThis came through the Claude Code connection. Allow it only if you asked for it.`,
    });
    return response === 1;
  };
  const answer = bridgeQuestion.then(ask, ask);
  bridgeQuestion = answer.catch(() => false);
  return answer;
}
const bridge = bridgeLib.create({
  mail: (id, url, requestOptions) => serviceClients.mailFetch(id, url, requestOptions), asana: (apiPath, requestOptions) => asanaFetch(apiPath, requestOptions), everhour: (apiPath, requestOptions) => everhourFetch(apiPath, requestOptions),
  getConfig: () => config, saveConfig: () => saveConfig(),
  // what Claude Code may read through the connection: the connection's own settings, and Claude's sharing
  // permissions when Claude is also connected as an AI assistant. Both must allow it.
  allowed: (kind) => config.mcp?.share?.[kind] !== false && (!config.ai?.permissions?.claude || config.ai.permissions.claude.share?.[kind] !== false),
  authorize: approveBridgeWrite,
  audit: (entry) => { config.mcp.audit = [...(config.mcp.audit || []), entry].slice(-200); saveConfig(); },
  taskContext: (taskId, share) => (contextService.get(taskId) ? contextService.exportFor(taskId, { share }).markdown : null),
  // created further down: looked up when called
  automations: { list: (...args) => automations.list(...args), start: (...args) => automations.start(...args), run: (...args) => automations.run(...args), cancel: (...args) => automations.cancel(...args) },
  automationApi: { handle: (...args) => automationApi.handle(...args) },
  notify: (channel, data) => {
    if (!mainWindow) return;
    if (channel === 'open-task') { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); }
    mainWindow.webContents.send(channel, data);
  },
});

const runCommand = (executable, commandArguments) => new Promise((resolve) => {
  const childProcess = spawn(executable, commandArguments, { windowsHide: true });
  let output = '';
  childProcess.stdout.on('data', (chunk) => { output += chunk; }); childProcess.stderr.on('data', (chunk) => { output += chunk; });
  childProcess.on('error', (error) => resolve({ code: -1, out: error.message }));
  childProcess.on('close', (code) => resolve({ code, out: output.trim() }));
});

// The Command Palette extension is a packaged app: Windows gives it a private copy of AppData, so it can't
// see our config. Put just the local port and key where it can read them (the user's profile, outside AppData).
// The dock exists only on Windows; the file holds the dock's own key (it opens /dock/* only), readable by this user only.
function writeDockFile(port) {
  if (!IS_WINDOWS) return;
  try {
    const dockFolder = path.join(app.getPath('home'), '.workmate-desk');
    fileSystem.mkdirSync(dockFolder, { recursive: true, mode: 0o700 });
    fileSystem.writeFileSync(path.join(dockFolder, 'dock.json'), JSON.stringify({ port, token: config.mcp.dockToken }), { mode: 0o600 });
  } catch (error) { console.error('dock file:', error.message); }
}

// local MCP server on the first free port from 47823; the token keeps other programs out
async function startBridge() {
  config.mcp.token ||= crypto.randomBytes(24).toString('hex');
  config.mcp.dockToken ||= crypto.randomBytes(24).toString('hex');
  for (let port = 47823; port < 47843; port++) {
    try { await bridge.start(port, { mcpToken: config.mcp.token, dockToken: config.mcp.dockToken }); config.mcp.port = port; saveConfig(); writeDockFile(port); bridge.startPolling(); return port; } catch (error) { if (error.code !== 'EADDRINUSE') throw error; }
  }
  throw new Error('No free local port for the Claude Code connection');
}

// register (or re-register) Workmate Desk as an MCP server for every Claude Code session of this Windows user
async function registerWithClaude() {
  const { executablePath: claudeExecutable } = await AiConnectors.findClaude().catch(() => { throw new Error('Claude Code is not installed on this PC'); });
  for (const legacyServerName of ['glassdesk', 'workmate-desk']) await runCommand(claudeExecutable, ['mcp', 'remove', legacyServerName, '-s', 'user']);
  const addResult = await runCommand(claudeExecutable, ['mcp', 'add', '--transport', 'http', '-s', 'user', 'workmate-desk', `http://127.0.0.1:${config.mcp.port}/mcp`, '--header', `Authorization: Bearer ${config.mcp.token}`]);
  if (addResult.code !== 0) throw new Error(`Claude Code refused: ${addResult.out.split('\n').pop()}`);
  config.mcp.registeredPort = config.mcp.port; saveConfig();
}

// ---------- attachments, "Work on this" and "Review with AI" ----------
const attachments = createAttachments({ root: () => path.join(app.getPath('userData'), 'attachments'), asanaFetch: (apiPath, requestOptions) => asanaFetch(apiPath, requestOptions), asanaToken: () => decrypt(config.asana.pat), asanaApi: ASANA_API });
const review = createReview({ home: () => app.getPath('home'), documents: () => app.getPath('documents'), prepare: () => aiService.prepareActivity('review') });

// ---------- shared task context (Phase 2): lib/context-*.js ----------
// The renderer passes the code items it has loaded for the task (only it knows them); they're checked here.
const CODE_ITEM_ID = /^(github|bitbucket|azure):(pr|issue|run):[\w./#:@-]{1,200}$/;
const cleanCodeItems = (items) => (Array.isArray(items) ? items.filter((item) => CODE_ITEM_ID.test(String(item?.id))).slice(0, 50).map((item) => ({
  id: String(item.id), host: String(item.host || ''), kind: String(item.kind || ''), number: Number(item.number) || 0, title: String(item.title || '').slice(0, 300),
  repo: String(item.repo || '').slice(0, 200), url: /^https:\/\//.test(item.url || '') ? String(item.url) : '', status: String(item.status || '').slice(0, 60), updated: String(item.updated || '').slice(0, 40),
})) : null);
// the newest AI read of a linked thread (keys are "<thread key>:<newest message id>")
function aiReadFor(threadKey) {
  const entries = Object.entries(aiStore()).filter(([cacheKey]) => cacheKey.startsWith(`${threadKey}:`));
  const [cacheKey, entry] = entries.sort((first, second) => (second[1].at || 0) - (first[1].at || 0))[0] || [];
  return entry ? { cacheKey, result: entry.result } : null;
}
const contextService = createContextService({
  storage: { contextHead: (...args) => storage.contextHead(...args), contextHistory: (...args) => storage.contextHistory(...args), contextRevision: (...args) => storage.contextRevision(...args),
    saveContextRevision: (...args) => storage.saveContextRevision(...args), touchContextHead: (...args) => storage.touchContextHead(...args) },
  assemble: createAssembler({
    asana: (apiPath) => asanaFetch(apiPath), jira: (apiPath) => serviceClients.jiraFetch(apiPath), emailSummary: (threadKey) => bridge.emailSummary(threadKey), aiReadFor,
    linkedThreads: (gid) => Object.entries(config.links || {}).filter(([, gids]) => gids.includes(gid)).map(([threadKey]) => threadKey),
    manualCodeLinks: (gid) => Object.entries(config.codeLinks || {}).filter(([, gids]) => gids.includes(gid)).map(([itemId]) => itemId),
  }),
});
// a task as the renderer names it ("123" for Asana, "jira:OPS-1") -> its context id
const contextIdOf = (gid) => (String(gid).startsWith('jira:') ? String(gid) : `asana:${gid}`);

// ---------- agent handoffs (Phase 3): lib/handoff-*.js ----------
// Each task gets a private folder named by its id (plus a readable name); each handoff gets handoffs/<id>/ inside it
// with ASSIGNMENT.json, CONTEXT.md (+ the same as JSON), result.schema.json and, for terminal stages,
// INSTRUCTIONS.md. Implementation works in the task folder; a review reads the folder you choose.
const HANDOFF_ROOT = () => path.join(app.getPath('documents'), 'Workmate Desk');
function taskFolder(contextId, title) {
  const folder = path.join(HANDOFF_ROOT(), `${plain(title, 40) || 'Task'} [${contextId.replace(/[^\w-]/g, '-')}]`);
  fileSystem.mkdirSync(folder, { recursive: true, mode: 0o700 });
  return folder;
}
// RESULT.json appearing (or being rewritten) in a terminal stage's folder; debounced while it's being written
function watchResult(file, onChange) {
  let timer = null, watcher = null;
  try { watcher = fileSystem.watch(path.dirname(file), (_event, name) => { if (name === path.basename(file)) { clearTimeout(timer); timer = setTimeout(onChange, 500); } }); } catch {}
  return () => { clearTimeout(timer); watcher?.close(); };
}
const handoffs = createHandoffService({
  storage: { saveHandoff: (...args) => storage.saveHandoff(...args), handoff: (...args) => storage.handoff(...args), handoffsFor: (...args) => storage.handoffsFor(...args), handoffsWithStatus: (...args) => storage.handoffsWithStatus(...args) },
  context: contextService, contextIdOf, taskFolder, watch: watchResult,
  // aiService is created further down (with the IPC handlers): look it up when called
  ai: { explain: (...args) => aiService.explain(...args), prepareActivity: (...args) => aiService.prepareActivity(...args), ask: (...args) => aiService.ask(...args), shareOf: (...args) => aiService.shareOf(...args) },
  getRules: () => config.handoffRules || HandoffModel.DEFAULT_RULES,
  notify: (record) => {
    mainWindow?.webContents.send('handoff:changed', { id: record.id, taskGid: record.taskGid, status: record.status });
    // a handoff an automation started: its completion record (and anything set to follow it) is the engine's call
    if (record.automationRunId) automations.onHandoff(record).catch((error) => console.error('Automation completion:', error.message));
  },
});

// ---------- automations: lib/automation-*.js ----------
// One engine for every way an automation starts. config.automations: { paused, unattended } (both off at first:
// nothing runs without you until you turn unattended starts on).
const automationSettings = () => (config.automations ||= { paused: false, unattended: false });
// local API keys: { id, name, hash, automations, createdAt, revokedAt, lastUsedAt } (the secret itself is never kept)
const apiCredentials = () => (automationSettings().credentials ||= []);
const credentialById = (id) => apiCredentials().find((credential) => credential.id === id);
const showNotification = (title, body) => { try { if (Notification.isSupported()) new Notification({ title, body: String(body).slice(0, 300) }).show(); } catch {} };
const automations = createAutomationService({
  storage: new Proxy({}, { get: (_target, name) => (...args) => storage[name](...args) }), // storage opens after start-up
  ai: { ask: (...args) => aiService.ask(...args), explain: (...args) => aiService.explain(...args), shareOf: (...args) => aiService.shareOf(...args) },
  context: contextService, contextIdOf,
  actions: {
    ...createTaskActions({ asana: (apiPath, options) => asanaFetch(apiPath, options), jira: (apiPath, options) => serviceClients.jiraFetch(apiPath, options),
      me: () => ({ asanaGid: config.asana?.user?.gid, jiraAccountId: config.jira?.user?.accountId }), Sources }),
    notify: { label: 'Notify me', run: async ({ title, text }) => showNotification(title, text) },
    'handoff.start': { label: 'Start a handoff stage', idempotent: false,
      run: async ({ task, stage, runId }) => { const record = await handoffs.start(String(task), stage, { createdBy: `automation:${runId}`, why: 'Started by an automation', automationRunId: runId }); return { handoffId: record.id }; },
      // a handoff this run started is in the database or it isn't: no guessing
      reconcile: async ({ payload }) => { const found = storage.handoffsFor(contextIdOf(payload.task)).find((record) => record.automationRunId === payload.runId && record.stage === payload.stage); return found ? { found: true, result: { handoffId: found.id } } : { found: false }; } },
  },
  getSettings: automationSettings, setSettings: (patch) => { Object.assign(automationSettings(), patch); saveConfig(); },
  checkCredential: (credential, definition) => AutomationApi.permits(credentialById(credential?.id), definition),
  providers: () => Object.fromEntries(['claude', 'codex', 'copilot'].filter((provider) => config.ai?.[provider]).map((provider) => [provider, config.ai[provider]])),
  notify: (change) => {
    mainWindow?.webContents.send('automation:changed', change);
    if (!['run', 'problem'].includes(change.kind)) triggers?.plan(); // a schedule may have been added, changed, paused or resumed
    // Anything that needs you, or went wrong, is announced: never only logged. (Stops you made yourself aren't news.)
    if (change.kind === 'problem') return showNotification('An automation didn\'t start', `${change.why} (Settings → Automations)`);
    if (change.kind !== 'run' || change.test) return;
    const message = {
      awaiting_approval: 'Waiting for your approval (Settings → Automations)',
      needs_reconciliation: 'A change may or may not have been made. Check it under Settings → Automations',
      failed: `Failed: ${change.error || 'see Settings → Automations'}. You can retry it from the step that failed`,
      cancelled: change.byYou ? null : `Stopped: ${change.error || 'see Settings → Automations'}`,
    }[change.status];
    if (message) showNotification(change.name || 'Automation', message);
  },
});

// schedules and events (lib/automation-triggers.js) and the local API (lib/automation-api.js) start runs only through
// automations.start(), so they get every check it makes
let triggers = null;
triggers = createTriggers({ engine: automations, storage: new Proxy({}, { get: (_target, name) => (...args) => storage[name](...args) }), getSettings: automationSettings });
const automationApi = AutomationApi.createAutomationApi({ engine: automations, credentials: apiCredentials,
  touch: (id) => { const credential = credentialById(id); if (credential && Date.now() - (credential.lastUsedAt || 0) > 60000) { credential.lastUsedAt = Date.now(); saveConfig(); } } });
const publicKey = ({ hash, ...credential }) => credential;

const automationBuilder = createAutomationBuilder({
  storage: new Proxy({}, { get: (_target, name) => (...args) => storage[name](...args) }),
  ai: { ask: (...args) => aiService.ask(...args) },
  providers: () => Object.fromEntries(['claude', 'codex', 'copilot'].filter((provider) => config.ai?.[provider]).map((provider) => [provider, config.ai[provider]])),
});

// "Work on this": a tracked implement handoff (the manual path; rules never remove it)
async function handoffTask(gid, { codeItems } = {}) {
  const record = await handoffs.start(String(gid), 'implement', { codeItems: cleanCodeItems(codeItems) });
  return { folder: record.folder, id: record.id, by: record.recipient.by, model: record.recipient.model, reason: record.recipient.reason, revision: record.context.revision };
}

// Briefs (TASK.md, INSTRUCTIONS.md, PR.md and the Windows launcher) are deleted 14 days after they were written;
// anything else in those folders is the assistant's or your work and is left alone.
const BRIEF_FILES = ['TASK.md', 'CONTEXT.md', 'INSTRUCTIONS.md', 'PR.md', 'launch.cmd', 'ASSIGNMENT.json', 'result.schema.json']; // an agent's RESULT.json is its work, and stays
function cleanBriefs(keepDays = 14) {
  const cutoff = Date.now() - keepDays * 86400000;
  const folders = (root) => { try { return fileSystem.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => path.join(root, entry.name)); } catch { return []; } };
  const taskFolders = folders(HANDOFF_ROOT());
  for (const folder of [...taskFolders, ...folders(path.join(HANDOFF_ROOT(), 'Reviews')), ...taskFolders.flatMap((task) => folders(path.join(task, 'handoffs')))]) {
    let names = BRIEF_FILES;
    try { names = [...BRIEF_FILES, ...fileSystem.readdirSync(folder).filter((name) => /^context-[\w-]+-r\d+-[0-9a-f]{12}\.json$/.test(name))]; } catch {}
    for (const name of names) {
      const file = path.join(folder, name);
      try { if (fileSystem.statSync(file).mtimeMs < cutoff) fileSystem.rmSync(file, { force: true }); } catch {}
    }
  }
}

// ---------- window ----------
let mainWindow;
let quitting = false;
function widgetBounds() {
  const workArea = screen.getPrimaryDisplay().workArea;
  return { x: workArea.x + workArea.width - WIDGET_SIZE.width - 16, y: workArea.y + 16, ...WIDGET_SIZE };
}

const overlayStyle = (widget) => ({
  color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#f5f5f7' : '#1d1d1f', height: widget ? 44 : 52,
});

function setWidget(enabled) {
  if (enabled && !config.ui.widget) config.ui.bounds = mainWindow.getBounds();
  config.ui.widget = enabled;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  mainWindow.setMinimumSize(...MINIMUM_SIZE[enabled ? 'widget' : 'full']);
  mainWindow.setBounds(enabled ? fitToMinimumSize(config.ui.widgetBounds || widgetBounds(), MINIMUM_SIZE.widget) : fitToMinimumSize(config.ui.bounds || { width: 1320, height: 840 }, MINIMUM_SIZE.full));
  if (!IS_MAC) mainWindow.setTitleBarOverlay(overlayStyle(enabled));
  if (!enabled) mainWindow.center();
  saveConfig();
  mainWindow.webContents.send('ui:changed', publicConfig().ui);
}

// The UI is a static Next.js export served as app://desk/…; file:// would break its absolute /_next/ paths.
// `electron . --dev` loads the Next dev server instead (npm run dev:ui).
const UI_DIRECTORY = path.join(__dirname, '..', '..', 'ui', 'out');
const DEV_UI = !app.isPackaged && process.argv.includes('--dev');
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
function serveUi() {
  const notFound = () => new Response('Not found', { status: 404 });
  protocol.handle('app', (request) => {
    let file;
    try { file = path.normalize(path.join(UI_DIRECTORY, decodeURIComponent(new URL(request.url).pathname))); } catch { return notFound(); }
    if (!file.startsWith(UI_DIRECTORY + path.sep)) return notFound();
    return net.fetch(pathToFileURL(file).toString()).catch(notFound);
  });
}

// One-time: the UI used to run from file://, and localStorage is per origin, so the settings it kept there
// (default board, hidden events, panel sizes, notification opt-out…) are copied to app://desk.
// Returns the hidden helper window for the caller to destroy after the main window exists:
// closing the last window quits the app (window-all-closed). A failed move is retried next start.
async function moveSavedSettings() {
  if (DEV_UI || config.ui.storageMoved) return null;
  const helperWindow = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  try {
    await helperWindow.loadURL(pathToFileURL(path.join(UI_DIRECTORY, '404.html')).toString()); // any html page: all file:// pages share one storage
    const savedStorage = JSON.parse(await helperWindow.webContents.executeJavaScript('JSON.stringify({ ...localStorage })'));
    const current = storage.readUiState();
    storage.setUiState(Object.fromEntries(Object.entries(savedStorage).filter(([storageKey]) => !(storageKey in current))));
    if (app.isPackaged) await helperWindow.webContents.executeJavaScript('localStorage.clear()'); // the readable copy goes once it's in the database
    // a source run (npm start) copies but doesn't mark it done, so the installed app still moves what you change meanwhile
    if (app.isPackaged) { config.ui.storageMoved = true; saveConfig(); }
  } catch (error) { console.error('Moving saved settings:', error.message); }
  return helperWindow;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320, height: 840, minWidth: MINIMUM_SIZE.full[0], minHeight: MINIMUM_SIZE.full[1],
    // Native window buttons over our own title bar: caption buttons (with snap layouts) on Windows and Linux,
    // traffic lights on macOS.
    titleBarStyle: 'hidden', show: false,
    ...(IS_MAC ? { trafficLightPosition: { x: 18, y: 19 } } : { titleBarOverlay: overlayStyle(config.ui.widget) }),
    backgroundColor: windowBackgroundColor(),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, spellcheck: false, backgroundThrottling: true },
  });
  if (config.ui.widget) { mainWindow.setMinimumSize(...MINIMUM_SIZE.widget); mainWindow.setBounds(fitToMinimumSize(config.ui.widgetBounds || widgetBounds(), MINIMUM_SIZE.widget)); }
  mainWindow.setAlwaysOnTop(!!config.ui.pinned, 'floating');
  nativeTheme.on('updated', () => {
    if (!IS_MAC) mainWindow.setTitleBarOverlay(overlayStyle(config.ui.widget));
    mainWindow.setBackgroundColor(windowBackgroundColor());
  });
  mainWindow.loadURL(DEV_UI ? 'http://localhost:3000' : 'app://desk/index.html');
  mainWindow.once('ready-to-show', () => mainWindow.show());
  // remember where the user parks the widget
  // Close button: widget -> back to the full window; full window -> ask (or do the remembered choice).
  // Real quits (Quit in the dialog, Windows shutdown/sign-out) set `quitting` and go straight through.
  mainWindow.on('session-end', () => { quitting = true; });
  mainWindow.on('close', (closeEvent) => {
    if (quitting) return;
    closeEvent.preventDefault();
    if (config.ui.widget) return setWidget(false);
    if (config.ui.closeAction === 'widget') return setWidget(true);
    if (config.ui.closeAction === 'quit') { quitting = true; return app.quit(); }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.webContents.send('close-request');
  });

  const keepWidget = () => { if (config.ui.widget) { config.ui.widgetBounds = mainWindow.getBounds(); saveConfig(); } };
  mainWindow.on('moved', keepWidget);
  mainWindow.on('resized', keepWidget);
  // links inside emails / Asana / Meet open in the default browser, never inside the app
  mainWindow.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  mainWindow.webContents.on('will-navigate', (navigationEvent) => navigationEvent.preventDefault());
}

// ---------- IPC ----------
const handle = (channel, handler) => ipcMain.handle(channel, (_ipcEvent, ...callArguments) => handler(...callArguments));

handle('config:get', () => publicConfig());
// the window's remembered choices (filters, sizes, what you've seen), as text per key
handle('ui-state:get', () => storage.readUiState());
handle('ui-state:set', (entries) => storage.setUiState(entries));

const withPublicConfig = (action) => async (...callArguments) => { await action(...callArguments); return publicConfig(); };
handle('google:connect', withPublicConfig((id, secret) => serviceClients.connectGoogle(id, secret)));
handle('ms:connect', withPublicConfig((id, tenant) => serviceClients.connectMicrosoft(id, tenant)));
handle('account:reconnect', withPublicConfig((id) => serviceClients.reconnect(id)));
handle('account:remove', withPublicConfig((id) => serviceClients.removeAccount(id)));
handle('mail:fetch', (id, url, requestOptions) => serviceClients.mailFetch(id, url, requestOptions));
handle('jira:connect', withPublicConfig((site, email, token) => serviceClients.connectJira(site, email, token)));
handle('jira:disconnect', withPublicConfig(() => { config.jira = { site: config.jira?.site, email: config.jira?.email }; saveConfig(); }));
handle('jira:fetch', (apiPath, requestOptions) => serviceClients.jiraFetch(apiPath, requestOptions));
handle('sf:connect', withPublicConfig((id, loginUrl) => serviceClients.connectSalesforce(id, loginUrl)));
handle('sf:disconnect', withPublicConfig(() => serviceClients.disconnectSalesforce()));
handle('sf:fetch', (apiPath, requestOptions) => serviceClients.salesforceFetch(apiPath, requestOptions));
handle('code:connect', withPublicConfig((host, fields) => serviceClients.connectCode(host, fields)));
handle('code:disconnect', withPublicConfig((host) => serviceClients.disconnectCode(host)));
handle('code:fetch', (host, apiPath, requestOptions) => serviceClients.codeFetch(host, apiPath, requestOptions));

handle('asana:connect', async (accessToken) => {
  accessToken = (accessToken || '').trim();
  if (!accessToken) throw new Error('Paste an Asana personal access token');
  const currentUser = (await asanaFetch('/users/me?opt_fields=name,email,workspaces.name', {}, accessToken)).data;
  config.asana = {
    pat: encrypt(accessToken), user: { gid: currentUser.gid, name: currentUser.name, email: currentUser.email },
    workspaces: currentUser.workspaces.map((workspace) => ({ gid: workspace.gid, name: workspace.name })), workspaceGid: currentUser.workspaces[0]?.gid || '',
  };
  saveConfig();
  return publicConfig();
});

handle('asana:workspace', (gid) => { config.asana.workspaceGid = gid; saveConfig(); return publicConfig(); });
handle('asana:disconnect', () => { config.asana = {}; saveConfig(); return publicConfig(); });

// ---------- AI assistants: lib/ai-service.js does the work ----------
// Claude Platform sign-in: reuse an existing `ant` profile, or run `ant auth login` (opens the browser) first
handle('ai:platform', async () => {
  try { await aiService.connect('claude', { mode: 'platform' }); } catch (error) {
    if (error.code === 'MISSING') throw error;
    await new Promise((resolve, reject) => {
      const loginProcess = spawn('ant', ['auth', 'login'], { stdio: 'ignore', windowsHide: true });
      const timer = setTimeout(() => { loginProcess.kill(); reject(new Error('Claude Platform sign-in timed out')); }, 5 * 60 * 1000);
      loginProcess.on('error', () => { clearTimeout(timer); reject(new Error('ANT_MISSING')); });
      loginProcess.on('exit', (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error('Claude Platform sign-in was cancelled')); });
    });
    await aiService.connect('claude', { mode: 'platform' });
  }
  return publicConfig();
});
handle('ai:connect', withPublicConfig((provider, options) => aiService.connect(provider, options)));
handle('ai:detect', async () => { const { skipped } = await aiService.detectAll(); return { ...publicConfig(), aiSkipped: skipped }; });
handle('ai:recheck', withPublicConfig((provider) => aiService.recheck(provider)));
handle('ai:disconnect', withPublicConfig((provider) => aiService.disconnect(provider)));
handle('ai:routing', withPublicConfig((routing) => aiService.setRouting(routing)));
handle('ai:override', withPublicConfig((taskId, activity, choice) => aiService.setOverride(taskId, activity, choice)));
handle('ai:permissions', withPublicConfig((provider, permission) => aiService.setPermissions(provider, permission)));

// Saved AI reads, keyed by thread + newest message. The renderer asks again (force) when a read is stale:
// a day old or older, or the due dates it was judged against have changed. Entries older than 90 days are dropped.
const aiCachePath = () => path.join(app.getPath('userData'), 'ai-cache.json'); // before SQLite; imported once, then deleted
let aiCache = null;
const AI_KEEP_DAYS = 90;
const aiStore = () => { if (!aiCache) { storage.pruneAiReads(Date.now() - AI_KEEP_DAYS * 86400000); aiCache = storage.readAiReads(); } return aiCache; };
const saveAiRead = (key, result) => { const entry = { at: Date.now(), result }; aiStore()[key] = entry; storage.saveAiRead(key, entry); };
const aiService = createAiService({
  getConfig: () => config, saveConfig: () => saveConfig(), encrypt, decrypt, connectors: AiConnectors.create(), openTerminal: openInTerminal,
  aiCache: { get: (key) => aiStore()[key], save: saveAiRead },
});
handle('ai:save', (key, result) => { if (key && result) saveAiRead(key, result); });
handle('ai:cached', (keys) => {
  const cache = aiStore();
  return Object.fromEntries((keys || []).filter((cacheKey) => cache[cacheKey]).map((cacheKey) => [cacheKey, cache[cacheKey].result]));
});
handle('ai:analyze', (input) => aiService.analyze(input));
handle('ai:cancel', (key) => aiService.cancel(key));

handle('everhour:connect', async (key) => {
  key = (key || '').trim();
  if (!key) throw new Error('Paste your Everhour API key');
  const currentUser = await everhourFetch('/users/me', {}, key);
  config.everhour = { key: encrypt(key), user: { id: currentUser.id, name: currentUser.name } };
  saveConfig();
  return publicConfig();
});
handle('everhour:disconnect', () => { config.everhour = {}; saveConfig(); return publicConfig(); });
handle('everhour:fetch', async (apiPath, requestOptions) => {
  const response = await everhourFetch(apiPath, requestOptions);
  if (apiPath.startsWith('/timers') && requestOptions?.method && requestOptions.method !== 'GET') bridge.refreshTimer();
  return response;
});

handle('asana:fetch', (apiPath, requestOptions) => asanaFetch(apiPath, requestOptions));

handle('code-links:get', () => config.codeLinks);
handle('code-links:set', (itemId, gids) => {
  if (gids.length) config.codeLinks[itemId] = [...new Set(gids)]; else delete config.codeLinks[itemId];
  saveConfig();
  return config.codeLinks;
});
handle('links:get', () => config.links);
handle('links:set', (threadId, gids) => {
  if (gids.length) config.links[threadId] = [...new Set(gids)]; else delete config.links[threadId];
  saveConfig();
  return config.links;
});

// manual urgency: kind 'threads' (one email), 'senders' (rule by address) or 'tasks' (Asana gid / jira:KEY); level '' = back to auto
handle('urgency:get', () => config.urgency);
handle('urgency:set', (kind, key, level) => {
  if (!['threads', 'senders', 'tasks'].includes(kind) || !['', 'urgent', 'high', 'medium', 'normal'].includes(level)) throw new Error('Bad urgency value');
  const urgencyLevels = (config.urgency[kind] ||= {}); // saved settings from before 'tasks' existed don't have it
  if (level) urgencyLevels[key] = level; else delete urgencyLevels[key];
  saveConfig();
  return config.urgency;
});

// muted senders: full addresses or domains, lower-case, no duplicates
handle('filters:get', () => config.muted);
handle('filters:set', (list) => {
  config.muted = [...new Set(list.map((sender) => String(sender).trim().toLowerCase()).filter((sender) => /^[^\s]+\.[^\s]+$/.test(sender)))];
  saveConfig();
  return config.muted;
});

handle('open:external', (url) => { if (/^https:\/\//i.test(url)) shell.openExternal(url); });

handle('ui:pin', (pinned) => { config.ui.pinned = pinned; mainWindow.setAlwaysOnTop(pinned, 'floating'); saveConfig(); return publicConfig().ui; });
handle('ui:widget', (enabled) => { setWidget(enabled); return publicConfig().ui; });
function setOpenAtLogin(enabled) {
  config.ui.openAtLogin = enabled;
  if (process.platform === 'linux') linuxAutostart(enabled);
  else app.setLoginItemSettings({
    openAtLogin: enabled,
    path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
    args: app.isPackaged ? [] : [app.getAppPath()],
  });
  saveConfig();
  return publicConfig().ui;
}
// Electron has no login items on Linux: the desktop's autostart folder does the same job
function linuxAutostart(enabled) {
  const file = path.join(process.env.XDG_CONFIG_HOME || path.join(operatingSystem.homedir(), '.config'), 'autostart', 'workmate-desk.desktop');
  if (!enabled) return fileSystem.rmSync(file, { force: true });
  const exec = process.env.APPIMAGE || process.execPath; // an AppImage runs from a temporary mount: start the AppImage file itself
  fileSystem.mkdirSync(path.dirname(file), { recursive: true });
  fileSystem.writeFileSync(file, `[Desktop Entry]\nType=Application\nName=Workmate Desk\nExec="${exec}"${app.isPackaged ? '' : ` "${app.getAppPath()}"`}\nX-GNOME-Autostart-enabled=true\n`);
}
handle('ui:openAtLogin', setOpenAtLogin);
handle('win:quit', () => { quitting = true; app.quit(); });
handle('ui:closeAction', (closeAction) => {
  if (!['ask', 'widget', 'quit'].includes(closeAction)) throw new Error('Bad close action');
  config.ui.closeAction = closeAction; saveConfig(); return publicConfig().ui;
});
handle('ui:theme', (patch) => {
  const nextTheme = { ...theme(), ...patch };
  if (!BACKGROUNDS.includes(nextTheme.bg) || !['system', 'light', 'dark'].includes(nextTheme.mode)) throw new Error('Bad theme');
  nextTheme.dim = Math.max(0, Math.min(80, +nextTheme.dim || 0));
  nextTheme.glass = Math.max(40, Math.min(100, +nextTheme.glass || 82));
  if (nextTheme.text && !/^#[0-9a-f]{6}$/i.test(nextTheme.text)) throw new Error('Bad text colour');
  config.ui.theme = nextTheme; saveConfig(); applyTheme();
  return publicConfig().ui;
});
handle('wallpaper:pick', async () => {
  const dialogResult = await dialog.showOpenDialog(mainWindow, { title: 'Choose a background picture', properties: ['openFile'], filters: [{ name: 'Pictures', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }] });
  if (dialogResult.canceled || !dialogResult.filePaths[0]) return null;
  const sourcePath = dialogResult.filePaths[0];
  if (fileSystem.statSync(sourcePath).size > 15 * 1024 * 1024) throw new Error('Pick a picture under 15 MB');
  if (config.ui.theme?.pic) fileSystem.rmSync(picPath(), { force: true });
  const name = 'wallpaper' + path.extname(sourcePath).toLowerCase();
  fileSystem.copyFileSync(sourcePath, path.join(app.getPath('userData'), name));
  config.ui.theme = { ...theme(), bg: 'picture', pic: name }; saveConfig(); applyTheme();
  return { ui: publicConfig().ui, url: picDataUrl() };
});
handle('wallpaper:get', () => picDataUrl());
handle('mcp:enable', async () => {
  config.mcp = { ...(config.mcp || {}), enabled: true };
  if (!bridge.running()) await startBridge();
  await registerWithClaude();
  return publicConfig();
});
handle('mcp:disable', async () => {
  config.mcp = { ...(config.mcp || {}), enabled: false }; saveConfig(); // the local server keeps running for the dock
  const claudeInstallation = await AiConnectors.findClaude().catch(() => null);
  if (claudeInstallation) for (const legacyServerName of ['glassdesk', 'workmate-desk']) await runCommand(claudeInstallation.executablePath, ['mcp', 'remove', legacyServerName, '-s', 'user']);
  return publicConfig();
});
// what Claude Code may read through the connection (writes always ask)
handle('mcp:share', (share) => { config.mcp.share = { email: !!share?.email, tasks: !!share?.tasks, calendar: !!share?.calendar }; saveConfig(); return publicConfig(); });
// team setup file: the once-per-company app registrations, shared so colleagues only have to sign in
handle('team:export', async () => {
  const setup = TeamSetup.exportSetup(config, decrypt);
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, { title: 'Save team setup', defaultPath: 'Workmate Desk team setup.json', filters: [{ name: 'Team setup', extensions: ['json'] }] });
  if (canceled || !filePath) return null;
  fileSystem.writeFileSync(filePath, JSON.stringify(setup, null, 2), { mode: 0o600 });
  return filePath;
});
handle('team:import', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, { title: 'Open a team setup file', properties: ['openFile'], filters: [{ name: 'Team setup', extensions: ['json'] }] });
  if (canceled || !filePaths[0]) return null;
  if (fileSystem.statSync(filePaths[0]).size > 64 * 1024) throw new Error('This isn\'t a Workmate Desk team setup file');
  const filled = TeamSetup.applySetup(config, TeamSetup.parseSetup(fileSystem.readFileSync(filePaths[0], 'utf8')), encrypt);
  saveConfig();
  return { ...publicConfig(), teamFilled: filled };
});
handle('handoff:task', (gid, options) => handoffTask(gid, options));
// automations: definitions, preview and test, runs (history, approvals, cancel, reconcile), stop-all and the switches
handle('automation:chatSend', (request) => automationBuilder.send(request));
handle('automation:chatGet', (id) => automationBuilder.get(id));
handle('automation:chats', () => automationBuilder.list());
handle('automation:list', () => ({ automations: automations.list(), settings: { ...automationSettings() }, entryPoints: AutomationModel.ENTRY_POINTS, steps: AutomationModel.STEP_TYPES, approvals: AutomationModel.APPROVALS, blank: AutomationModel.NEW_DEFINITION }));
handle('automation:versions', (id) => automations.versions(String(id)));
handle('automation:save', (definition) => automations.save(definition));
handle('automation:enable', (id, enabled) => automations.setEnabled(String(id), !!enabled));
handle('automation:remove', (id) => automations.remove(String(id)));
handle('automation:preview', (id, inputs) => automations.preview(String(id), inputs));
handle('automation:test', (id, inputs, options) => automations.test(String(id), inputs, { runAi: !!options?.runAi }));
handle('automation:start', (id, inputs) => automations.start({ automationId: String(id), entryPoint: 'manual', inputs, by: 'you' }).run);
handle('automation:runs', (filter) => automations.runs({ automationId: filter?.automationId ? String(filter.automationId) : null, statuses: Array.isArray(filter?.statuses) ? filter.statuses.map(String) : null, limit: Math.min(200, Number(filter?.limit) || 50) }));
handle('automation:run', (id) => automations.run(String(id)));
handle('automation:approve', (id, step, payloadHash) => automations.approve(String(id), { step: Number(step), payloadHash: String(payloadHash) }));
handle('automation:decline', (id, step) => automations.decline(String(id), { step: Number(step) }));
handle('automation:cancel', (id) => automations.cancel(String(id)));
handle('automation:reconcile', (id, decision) => automations.reconcile(String(id), ['check', 'confirmed', 'retry', 'cancel'].includes(decision) ? decision : 'check'));
handle('automation:stopAll', () => automations.stopAll());
// failures: retried in place (confirmed writes never resent), dismissed once seen, and listed until then
handle('automation:retry', (id) => automations.retry(String(id)));
handle('automation:acknowledge', (id) => automations.acknowledge(String(id)));
handle('automation:attention', () => automations.attention());
handle('automation:dismissProblems', () => automations.dismissProblems());
// chains: what could follow a finished run, and starting one after you've looked at its completion record
handle('automation:followers', (runId) => automations.followers(String(runId)));
handle('automation:startAfter', (runId, automationId) => automations.startAfter(String(runId), String(automationId), { automatic: false }).run);
// events from the window (new mail, pull request changes): checked, de-duplicated and matched in lib/automation-triggers.js
handle('automation:events', (events) => triggers.ingest(events));
handle('automation:listening', () => triggers.listening());
handle('automation:upcoming', () => triggers.upcoming());
handle('automation:triggerInfo', () => ({ eventTypes: AutomationEvents.EVENT_TYPES, missed: AutomationSchedule.MISSED, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  api: { url: config.mcp?.port ? `http://127.0.0.1:${config.mcp.port}${AutomationApi.PREFIX}` : null, ratePerMinute: AutomationApi.RATE_PER_MINUTE, maxBody: AutomationApi.MAX_BODY } }));
// API keys: the token is returned once, when made; afterwards only its name, scope and dates are shown
handle('automation:keys', () => apiCredentials().map(publicKey));
handle('automation:keyCreate', (name, automationIds) => {
  const known = new Set(automations.list().map((definition) => definition.id));
  const { token, credential } = AutomationApi.newCredential({ name, automations: (automationIds || []).filter((id) => known.has(id)) });
  apiCredentials().push(credential); saveConfig();
  storage.addAudit({ at: Date.now(), kind: 'apikey:created', keyId: credential.id, name: credential.name, automations: credential.automations }); storage.checkpoint();
  return { token, credential: publicKey(credential) };
});
handle('automation:keyRevoke', (id) => {
  const credential = credentialById(String(id));
  if (!credential) throw new Error('No such key');
  credential.revokedAt = Date.now(); saveConfig();
  storage.addAudit({ at: Date.now(), kind: 'apikey:revoked', keyId: credential.id }); storage.checkpoint();
  return apiCredentials().map(publicKey);
});
handle('automation:resumeAll', () => automations.resumeAll());
handle('automation:unattended', (enabled) => { automationSettings().unattended = !!enabled; saveConfig(); storage.addAudit({ at: Date.now(), kind: enabled ? 'unattended:on' : 'unattended:off' }); storage.checkpoint(); return { ...automationSettings() }; });
// built-in: the window's pull request updates (Settings → Code). The key makes each (pull request, task, change) one run.
handle('automation:prUpdate', async (inputs, key) => {
  const { run, created } = automations.start({ automationId: 'sys_pr_task_updates', entryPoint: 'event', inputs, idempotencyKey: String(key), by: 'Settings → Code' });
  return { created, run: created ? await automations.waitFor(run.id) : run };
});
// handoffs: preview, start, follow, approve the next step, resolve conflicts, inspect, cancel; and your rules
const handoffView = (record) => record && { ...record, result: record.result || null };
handle('handoff:preview', (gid, stage) => handoffs.preview(String(gid), stage));
handle('handoff:start', async (gid, stage, options = {}) => handoffView(await handoffs.start(String(gid), stage, { codeItems: cleanCodeItems(options.codeItems), reviewFolder: options.reviewFolder || null })));
handle('handoff:list', (gid) => handoffs.list(String(gid)).map(handoffView));
handle('handoff:check', (id) => handoffView(handoffs.checkResult(String(id))));
handle('handoff:approve', async (id, options = {}) => handoffView(await handoffs.approveNext(String(id), { codeItems: cleanCodeItems(options.codeItems), reviewFolder: options.reviewFolder || null })));
handle('handoff:decline', (id) => handoffView(handoffs.declineNext(String(id))));
handle('handoff:resolve', (id, decision) => handoffView(handoffs.resolveConflict(String(id), decision === 'apply' ? 'apply' : 'reject')));
handle('handoff:inspect', (id, decision, note) => handoffView(handoffs.inspect(String(id), decision, note)));
handle('handoff:cancel', (id) => handoffView(handoffs.cancel(String(id))));
handle('handoff:open', (id) => { const record = handoffs.get(String(id)); if (record) shell.openPath(record.folder); });
handle('handoff:pickFolder', async () => (await dialog.showOpenDialog(mainWindow, { title: 'Which folder may the reviewer read?', properties: ['openDirectory'] })).filePaths[0] || '');
handle('handoff:rules', () => ({ rules: config.handoffRules || HandoffModel.DEFAULT_RULES, defaults: HandoffModel.DEFAULT_RULES, maxAutomatic: HandoffModel.MAX_AUTOMATIC }));
handle('handoff:setRules', (rules) => { config.handoffRules = rules === null ? undefined : HandoffModel.cleanRules(rules); saveConfig(); return { rules: config.handoffRules || HandoffModel.DEFAULT_RULES }; });
handle('handoff:testRule', (facts) => HandoffModel.matchRule(config.handoffRules || HandoffModel.DEFAULT_RULES, { stage: String(facts?.stage), outcome: String(facts?.outcome), checksPassed: !!facts?.checksPassed, projects: [String(facts?.project || '')] }).explanation);
// shared task context: read, refresh (the window passes the task's code items), edit, history, restore, preview
handle('context:get', (gid) => contextService.get(contextIdOf(gid)));
handle('context:refresh', (gid, codeItems) => contextService.refresh(contextIdOf(gid), { codeItems: cleanCodeItems(codeItems), author: 'you' }));
handle('context:edit', (gid, baseRevision, ops) => contextService.edit(contextIdOf(gid), Number(baseRevision) || 0, Array.isArray(ops) ? ops.slice(0, 50) : []));
handle('context:history', (gid) => contextService.history(contextIdOf(gid)));
handle('context:restore', (gid, revision, baseRevision) => contextService.restore(contextIdOf(gid), Number(revision), Number(baseRevision)));
handle('context:export', (gid) => { const exported = contextService.exportFor(contextIdOf(gid)); return { markdown: exported.markdown, json: JSON.stringify(exported.json, null, 2), exportId: exported.exportId, fileName: exported.fileName }; });
handle('review:options', () => review.reviewOptions());
handle('review:start', (request) => review.reviewPullRequest(request));
handle('review:pickFolder', async () => (await dialog.showOpenDialog(mainWindow, { title: 'Where is this repository on your computer?', properties: ['openDirectory'] })).filePaths[0] || '');
handle('asana:attachments', (gid) => attachments.taskAttachments(gid));
handle('asana:upload', (gid, file) => attachments.uploadAttachment(gid, file));
handle('win:show', () => { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); });

// a second launch just brings this window forward
app.on('second-instance', () => { if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); } });
// Windows only shows an app's notifications if a Start menu shortcut carries its AppUserModelID
const APP_ID = 'io.workmatedesk.app';
if (IS_WINDOWS) app.setAppUserModelId(APP_ID);
function ensureStartMenuShortcut() {
  const startMenuFolder = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  fileSystem.rmSync(path.join(startMenuFolder, 'GlassDesk.lnk'), { force: true }); // shortcut from before the rename
  const shortcutPath = path.join(startMenuFolder, 'Workmate Desk.lnk');
  shell.writeShortcutLink(shortcutPath, fileSystem.existsSync(shortcutPath) ? 'replace' : 'create', { target: process.execPath, appUserModelId: APP_ID });
}

app.whenReady().then(async () => {
  const databaseFile = path.join(app.getPath('userData'), 'workmate-desk.db');
  try {
    storage = await Storage.open({
      file: databaseFile, legacy: { config: configPath(), aiCache: aiCachePath() },
      encryptBytes: (bytes) => safeStorage.encryptString(bytes.toString('base64')), decryptBytes: (encrypted) => Buffer.from(safeStorage.decryptString(encrypted), 'base64'),
    });
  } catch (error) {
    dialog.showErrorBox('Workmate Desk can\'t open its data', error.path && error.path !== databaseFile
      ? `${error.path} couldn't be read (${error.message}). Close whatever is using it, such as a sync or antivirus program, and start Workmate Desk again.`
      : `${databaseFile} could not be opened (${error.message}). It only opens for the user account that created it on this computer. Move the file away to start fresh.`);
    app.quit(); return;
  }
  loadConfig();
  if (services.migrate(config, aiStore())) { saveConfig(); storage.writeAiReads(aiStore()); }
  if (app.isPackaged && IS_WINDOWS) ensureStartMenuShortcut();
  nativeTheme.themeSource = theme().mode;
  try { attachments.cleanAttachmentCache(); cleanBriefs(); } catch {}
  setInterval(() => { try { attachments.cleanAttachmentCache(); cleanBriefs(); } catch {} }, 6 * 3600 * 1000);
  config.mcp ||= {};
  // bring the Claude Code connection back up; re-register if the port had to change
  // sign-in can lapse while the app is closed: re-check the assistants whose check is free (Copilot's costs a request)
  for (const provider of ['claude', 'codex']) if (config.ai[provider]) aiService.recheck(provider).catch(() => {});
  try { handoffs.resume(); } catch (error) { console.error('Resuming handoffs:', error.message); }
  // automations: uncertain writes are checked with their service; interrupted runs pick up again. History is retained.
  try { automations.resume().catch((error) => console.error('Resuming automations:', error.message)); } catch (error) { console.error('Resuming automations:', error.message); }
  // schedules: check now (missed runs follow each schedule's policy), and again whenever the computer wakes
  try { triggers.tick(); } catch (error) { console.error('Schedules:', error.message); }
  powerMonitor.on('resume', () => { try { triggers.wake(); } catch (error) { console.error('Schedules:', error.message); } });
  powerMonitor.on('unlock-screen', () => { try { triggers.wake(); } catch {} });
  startBridge().then((port) => (config.mcp.enabled && port !== config.mcp.registeredPort ? registerWithClaude() : null)).catch((error) => console.error('Local bridge:', error.message));
  // start-up app by default for installed builds; the Settings toggle turns it off
  if (app.isPackaged) {
    if (IS_WINDOWS) for (const legacyLoginItemName of ['electron.app.GlassDesk', 'io.glassdesk.app']) app.setLoginItemSettings({ openAtLogin: false, name: legacyLoginItemName });
    setOpenAtLogin(config.ui.openAtLogin ?? true);
  }
  serveUi();
  const helper = await moveSavedSettings();
  createWindow();
  helper?.destroy();
  if (storage.setAside) dialog.showMessageBox(mainWindow, { type: 'warning', title: 'Workmate Desk', message: 'Your old settings file could not be read, so Workmate Desk started fresh.', detail: `It is kept, unchanged, as ${storage.setAside}. Send it to whoever looks after Workmate Desk if you need it recovered; otherwise delete it.` });
});
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => storage?.flush());
app.on('window-all-closed', () => app.quit());
// macOS: clicking the Dock icon after the window was hidden brings it back
app.on('activate', () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } });

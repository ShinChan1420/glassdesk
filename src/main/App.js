// Workmate Desk's main process, put together: every model, connector, service, controller and view is created here
// with what it depends on, and nothing else happens here. Start-up order is in #ready().
const { app, ipcMain, shell, safeStorage, nativeTheme, dialog, powerMonitor } = require('electron');
const fs = require('fs');
const path = require('path');
const Environment = require('./util/Environment');
const Lazy = require('./util/Lazy');
const LegacyKeychain = require('./util/LegacyKeychain');
const Database = require('./models/Database');
const ConfigStore = require('./models/ConfigStore');
const Handoff = require('./models/Handoff');
const AccountConnectors = require('./connector/AccountConnectors');
const AsanaConnector = require('./connector/AsanaConnector');
const EverhourConnector = require('./connector/EverhourConnector');
const AiConnectors = require('./connector/ai/AiConnectors');
const { createTaskActions } = require('./connector/TaskActions');
const { createApiActions } = require('./connector/ApiActions');
const { createAiService } = require('./services/AiService');
const TerminalLauncher = require('./services/TerminalLauncher');
const AttachmentService = require('./services/AttachmentService');
const { createReview } = require('./services/ReviewService');
const { createAssembler } = require('./services/ContextAssembler');
const { createContextService } = require('./services/ContextService');
const { createHandoffService } = require('./services/HandoffService');
const { createAutomationService } = require('./services/AutomationEngine');
const { createTriggers } = require('./services/AutomationTriggers');
const { createAutomationBuilder } = require('./services/AutomationBuilder');
const AiReadCache = require('./services/AiReadCache');
const TaskFolders = require('./services/TaskFolders');
const LoginItems = require('./services/LoginItems');
const PublicConfig = require('./services/PublicConfig');
const ClaudeCodeConnection = require('./services/ClaudeCodeConnection');
const AutomationApi = require('./api/AutomationApi');
const BridgeServer = require('./api/BridgeServer');
const Appearance = require('./views/Appearance');
const MainWindow = require('./views/MainWindow');
const ApprovalDialog = require('./views/ApprovalDialog');
const Notifier = require('./views/Notifier');
const WindowController = require('./controllers/WindowController');
const AccountController = require('./controllers/AccountController');
const WorkspaceController = require('./controllers/WorkspaceController');
const AiController = require('./controllers/AiController');
const ContextController = require('./controllers/ContextController');
const HandoffController = require('./controllers/HandoffController');
const AutomationController = require('./controllers/AutomationController');
const ConnectionController = require('./controllers/ConnectionController');
const Sources = require('../../ui/models/sources');

const HOUSEKEEPING_EVERY = 6 * 3600 * 1000;
// a task as the window names it ("123" for Asana, "jira:OPS-1") -> its context id
const contextIdOf = (gid) => (String(gid).startsWith('jira:') ? String(gid) : `asana:${gid}`);

class App {
  #database = null;
  #decryptOld = null; // set only while data from before the rename is being moved to the new key

  constructor() {
    const userData = () => app.getPath('userData');
    const database = Lazy.proxy(() => this.#database); // the database opens once the app is ready
    this.config = new ConfigStore({ safeStorage });
    const config = this.config;
    const encrypt = (text) => config.encrypt(text), decrypt = (text) => config.decrypt(text);

    // views
    this.appearance = new Appearance({ config, nativeTheme, userData });
    this.window = new MainWindow({ config, appearance: this.appearance });
    this.notifier = new Notifier();
    const approvals = new ApprovalDialog({ window: this.window });

    // connectors to outside services
    const signIns = { getConfig: () => config.data, saveConfig: () => config.save(), encrypt, decrypt };
    this.accounts = AccountConnectors.create({ ...signIns, open: (url) => shell.openExternal(url) });
    this.asana = new AsanaConnector(signIns);
    this.everhour = new EverhourConnector(signIns);
    const asana = (apiPath, options) => this.asana.request(apiPath, options), jira = (apiPath, options) => this.accounts.jiraFetch(apiPath, options);

    // assistants, context and handoffs
    this.aiReads = new AiReadCache({ storage: database });
    this.ai = createAiService({ getConfig: () => config.data, saveConfig: () => config.save(), encrypt, decrypt, connectors: AiConnectors.create(), openTerminal: (command) => TerminalLauncher.open(command),
      aiCache: { get: (key) => this.aiReads.get(key), save: (key, result) => this.aiReads.save(key, result) } });
    this.bridge = this.#createBridge(asana, approvals);
    this.claudeCode = new ClaudeCodeConnection({ config, bridge: this.bridge, home: () => app.getPath('home') });
    this.context = createContextService({
      storage: database,
      assemble: createAssembler({ asana, jira, emailSummary: (threadKey) => this.bridge.emailSummary(threadKey), aiReadFor: (threadKey) => this.aiReads.latestFor(threadKey),
        linkedThreads: (gid) => Object.entries(config.data.links || {}).filter(([, gids]) => gids.includes(gid)).map(([threadKey]) => threadKey),
        manualCodeLinks: (gid) => Object.entries(config.data.codeLinks || {}).filter(([, gids]) => gids.includes(gid)).map(([itemId]) => itemId) }),
    });
    this.taskFolders = new TaskFolders({ documents: () => app.getPath('documents') });
    this.handoffs = createHandoffService({
      storage: database, context: this.context, ai: this.ai, contextIdOf, taskFolder: (contextId, title) => this.taskFolders.forTask(contextId, title), watch: TaskFolders.watch,
      getRules: () => config.data.handoffRules || Handoff.DEFAULT_RULES,
      getChecks: () => config.data.handoffChecks || [],
      notify: (record) => {
        this.window.send('handoff:changed', { id: record.id, taskGid: record.taskGid, status: record.status });
        // a handoff an automation started: its completion record (and anything set to follow it) is the engine's call
        if (record.automationRunId) this.automations.onHandoff(record).catch((error) => console.error('Automation completion:', error.message));
      },
    });
    this.attachments = new AttachmentService({ root: () => path.join(userData(), 'attachments'), asana, token: () => this.asana.token(), api: AsanaConnector.API });
    this.review = createReview({ home: () => app.getPath('home'), documents: () => app.getPath('documents'), prepare: () => this.ai.prepareActivity('review') });

    // automations: one engine for every way an automation starts
    this.automations = this.#createAutomations(database, asana, jira);
    this.triggers = createTriggers({ engine: this.automations, storage: database, getSettings: () => config.automationSettings() });
    this.automationApi = AutomationApi.createAutomationApi({ engine: this.automations, credentials: () => config.apiCredentials(),
      touch: (id) => { const credential = config.credential(id); if (credential && Date.now() - (credential.lastUsedAt || 0) > 60000) { credential.lastUsedAt = Date.now(); config.save(); } } });
    this.builder = createAutomationBuilder({ storage: database, ai: this.ai, providers: () => config.providers() });

    this.loginItems = new LoginItems({ config });
    this.publicConfig = new PublicConfig({ config, claudeCode: this.claudeCode, ai: this.ai, appearance: this.appearance });
    this.window.onWidgetChanged = () => this.window.send('ui:changed', this.publicConfig.ui());
    this.controllers = [
      new WindowController({ window: this.window, appearance: this.appearance, loginItems: this.loginItems, publicConfig: this.publicConfig }),
      new AccountController({ accounts: this.accounts, asana: this.asana, everhour: this.everhour, attachments: this.attachments, publicConfig: this.publicConfig, onTimerChanged: () => this.bridge.refreshTimer() }),
      new WorkspaceController({ config, storage: database }),
      new AiController({ ai: this.ai, aiReads: this.aiReads, publicConfig: this.publicConfig }),
      new ContextController({ context: this.context, contextIdOf }),
      new HandoffController({ handoffs: this.handoffs, review: this.review, config, window: this.window }),
      new AutomationController({ automations: this.automations, triggers: this.triggers, builder: this.builder, config, storage: database }),
      new ConnectionController({ claudeCode: this.claudeCode, config, window: this.window, publicConfig: this.publicConfig }),
    ];
  }

  // the local server: Claude Code's tools, the dock and the automation API
  #createBridge(asana, approvals) {
    const config = this.config;
    return BridgeServer.create({
      mail: (id, url, options) => this.accounts.mailFetch(id, url, options), asana, everhour: (apiPath, options) => this.everhour.request(apiPath, options),
      getConfig: () => config.data, saveConfig: () => config.save(),
      allowed: (kind) => this.claudeCode.allows(kind),
      authorize: (request) => approvals.ask(request),
      audit: (entry) => this.claudeCode.recordAudit(entry),
      taskContext: (taskId, share) => (this.context.get(taskId) ? this.context.exportFor(taskId, { share }).markdown : null),
      addContextNote: (taskId, note) => this.context.addNote(taskId, { ...note, by: 'Claude Code' }),
      automations: { list: (...args) => this.automations.list(...args), start: (...args) => this.automations.start(...args), run: (...args) => this.automations.run(...args), cancel: (...args) => this.automations.cancel(...args) },
      automationApi: { handle: (...args) => this.automationApi.handle(...args) },
      notify: (channel, data) => { if (channel === 'open-task') this.window.bringForward(); this.window.send(channel, data); },
    });
  }

  #createAutomations(database, asana, jira) {
    const config = this.config;
    return createAutomationService({
      storage: database, ai: this.ai, context: this.context, contextIdOf,
      actions: {
        ...createTaskActions({ asana, jira, me: () => ({ asanaGid: config.data.asana?.user?.gid, jiraAccountId: config.data.jira?.user?.accountId }), Sources }),
        ...createApiActions({ secret: (name) => config.apiSecret(name) }),
        notify: { label: 'Notify me', run: async ({ title, text }) => this.notifier.show(title, text) },
        'handoff.start': { label: 'Start a handoff stage', idempotent: false,
          run: async ({ task, stage, runId }) => { const record = await this.handoffs.start(String(task), stage, { createdBy: `automation:${runId}`, why: 'Started by an automation', automationRunId: runId }); return { handoffId: record.id }; },
          // a handoff this run started is in the database or it isn't: no guessing
          reconcile: async ({ payload }) => { const found = this.#database.handoffsFor(contextIdOf(payload.task)).find((record) => record.automationRunId === payload.runId && record.stage === payload.stage); return found ? { found: true, result: { handoffId: found.id } } : { found: false }; } },
      },
      getSettings: () => config.automationSettings(), setSettings: (patch) => { Object.assign(config.automationSettings(), patch); config.save(); },
      checkCredential: (credential, definition) => AutomationApi.permits(config.credential(credential?.id), definition),
      providers: () => config.providers(),
      notify: (change) => {
        this.window.send('automation:changed', change);
        if (!['run', 'problem'].includes(change.kind)) this.triggers?.plan(); // a schedule may have been added, changed, paused or resumed
        this.notifier.automationChange(change);
      },
    });
  }

  start() {
    MainWindow.registerScheme();
    if (Environment.isWindows) app.setAppUserModelId(LoginItems.APP_ID);
    for (const controller of this.controllers) controller.register(ipcMain);
    app.on('second-instance', () => this.window.bringForward()); // a second launch just brings this window forward
    app.on('before-quit', () => { this.window.quitting = true; });
    app.on('will-quit', () => this.#database?.flush());
    app.on('window-all-closed', () => app.quit());
    app.on('activate', () => this.window.bringForward()); // macOS: clicking the Dock icon after the window was hidden
    app.whenReady().then(() => this.#ready());
  }

  // Before the rename the app was "glassdesk" inside, and on a Mac its data was encrypted with that name's Keychain key.
  // While this Mac's data still is, it's read with the old key (macOS asks you once to allow that) and saved again with
  // Workmate Desk's own; the file as it was is kept beside it. Null when there's nothing to move.
  async #oldKeyFor(file) {
    if (process.platform !== 'darwin' || !fs.existsSync(file)) return null;
    const bytes = fs.readFileSync(file);
    const isDatabase = (text) => Buffer.from(text, 'base64').subarray(0, 15).toString() === 'SQLite format 3';
    try { if (isDatabase(safeStorage.decryptString(bytes))) return null; } catch {}
    const password = await LegacyKeychain.password();
    if (!password) return null;
    const decryptOld = LegacyKeychain.decrypter(password);
    try { if (!isDatabase(decryptOld(bytes))) return null; } catch { return null; }
    fs.copyFileSync(file, `${file}.before-rename`);
    return decryptOld;
  }

  async #openDatabase() {
    const userData = app.getPath('userData'), file = path.join(userData, 'workmate-desk.db');
    this.#decryptOld = await this.#oldKeyFor(file);
    const decrypt = (encrypted) => (this.#decryptOld ? this.#decryptOld(encrypted) : safeStorage.decryptString(encrypted));
    try {
      return await Database.open({
        file, legacy: { config: path.join(userData, 'config.json'), aiCache: path.join(userData, 'ai-cache.json') }, // before SQLite; imported once, then deleted
        encryptBytes: (bytes) => safeStorage.encryptString(bytes.toString('base64')), decryptBytes: (encrypted) => Buffer.from(decrypt(encrypted), 'base64'),
      });
    } catch (error) {
      dialog.showErrorBox('Workmate Desk can\'t open its data', error.path && error.path !== file
        ? `${error.path} couldn't be read (${error.message}). Close whatever is using it, such as a sync or antivirus program, and start Workmate Desk again.`
        : `${file} could not be opened (${error.message}). It only opens for the user account that created it on this computer. Move the file away to start fresh.`);
      return null;
    }
  }

  #housekeeping() { try { this.attachments.cleanCache(); this.taskFolders.cleanBriefs(); } catch {} }
  #safely(what, work) { try { const result = work(); if (result?.catch) result.catch((error) => console.error(`${what}:`, error.message)); } catch (error) { console.error(`${what}:`, error.message); } }

  async #ready() {
    // a packaged Mac app takes its Dock icon from build/icon.icns; run from source it would show Electron's
    if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(path.join(__dirname, '..', '..', 'build', 'icon-mac.png'));
    this.#database = await this.#openDatabase();
    if (!this.#database) { app.quit(); return; }
    this.config.attach(this.#database);
    if (this.#decryptOld) { // saved again now, all of it under the new key
      this.config.reencrypt(this.#decryptOld);
      this.#decryptOld = null;
      this.config.save();
      this.#database.flush();
    }
    if (AccountConnectors.migrate(this.config.data, this.aiReads.all())) { this.config.save(); this.aiReads.writeAll(); }
    this.appearance.applyMode();
    this.#housekeeping();
    setInterval(() => this.#housekeeping(), HOUSEKEEPING_EVERY);
    // sign-in can lapse while the app is closed: re-check the assistants whose check is free (Copilot's costs a request)
    for (const provider of ['claude', 'codex']) if (this.config.data.ai[provider]) this.ai.recheck(provider).catch(() => {});
    this.#safely('Resuming handoffs', () => this.handoffs.resume());
    // automations: uncertain writes are checked with their service; interrupted runs pick up again
    this.#safely('Resuming automations', () => this.automations.resume());
    // schedules: check now (missed runs follow each schedule's policy), and again whenever the computer wakes
    this.#safely('Schedules', () => this.triggers.tick());
    powerMonitor.on('resume', () => this.#safely('Schedules', () => this.triggers.wake()));
    powerMonitor.on('unlock-screen', () => this.#safely('Schedules', () => this.triggers.wake()));
    this.#safely('Local bridge', () => this.claudeCode.resume());
    this.loginItems.applyAtStartup();
    MainWindow.serveUi();
    const helper = await this.window.moveSavedSettings(this.#database);
    this.window.create();
    helper?.destroy();
    if (this.#database.setAside) dialog.showMessageBox(this.window.browserWindow, { type: 'warning', title: 'Workmate Desk', message: 'Your old settings file could not be read, so Workmate Desk started fresh.', detail: `It is kept, unchanged, as ${this.#database.setAside}. Send it to whoever looks after Workmate Desk if you need it recovered; otherwise delete it.` });
  }
}

module.exports = App;

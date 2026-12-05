// The one window: full size or a small widget in the corner, its own title bar with native buttons, the UI served as
// app://desk/…, and what the close button does (widget, quit, or ask).
const { BrowserWindow, screen, nativeTheme, protocol, net, shell, app } = require('electron');
const { pathToFileURL } = require('url');
const path = require('path');
const Environment = require('../util/Environment');

// Smallest sizes that still show every title-bar button plus the Windows caption buttons (~140px)
const WIDGET_SIZE = { width: 440, height: 720 };
const MINIMUM_SIZE = { widget: [440, 520], full: [900, 560] };
const UI_DIRECTORY = path.join(__dirname, '..', '..', '..', 'ui', 'out');
const fit = (bounds, [minimumWidth, minimumHeight]) => ({ ...bounds, width: Math.max(bounds.width || minimumWidth, minimumWidth), height: Math.max(bounds.height || minimumHeight, minimumHeight) });

class MainWindow {
  static UI_DIRECTORY = UI_DIRECTORY;
  #config;
  #appearance;
  #window = null;
  quitting = false;
  onWidgetChanged = null; // set by the app: tells the window's UI the widget changed

  constructor({ config, appearance }) { this.#config = config; this.#appearance = appearance; }

  get ui() { return this.#config.data.ui; }
  get exists() { return !!this.#window; }
  get browserWindow() { return this.#window; }
  get isDevUi() { return !app.isPackaged && process.argv.includes('--dev'); }

  // The UI is a static Next.js export served as app://desk/…; file:// would break its absolute /_next/ paths.
  // `electron . --dev` loads the Next dev server instead (npm run dev:ui). Must run before the app is ready.
  static registerScheme() { protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]); }
  static serveUi() {
    const notFound = () => new Response('Not found', { status: 404 });
    protocol.handle('app', (request) => {
      let file;
      try { file = path.normalize(path.join(UI_DIRECTORY, decodeURIComponent(new URL(request.url).pathname))); } catch { return notFound(); }
      if (!file.startsWith(UI_DIRECTORY + path.sep)) return notFound();
      return net.fetch(pathToFileURL(file).toString()).catch(notFound);
    });
  }

  #overlayStyle(widget) { return { color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#f5f5f7' : '#1d1d1f', height: widget ? 44 : 52 }; }
  #widgetBounds() {
    const workArea = screen.getPrimaryDisplay().workArea;
    return { x: workArea.x + workArea.width - WIDGET_SIZE.width - 16, y: workArea.y + 16, ...WIDGET_SIZE };
  }

  create() {
    const window = new BrowserWindow({
      width: 1320, height: 840, minWidth: MINIMUM_SIZE.full[0], minHeight: MINIMUM_SIZE.full[1],
      // native window buttons over our own title bar: caption buttons on Windows and Linux, traffic lights on macOS
      titleBarStyle: 'hidden', show: false,
      ...(Environment.isMac ? { trafficLightPosition: { x: 18, y: 19 } } : { titleBarOverlay: this.#overlayStyle(this.ui.widget) }),
      backgroundColor: this.#appearance.backgroundColor(),
      webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, sandbox: true, spellcheck: false, backgroundThrottling: true },
    });
    this.#window = window;
    if (this.ui.widget) { window.setMinimumSize(...MINIMUM_SIZE.widget); window.setBounds(fit(this.ui.widgetBounds || this.#widgetBounds(), MINIMUM_SIZE.widget)); }
    window.setAlwaysOnTop(!!this.ui.pinned, 'floating');
    nativeTheme.on('updated', () => {
      if (!Environment.isMac) window.setTitleBarOverlay(this.#overlayStyle(this.ui.widget));
      window.setBackgroundColor(this.#appearance.backgroundColor());
    });
    window.loadURL(this.isDevUi ? 'http://localhost:3000' : 'app://desk/index.html');
    window.once('ready-to-show', () => window.show());
    // Close button: widget -> back to the full window; full window -> ask (or do the remembered choice).
    // Real quits (Quit in the dialog, a shutdown or sign-out) set `quitting` and go straight through.
    window.on('session-end', () => { this.quitting = true; });
    window.on('close', (closeEvent) => this.#onClose(closeEvent));
    const keepWidgetSpot = () => { if (this.ui.widget) { this.ui.widgetBounds = window.getBounds(); this.#config.save(); } };
    window.on('moved', keepWidgetSpot);
    window.on('resized', keepWidgetSpot);
    // links inside emails / Asana / Meet open in the default browser, never inside the app
    window.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
    window.webContents.on('will-navigate', (navigationEvent) => navigationEvent.preventDefault());
    return window;
  }

  #onClose(closeEvent) {
    if (this.quitting) return;
    closeEvent.preventDefault();
    if (this.ui.widget) return this.setWidget(false);
    switch (this.ui.closeAction) {
      case 'widget': return this.setWidget(true);
      case 'quit': this.quit(); return undefined;
      default: this.bringForward(); this.send('close-request'); return undefined;
    }
  }

  setWidget(enabled) {
    const window = this.#window;
    if (enabled && !this.ui.widget) this.ui.bounds = window.getBounds();
    this.ui.widget = enabled;
    if (window.isMaximized()) window.unmaximize();
    window.setMinimumSize(...MINIMUM_SIZE[enabled ? 'widget' : 'full']);
    window.setBounds(enabled ? fit(this.ui.widgetBounds || this.#widgetBounds(), MINIMUM_SIZE.widget) : fit(this.ui.bounds || { width: 1320, height: 840 }, MINIMUM_SIZE.full));
    if (!Environment.isMac) window.setTitleBarOverlay(this.#overlayStyle(enabled));
    if (!enabled) window.center();
    this.#config.save();
    this.onWidgetChanged?.();
  }
  setPinned(pinned) { this.ui.pinned = pinned; this.#window.setAlwaysOnTop(pinned, 'floating'); this.#config.save(); }
  setCloseAction(closeAction) {
    if (!['ask', 'widget', 'quit'].includes(closeAction)) throw new Error('Bad close action');
    this.ui.closeAction = closeAction; this.#config.save();
  }
  applyAppearance() { this.#appearance.applyMode(); this.#window?.setBackgroundColor(this.#appearance.backgroundColor()); }

  bringForward() { const window = this.#window; if (!window) return; if (window.isMinimized()) window.restore(); window.show(); window.focus(); }
  send(channel, data) { this.#window?.webContents.send(channel, data); }
  quit() { this.quitting = true; app.quit(); }

  // One-time: the UI used to run from file://, and localStorage is per origin, so the settings it kept there are copied
  // to app://desk. Returns the hidden helper window for the caller to destroy once the main window exists (closing the
  // last window quits the app). A failed move is retried next start.
  async moveSavedSettings(storage) {
    if (this.isDevUi || this.ui.storageMoved) return null;
    const helper = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
    try {
      await helper.loadURL(pathToFileURL(path.join(UI_DIRECTORY, '404.html')).toString()); // any html page: all file:// pages share one storage
      const saved = JSON.parse(await helper.webContents.executeJavaScript('JSON.stringify({ ...localStorage })'));
      const current = storage.readUiState();
      storage.setUiState(Object.fromEntries(Object.entries(saved).filter(([key]) => !(key in current))));
      // a source run (npm start) copies but doesn't mark it done, so the installed app still moves what changes meanwhile
      if (app.isPackaged) { await helper.webContents.executeJavaScript('localStorage.clear()'); this.ui.storageMoved = true; this.#config.save(); }
    } catch (error) { console.error('Moving saved settings:', error.message); }
    return helper;
  }
}

module.exports = MainWindow;

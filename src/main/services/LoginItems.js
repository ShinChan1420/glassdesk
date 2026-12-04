// Opening Workmate Desk when you sign in to the computer, and (Windows) the Start menu shortcut its notifications need.
const { app, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Environment = require('../util/Environment');

const APP_ID = 'io.workmatedesk.app';

class LoginItems {
  static APP_ID = APP_ID;
  #config;

  constructor({ config }) { this.#config = config; }

  setOpenAtLogin(enabled) {
    this.#config.data.ui.openAtLogin = enabled;
    if (process.platform === 'linux') LoginItems.#linuxAutostart(enabled);
    else app.setLoginItemSettings({ openAtLogin: enabled, path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, args: app.isPackaged ? [] : [app.getAppPath()] });
    this.#config.save();
  }

  // Electron has no login items on Linux: the desktop's autostart folder does the same job
  static #linuxAutostart(enabled) {
    const file = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart', 'workmate-desk.desktop');
    if (!enabled) { fs.rmSync(file, { force: true }); return; }
    const exec = process.env.APPIMAGE || process.execPath; // an AppImage runs from a temporary mount: start the AppImage file itself
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `[Desktop Entry]\nType=Application\nName=Workmate Desk\nExec="${exec}"${app.isPackaged ? '' : ` "${app.getAppPath()}"`}\nX-GNOME-Autostart-enabled=true\n`);
  }

  // installed builds start at sign-in by default; the Settings toggle turns it off
  applyAtStartup() {
    if (!app.isPackaged) return;
    if (Environment.isWindows) {
      for (const legacyName of ['electron.app.GlassDesk', 'io.glassdesk.app']) app.setLoginItemSettings({ openAtLogin: false, name: legacyName });
      LoginItems.#ensureStartMenuShortcut();
    }
    this.setOpenAtLogin(this.#config.data.ui.openAtLogin ?? true);
  }

  // Windows only shows an app's notifications if a Start menu shortcut carries its AppUserModelID
  static #ensureStartMenuShortcut() {
    const folder = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    fs.rmSync(path.join(folder, 'GlassDesk.lnk'), { force: true }); // shortcut from before the rename
    const shortcut = path.join(folder, 'Workmate Desk.lnk');
    shell.writeShortcutLink(shortcut, fs.existsSync(shortcut) ? 'replace' : 'create', { target: process.execPath, appUserModelId: APP_ID });
  }
}

module.exports = LoginItems;

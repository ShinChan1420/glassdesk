// The window itself: settings it shows, pin, widget, start at sign-in, what closing does, theme and wallpaper.
const { dialog, shell, clipboard } = require('electron');
const IpcController = require('../interfaces/IpcController');

class WindowController extends IpcController {
  #window; #appearance; #loginItems; #publicConfig;

  constructor({ window, appearance, loginItems, publicConfig }) { super(); this.#window = window; this.#appearance = appearance; this.#loginItems = loginItems; this.#publicConfig = publicConfig; }

  async #pickWallpaper() {
    const picked = await dialog.showOpenDialog(this.#window.browserWindow, { title: 'Choose a background picture', properties: ['openFile'], filters: [{ name: 'Pictures', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }] });
    if (picked.canceled || !picked.filePaths[0]) return null;
    this.#appearance.usePicture(picked.filePaths[0]);
    this.#window.applyAppearance();
    return { ui: this.#publicConfig.ui(), url: this.#appearance.pictureDataUrl() };
  }

  routes() {
    const ui = () => this.#publicConfig.ui();
    return {
      'config:get': () => this.#publicConfig.build(),
      'ui:pin': (pinned) => { this.#window.setPinned(!!pinned); return ui(); },
      'ui:widget': (enabled) => { this.#window.setWidget(!!enabled); return ui(); },
      'ui:openAtLogin': (enabled) => { this.#loginItems.setOpenAtLogin(!!enabled); return ui(); },
      'ui:closeAction': (closeAction) => { this.#window.setCloseAction(closeAction); return ui(); },
      'ui:theme': (patch) => { this.#appearance.setTheme(patch); this.#window.applyAppearance(); return ui(); },
      'wallpaper:pick': () => this.#pickWallpaper(),
      'wallpaper:get': () => this.#appearance.pictureDataUrl(),
      'win:quit': () => this.#window.quit(),
      'win:show': () => this.#window.bringForward(),
      'open:external': (url) => { if (/^https:\/\//i.test(url)) shell.openExternal(url); },
      'clipboard:write': (text) => { clipboard.writeText(String(text ?? '').slice(0, 100000)); }, // a command or value you clicked to copy
    };
  }
}

module.exports = WindowController;

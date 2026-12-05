// The window's look: background (aurora, morandi, mist, graphite or your own picture), light or dark, how dim and how
// solid the panels are, and the text colour.
const fs = require('fs');
const path = require('path');

const BACKGROUNDS = ['aurora', 'morandi', 'mist', 'graphite', 'picture'];
const MODES = ['system', 'light', 'dark'];

class Appearance {
  static BACKGROUNDS = BACKGROUNDS;
  #config;
  #nativeTheme;
  #userData;

  constructor({ config, nativeTheme, userData }) { this.#config = config; this.#nativeTheme = nativeTheme; this.#userData = userData; }

  theme() {
    const current = { bg: 'aurora', mode: 'system', dim: 35, glass: 82, text: '', ...(this.#config.data.ui.theme || {}) };
    return BACKGROUNDS.includes(current.bg) ? current : { ...current, bg: 'aurora' }; // the old 'transparent' (Windows acrylic) was dropped: too heavy on the GPU
  }
  backgroundColor() { return this.#nativeTheme.shouldUseDarkColors ? '#060a1a' : '#dde8ff'; }
  applyMode() { this.#nativeTheme.themeSource = this.theme().mode; }

  // a change from Settings, checked
  setTheme(patch) {
    const next = { ...this.theme(), ...patch };
    if (!BACKGROUNDS.includes(next.bg) || !MODES.includes(next.mode)) throw new Error('Bad theme');
    next.dim = Math.max(0, Math.min(80, +next.dim || 0));
    next.glass = Math.max(40, Math.min(100, +next.glass || 82));
    if (next.text && !/^#[0-9a-f]{6}$/i.test(next.text)) throw new Error('Bad text colour');
    this.#config.data.ui.theme = next; this.#config.save(); this.applyMode();
  }

  #picturePath() { const name = this.#config.data.ui.theme?.pic; return name && path.join(this.#userData(), name); }
  // a picked picture is copied into Workmate Desk's own folder, so moving or deleting the original doesn't break it
  usePicture(sourcePath) {
    if (fs.statSync(sourcePath).size > 15 * 1024 * 1024) throw new Error('Pick a picture under 15 MB');
    if (this.#config.data.ui.theme?.pic) fs.rmSync(this.#picturePath(), { force: true });
    const name = 'wallpaper' + path.extname(sourcePath).toLowerCase();
    fs.copyFileSync(sourcePath, path.join(this.#userData(), name));
    this.#config.data.ui.theme = { ...this.theme(), bg: 'picture', pic: name }; this.#config.save(); this.applyMode();
  }
  pictureDataUrl() {
    const picture = this.#picturePath();
    if (!picture || !fs.existsSync(picture)) return '';
    const extension = path.extname(picture).slice(1).toLowerCase().replace('jpg', 'jpeg');
    return `data:image/${extension};base64,${fs.readFileSync(picture).toString('base64')}`;
  }
}

module.exports = Appearance;

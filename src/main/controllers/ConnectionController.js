// The Claude Code connection (Workmate Desk as an MCP server), and the team setup file: the once-per-company app
// registrations, shared so colleagues only have to sign in.
const { dialog } = require('electron');
const fs = require('fs');
const IpcController = require('../interfaces/IpcController');
const TeamSetup = require('../models/TeamSetup');

class ConnectionController extends IpcController {
  #claudeCode; #config; #window; #publicConfig;

  constructor({ claudeCode, config, window, publicConfig }) { super(); this.#claudeCode = claudeCode; this.#config = config; this.#window = window; this.#publicConfig = publicConfig; }

  async #exportTeam() {
    const setup = TeamSetup.exportSetup(this.#config.data, (text) => this.#config.decrypt(text));
    const { canceled, filePath } = await dialog.showSaveDialog(this.#window.browserWindow, { title: 'Save team setup', defaultPath: 'Workmate Desk team setup.json', filters: [{ name: 'Team setup', extensions: ['json'] }] });
    if (canceled || !filePath) return null;
    fs.writeFileSync(filePath, JSON.stringify(setup, null, 2), { mode: 0o600 });
    return filePath;
  }
  async #importTeam() {
    const { canceled, filePaths } = await dialog.showOpenDialog(this.#window.browserWindow, { title: 'Open a team setup file', properties: ['openFile'], filters: [{ name: 'Team setup', extensions: ['json'] }] });
    if (canceled || !filePaths[0]) return null;
    if (fs.statSync(filePaths[0]).size > 64 * 1024) throw new Error('This isn\'t a Workmate Desk team setup file');
    const filled = TeamSetup.applySetup(this.#config.data, TeamSetup.parseSetup(fs.readFileSync(filePaths[0], 'utf8')), (text) => this.#config.encrypt(text));
    this.#config.save();
    return { ...this.#publicConfig.build(), teamFilled: filled };
  }

  routes() {
    const then = (action) => async (...args) => { await action(...args); return this.#publicConfig.build(); };
    return {
      'mcp:enable': then(() => this.#claudeCode.enable()),
      'mcp:disable': then(() => this.#claudeCode.disable()),
      'mcp:share': then((share) => this.#claudeCode.setShare(share)),
      'team:export': () => this.#exportTeam(),
      'team:import': () => this.#importTeam(),
    };
  }
}

module.exports = ConnectionController;

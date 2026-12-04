// The local server Claude Code (MCP), the Command Palette dock and the automation API talk to: first free port from
// 47823 on 127.0.0.1, each audience with its own key; and registering it with Claude Code for this user.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const Secrets = require('../util/Secrets');
const Environment = require('../util/Environment');
const AiConnectors = require('../connector/ai/AiConnectors');

const FIRST_PORT = 47823, LAST_PORT = 47843;
const SERVER_NAMES = ['glassdesk', 'workmate-desk']; // the name before the rename, and now

class ClaudeCodeConnection {
  #config;
  #bridge;
  #home;

  constructor({ config, bridge, home }) { this.#config = config; this.#bridge = bridge; this.#home = home; }

  get #mcp() { return this.#config.data.mcp; }
  get running() { return this.#bridge.running(); }

  static run(executable, args) {
    return new Promise((resolve) => {
      const child = spawn(executable, args, { windowsHide: true });
      let output = '';
      child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
      child.on('error', (error) => resolve({ code: -1, out: error.message }));
      child.on('close', (code) => resolve({ code, out: output.trim() }));
    });
  }

  async start() {
    this.#mcp.token ||= Secrets.random();
    this.#mcp.dockToken ||= Secrets.random();
    for (let port = FIRST_PORT; port < LAST_PORT; port++) {
      try {
        await this.#bridge.start(port, { mcpToken: this.#mcp.token, dockToken: this.#mcp.dockToken });
        this.#mcp.port = port; this.#config.save(); this.#writeDockFile(port); this.#bridge.startPolling();
        return port;
      } catch (error) { if (error.code !== 'EADDRINUSE') throw error; }
    }
    throw new Error('No free local port for the Claude Code connection');
  }

  // The Command Palette extension is a packaged app: Windows gives it a private copy of AppData, so it can't see our
  // config. Just the port and the dock's own key (it opens /dock/* only) go where it can read them, for this user only.
  #writeDockFile(port) {
    if (!Environment.isWindows) return;
    try {
      const folder = path.join(this.#home(), '.workmate-desk');
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(folder, 'dock.json'), JSON.stringify({ port, token: this.#mcp.dockToken }), { mode: 0o600 });
    } catch (error) { console.error('dock file:', error.message); }
  }

  // register (or re-register) Workmate Desk as an MCP server for every Claude Code session of this user
  async register() {
    const { executablePath } = await AiConnectors.findClaude().catch(() => { throw new Error('Claude Code is not installed on this computer'); });
    for (const name of SERVER_NAMES) await ClaudeCodeConnection.run(executablePath, ['mcp', 'remove', name, '-s', 'user']);
    const added = await ClaudeCodeConnection.run(executablePath, ['mcp', 'add', '--transport', 'http', '-s', 'user', 'workmate-desk', `http://127.0.0.1:${this.#mcp.port}/mcp`, '--header', `Authorization: Bearer ${this.#mcp.token}`]);
    if (added.code !== 0) throw new Error(`Claude Code refused: ${added.out.split('\n').pop()}`);
    this.#mcp.registeredPort = this.#mcp.port; this.#config.save();
  }

  async enable() {
    this.#config.data.mcp = { ...this.#mcp, enabled: true };
    if (!this.running) await this.start();
    await this.register();
  }
  // the local server keeps running for the dock
  async disable() {
    this.#config.data.mcp = { ...this.#mcp, enabled: false }; this.#config.save();
    const install = await AiConnectors.findClaude().catch(() => null);
    if (install) for (const name of SERVER_NAMES) await ClaudeCodeConnection.run(install.executablePath, ['mcp', 'remove', name, '-s', 'user']);
  }
  // what Claude Code may read through the connection (writes always ask)
  setShare(share) { this.#mcp.share = { email: !!share?.email, tasks: !!share?.tasks, calendar: !!share?.calendar }; this.#config.save(); }
  // sharing settings of the connection, and Claude's own when Claude is also an AI assistant: both must allow it
  allows(kind) { return this.#mcp?.share?.[kind] !== false && (!this.#config.data.ai?.permissions?.claude || this.#config.data.ai.permissions.claude.share?.[kind] !== false); }
  recordAudit(entry) { this.#mcp.audit = [...(this.#mcp.audit || []), entry].slice(-200); this.#config.save(); }

  // at start-up: bring the connection back, re-registering if the port had to change
  async resume() {
    const port = await this.start();
    if (this.#mcp.enabled && port !== this.#mcp.registeredPort) await this.register();
  }
}

module.exports = ClaudeCodeConnection;

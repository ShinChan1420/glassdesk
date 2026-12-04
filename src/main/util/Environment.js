// The process environment the app needs before anything else runs.
const { execFileSync } = require('child_process');
const os = require('os');
const path = require('path');

class Environment {
  static isWindows = process.platform === 'win32';
  static isMac = process.platform === 'darwin';

  // Started from the Dock, Finder or a Linux launcher, the app gets a bare PATH (/usr/bin:/bin...), so the Claude,
  // Codex and Copilot CLIs (Homebrew, npm, ~/.local/bin) aren't found: take PATH from the login shell.
  static useLoginShellPath() {
    if (Environment.isWindows) return;
    let shellPath = '';
    try { shellPath = execFileSync(process.env.SHELL || '/bin/sh', ['-ilc', 'printf %s "$PATH"'], { encoding: 'utf8', timeout: 4000 }); } catch {}
    const extra = [shellPath, path.join(os.homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
    process.env.PATH = [...new Set([...extra.join(':').split(':'), ...(process.env.PATH || '').split(':')].filter(Boolean))].join(':');
  }
}

module.exports = Environment;

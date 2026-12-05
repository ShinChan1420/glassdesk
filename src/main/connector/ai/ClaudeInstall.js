// A computer can have several Claude Code installs (npm, winget, Homebrew, native). Find every one on PATH, including the
// real exe behind npm's claude.cmd launcher on Windows, and use the newest version. Found once per app run.
const { spawn } = require('child_process');
const os = require('os');
const fs = require('fs');
const path = require('path');
const CliRunner = require('./CliRunner');

class ClaudeInstall {
  static #found = null;

  static versionOf(executablePath) {
    return new Promise((resolve) => {
      const child = spawn(executablePath, ['--version'], { windowsHide: true });
      let output = '';
      child.stdout.on('data', (chunk) => { output += chunk; });
      child.on('error', () => resolve(null));
      child.on('close', (code) => resolve(code === 0 ? output.trim() : null));
    });
  }

  static candidates() {
    const directories = CliRunner.pathDirectories().concat(path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), '.claude', 'local'));
    if (!CliRunner.isWindows) return [...new Set(directories.map((directory) => path.join(directory, 'claude')).filter(CliRunner.isExecutable).map((filePath) => fs.realpathSync(filePath)))];
    const found = [];
    for (const directory of directories) {
      const executablePath = path.join(directory, 'claude.exe');
      if (fs.existsSync(executablePath)) found.push(executablePath);
      const launcherPath = path.join(directory, 'claude.cmd');
      if (!fs.existsSync(launcherPath)) continue;
      const launcherMatch = fs.readFileSync(launcherPath, 'utf8').match(/"%dp0%\\([^"]+?\.exe)"/i);
      if (launcherMatch && fs.existsSync(path.join(directory, launcherMatch[1]))) found.push(path.join(directory, launcherMatch[1]));
    }
    return [...new Set(found)];
  }

  static #parts(version) { return (version.match(/\d+(\.\d+)*/)?.[0] || '0').split('.').map(Number); }
  static newer(candidate, current) {
    const [left, right] = [ClaudeInstall.#parts(candidate), ClaudeInstall.#parts(current)];
    for (let index = 0; index < 3; index++) if ((left[index] || 0) !== (right[index] || 0)) return (left[index] || 0) > (right[index] || 0);
    return false;
  }

  // { executablePath, version } of the newest install; throws CLAUDE_MISSING when there is none
  static async find() {
    if (ClaudeInstall.#found) return ClaudeInstall.#found;
    const versions = await Promise.all(ClaudeInstall.candidates().map(async (executablePath) => ({ executablePath, version: await ClaudeInstall.versionOf(executablePath) })));
    ClaudeInstall.#found = versions.filter((candidate) => candidate.version).reduce((best, candidate) => (!best || ClaudeInstall.newer(candidate.version, best.version) ? candidate : best), null);
    if (!ClaudeInstall.#found) throw new Error('CLAUDE_MISSING');
    return ClaudeInstall.#found;
  }
}

module.exports = ClaudeInstall;

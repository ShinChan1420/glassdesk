// Running git on a folder that may hold someone else's repository: no shell, nothing in the repository can make git
// run another program (fsmonitor, hooks, external diff, a pager), no password prompts, no locks.
const { execFile } = require('child_process');
const os = require('os');

class Git {
  static SAFE = ['-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${os.devNull}`, '-c', 'diff.external=', '-c', 'core.pager=cat', '--no-pager'];

  // resolves the output, or null when git failed
  static run(folder, args, { timeout = 15000, maxBuffer = 1024 * 1024, run = execFile } = {}) {
    return new Promise((resolve) => run('git', ['-C', folder, ...Git.SAFE, ...args], { timeout, maxBuffer, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } },
      (error, stdout) => resolve(error ? null : String(stdout ?? ''))));
  }
  static async succeeds(folder, args, options) { return (await Git.run(folder, args, options)) !== null; }
}

module.exports = Git;

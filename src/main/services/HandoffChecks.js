// Checks Workmate Desk runs itself after an implement stage returns: the commands you set up (Settings → AI assistants
// → Checks), never one named by an agent. They run in the stage's work folder through your shell, so they run the code
// the assistant wrote on this computer, the same way you would by hand. Each check's exit code is the verdict; its
// output is kept for you to read, never handed to another agent as instructions.
const { spawn } = require('child_process');

const TIMEOUT = 10 * 60 * 1000;
const OUTPUT_KEPT = 4000; // the end of the output, where test runners put their summary

class HandoffChecks {
  static TIMEOUT = TIMEOUT;
  static OUTPUT_KEPT = OUTPUT_KEPT;

  // one command -> { exitCode, output, timedOut, durationMs }
  static run({ command, cwd, timeoutMilliseconds = TIMEOUT, signal }) {
    return new Promise((resolve) => {
      const started = Date.now();
      let output = '', timedOut = false;
      const keep = (chunk) => { output = (output + chunk).slice(-OUTPUT_KEPT); };
      const child = spawn(command, { cwd, shell: true, windowsHide: true, signal });
      child.stdout.on('data', keep); child.stderr.on('data', keep);
      const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMilliseconds);
      const finish = (exitCode) => { clearTimeout(timer); resolve({ exitCode, output, timedOut, durationMs: Date.now() - started }); };
      child.on('error', (error) => { keep(error.message); finish(-1); });
      child.on('close', (code) => finish(timedOut ? -1 : code ?? -1));
    });
  }

  // every check in order; one failing doesn't stop the rest, so you see them all
  static async runAll(checks, cwd, { run = HandoffChecks.run } = {}) {
    const results = [];
    for (const check of checks) {
      const ran = await run({ command: check.command, cwd });
      results.push({ name: check.name, command: check.command, result: ran.exitCode === 0 ? 'passed' : 'failed', exitCode: ran.exitCode, timedOut: !!ran.timedOut, durationMs: ran.durationMs || 0, output: String(ran.output || '').slice(-OUTPUT_KEPT) });
    }
    return results;
  }
}

module.exports = HandoffChecks;

// Git history for a headless review, collected by Workmate Desk itself, so the reviewing assistant needs no shell.
// It goes into the prompt as data. git runs without a shell, with every setting that could run another program
// switched off (fsmonitor, hooks, external diff, textconv), never asks for a password, and never takes locks.
const { execFile } = require('child_process');
const os = require('os');

const LIMIT = 80 * 1024;
const SAFE = ['-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${os.devNull}`, '-c', 'diff.external=', '-c', 'core.pager=cat', '--no-pager'];
const COMMANDS = [
  ['Status', ['status', '--short', '--branch']],
  ['Uncommitted changes', ['diff', 'HEAD', '--stat', '--no-ext-diff', '--no-textconv']],
  ['Recent commits', ['log', '-n', '15', '--stat', '--date=short', '--format=%h %ad %an%n    %s']],
  ['Uncommitted diff', ['diff', 'HEAD', '--no-ext-diff', '--no-textconv', '--no-color']],
  ['Last commits with their diffs', ['log', '-n', '5', '-p', '--no-ext-diff', '--no-textconv', '--no-color', '--date=short', '--format=commit %h %ad %an%n    %s']],
];

const git = (folder, args, run) => new Promise((resolve) => {
  run('git', ['-C', folder, ...SAFE, ...args], { timeout: 15000, maxBuffer: 4 * LIMIT, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } },
    (error, stdout) => resolve(error ? null : String(stdout)));
});

// folder -> text (at most ~80 KB), or a line saying why there is none
async function gitEvidence(folder, { run = execFile } = {}) {
  if (!folder) return 'No folder was given, so there is no git history.';
  if ((await git(folder, ['rev-parse', '--is-inside-work-tree'], run))?.trim() !== 'true') return `${folder} isn't a git repository, so there is no git history.`;
  let text = '';
  for (const [title, args] of COMMANDS) {
    const output = await git(folder, args, run);
    const part = `## ${title}\n${output === null ? '(git failed)' : output.trim() || '(nothing)'}\n\n`;
    if (text.length + part.length > LIMIT) { text += `${part.slice(0, Math.max(0, LIMIT - text.length))}\n(cut: the rest is over ${LIMIT / 1024} KB)\n`; break; }
    text += part;
  }
  return text;
}

module.exports = { gitEvidence, SAFE };

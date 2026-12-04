// Git history for a headless review, collected by Workmate Desk itself, so the reviewing assistant needs no shell.
// It goes into the prompt as data (util/Git.js says how git is run safely on someone else's repository).
const Git = require('../util/Git');

const LIMIT = 80 * 1024;
const COMMANDS = [
  ['Status', ['status', '--short', '--branch']],
  ['Uncommitted changes', ['diff', 'HEAD', '--stat', '--no-ext-diff', '--no-textconv']],
  ['Recent commits', ['log', '-n', '15', '--stat', '--date=short', '--format=%h %ad %an%n    %s']],
  ['Uncommitted diff', ['diff', 'HEAD', '--no-ext-diff', '--no-textconv', '--no-color']],
  ['Last commits with their diffs', ['log', '-n', '5', '-p', '--no-ext-diff', '--no-textconv', '--no-color', '--date=short', '--format=commit %h %ad %an%n    %s']],
];

class GitEvidence {
  static LIMIT = LIMIT;
  // folder -> text (at most ~80 KB), or a line saying why there is none. run: execFile, replaceable in tests
  static async collect(folder, { run } = {}) {
    if (!folder) return 'No folder was given, so there is no git history.';
    const options = { maxBuffer: 4 * LIMIT, ...(run ? { run } : {}) };
    if ((await Git.run(folder, ['rev-parse', '--is-inside-work-tree'], options))?.trim() !== 'true') return `${folder} isn't a git repository, so there is no git history.`;
    let text = '';
    for (const [title, args] of COMMANDS) {
      const output = await Git.run(folder, args, options);
      const part = `## ${title}\n${output === null ? '(git failed)' : output.trim() || '(nothing)'}\n\n`;
      if (text.length + part.length > LIMIT) { text += `${part.slice(0, Math.max(0, LIMIT - text.length))}\n(cut: the rest is over ${LIMIT / 1024} KB)\n`; break; }
      text += part;
    }
    return text;
  }
}

module.exports = GitEvidence;

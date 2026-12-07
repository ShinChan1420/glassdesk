// The terminal launcher scripts and the local bridge's key check: text from Asana, pull requests and email
// ends up near a shell here, so the quoting is tested on every platform, including by actually running it.
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const TerminalLauncher = require('../src/main/services/TerminalLauncher');
const { windowsScript, posixScript, shellQuote } = TerminalLauncher;
const Secrets = require('../src/main/util/Secrets');

const hostile = `Fix "login" & reset $HOME; rm -rf / \`whoami\` 'quoted' %PATH% | more`;

test('POSIX: every argument reaches the program exactly as written, nothing is run by the shell', { skip: process.platform === 'win32' }, () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "wm it's & $folder "));
  const script = path.join(folder, 'launch.sh');
  // the "assistant" is node printing its arguments as JSON
  fs.writeFileSync(script, posixScript({ workFolder: folder, command: process.execPath, args: ['-e', 'console.log(JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(1) }))', hostile, '--model', 'opus'] }), { mode: 0o700 });
  const result = JSON.parse(execFileSync('/bin/sh', [script], { encoding: 'utf8' }));
  assert.deepStrictEqual(result.args, [hostile, '--model', 'opus']);
  assert.strictEqual(fs.realpathSync(result.cwd), fs.realpathSync(folder));
  assert.ok(!fs.existsSync(script), 'the script deletes itself');
});

test('POSIX quoting survives single quotes', () => {
  assert.strictEqual(shellQuote("it's"), `'it'\\''s'`);
});

test('Windows: % is doubled, the title loses cmd metacharacters, and a double quote is refused', () => {
  const text = windowsScript({ title: 'Task & <x> | "y" ^z %p%', workFolder: 'C:\\Docs\\100% done', command: 'C:\\claude.exe', args: ['--model', 'opus', 'Read TASK.md at 50% & go'] });
  const titleLine = text.split('\r\n').find((line) => line.startsWith('title '));
  assert.match(titleLine, /^title Workmate Desk: Task\s+x\s+y\s+z\s+p\s*$/);
  assert.doesNotMatch(titleLine, /[&|<>^%"]/);
  assert.match(text, /cd \/d "C:\\Docs\\100%% done"/);
  assert.match(text, /"C:\\claude.exe" "--model" "opus" "Read TASK.md at 50%% & go"\r\n$/);
  assert.throws(() => windowsScript({ title: 't', workFolder: 'C:\\', command: 'c.exe', args: [hostile] }), /can't pass safely/);
  assert.throws(() => windowsScript({ title: 't', workFolder: 'C:\\', command: 'c.exe', args: ['line\r\nbreak'] }), /can't pass safely/);
});

test('Windows: an npm launcher with node.exe beside it (nvm) runs the CLI script, not bare node', { skip: process.platform !== 'win32' }, () => {
  const CliRunner = require('../src/main/connector/ai/CliRunner');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-nvm-'));
  const loader = path.join(folder, 'node_modules', '@github', 'copilot', 'npm-loader.js');
  fs.mkdirSync(path.dirname(loader), { recursive: true });
  fs.writeFileSync(loader, '');
  fs.writeFileSync(path.join(folder, 'node.exe'), '');
  fs.writeFileSync(path.join(folder, 'copilot.cmd'), 'IF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\n"%_prog%"  "%dp0%\\node_modules\\@github\\copilot\\npm-loader.js" %*\r\n');
  const savedPath = process.env.PATH;
  process.env.PATH = folder;
  try {
    assert.deepStrictEqual(CliRunner.onPath('copilot'), { command: path.join(folder, 'node.exe'), prefixArguments: [loader] });
  } finally { process.env.PATH = savedPath; }
});

test('bridge key check is exact and constant-time', () => {
  assert.ok(Secrets.same('Bearer abc', 'Bearer abc'));
  assert.ok(!Secrets.same('Bearer abd', 'Bearer abc'));
  assert.ok(!Secrets.same('Bearer ab', 'Bearer abc'));
  assert.ok(!Secrets.same(undefined, 'Bearer abc'));
});

// Opens a command-line assistant (Claude Code, Codex, Copilot) in a new terminal window.
// A tiny launcher script avoids every terminal's quoting rules (Windows Terminal splits on ';' and re-quotes args).
const { spawn } = require('child_process');
const crypto = require('crypto');
const fileSystem = require('fs');
const operatingSystem = require('os');
const path = require('path');

const IS_WINDOWS = process.platform === 'win32', IS_MAC = process.platform === 'darwin';

// Inside cmd quotes only " and % are special: refuse the first (and line breaks), double the second.
function windowsArgument(text) {
  if (/["\r\n]/.test(text)) throw new Error('The assistant prompt contains a character Windows can\'t pass safely');
  return `"${text.replace(/%/g, '%%')}"`;
}
const shellQuote = (text) => `'${String(text).replace(/'/g, `'\\''`)}'`;

// The script text for each platform, exported for tests
function windowsScript({ title, workFolder, command, prefixArguments = [], args }) {
  const safeTitle = String(title).replace(/[&|<>^%"]/g, ' ');
  // cmd /k drops the quotes around a path with & in it, so the launcher starts by its plain name and changes folder itself
  return `@echo off\r\nchcp 65001>nul\r\ntitle Workmate Desk: ${safeTitle}\r\ncd /d "${workFolder.replace(/%/g, '%%')}"\r\n${[command, ...prefixArguments, ...args].map(windowsArgument).join(' ')}\r\n`;
}
function posixScript({ workFolder, command, prefixArguments = [], args }) {
  return `#!/bin/sh\nrm -f "$0"\ncd ${shellQuote(workFolder)} || exit 1\nexec ${[command, ...prefixArguments, ...args].map(shellQuote).join(' ')}\n`;
}

// scriptFolder: where the Windows launcher is written; workFolder: where the assistant runs
function openInTerminal({ command, prefixArguments = [], args, scriptFolder, workFolder, title }) {
  if (IS_WINDOWS) {
    const launcher = path.join(scriptFolder, 'launch.cmd');
    fileSystem.writeFileSync(launcher, windowsScript({ title, workFolder, command, prefixArguments, args }));
    const windowsTerminalPath = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps', 'wt.exe');
    // .\ because Windows may be set not to run programs from the current folder by bare name
    if (fileSystem.existsSync(windowsTerminalPath)) spawn(windowsTerminalPath, ['-w', 'new', '-d', scriptFolder, 'cmd', '/k', '.\\launch.cmd'], { cwd: scriptFolder, detached: true, stdio: 'ignore' }).unref();
    else spawn('cmd.exe', ['/c', 'start', 'Workmate Desk', 'cmd', '/k', '.\\launch.cmd'], { cwd: scriptFolder, detached: true, stdio: 'ignore' }).unref();
    return;
  }
  // Some terminals re-parse their -e argument as a shell line, so the script itself has a random, plain name
  // in the temp folder; the work folder and every argument only appear inside it, shell-quoted.
  const script = path.join(operatingSystem.tmpdir(), `workmate-${crypto.randomBytes(6).toString('hex')}.${IS_MAC ? 'command' : 'sh'}`); // macOS opens .command files in Terminal
  fileSystem.writeFileSync(script, posixScript({ workFolder, command, prefixArguments, args }), { mode: 0o700 });
  if (IS_MAC) { spawn('open', ['-a', 'Terminal', script], { detached: true, stdio: 'ignore' }).unref(); return; }
  // Linux: the desktop's default terminal if Debian/Ubuntu set one, else the common ones
  const terms = [['x-terminal-emulator', '-e'], ['gnome-terminal', '--'], ['konsole', '-e'], ['xfce4-terminal', '-x'], ['xterm', '-e']];
  const found = terms.find(([terminalCommand]) => (process.env.PATH || '').split(':').some((pathFolder) => pathFolder && fileSystem.existsSync(path.join(pathFolder, terminalCommand))));
  if (!found) { fileSystem.rmSync(script, { force: true }); throw new Error(`No terminal found. Open one in ${workFolder} and run ${path.basename(command)}`); }
  spawn(found[0], [found[1], script], { cwd: operatingSystem.tmpdir(), detached: true, stdio: 'ignore' }).unref();
}

module.exports = { openInTerminal, windowsScript, posixScript, shellQuote };

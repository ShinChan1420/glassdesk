// Opens a command-line assistant (Claude Code, Codex, Copilot) in a new terminal window. A tiny launcher script avoids
// every terminal's quoting rules (Windows Terminal splits on ';' and re-quotes arguments).
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Environment = require('../util/Environment');

// Linux: the desktop's default terminal if Debian/Ubuntu set one, else the common ones (with the flag that runs a file)
const LINUX_TERMINALS = [['x-terminal-emulator', '-e'], ['gnome-terminal', '--'], ['konsole', '-e'], ['xfce4-terminal', '-x'], ['xterm', '-e']];

class TerminalLauncher {
  // Inside cmd quotes only " and % are special: refuse the first (and line breaks), double the second.
  static #windowsArgument(text) {
    if (/["\r\n]/.test(text)) throw new Error('The assistant prompt contains a character Windows can\'t pass safely');
    return `"${text.replace(/%/g, '%%')}"`;
  }
  static shellQuote(text) { return `'${String(text).replace(/'/g, `'\\''`)}'`; }

  // cmd /k drops the quotes around a path with & in it, so the launcher starts by its plain name and changes folder itself
  static windowsScript({ title, workFolder, command, prefixArguments = [], args }) {
    const safeTitle = String(title).replace(/[&|<>^%"]/g, ' ');
    return `@echo off\r\nchcp 65001>nul\r\ntitle Workmate Desk: ${safeTitle}\r\ncd /d "${workFolder.replace(/%/g, '%%')}"\r\n${[command, ...prefixArguments, ...args].map((argument) => TerminalLauncher.#windowsArgument(argument)).join(' ')}\r\n`;
  }
  static posixScript({ workFolder, command, prefixArguments = [], args }) {
    return `#!/bin/sh\nrm -f "$0"\ncd ${TerminalLauncher.shellQuote(workFolder)} || exit 1\nexec ${[command, ...prefixArguments, ...args].map(TerminalLauncher.shellQuote).join(' ')}\n`;
  }

  // scriptFolder: where the Windows launcher is written; workFolder: where the assistant runs
  static open({ command, prefixArguments = [], args, scriptFolder, workFolder, title }) {
    if (Environment.isWindows) { TerminalLauncher.#openOnWindows({ command, prefixArguments, args, scriptFolder, workFolder, title }); return; }
    // Some terminals re-parse their -e argument as a shell line, so the script itself has a random, plain name in the temp
    // folder; the work folder and every argument only appear inside it, shell-quoted. macOS opens .command files in Terminal.
    const script = path.join(os.tmpdir(), `workmate-${crypto.randomBytes(6).toString('hex')}.${Environment.isMac ? 'command' : 'sh'}`);
    fs.writeFileSync(script, TerminalLauncher.posixScript({ workFolder, command, prefixArguments, args }), { mode: 0o700 });
    if (Environment.isMac) { spawn('open', ['-a', 'Terminal', script], { detached: true, stdio: 'ignore' }).unref(); return; }
    const found = LINUX_TERMINALS.find(([terminal]) => (process.env.PATH || '').split(':').some((folder) => folder && fs.existsSync(path.join(folder, terminal))));
    if (!found) { fs.rmSync(script, { force: true }); throw new Error(`No terminal found. Open one in ${workFolder} and run ${path.basename(command)}`); }
    spawn(found[0], [found[1], script], { cwd: os.tmpdir(), detached: true, stdio: 'ignore' }).unref();
  }

  static #openOnWindows({ command, prefixArguments, args, scriptFolder, workFolder, title }) {
    fs.writeFileSync(path.join(scriptFolder, 'launch.cmd'), TerminalLauncher.windowsScript({ title, workFolder, command, prefixArguments, args }));
    const windowsTerminal = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps', 'wt.exe');
    // .\ because Windows may be set not to run programs from the current folder by bare name
    if (fs.existsSync(windowsTerminal)) spawn(windowsTerminal, ['-w', 'new', '-d', scriptFolder, 'cmd', '/k', '.\\launch.cmd'], { cwd: scriptFolder, detached: true, stdio: 'ignore' }).unref();
    else spawn('cmd.exe', ['/c', 'start', 'Workmate Desk', 'cmd', '/k', '.\\launch.cmd'], { cwd: scriptFolder, detached: true, stdio: 'ignore' }).unref();
  }
}

module.exports = TerminalLauncher;

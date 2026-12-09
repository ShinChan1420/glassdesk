// Running an assistant's CLI: found on PATH without a shell, the prompt on stdin, killed on cancel or timeout,
// and (for untrusted input) in an empty temporary folder so there's nothing on disk to point it at.
const { spawn } = require('child_process');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { AiError, classify } = require('../../models/AiError');

const IS_WINDOWS = process.platform === 'win32';

class CliRunner {
  static isWindows = IS_WINDOWS;
  static pathDirectories() { return (process.env.PATH || '').split(path.delimiter).filter(Boolean); }
  static isExecutable(filePath) { try { fs.accessSync(filePath, fs.constants.X_OK); return fs.statSync(filePath).isFile(); } catch { return false; } }

  // A CLI on PATH as something spawnable without a shell: on macOS and Linux the file itself (npm's links run through
  // their #! line); on Windows the .exe, or the target behind npm's .cmd launcher.
  static onPath(name) {
    if (!IS_WINDOWS) { const executablePath = CliRunner.pathDirectories().map((directory) => path.join(directory, name)).find(CliRunner.isExecutable); return executablePath ? { command: executablePath } : null; }
    for (const directory of CliRunner.pathDirectories()) {
      const executablePath = path.join(directory, `${name}.exe`);
      if (fs.existsSync(executablePath)) return { command: executablePath };
      const shim = path.join(directory, `${name}.cmd`);
      // npm's launcher names "%dp0%\node.exe" before the script when node.exe sits beside it (nvm for Windows)
      const launcherMatch = fs.existsSync(shim) && [...fs.readFileSync(shim, 'utf8').matchAll(/"%dp0%\\([^"]+?\.(exe|js|mjs|cjs))"/gi)].find((match) => match[1].toLowerCase() !== 'node.exe');
      if (!launcherMatch || !fs.existsSync(path.join(directory, launcherMatch[1]))) continue;
      if (launcherMatch[2].toLowerCase() === 'exe') return { command: path.join(directory, launcherMatch[1]) };
      const besideNode = path.join(directory, 'node.exe');
      return { command: fs.existsSync(besideNode) ? besideNode : 'node', prefixArguments: [path.join(directory, launcherMatch[1])] };
    }
    return null;
  }

  // Runs a CLI with the prompt on stdin (too long for a Windows command line); resolves { code, out, error }.
  // A cancel or timeout on `signal` kills the process and rejects with the signal's reason.
  static run({ command, prefixArguments = [] }, cliArguments, stdin, { provider, cwd = os.tmpdir(), env = process.env, signal, timeoutMilliseconds = 3 * 60 * 1000 }) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(signal.reason); return; }
      const child = spawn(command, [...prefixArguments, ...cliArguments], { cwd, env, windowsHide: true });
      let output = '', errorOutput = '', settled = false;
      const finish = (callback) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); callback(); };
      const onAbort = () => { child.kill(); finish(() => reject(signal.reason)); };
      const timer = setTimeout(() => { child.kill(); finish(() => reject(new AiError('TIMEOUT', 'took too long', { provider }))); }, timeoutMilliseconds);
      signal?.addEventListener('abort', onAbort, { once: true });
      child.stdout.on('data', (chunk) => { output += chunk; });
      child.stderr.on('data', (chunk) => { errorOutput += chunk; });
      child.on('error', () => finish(() => reject(new AiError('MISSING', 'is not installed on this computer', { provider }))));
      child.on('close', (code) => finish(() => resolve({ code, out: output, error: errorOutput })));
      child.stdin.on('error', () => {}); // the CLI may exit before reading all of it; 'close' reports why
      child.stdin.end(stdin);
    });
  }

  // Cleanup never hides the real outcome: on Windows a just-killed CLI holds its folder for a moment (EBUSY), so removal
  // retries briefly and, if it's still busy, once more a little later.
  static async inTemporaryDirectory(callback) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'workmate-ai-'));
    const remove = () => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    try { return await callback(folder); } finally {
      try { remove(); } catch { setTimeout(() => { try { remove(); } catch {} }, 2000).unref?.(); }
    }
  }

  // every top-level JSON object in a CLI's reply, in order: models sometimes wrap the answer in prose, a code fence or an echoed schema
  static jsonObjects(text) {
    const source = String(text || ''), objects = [];
    for (let start = source.indexOf('{'); start !== -1;) {
      let depth = 0, inString = false, escaped = false, end = -1;
      for (let index = start; index < source.length && end === -1; index++) {
        const character = source[index];
        if (inString) { if (escaped) escaped = false; else if (character === '\\') escaped = true; else if (character === '"') inString = false; }
        else if (character === '"') inString = true;
        else if (character === '{') depth++;
        else if (character === '}' && --depth === 0) end = index;
      }
      let parsed;
      try { parsed = end === -1 ? undefined : JSON.parse(source.slice(start, end + 1)); } catch {}
      if (parsed && typeof parsed === 'object') { objects.push(parsed); start = source.indexOf('{', end + 1); } else start = source.indexOf('{', start + 1);
    }
    return objects;
  }

  static snippet(text) { const flat = String(text || '').replace(/\s+/g, ' ').trim(); return flat.length > 160 ? `${flat.slice(0, 160)}…` : flat; }

  static lastLine(text) { return String(text || '').trim().split('\n').pop()?.trim() || ''; }
  // a failed run -> an AiError whose code says whether it was a sign-in, quota or other problem
  static failure(provider, message) { return new AiError(classify(message), message, { provider }); }
}

module.exports = CliRunner;

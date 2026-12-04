// Starts Electron as an app. Tools built on Electron (VS Code and its extensions, for one) export
// ELECTRON_RUN_AS_NODE=1 to their child processes; inherited, it makes Electron run main.js as plain Node,
// where require('electron').app is undefined and the start fails.
const { spawn } = require('child_process');
const electron = require('electron'); // the path to the Electron binary when required from Node

const environment = { ...process.env };
delete environment.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, process.argv.slice(2), { stdio: 'inherit', env: environment });
child.on('exit', (code, signal) => process.exit(signal ? 1 : code ?? 0));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));

// Workmate Desk's entry point. Everything is put together in App.js.
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const Environment = require('./util/Environment');

Environment.useLoginShellPath();

// Where your data lives: "Workmate Desk" in the app-data folder. It was "glassdesk" before the rename and moves here
// once; if it can't be moved (something has a file in it open), it's used where it is. On Linux the key that encrypts
// it is filed under the app's name too, and nothing moves that yet, so there an existing copy keeps the old name.
// WORKMATE_DATA_DIR lets a test run beside a real copy without touching (or locking) its data.
function dataFolder() {
  if (process.env.WORKMATE_DATA_DIR) return process.env.WORKMATE_DATA_DIR;
  const appData = app.getPath('appData'), current = path.join(appData, 'Workmate Desk'), old = path.join(appData, 'glassdesk');
  if (fs.existsSync(current) || !fs.existsSync(old)) return current;
  if (process.platform === 'linux') { app.setName('glassdesk'); return old; }
  try { fs.renameSync(old, current); return current; } catch { return old; }
}
app.setPath('userData', dataFolder());

// Only one Workmate Desk at a time. A second launch must exit right here, before it starts its own local server on the
// next port and overwrites the dock's connection file.
if (!app.requestSingleInstanceLock()) app.exit(0);
else new (require('./App'))().start();

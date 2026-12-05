// Workmate Desk's entry point. Everything is put together in App.js.
const { app } = require('electron');
const path = require('path');
const Environment = require('./util/Environment');

Environment.useLoginShellPath();
// The app was called GlassDesk: keep its data folder (sign-ins, links, settings) under the new name.
// WORKMATE_DATA_DIR lets a test run beside a real copy without touching (or locking) its data.
app.setPath('userData', process.env.WORKMATE_DATA_DIR || path.join(app.getPath('appData'), 'glassdesk'));

// Only one Workmate Desk at a time. A second launch must exit right here, before it starts its own local server on the
// next port and overwrites the dock's connection file.
if (!app.requestSingleInstanceLock()) app.exit(0);
else new (require('./App'))().start();

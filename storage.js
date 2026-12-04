// Everything Workmate Desk keeps (settings, saved AI reads, window and list state) lives in one SQLite database.
// On disk the whole database is encrypted with the operating system's key store (DPAPI on Windows, Keychain on
// macOS, the keyring on Linux), so only this app, running as this user, can read it.
const fileSystem = require('fs');
const initSqlJs = require('sql.js');

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS settings (section TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS ai_reads (cache_key TEXT PRIMARY KEY, saved_at INTEGER NOT NULL, result TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS ui_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);`;

const readJson = (file) => { try { return JSON.parse(fileSystem.readFileSync(file, 'utf8')); } catch { return null; } };

// file: the database; legacy: { config, aiCache } JSON files from before SQLite, imported once and then deleted
async function open({ file, legacy = {}, encryptBytes, decryptBytes, writeDelay = 400 }) {
  const SQL = await initSqlJs();
  const existed = fileSystem.existsSync(file);
  const db = new SQL.Database(existed ? decryptBytes(fileSystem.readFileSync(file)) : undefined);
  db.run(SCHEMA);
  const rows = (sql, parameters = []) => { const statement = db.prepare(sql); statement.bind(parameters); const result = []; while (statement.step()) result.push(statement.get()); statement.free(); return result; };
  const inTransaction = (work) => { db.run('BEGIN'); try { work(); db.run('COMMIT'); } catch (error) { db.run('ROLLBACK'); throw error; } };

  // write to a temporary file first, so a crash mid-write never leaves a half-written database
  let writeTimer = null;
  function flush() {
    clearTimeout(writeTimer); writeTimer = null;
    fileSystem.writeFileSync(file + '.tmp', encryptBytes(Buffer.from(db.export())));
    fileSystem.renameSync(file + '.tmp', file);
  }
  const persist = () => { if (!writeTimer) writeTimer = setTimeout(flush, writeDelay); };

  const readSettings = () => Object.fromEntries(rows('SELECT section, value FROM settings').map(([section, value]) => [section, JSON.parse(value)]));
  function writeSettings(settings) {
    inTransaction(() => {
      db.run('DELETE FROM settings');
      for (const [section, value] of Object.entries(settings)) if (value !== undefined) db.run('INSERT INTO settings VALUES (?, ?)', [section, JSON.stringify(value)]);
    });
    persist();
  }

  const readAiReads = () => Object.fromEntries(rows('SELECT cache_key, saved_at, result FROM ai_reads').map(([cacheKey, savedAt, result]) => [cacheKey, { at: savedAt, result: JSON.parse(result) }]));
  function writeAiReads(aiReads) {
    inTransaction(() => {
      db.run('DELETE FROM ai_reads');
      for (const [cacheKey, entry] of Object.entries(aiReads)) if (entry?.result) db.run('INSERT INTO ai_reads VALUES (?, ?, ?)', [cacheKey, entry.at || Date.now(), JSON.stringify(entry.result)]);
    });
    persist();
  }

  const readUiState = () => Object.fromEntries(rows('SELECT key, value FROM ui_state'));
  function setUiState(entries) {
    inTransaction(() => {
      for (const [stateKey, value] of Object.entries(entries)) {
        if (value === null || value === undefined) db.run('DELETE FROM ui_state WHERE key = ?', [stateKey]);
        else db.run('INSERT OR REPLACE INTO ui_state VALUES (?, ?)', [stateKey, String(value)]);
      }
    });
    persist();
  }

  // first start with SQLite: bring in the old plain JSON files, save, then delete them so nothing readable is left behind
  if (!existed) {
    const legacyConfig = legacy.config && readJson(legacy.config), legacyAiCache = legacy.aiCache && readJson(legacy.aiCache);
    if (legacyConfig) writeSettings(legacyConfig);
    if (legacyAiCache) writeAiReads(legacyAiCache);
    flush();
    for (const legacyFile of Object.values(legacy)) fileSystem.rmSync(legacyFile, { force: true });
  }

  return { readSettings, writeSettings, readAiReads, writeAiReads, readUiState, setUiState, flush };
}

module.exports = { open };

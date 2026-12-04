// Everything Workmate Desk keeps (settings, saved AI reads, window and list state) lives in one SQLite database.
// On disk the whole database is encrypted with the operating system's key store (DPAPI on Windows, Keychain on
// macOS, the keyring on Linux), so only this app, running as this user, can read it.
const fileSystem = require('fs');
const initSqlJs = require('sql.js');

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS settings (section TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS ai_reads (cache_key TEXT PRIMARY KEY, saved_at INTEGER NOT NULL, result TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS ui_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS context_revisions (task_id TEXT NOT NULL, revision INTEGER NOT NULL, saved_at INTEGER NOT NULL, author TEXT NOT NULL,
    summary TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY (task_id, revision));
  CREATE TABLE IF NOT EXISTS handoffs (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, status TEXT NOT NULL, record TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS handoffs_by_task ON handoffs (task_id, created_at);`;
const CONTEXT_REVISIONS_KEPT = 50;

const readJson = (file) => {
  if (!fileSystem.existsSync(file)) return { value: null };
  const text = fileSystem.readFileSync(file, 'utf8'); // a lock or permission error stops the start and is retried next time
  try { return { value: JSON.parse(text) }; } catch (error) { return { error }; }
};

// file: the database; legacy: { config, aiCache } JSON files from before SQLite, imported once and then deleted
async function open({ file, legacy = {}, encryptBytes, decryptBytes, writeDelay = 2000 }) {
  const SQL = await initSqlJs();
  const existed = fileSystem.existsSync(file);
  const db = new SQL.Database(existed ? decryptBytes(fileSystem.readFileSync(file)) : undefined);
  db.run(SCHEMA);
  const rows = (sql, parameters = []) => { const statement = db.prepare(sql); statement.bind(parameters); const result = []; while (statement.step()) result.push(statement.get()); statement.free(); return result; };
  const inTransaction = (work) => { db.run('BEGIN'); try { work(); db.run('COMMIT'); } catch (error) { db.run('ROLLBACK'); throw error; } };

  // write to a temporary file first, so a crash mid-write never leaves a half-written database
  // each write bumps the generation; a slower background write never replaces a newer one
  let writeTimer = null, writing = Promise.resolve(), generation = 0;
  function flush() {
    clearTimeout(writeTimer); writeTimer = null; generation++;
    fileSystem.writeFileSync(file + '.tmp', encryptBytes(Buffer.from(db.export())));
    fileSystem.renameSync(file + '.tmp', file);
  }
  // off the main thread's critical path: one background write at a time, flush() on quit
  const writeInBackground = () => {
    writeTimer = null;
    const mine = ++generation, bytes = encryptBytes(Buffer.from(db.export()));
    writing = writing.then(async () => {
      if (mine !== generation) return;
      await fileSystem.promises.writeFile(file + '.bg', bytes);
      if (mine === generation) await fileSystem.promises.rename(file + '.bg', file);
    }).catch((error) => console.error('Saving data:', error.message));
  };
  const persist = () => { if (!writeTimer) writeTimer = setTimeout(writeInBackground, writeDelay); };

  // only sections whose text changed are written, and nothing at all when none did
  const written = new Map(rows('SELECT section, value FROM settings'));
  const readSettings = () => Object.fromEntries([...written].map(([section, value]) => [section, JSON.parse(value)]));
  function writeSettings(settings) {
    const changed = Object.entries(settings).filter(([, value]) => value !== undefined).map(([section, value]) => [section, JSON.stringify(value)]).filter(([section, text]) => written.get(section) !== text);
    const removed = [...written.keys()].filter((section) => settings[section] === undefined);
    if (!changed.length && !removed.length) return;
    inTransaction(() => {
      changed.forEach(([section, text]) => db.run('INSERT OR REPLACE INTO settings VALUES (?, ?)', [section, text]));
      removed.forEach((section) => db.run('DELETE FROM settings WHERE section = ?', [section]));
    });
    changed.forEach(([section, text]) => written.set(section, text));
    removed.forEach((section) => written.delete(section));
    persist();
  }

  const readAiReads = () => Object.fromEntries(rows('SELECT cache_key, saved_at, result FROM ai_reads').map(([cacheKey, savedAt, result]) => [cacheKey, { at: savedAt, result: JSON.parse(result) }]));
  function saveAiRead(cacheKey, entry) { db.run('INSERT OR REPLACE INTO ai_reads VALUES (?, ?, ?)', [cacheKey, entry.at, JSON.stringify(entry.result)]); persist(); }
  function pruneAiReads(before) { db.run('DELETE FROM ai_reads WHERE saved_at < ?', [before]); if (db.getRowsModified()) persist(); }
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

  // Task context (lib/context-model.js): every save is a new revision, so any earlier one can be restored.
  // baseRevision is the revision the change was made from; if someone else saved since, the save is refused (CONFLICT)
  // instead of overwriting their work. The newest 50 revisions per task are kept.
  const contextRow = ([revision, savedAt, author, summary, record]) => ({ revision, savedAt, author, summary, ...(record ? { record: JSON.parse(record) } : {}) });
  const contextHead = (taskId) => rows('SELECT revision, saved_at, author, summary, record FROM context_revisions WHERE task_id = ? ORDER BY revision DESC LIMIT 1', [taskId]).map(contextRow)[0] || null;
  const contextHistory = (taskId) => rows('SELECT revision, saved_at, author, summary FROM context_revisions WHERE task_id = ? ORDER BY revision DESC', [taskId]).map(contextRow);
  const contextRevision = (taskId, revision) => rows('SELECT revision, saved_at, author, summary, record FROM context_revisions WHERE task_id = ? AND revision = ?', [taskId, revision]).map(contextRow)[0] || null;
  function saveContextRevision(taskId, record, { author, summary, baseRevision, savedAt = Date.now() }) {
    const head = rows('SELECT MAX(revision) FROM context_revisions WHERE task_id = ?', [taskId])[0][0] || 0;
    if (baseRevision !== head) { const error = new Error(`This context changed since you opened it (now revision ${head}). Reload it and make your change again`); error.code = 'CONFLICT'; error.head = head; throw error; }
    const revision = head + 1;
    inTransaction(() => {
      db.run('INSERT INTO context_revisions VALUES (?, ?, ?, ?, ?, ?)', [taskId, revision, savedAt, author, summary, JSON.stringify(record)]);
      db.run('DELETE FROM context_revisions WHERE task_id = ? AND revision <= ?', [taskId, revision - CONTEXT_REVISIONS_KEPT]);
    });
    persist();
    return revision;
  }
  // read times only (a refresh that found nothing new): updated on the newest revision instead of adding one
  function touchContextHead(taskId, revision, record) {
    db.run('UPDATE context_revisions SET record = ? WHERE task_id = ? AND revision = ?', [JSON.stringify(record), taskId, revision]);
    persist();
  }

  // Handoffs (lib/handoff-service.js): one row per assignment, updated as it runs, returns and is reviewed
  const handoffRow = ([record]) => JSON.parse(record);
  function saveHandoff(record) {
    db.run('INSERT OR REPLACE INTO handoffs VALUES (?, ?, ?, ?, ?, ?)', [record.id, record.taskId, record.createdAt, record.updatedAt, record.status, JSON.stringify(record)]);
    persist();
  }
  const handoff = (id) => rows('SELECT record FROM handoffs WHERE id = ?', [id]).map(handoffRow)[0] || null;
  const handoffsFor = (taskId) => rows('SELECT record FROM handoffs WHERE task_id = ? ORDER BY created_at DESC', [taskId]).map(handoffRow);
  const handoffsWithStatus = (statuses) => rows(`SELECT record FROM handoffs WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY created_at`, statuses).map(handoffRow);

  // first start with SQLite: bring in the old plain JSON files, save, then delete them so nothing readable is left behind
  let setAside = null;
  if (!existed) {
    const legacyConfig = legacy.config ? readJson(legacy.config) : { value: null }, legacyAiCache = legacy.aiCache ? readJson(legacy.aiCache) : { value: null };
    // an unreadable config is renamed and kept for you to recover; an unreadable AI cache is only a cache
    if (legacyConfig.error) { setAside = `${legacy.config}.unreadable-${Date.now()}`; fileSystem.renameSync(legacy.config, setAside); }
    if (legacyConfig.value) writeSettings(legacyConfig.value);
    if (legacyAiCache.value) writeAiReads(legacyAiCache.value);
    flush();
  }
  // also on later starts: a crash right after the move can leave the plain files behind; a locked one waits for the next start
  for (const legacyFile of Object.values(legacy)) {
    try { fileSystem.rmSync(legacyFile, { force: true }); } catch (error) { if (!existed) throw error; console.warn('Removing old file:', error.message); }
  }

  return { readSettings, writeSettings, readAiReads, writeAiReads, saveAiRead, pruneAiReads, readUiState, setUiState, contextHead, contextHistory, contextRevision, saveContextRevision, touchContextHead, saveHandoff, handoff, handoffsFor, handoffsWithStatus, flush, setAside };
}

module.exports = { open };

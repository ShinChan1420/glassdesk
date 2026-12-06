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
  CREATE INDEX IF NOT EXISTS handoffs_by_task ON handoffs (task_id, created_at);
  CREATE TABLE IF NOT EXISTS automations (id TEXT NOT NULL, version INTEGER NOT NULL, saved_at INTEGER NOT NULL, record TEXT NOT NULL, PRIMARY KEY (id, version));
  CREATE TABLE IF NOT EXISTS automation_runs (id TEXT PRIMARY KEY, automation_id TEXT NOT NULL, idempotency_key TEXT NOT NULL UNIQUE, status TEXT NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, parent_run_id TEXT, record TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS automation_runs_by_automation ON automation_runs (automation_id, created_at);
  CREATE INDEX IF NOT EXISTS automation_runs_by_status ON automation_runs (status, created_at);
  CREATE TABLE IF NOT EXISTS automation_events (id TEXT PRIMARY KEY, dedupe_key TEXT NOT NULL UNIQUE, source TEXT NOT NULL, received_at INTEGER NOT NULL, record TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS automation_actions (key TEXT PRIMARY KEY, run_id TEXT NOT NULL, state TEXT NOT NULL, updated_at INTEGER NOT NULL, record TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS automation_actions_by_run ON automation_actions (run_id);
  CREATE TABLE IF NOT EXISTS automation_audit (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, run_id TEXT, kind TEXT NOT NULL, record TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS automation_audit_by_run ON automation_audit (run_id, seq);
  CREATE TABLE IF NOT EXISTS automation_chats (id TEXT PRIMARY KEY, updated_at INTEGER NOT NULL, record TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS automation_cursors (source TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);`;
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
  const persist = () => { if (!writeTimer) { writeTimer = setTimeout(writeInBackground, writeDelay); writeTimer.unref?.(); } }; // flush() on quit writes anything still waiting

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

  // Automations (lib/automation-*.js). Definitions: every save is a new row (id, version), so a run can always name
  // the exact version it ran. Runs: one row each; the idempotency key is unique, so the same request twice is one run.
  const json = ([record]) => JSON.parse(record);
  const placeholders = (list) => list.map(() => '?').join(',');
  function saveAutomation(definition) { db.run('INSERT INTO automations VALUES (?, ?, ?, ?)', [definition.id, definition.version, definition.savedAt, JSON.stringify(definition)]); persist(); }
  const automation = (id) => rows('SELECT record FROM automations WHERE id = ? ORDER BY version DESC LIMIT 1', [id]).map(json)[0] || null;
  const automationVersion = (id, version) => rows('SELECT record FROM automations WHERE id = ? AND version = ?', [id, version]).map(json)[0] || null;
  const automationVersions = (id) => rows('SELECT record FROM automations WHERE id = ? ORDER BY version DESC', [id]).map(json);
  const automations = () => rows('SELECT a.record FROM automations a JOIN (SELECT id, MAX(version) AS version FROM automations GROUP BY id) newest ON a.id = newest.id AND a.version = newest.version ORDER BY a.saved_at DESC').map(json);

  // a new run, or the run that already has this idempotency key: { run, created }
  function insertRun(run) {
    db.run('INSERT OR IGNORE INTO automation_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [run.id, run.automationId, run.idempotencyKey, run.status, run.createdAt, run.updatedAt, run.parentRunId || null, JSON.stringify(run)]);
    if (db.getRowsModified()) { persist(); return { run, created: true }; }
    return { run: rows('SELECT record FROM automation_runs WHERE idempotency_key = ?', [run.idempotencyKey]).map(json)[0], created: false };
  }
  function saveRun(run) {
    db.run('UPDATE automation_runs SET status = ?, updated_at = ?, record = ? WHERE id = ?', [run.status, run.updatedAt, JSON.stringify(run), run.id]);
    persist();
  }
  const automationRun = (id) => rows('SELECT record FROM automation_runs WHERE id = ?', [id]).map(json)[0] || null;
  const automationRunByKey = (key) => rows('SELECT record FROM automation_runs WHERE idempotency_key = ?', [key]).map(json)[0] || null;
  function automationRuns({ automationId = null, statuses = null, parentRunId = null, since = null, limit = 100, oldestFirst = false } = {}) {
    const where = [], parameters = [];
    if (automationId) { where.push('automation_id = ?'); parameters.push(automationId); }
    if (statuses) { where.push(`status IN (${placeholders(statuses)})`); parameters.push(...statuses); }
    if (parentRunId) { where.push('parent_run_id = ?'); parameters.push(parentRunId); }
    if (since !== null) { where.push('created_at >= ?'); parameters.push(since); }
    return rows(`SELECT record FROM automation_runs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at ${oldestFirst ? 'ASC' : 'DESC'} LIMIT ?`, [...parameters, limit]).map(json);
  }

  // events from mail, pull requests, the API...: the same source item at the same revision is stored once
  function insertEvent(event) {
    db.run('INSERT OR IGNORE INTO automation_events VALUES (?, ?, ?, ?, ?)', [event.id, event.dedupeKey, event.source, event.receivedAt, JSON.stringify(event)]);
    if (db.getRowsModified()) { persist(); return { event, created: true }; }
    return { event: rows('SELECT record FROM automation_events WHERE dedupe_key = ?', [event.dedupeKey]).map(json)[0], created: false };
  }
  const automationEvent = (id) => rows('SELECT record FROM automation_events WHERE id = ?', [id]).map(json)[0] || null;

  // external writes: recorded before they are sent, settled after (see INTENT_STATES in lib/automation-model.js)
  const actionIntent = (key) => rows('SELECT record FROM automation_actions WHERE key = ?', [key]).map(json)[0] || null;
  function saveActionIntent(intent) { db.run('INSERT OR REPLACE INTO automation_actions VALUES (?, ?, ?, ?, ?)', [intent.key, intent.runId, intent.state, intent.updatedAt, JSON.stringify(intent)]); persist(); }
  const actionIntentsFor = (runId) => rows('SELECT record FROM automation_actions WHERE run_id = ? ORDER BY updated_at', [runId]).map(json);
  const actionIntentsWithState = (states) => rows(`SELECT record FROM automation_actions WHERE state IN (${placeholders(states)}) ORDER BY updated_at`, states).map(json);

  function addAudit(entry) { db.run('INSERT INTO automation_audit (at, run_id, kind, record) VALUES (?, ?, ?, ?)', [entry.at, entry.runId || null, entry.kind, JSON.stringify(entry)]); persist(); }
  const auditFor = (runId) => rows('SELECT record FROM automation_audit WHERE run_id = ? ORDER BY seq', [runId]).map(json);
  const recentAudit = (limit = 100) => rows('SELECT record FROM automation_audit ORDER BY seq DESC LIMIT ?', [limit]).map(json);

  const automationChat = (id) => rows('SELECT record FROM automation_chats WHERE id = ?', [id]).map(json)[0] || null;
  const automationChats = () => rows('SELECT record FROM automation_chats ORDER BY updated_at DESC').map(json).map(({ id, title, updatedAt }) => ({ id, title, updatedAt }));
  function saveAutomationChat(chat) { db.run('INSERT OR REPLACE INTO automation_chats VALUES (?, ?, ?)', [chat.id, chat.updatedAt, JSON.stringify(chat)]); persist(); }

  const cursor = (source) => rows('SELECT value FROM automation_cursors WHERE source = ?', [source]).map(([value]) => JSON.parse(value))[0] ?? null;
  function setCursor(source, value, at = Date.now()) { db.run('INSERT OR REPLACE INTO automation_cursors VALUES (?, ?, ?)', [source, JSON.stringify(value), at]); persist(); }

  // finished runs (and their events, writes and audit) older than `before`; runs still open are always kept
  function pruneAutomationHistory(before) {
    inTransaction(() => {
      db.run(`DELETE FROM automation_actions WHERE run_id IN (SELECT id FROM automation_runs WHERE updated_at < ? AND status IN ('succeeded', 'failed', 'cancelled'))`, [before]);
      db.run(`DELETE FROM automation_audit WHERE at < ? AND (run_id IS NULL OR run_id NOT IN (SELECT id FROM automation_runs WHERE status NOT IN ('succeeded', 'failed', 'cancelled')))`, [before]);
      db.run(`DELETE FROM automation_runs WHERE updated_at < ? AND status IN ('succeeded', 'failed', 'cancelled')`, [before]);
      db.run('DELETE FROM automation_events WHERE received_at < ?', [before]);
    });
    persist();
  }

  // A durable checkpoint: everything so far is on disk when this returns. Used before and after external writes,
  // so a crash can never forget that a write was about to be sent.
  const checkpoint = () => flush();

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

  return { readSettings, writeSettings, readAiReads, writeAiReads, saveAiRead, pruneAiReads, readUiState, setUiState, contextHead, contextHistory, contextRevision, saveContextRevision, touchContextHead, saveHandoff, handoff, handoffsFor, handoffsWithStatus,
    saveAutomation, automation, automationVersion, automationVersions, automations, insertRun, saveRun, automationRun, automationRunByKey, automationRuns, insertEvent, automationEvent,
    actionIntent, saveActionIntent, actionIntentsFor, actionIntentsWithState, addAudit, auditFor, recentAudit, automationChat, automationChats, saveAutomationChat, cursor, setCursor, pruneAutomationHistory, checkpoint, flush, setAside };
}

module.exports = { open };

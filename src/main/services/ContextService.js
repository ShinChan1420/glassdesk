// Task context in the main process: read, refresh, edit, history, restore and export, on top of the database's
// append-only revisions (storage.js) and the rules in lib/context-model.js. main.js wires it to IPC, the handoff
// and the Claude Code connection.
const crypto = require('crypto');
const Model = require('../models/TaskContext');

function createContextService({ storage, assemble, now = () => Date.now(), newId = () => `h:${crypto.randomUUID()}` }) {
  const head = (taskId) => storage.contextHead(Model.checkTaskId(taskId));
  const stamp = (row, at = now()) => row && { revision: row.revision, savedAt: row.savedAt, author: row.author, record: row.record, assessment: Model.assess(row.record, at) };

  function get(taskId) { return stamp(head(taskId)); }

  // Re-reads the sources. Your items and dismissed suggestions are kept; a refresh that finds nothing new only
  // updates read times instead of adding a revision. A save that races another one is refused, so retry once.
  async function refresh(taskId, { codeItems = null, author = 'refresh' } = {}) {
    Model.checkTaskId(taskId);
    for (let tries = 0; ; tries++) {
      const current = head(taskId);
      const base = current?.record || Model.emptyRecord(taskId);
      const fetched = await assemble(taskId, { codeItems, previous: base });
      const at = now();
      const next = Model.merge(base, fetched, at);
      if (current && Model.sameContent(current.record, next)) { storage.touchContextHead(taskId, current.revision, next); return stamp({ ...current, record: next }, at); }
      try {
        const failed = fetched.results.filter((result) => result.source.status !== 'ok').length;
        const revision = storage.saveContextRevision(taskId, next, { author, summary: `Read ${fetched.results.length} source${fetched.results.length === 1 ? '' : 's'}${failed ? `, ${failed} failed` : ''}`, baseRevision: current?.revision || 0, savedAt: at });
        return stamp({ revision, savedAt: at, author, record: next }, at);
      } catch (error) { if (error.code !== 'CONFLICT' || tries) throw error; }
    }
  }

  // ops from lib/context-model.js applyEdits; baseRevision is the revision the person was looking at
  function edit(taskId, baseRevision, ops, { author = 'you' } = {}) {
    const current = head(taskId);
    if ((current?.revision || 0) !== baseRevision) throw new Model.ContextError('CONFLICT', `This context changed since you opened it (now revision ${current?.revision || 0}). Reload it and make your change again`, { head: current?.revision || 0 });
    const at = now();
    const next = Model.applyEdits(current?.record || Model.emptyRecord(taskId), ops, { now: at, newId });
    const summary = ops.map((operation) => ({ add: `Added to ${operation.section}`, edit: 'Edited an item', remove: 'Removed an item', confirm: 'Confirmed a suggestion' }[operation.op])).join('; ');
    const revision = storage.saveContextRevision(taskId, next, { author, summary, baseRevision, savedAt: at });
    return stamp({ revision, savedAt: at, author, record: next }, at);
  }

  const history = (taskId) => storage.contextHistory(Model.checkTaskId(taskId));

  // An old revision comes back as a new one, so restoring never loses anything either
  function restore(taskId, revision, baseRevision) {
    const old = storage.contextRevision(Model.checkTaskId(taskId), revision);
    if (!old) throw new Model.ContextError('NOT_FOUND', `Revision ${revision} isn't kept any more`);
    const at = now();
    const saved = storage.saveContextRevision(taskId, old.record, { author: 'you', summary: `Restored revision ${revision}`, baseRevision, savedAt: at });
    return stamp({ revision: saved, savedAt: at, author: 'you', record: old.record }, at);
  }

  // JSON and Markdown from one view of the record. share: what the reader may see (an agent's permissions);
  // a person's own preview passes nothing and sees everything. focus: the part one stage needs (Handoff.contextFocus).
  function exportFor(taskId, { share, focus = null } = {}) {
    const current = head(taskId);
    if (!current) throw new Model.ContextError('NOT_FOUND', 'This task has no context yet: refresh it first');
    const json = Model.view(current.record, { revision: current.revision, now: now(), focus, ...(share ? { share } : {}) });
    const safeTask = taskId.replace(/[^\w-]/g, '-');
    return { exportId: json.exportId, json, markdown: Model.markdown(json), fileName: `context-${safeTask}-r${current.revision}-${json.exportId.slice(4, 16)}.json` };
  }

  // An agent's returned work, added as attributed suggestions on top of the newest revision (never replacing anything).
  // The caller decides first whether it may be applied (see handoff conflicts); this only records it.
  function appendAgentResult(taskId, items, handoff) {
    const current = head(taskId);
    const at = now();
    const next = Model.addAgentItems(current?.record || Model.emptyRecord(taskId), items, { now: at, handoff });
    const revision = storage.saveContextRevision(taskId, next, { author: `agent:${handoff.provider}`, summary: `${handoff.stage} result from ${handoff.by} (handoff ${handoff.id})`, baseRevision: current?.revision || 0, savedAt: at });
    return stamp({ revision, savedAt: at, author: `agent:${handoff.provider}`, record: next }, at);
  }
  // A note from an assistant working through Claude Code's connection, added as its credited suggestion
  function addNote(taskId, { section, text, by = 'Claude Code' }) {
    const current = head(taskId);
    if (!current) throw new Model.ContextError('NOT_FOUND', 'This task has no context yet: open it in Workmate Desk and refresh its Context first');
    const at = now();
    const next = Model.addNote(current.record, { section, text }, { now: at, id: `a:note:${crypto.randomUUID()}`, by });
    const revision = storage.saveContextRevision(taskId, next, { author: `agent:${by}`, summary: `Note from ${by} in ${section}`, baseRevision: current.revision, savedAt: at });
    return stamp({ revision, savedAt: at, author: `agent:${by}`, record: next }, at);
  }
  // what changed in the context since a given revision (null when that revision is no longer kept)
  function changesSince(taskId, revision) {
    const current = head(taskId), old = revision ? storage.contextRevision(taskId, revision) : { record: Model.emptyRecord(taskId) };
    if (!current || !old) return null;
    return current.revision === revision ? [] : Model.diff(old.record, current.record);
  }

  return { get, refresh, edit, history, restore, exportFor, appendAgentResult, addNote, changesSince };
}

module.exports = { createContextService };

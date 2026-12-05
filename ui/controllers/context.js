// The Context panel's data: a task's shared context (lib/context-*.js in the main process), as the person sees it.
// state.context = { gid, data?: { revision, savedAt, author, record, assessment }, error?, busy?, history?, preview? }
import { state, api, render, toast, errorText, latest } from '../models/core';
import { codeForTask } from './code';

// mirrors lib/context-model.js SECTIONS and WITH_STATUS
export const SECTIONS = [
  ['goals', 'Goals'], ['acceptanceCriteria', 'Acceptance criteria'], ['constraints', 'Constraints'], ['decisions', 'Decisions'],
  ['evidence', 'Evidence'], ['progress', 'Progress'], ['artifacts', 'Artifacts'], ['verification', 'Verification'],
  ['blockers', 'Blockers'], ['nextActions', 'Next actions'],
];
export const WITH_STATUS = new Set(['acceptanceCriteria', 'blockers', 'nextActions', 'verification']);

// the code items the window has loaded for this task; only the window knows them, so it hands them over on refresh
export const codeSnapshot = (gid) => codeForTask(gid).map(({ id, host, kind, number, title, repo, url, status, updated }) => ({ id, host, kind, number, title, repo, url, status, updated }));

const current = (gid) => (state.context?.gid === gid ? state.context : null);
const keep = (gid, patch) => { state.context = { ...(current(gid) || { gid }), ...patch }; render(); };

export async function loadContext(gid) {
  const isNewest = latest('context');
  state.context = { gid, loading: true }; render();
  try { const data = await api.contextGet(gid); if (isNewest()) keep(gid, { loading: false, data }); } catch (error) { if (isNewest()) keep(gid, { loading: false, error: errorText(error) }); }
}

export async function refreshContext(gid) {
  const isNewest = latest('context');
  keep(gid, { busy: 'Reading sources…' });
  try { const data = await api.contextRefresh(gid, codeSnapshot(gid)); if (isNewest()) keep(gid, { busy: null, data, history: null, preview: null }); }
  catch (error) { if (isNewest()) { keep(gid, { busy: null }); toast(`Couldn't refresh the context: ${errorText(error)}`); } }
}

// ops: see lib/context-model.js applyEdits. A change made from an old revision is refused; then the newest is loaded.
export async function editContext(gid, ops) {
  const base = current(gid)?.data?.revision || 0;
  try { keep(gid, { data: await api.contextEdit(gid, base, ops), history: null, preview: null }); return true; } catch (error) {
    const message = errorText(error);
    toast(message);
    if (/changed since you opened it/.test(message)) loadContext(gid);
    return false;
  }
}

export async function toggleHistory(gid) {
  if (current(gid)?.history) return keep(gid, { history: null });
  try { keep(gid, { history: await api.contextHistory(gid), preview: null }); } catch (error) { toast(errorText(error)); }
}
export async function restoreRevision(gid, revision) {
  try { keep(gid, { data: await api.contextRestore(gid, revision, current(gid)?.data?.revision || 0), history: null }); toast(`Restored revision ${revision} as a new revision`); } catch (error) { toast(errorText(error)); }
}

// exactly what an agent with every permission would receive
export async function togglePreview(gid, format = 'markdown') {
  const open = current(gid)?.preview;
  if (open && open.format === format) return keep(gid, { preview: null });
  try { const exported = await api.contextExport(gid); keep(gid, { preview: { format, ...exported }, history: null }); } catch (error) { toast(errorText(error)); }
}

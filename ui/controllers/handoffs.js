// The Handoffs section of a task's panel: plan, implement and review hand-offs between assistants (lib/handoff-*.js).
// state.handoffs = { gid, list: [records], preview?: { stage, …from main }, reviewFolder? }
import { state, api, render, toast, errorText, latest } from '../models/core';
import { codeSnapshot, loadContext } from './context';
import { HandoffStatus } from '../models/statuses';

export const STAGES = [['plan', 'Plan'], ['implement', 'Implement'], ['review', 'Review']];
const current = (gid) => (state.handoffs?.gid === gid ? state.handoffs : null);
const keep = (gid, patch) => { state.handoffs = { ...(current(gid) || { gid, list: [] }), ...patch }; render(); };
const attempt = async (work, success) => { try { const result = await work(); if (success) toast(success(result)); return result; } catch (error) { toast(errorText(error)); return null; } };

export async function loadHandoffs(gid) {
  const isNewest = latest('handoffs');
  try { const list = await api.handoffList(gid); if (isNewest()) keep(gid, { list }); } catch (error) { if (isNewest()) keep(gid, { list: [], error: errorText(error) }); }
}

// a handoff changed in the main process (result arrived, rule started the next one…): reload what's on screen
if (typeof window !== 'undefined' && api?.onHandoffChanged) {
  api.onHandoffChanged((change) => {
    if (state.handoffs?.gid !== change.taskGid) return;
    loadHandoffs(change.taskGid);
    if ([HandoffStatus.RETURNED, HandoffStatus.CONFLICT].includes(change.status) && state.context?.gid === change.taskGid) loadContext(change.taskGid);
  });
}

export async function previewStage(gid, stage) {
  if (current(gid)?.preview?.stage === stage) return keep(gid, { preview: null });
  const preview = await attempt(() => api.handoffPreview(gid, stage));
  if (preview) keep(gid, { preview });
}
export async function chooseReviewFolder(gid) {
  const folder = await attempt(() => api.handoffPickFolder());
  if (folder) keep(gid, { reviewFolder: folder });
}
export async function startStage(gid, stage) {
  const record = await attempt(() => api.handoffStart(gid, stage, { codeItems: codeSnapshot(gid), reviewFolder: current(gid)?.reviewFolder || null }),
    (started) => `${started.recipient.by} ${started.status === HandoffStatus.WAITING ? 'opened in a terminal' : 'is working'} on the ${stage} stage`);
  if (record) { keep(gid, { preview: null }); loadHandoffs(gid); loadContext(gid); }
}

const refreshAfter = (gid) => (record) => { if (record) { loadHandoffs(gid); loadContext(gid); } return record; };
export const checkResult = (gid, id) => attempt(() => api.handoffCheck(id), (record) => (record.status === HandoffStatus.WAITING ? 'No RESULT.json yet' : `Result: ${record.status}`)).then(refreshAfter(gid));
export const approveNext = (gid, id) => attempt(() => api.handoffApprove(id, { codeItems: codeSnapshot(gid), reviewFolder: current(gid)?.reviewFolder || null }), (started) => `Started ${started.stage} with ${started.recipient.by}`).then(refreshAfter(gid));
export const declineNext = (gid, id) => attempt(() => api.handoffDecline(id)).then(refreshAfter(gid));
export const resolveConflict = (gid, id, decision) => attempt(() => api.handoffResolve(id, decision), () => (decision === 'apply' ? 'Added to the context beside your changes' : 'Dropped')).then(refreshAfter(gid));
export const inspectHandoff = (gid, id, decision) => attempt(() => api.handoffInspect(id, decision, '')).then(refreshAfter(gid));
export const cancelHandoff = (gid, id) => attempt(() => api.handoffCancel(id), () => 'Cancelled').then(refreshAfter(gid));
export const openHandoffFolder = (id) => attempt(() => api.handoffOpen(id));

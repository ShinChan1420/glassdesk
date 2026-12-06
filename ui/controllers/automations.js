// Settings → Automations: definitions, preview and test, what's waiting for you, and run history (lib/automation-*.js
// in the main process does the work and checks everything again).
// state.automations = { list, settings, meta, editing, form, preview, runs, detail, filter }
import { state, api, render, toast, errorText } from '../models/core';
import { RunStatus } from '../models/statuses';

const current = () => state.automations || {};
const keep = (patch) => { state.automations = { ...current(), ...patch }; render(); };
const attempt = async (work, success) => { try { const result = await work(); if (success) toast(typeof success === 'function' ? success(result) : success); return result; } catch (error) { toast(errorText(error)); return null; } };

export async function loadAutomations() {
  const [loaded, runs, triggers, keys, upcoming, attention, secrets] = await Promise.all([attempt(() => api.automations()), attempt(() => api.automationRuns({ automationId: current().filter || null, limit: 60 })),
    attempt(() => api.automationTriggerInfo()), attempt(() => api.automationKeys()), attempt(() => api.automationUpcoming()), attempt(() => api.automationAttention()), attempt(() => api.automationSecrets())]);
  if (loaded) keep({ list: loaded.automations, settings: loaded.settings, meta: { ...loaded, triggers: triggers || {} }, runs: Array.isArray(runs) ? runs : [], keys: Array.isArray(keys) ? keys : [], secrets: Array.isArray(secrets) ? secrets : [], upcoming: Array.isArray(upcoming) ? upcoming : [], attention: attention || { runs: [], problems: [] } });
  if (current().detail?.id) openRun(current().detail.id);
}

// live: a run moved on, an approval is waiting, a definition changed
if (typeof window !== 'undefined' && api?.onAutomationChanged) {
  let queued = null;
  api.onAutomationChanged((change) => {
    // a failure or a refusal is said out loud wherever you are in the app, not only on the Automations page
    if (change.kind === 'problem') toast(`Automation didn't start: ${change.why}`);
    if (change.kind === 'run' && !change.test && (change.status === RunStatus.FAILED || (change.status === RunStatus.CANCELLED && !change.byYou))) toast(`${change.name}: ${change.status === RunStatus.FAILED ? 'failed' : 'stopped'}. ${change.error || ''} (Settings → Automations)`);
    if (state.automations && !queued) queued = setTimeout(() => { queued = null; loadAutomations(); }, 150);
  });
}

// ---------- definitions ----------
export const newAutomation = () => keep({ editing: 'new', draft: JSON.parse(JSON.stringify(current().meta?.blank || {})) });
export const editAutomation = (definition) => keep({ editing: definition.id, draft: JSON.parse(JSON.stringify(definition)) });
export const changeDraft = (patch) => keep({ draft: { ...current().draft, ...patch } });
export const closeEditor = () => keep({ editing: null, draft: null });
export async function saveDraft() {
  const saved = await attempt(() => api.automationSave(current().draft), (definition) => `Saved "${definition.name}" (version ${definition.version})`);
  if (saved) { keep({ editing: null, draft: null, selected: saved.id }); loadAutomations(); }
}
export const setEnabled = (id, enabled) => attempt(() => api.automationEnable(id, enabled), (definition) => `${definition.name} is ${definition.enabled ? 'on' : 'off'}`).then(loadAutomations);
export const removeAutomation = (id) => attempt(() => api.automationRemove(id), 'Deleted').then(loadAutomations);
export const setUnattended = (enabled) => attempt(() => api.automationUnattended(enabled), enabled ? 'Unattended starts are on' : 'Unattended starts are off').then(loadAutomations);
export const stopAll = () => attempt(() => api.automationStopAll(), (result) => `Stopped ${result.stopped} run${result.stopped === 1 ? '' : 's'}; nothing new starts until you resume`).then(loadAutomations);
export const resumeAll = () => attempt(() => api.automationResumeAll(), 'Automations resumed').then(loadAutomations);

// ---------- preview, test, run ----------
export const selectAutomation = (id) => keep({ selected: id, inputs: {}, preview: null, tested: null });
export const setInput = (name, value) => keep({ inputs: { ...current().inputs, [name]: value } });
// the window's text fields, typed as each input expects
function typedInputs(definition) {
  const values = {};
  for (const input of definition.inputs) {
    const raw = current().inputs?.[input.name];
    if (raw === undefined || raw === '') continue;
    values[input.name] = input.type === 'number' ? Number(raw) : input.type === 'boolean' ? raw === true || raw === 'true' : String(raw).trim();
  }
  return values;
}
const selected = () => current().list?.find((definition) => definition.id === current().selected);
export async function previewSelected() {
  const definition = selected();
  const preview = definition && await attempt(() => api.automationPreview(definition.id, typedInputs(definition)));
  if (preview) keep({ preview, tested: null });
}
export async function testSelected(runAi) {
  const definition = selected();
  const tested = definition && await attempt(() => api.automationTest(definition.id, typedInputs(definition), { runAi }));
  if (!tested) return;
  if (!tested.matched) { keep({ tested: { failed: tested.failed } }); return; }
  keep({ tested: { runId: tested.run.id }, preview: null });
  loadAutomations();
  openRun(tested.run.id);
}
export async function runSelected() {
  const definition = selected();
  const run = definition && await attempt(() => api.automationStart(definition.id, typedInputs(definition)), `${definition?.name} started`);
  if (run) { loadAutomations(); openRun(run.id); }
}

// ---------- runs ----------
export async function openRun(id) {
  const detail = await attempt(() => api.automationRun(id));
  if (!detail) return;
  // what could follow it, once it has a completion record
  const followers = detail.completion && detail.completion.status !== 'waiting' ? await attempt(() => api.automationFollowers(id)) : [];
  keep({ detail: { ...detail, followers: followers || [] } });
}
// you hand a finished run's task to another automation, having seen its completion record
export async function startAfter(runId, automationId) {
  const run = await attempt(() => api.automationStartAfter(runId, automationId), (started) => `Started ${started.name}`);
  if (run) { loadAutomations(); openRun(run.id); }
}
export const closeRun = () => keep({ detail: null });
export const filterRuns = (automationId) => { keep({ filter: automationId || null }); loadAutomations(); };
const after = (work, success) => attempt(work, success).then(() => loadAutomations());
// the hash of the payload you were shown goes back with your yes: if it changed meanwhile, nothing is approved
export const approve = (run, step) => after(() => api.automationApprove(run.id, step, run.approvals[step].payloadHash), 'Approved');
export const decline = (run, step) => after(() => api.automationDecline(run.id, step), 'Declined');
export const cancelRun = (id) => after(() => api.automationCancel(id), 'Cancelled');
export const reconcile = (id, decision) => after(() => api.automationReconcile(id, decision), { check: 'Checked with the service', confirmed: 'Marked as done', retry: 'Sending it again', cancel: 'Cancelled' }[decision]);

// ---------- local API keys ----------
// the token comes back once; it's kept on screen until you close it, and never stored by the window
export async function createKey(name, automationIds) {
  const made = await attempt(() => api.automationKeyCreate(name, automationIds), 'Key made: copy it now, it won\'t be shown again');
  if (made) { keep({ newToken: made.token }); loadAutomations(); }
}
export const forgetToken = () => keep({ newToken: null });
// keys for API steps: only their names come back to the window
export async function saveSecret(name, value) {
  const secrets = await attempt(() => api.automationSecretSet(name, value), `Key ${name} saved`);
  if (secrets) keep({ secrets });
  return !!secrets;
}
export async function removeSecret(name) {
  const secrets = await attempt(() => api.automationSecretRemove(name), `Key ${name} removed`);
  if (secrets) keep({ secrets });
}
export const revokeKey = (id) => attempt(() => api.automationKeyRevoke(id), 'Key revoked: its runs that haven\'t finished stop').then(loadAutomations);

// ---------- failures ----------
export const retryRun = (id) => after(() => api.automationRetry(id), 'Retrying from the step that failed (finished steps and confirmed changes aren\'t repeated)');
export const acknowledgeRun = (id) => after(() => api.automationAcknowledge(id), 'Dismissed');
export const dismissProblems = () => after(() => api.automationDismissProblems(), 'Dismissed');

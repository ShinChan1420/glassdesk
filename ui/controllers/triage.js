// Triage: urgency scores, email-to-task links and AI reads of email.
// Split out of data.js by feature; functions still change `state` and then call render() (see core.js).
/* eslint-disable no-unused-vars */
import Urgency from '../models/urgency';
import Sources from '../models/sources';
import { codeOn, loadCode } from './code';
import { loadMilestones } from '../models/milestones';
import { state, api, render, toast, store, loadStore, errorText, decodeEntities, htmlToText, hue, initials, pool, DAY, key, allTasks, taskById, isJira, accountOf, primaryGoogle, providerName } from '../models/core';
import { GMAIL, GRAPH, GCAL, escapeHtml } from '../api/endpoints';
import { loadAll } from './boot';
import { eventStart } from './calendar';
import { heads, isNoise, loadBody } from './mail';

// ---------- urgency, linking, AI ----------
export const aiKey = (email) => `${email.key}:${email.id}`; // account + thread + newest message: a new reply means a fresh read
export const linkedTasks = (email) => (state.links[email.key] || []).map(taskById).filter(Boolean);

function relatedTasks(email) {
  const tasksByGid = new Map();
  linkedTasks(email).forEach((task) => tasksByGid.set(task.gid, task));
  (state.ai[aiKey(email)]?.suggestions || []).filter((suggestion) => suggestion.confidence === 'high').forEach((suggestion) => { const task = taskById(suggestion.task_gid); if (task) tasksByGid.set(task.gid, task); });
  if (Urgency.isAsanaNotification(email.from)) Urgency.matchTasks(email, state.tasks).forEach((task) => tasksByGid.set(task.gid, task));
  return [...tasksByGid.values()];
}

// emails per task gid (linked or related), rebuilt by rescore: matching every task against every email per redraw is too slow
let mailsByTask = new Map();
export const threadsForTask = (gid) => mailsByTask.get(gid) || [];

// call after emails, links, AI reads, urgency rules or tasks change
export function rescore() {
  const now = new Date();
  const soon = new Set();
  for (const calendarEvent of state.events) {
    const startsAt = eventStart(calendarEvent);
    if (startsAt > now && startsAt - now < DAY) (calendarEvent.attendees || []).forEach((attendee) => !attendee.self && soon.add(attendee.email.toLowerCase()));
  }
  const byTask = new Map();
  for (const email of state.emails) {
    const related = relatedTasks(email);
    const auto = Urgency.scoreEmail(email, { linkedTasks: related, meetingSoonWith: soon, ai: state.ai[aiKey(email)], now });
    email.urgency = Urgency.applyOverride(auto, state.urgencyOverrides.threads[email.key], state.urgencyOverrides.senders[email.fromAddress]);
    for (const gid of new Set([...(state.links[email.key] || []), ...related.map((task) => task.gid)])) byTask.set(gid, [...(byTask.get(gid) || []), email]);
  }
  mailsByTask = byTask;
}

const signalGids = () => new Set([...Object.values(state.links).flat(), ...mailsByTask.keys()]);

// tasks worth attention now (Focus pane, Priority tab, widget), most pressing first
export function rankedTasks(maxRank = 9) {
  const linked = signalGids(), now = new Date(), farFuture = 8.64e15;
  return allTasks().map((task) => ({ task, signal: Urgency.taskSignal(task, linked, now, state.urgencyOverrides.tasks?.[task.gid]), due: +(Urgency.dueDate(task) || farFuture) }))
    .filter((ranked) => maxRank >= 9 || (ranked.signal.signal && ranked.signal.rank <= maxRank))
    .sort((firstRanked, secondRanked) => firstRanked.signal.rank - secondRanked.signal.rank || firstRanked.due - secondRanked.due);
}
export const attentionMail = () => heads(state.emails).filter((email) => email.urgency && email.urgency.level !== 'normal' && !isNoise(email)).sort((firstEmail, secondEmail) => secondEmail.urgency.score - firstEmail.urgency.score);

export async function setLinks(threadKey, gids) {
  state.links = await api.setLinks(threadKey, gids);
  rescore(); render();
}

export async function setUrgency(kind, itemKey, level) {
  state.urgencyOverrides = await api.setUrgency(kind, itemKey, level);
  rescore(); render();
}

// What a saved AI read was judged against: the due dates of the tasks it concerns (linked, or suggested with
// high or medium confidence). Urgency depends on them and on today's date, so a read goes stale when either moves.
export function aiFingerprint(email, result) {
  const gids = new Set([...(state.links[email.key] || []), ...(result?.suggestions || []).filter((suggestion) => suggestion.confidence !== 'low').map((suggestion) => suggestion.task_gid)]);
  return [...gids].sort().map((gid) => { const task = taskById(gid); return `${gid}:${task ? task.due_at || task.due_on || '-' : 'gone'}`; }).join(',');
}
// A new day only matters for mail that asks something of you; a newsletter read stays good.
export function aiStale(email, result) {
  if (!result) return false;
  const asksSomething = result.urgency !== 'low' && result.action_needed && result.action_needed !== 'None';
  return (asksSomething && result.readOn !== new Date().toDateString()) || (result.fingerprint ?? '') !== aiFingerprint(email, result);
}

// trigger 'auto' (opening an email, or pre-reading new mail) only runs when email triage is set to automatic;
// 'manual' is the Analyse / Analyse again button. A stale saved read is read again instead of reused.
export async function analyze(email, force = false, trigger = 'manual') {
  const analysisKey = aiKey(email), current = state.ai[analysisKey];
  const stale = aiStale(email, current);
  if (!state.config.ai.connected || state.aiPending.has(analysisKey) || (!force && current && !stale)) return;
  if (trigger === 'auto' && !state.config.ai.autoTriage) return;
  state.aiPending.add(analysisKey); delete state.aiErrors[analysisKey];
  render();
  try {
    const body = await loadBody(email);
    // ponytail: AI sees the 150 most time-relevant tasks, not all of them, to keep each call small
    const farFuture = 8.64e15;
    const aiTasks = allTasks().sort((firstTask, secondTask) => (Urgency.dueDate(firstTask) || farFuture) - (Urgency.dueDate(secondTask) || farFuture)).slice(0, 150);
    let result = await api.analyze({
      email: { from: email.from, date: email.date.toString(), subject: email.subject, body: body.text },
      tasks: aiTasks, today: new Date().toDateString(), cacheKey: analysisKey, force: force || stale, trigger,
    });
    const fingerprint = aiFingerprint(email, result);
    if (result.fingerprint !== fingerprint) { result = { ...result, fingerprint }; api.aiSave(analysisKey, result); }
    state.ai[analysisKey] = result;
  } catch (error) {
    const message = errorText(error);
    if (/^Cancelled$/.test(message)) toast('Stopped reading this email'); else state.aiErrors[analysisKey] = message;
  }
  state.aiPending.delete(analysisKey);
  rescore(); render();
}
export const cancelAnalysis = (email) => api.aiCancel(aiKey(email));

// AI pre-reads the newest unread emails so urgency is known before you open them (only when triage is automatic).
export function backgroundAnalyze() {
  if (!state.config.ai.connected || !state.config.ai.autoTriage) return;
  const todo = heads(state.emails).filter((email) => email.labelIds.includes('UNREAD') && !state.ai[aiKey(email)] && !isNoise(email)
    && !email.labelIds.some((label) => /CATEGORY_(PROMOTIONS|SOCIAL|FORUMS)/.test(label))).slice(0, 8);
  pool(todo, state.config.ai.cli ? 1 : 2, (email) => analyze(email, false, 'auto')); // one local AI process at a time keeps the PC light
}

// leave Settings for the tab you opened it from (first-run setup lands on Mail)
export function leaveSetup() {
  state.view = state.backTo || 'mail'; state.fromSettings = false;
  render(); loadAll();
}

export async function setMuted(list) { state.muted = await api.setFilters(list); render(); }

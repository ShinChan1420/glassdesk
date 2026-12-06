// Triage: urgency scores, email-to-task links and AI reads of email.
// Split out of data.js by feature; functions still change `state` and then call render() (see core.js).
import Urgency from '../models/urgency';
import { state, api, render, toast, errorText, pool, DAY, allTasks, taskById, update, setKey, dropKey, tasksOn } from '../models/core';
import { eventStart } from './calendar';
import { aiKey, heads, isNoise, loadBody } from './mail';
import { listeners, mailChanged, analyzeRequested } from '../models/store';
import { categorySetup, aiSkipped, aiReadingOf, aiReadOf, inInbox } from './categories';

// ---------- urgency, linking, AI ----------
export const linkedTasks = (email) => (state.links[email.key] || []).map(taskById).filter(Boolean);

function relatedTasks(email) {
  const tasksByGid = new Map();
  linkedTasks(email).forEach((task) => tasksByGid.set(task.gid, task));
  (aiReadOf(email)?.suggestions || []).filter((suggestion) => suggestion.confidence === 'high').forEach((suggestion) => { const task = taskById(suggestion.task_gid); if (task) tasksByGid.set(task.gid, task); });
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
    const auto = Urgency.scoreEmail(email, { linkedTasks: related, meetingSoonWith: soon, ai: aiReadOf(email), now });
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
// conversations that need you: above normal urgency, not muted, and not in a category you keep away from the AI (Ad)
export const attentionMail = () => heads(state.emails).filter((email) => email.urgency && email.urgency.level !== 'normal' && !isNoise(email) && !aiSkipped(email) && inInbox(email)).sort((firstEmail, secondEmail) => secondEmail.urgency.score - firstEmail.urgency.score);

// One priority list: tasks and email conversations together. Now: overdue tasks, tasks due by tomorrow and urgent
// conversations; Soon: tasks due this week and high-priority conversations. -> [{ kind, tier, ... }]
export function priorityItems() {
  const tasks = tasksOn() ? rankedTasks(3).map((ranked) => ({ kind: 'task', key: `task:${ranked.task.gid}`, tier: ranked.signal.rank <= 2 ? 0 : 1, order: ranked.signal.rank, ranked })) : [];
  const mails = attentionMail().filter((email) => ['urgent', 'high'].includes(email.urgency.level))
    .map((email) => ({ kind: 'mail', key: `mail:${email.key}`, tier: email.urgency.level === 'urgent' ? 0 : 1, order: -email.urgency.score, email }));
  return [...tasks, ...mails].sort((first, second) => first.tier - second.tier || (first.kind === second.kind ? first.order - second.order : first.kind === 'task' ? -1 : 1));
}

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
  if (trigger !== 'manual' && aiSkipped(email)) return; // no tokens on mail you keep away from the AI (Ad); a read you ask for still happens
  update('aiPending', (pending) => { pending.add(analysisKey); }); dropKey('aiErrors', analysisKey);
  render();
  try {
    const body = await loadBody(email);
    // ponytail: AI sees the 150 most time-relevant tasks, not all of them, to keep each call small
    const farFuture = 8.64e15;
    const aiTasks = allTasks().sort((firstTask, secondTask) => (Urgency.dueDate(firstTask) || farFuture) - (Urgency.dueDate(secondTask) || farFuture)).slice(0, 150);
    let result = await api.analyze({
      email: { from: email.from, date: email.date.toString(), subject: email.subject, body: body.text },
      tasks: aiTasks, today: new Date().toDateString(), cacheKey: analysisKey, force: force || stale, trigger,
      categories: categorySetup().useAi ? categorySetup().categories : [], // the AI says which of yours fits; rules still come first
    });
    const fingerprint = aiFingerprint(email, result);
    if (result.fingerprint !== fingerprint) { result = { ...result, fingerprint }; api.aiSave(analysisKey, result); }
    setKey('ai', analysisKey, result);
  } catch (error) {
    const message = errorText(error);
    if (/^Cancelled$/.test(message)) toast('Stopped reading this email'); else setKey('aiErrors', analysisKey, message);
  }
  update('aiPending', (pending) => { pending.delete(analysisKey); });
  rescore(); render();
}
export const cancelAnalysis = (email) => api.aiCancel(aiKey(email));

// AI pre-reads the newest unread emails so urgency is known before you open them (only when triage is automatic).
export function backgroundAnalyze() {
  if (!state.config.ai.connected || !state.config.ai.autoTriage) return;
  // what your AI reading rules ask for; otherwise not bulk mail (promotions, social, forums)
  const wanted = (email) => { const reading = aiReadingOf(email); return reading.read && (!!reading.rule || !email.labelIds.some((label) => /CATEGORY_(PROMOTIONS|SOCIAL|FORUMS)/.test(label))); };
  const todo = heads(state.emails).filter((email) => email.labelIds.includes('UNREAD') && !state.ai[aiKey(email)] && !isNoise(email) && wanted(email)).slice(0, 8);
  pool(todo, state.config.ai.cli ? 1 : 2, (email) => analyze(email, false, 'auto')); // one local AI process at a time keeps the PC light
}


export async function setMuted(list) { state.muted = await api.setFilters(list); render(); }

// mail.js says when mail changed or should be read; triage answers (store.js: the listener middleware)
listeners.startListening({ actionCreator: mailChanged, effect: () => rescore() });
listeners.startListening({ actionCreator: analyzeRequested, effect: ({ payload }) => analyze(payload.email, payload.force, payload.mode) });

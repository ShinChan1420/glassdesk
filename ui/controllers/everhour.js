// Everhour: the running timer and time logged per task.
// Split out of data.js by feature; functions still change `state` and then call render() (see core.js).
/* eslint-disable no-unused-vars */
import Urgency from '../models/urgency';
import Sources from '../models/sources';
import { codeOn, loadCode } from './code';
import { loadMilestones } from '../models/milestones';
import { state, api, render, toast, store, loadStore, errorText, decodeEntities, htmlToText, hue, initials, pool, DAY, key, allTasks, taskById, isJira, accountOf, primaryGoogle, providerName } from '../models/core';
import { GMAIL, GRAPH, GCAL, escapeHtml } from '../api/endpoints';


// ---------- Everhour timer ----------
// Asana tasks are known to Everhour as "as:<asana gid>"
export const timerGid = () => (state.timer?.task?.id?.startsWith('as:') ? state.timer.task.id.slice(3) : null);
// Everhour's clock = time already logged on the task today (`today`, excludes the running session)
// + the running session (`duration`), counting on from when we fetched it.
export const elapsed = () => (state.timer ? (state.timer.today || 0) + (state.timer.duration || 0) + Math.floor((Date.now() - state.timer.at) / 1000) : 0);
export const formatClock = (seconds) => [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60].map((value) => String(value).padStart(2, '0')).join(':');
export const formatDuration = (seconds) => { const hours = Math.floor(seconds / 3600), minutes = Math.floor((seconds % 3600) / 60); return hours ? `${hours}h ${String(minutes).padStart(2, '0')}m` : `${minutes}m`; };
const everhourErrorText = (error) => (errorText(error) === 'NOT_IN_EVERHOUR' ? "This task isn't in Everhour yet. Connect its Asana project in Everhour first." : errorText(error));

export async function loadTimer() {
  if (!state.config.everhour?.connected) { state.timer = null; return; }
  const timer = await api.everhour('/timers/current');
  state.timer = timer?.status === 'active' ? { ...timer, at: Date.now() } : null;
}

export async function loadTaskTime(gid) {
  if (!state.config.everhour?.connected) return;
  try { state.everhourTime[gid] = (await api.everhour(`/tasks/as:${gid}`)).time?.total || 0; } catch { state.everhourTime[gid] = null; }
  render();
}

export async function startTimer(gid) {
  try { state.timer = { ...(await api.everhour('/timers', { method: 'POST', body: JSON.stringify({ task: `as:${gid}` }) })), at: Date.now() }; }
  catch (error) { throw new Error(everhourErrorText(error)); }
  render();
}

export async function stopTimer() {
  const gid = timerGid();
  try { await api.everhour('/timers/current', { method: 'DELETE' }); } catch (error) { toast(everhourErrorText(error)); return; }
  state.timer = null; render();
  if (gid) loadTaskTime(gid);
  toast('Timer stopped, time saved to Everhour');
}

// every typed word must appear in the task name or its project names (any order, any case)
export function matchesQuery(task, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const searchText = `${task.name} ${(task.projects || []).map((project) => project.name).join(' ')}`.toLowerCase();
  return words.every((word) => searchText.includes(word));
}

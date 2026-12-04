// Calendar: Google Calendar events, hidden events and routine meetings.
// Split out of data.js by feature; functions still change `state` and then call render() (see core.js).
/* eslint-disable no-unused-vars */
import Urgency from '../models/urgency';
import Sources from '../models/sources';
import { codeOn, loadCode } from './code';
import { loadMilestones } from '../models/milestones';
import { state, api, render, toast, store, loadStore, errorText, decodeEntities, htmlToText, hue, initials, pool, DAY, key, allTasks, taskById, isJira, accountOf, primaryGoogle, providerName } from '../models/core';
import { GMAIL, GRAPH, GCAL, escapeHtml } from '../api/endpoints';


// ---------- calendar ----------
export const eventStart = (calendarEvent) => new Date(calendarEvent.start.dateTime || calendarEvent.start.date + 'T00:00:00');
export const eventEnd = (calendarEvent) => new Date(calendarEvent.end.dateTime || calendarEvent.end.date + 'T00:00:00');
export const declined = (calendarEvent) => calendarEvent.attendees?.some((attendee) => attendee.self && attendee.responseStatus === 'declined');
// events hidden in Workmate Desk (by single event or whole recurring series); Google Calendar is never changed
export const isHiddenEvent = (calendarEvent) => state.hiddenEvents.ids.includes(calendarEvent.id) || (!!calendarEvent.recurringEventId && state.hiddenEvents.series.includes(calendarEvent.recurringEventId));
// hiding a task only takes it off the calendar
export const isHiddenTask = (gid) => (state.hiddenTasks || []).includes(gid);
export function hideTask(gid, hidden) {
  state.hiddenTasks = hidden ? [...new Set([...(state.hiddenTasks || []), gid])] : (state.hiddenTasks || []).filter((hiddenGid) => hiddenGid !== gid);
  store.set('hiddenTasks', state.hiddenTasks); state.calendarItem = null; render();
  toast(hidden ? 'Task hidden on the calendar. Hidden (N) shows it again.' : 'Task shown on the calendar again');
}

export function setHidden(patch, message) {
  state.hiddenEvents = { ...state.hiddenEvents, ...patch };
  store.set('hiddenEvents', state.hiddenEvents);
  if (!state.showHidden) state.calendarItem = null;
  render(); toast(message);
}

export function calendarGrid(month) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const lead = (first.getDay() + 6) % 7; // Monday first
  return Array.from({ length: 42 }, (_, index) => new Date(first.getFullYear(), first.getMonth(), 1 - lead + index));
}

function calendarRange() {
  const grid = calendarGrid(state.calendarMonth);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const from = new Date(Math.min(grid[0], today));
  const to = new Date(Math.max(+grid[41] + DAY, +today + 3 * DAY));
  return [from, to];
}

export async function loadEvents() {
  const account = primaryGoogle();
  if (!account) { state.events = []; return; }
  const [from, to] = calendarRange();
  const response = await api.mail(account.id, `${GCAL}?singleEvents=true&orderBy=startTime&maxResults=250&timeMin=${from.toISOString()}&timeMax=${to.toISOString()}`);
  state.events = (response.items || []).filter((calendarEvent) => calendarEvent.status !== 'cancelled');
}

export async function setCalendarMonth(month, day) {
  state.calendarMonth = month; if (day) state.calendarDay = day;
  render();
  await loadEvents().catch((error) => toast(errorText(error)));
  render();
}

const localDate = (dateText) => { const [year, month, day] = dateText.split('-').map(Number); return new Date(year, month - 1, day); };
export const startOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
// tasks that run over several days: drawn as one bar from start to due
export const rangeTasks = () => (state.showRanges ? allTasks() : []).filter((task) => (state.showHidden || !isHiddenTask(task.gid)) && task.start_on && Urgency.dueDate(task) && localDate(task.start_on) < startOfDay(Urgency.dueDate(task)))
  .map((task) => ({ task, start: localDate(task.start_on), end: startOfDay(Urgency.dueDate(task)) }));
export function itemsByDay() {
  const itemsByDayKey = new Map();
  const addItem = (dayKey, item) => { if (!itemsByDayKey.has(dayKey)) itemsByDayKey.set(dayKey, []); itemsByDayKey.get(dayKey).push(item); };
  for (const calendarEvent of state.events) {
    if (!state.showRoutine && calendarEvent.recurringEventId) continue; // routine = instance of a recurring series
    if (!state.showHidden && isHiddenEvent(calendarEvent)) continue; // hidden by you in Workmate Desk only
    const allDay = !!calendarEvent.start.date;
    if (allDay) for (let day = eventStart(calendarEvent); day < eventEnd(calendarEvent); day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)) addItem(key(day), { kind: 'event', id: calendarEvent.id, calendarEvent, allDay, sort: -1 });
    else addItem(key(eventStart(calendarEvent)), { kind: 'event', id: calendarEvent.id, calendarEvent, allDay, sort: +eventStart(calendarEvent) });
  }
  for (const task of allTasks()) {
    const dueDate = Urgency.dueDate(task);
    if (!dueDate || (!state.showHidden && isHiddenTask(task.gid))) continue;
    addItem(key(dueDate), { kind: 'task', id: task.gid, task, sort: task.due_at ? +dueDate : Infinity });
  }
  if (state.milestones) for (const milestone of state.milestones.list) if (milestone.due) addItem(milestone.due, { kind: 'milestone', id: milestone.id, milestone, sort: -2 });
  itemsByDayKey.forEach((dayItems) => dayItems.sort((firstItem, secondItem) => firstItem.sort - secondItem.sort));
  return itemsByDayKey;
}

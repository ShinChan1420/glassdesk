import { useState, useSyncExternalStore } from 'react';
import Urgency from './urgency';
// window.api comes from preload.js; in a plain browser (npm run dev:ui) a fake one with sample data stands in, never in a build
export const api = window.api || (process.env.NODE_ENV !== 'production' ? require('../api/devApi').default : undefined);

export const DAY = 86400000;

const rawState = {
  config: null, ui: {}, view: 'mail', fromSettings: false,
  emails: [], tasks: [], events: [], links: {}, urgencyOverrides: { threads: {}, senders: {} }, muted: [], mailNext: {}, accountFilter: '', mailDays: 14, mailMax: 100,
  jira: [], code: { view: 'pr', items: [], sources: {}, unread: new Set(), selection: null, detail: null, query: '', loaded: false }, cases: { list: [], query: '', scope: 'mine', selection: null, detail: null, form: null, meta: null, ownerQuery: '', owners: [] },
  timer: null, everhourTime: {}, sections: {}, attachments: {}, files: [], drafts: {}, completing: new Set(), taskQuery: '', boardOpened: false, defaultBoard: null, userTaskList: null, mySections: [], boards: [], boardSource: 'my', board: null, taskSelection: null, taskDetail: null, lastLoad: 0, teamView: false, doneView: false, done: null,
  selection: null, bodies: {}, ai: {}, aiPending: new Set(), aiErrors: {},
  filter: 'all', query: '', showNoise: false, loading: false,
  calendarMonth: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  calendarDay: null, calendarItem: null, showRoutine: true, showHidden: false, hiddenEvents: { ids: [], series: [] },
  toast: '', toastOn: false, closeAsk: false, lightbox: null,
};

// state is mutable, like the old renderer: change it, then render() redraws from the top.
// Two safety nets: assigning any top-level field (state.view = …) schedules a redraw by itself, so a forgotten
// render() can't leave the screen stale, and many changes in one tick still draw once. Changes inside a field
// (state.code.items.push(…)) still need render(), as before.
let version = 0, redrawQueued = false;
const subscribers = new Set();
export function render() { version++; subscribers.forEach((subscriber) => subscriber()); }
function queueRedraw() {
  if (redrawQueued) return;
  redrawQueued = true;
  const drawnAt = version;
  queueMicrotask(() => { redrawQueued = false; if (version === drawnAt) render(); }); // skip it when render() already ran since
}
export const state = new Proxy(rawState, {
  set(target, field, value) { if (target[field] !== value) { target[field] = value; queueRedraw(); } return true; },
});

// Overlapping requests: only the newest one for a slot may write its answer. Call it when a request starts and
// check the returned function when it ends: false means a newer request for the same slot began meanwhile.
const newestRequest = new Map();
export function latest(slot) {
  const token = Symbol(slot);
  newestRequest.set(slot, token);
  return () => newestRequest.get(slot) === token;
}
const subscribe = (subscriber) => { subscribers.add(subscriber); return () => subscribers.delete(subscriber); };
const snapshot = () => version;
export const useRender = () => useSyncExternalStore(subscribe, snapshot, snapshot);
export const onRender = subscribe; // for tests and non-React listeners

// remembered choices live in the app's encrypted database; this is the copy loaded at start-up (loadStore), written through on every change
let saved = {};
const parsed = new Map();
export const store = {
  get: (storageKey) => {
    if (!parsed.has(storageKey)) { let value = null; try { value = JSON.parse(saved[storageKey] ?? 'null'); } catch {} parsed.set(storageKey, value); }
    return parsed.get(storageKey);
  },
  set: (storageKey, value) => {
    const text = JSON.stringify(value);
    parsed.delete(storageKey);
    if (saved[storageKey] === text) return;
    saved[storageKey] = text; api.setUiState({ [storageKey]: text });
  },
};
// before SQLite these were in the window's local storage: move them in once, then clear it
export async function loadStore() {
  saved = await api.uiState();
  parsed.clear();
  if (Object.keys(saved).length || !localStorage.length) return;
  saved = { ...localStorage };
  await api.setUiState(saved);
  localStorage.clear();
}

let toastTimer;
export function toast(message) {
  state.toast = message; state.toastOn = true; render();
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { state.toastOn = false; render(); }, 5000);
}

// a Windows notification; clicking it brings the window forward and runs onClick
export function notify(title, body, onClick) {
  if (store.get('notify') === false) return;
  const notification = new Notification(title, { body });
  notification.onclick = () => { api.showWindow(); onClick(); };
}

// reload every source. boot.js says what that means (setRefreshAll), so a feature can ask for it without importing boot.js
let refreshEverything = () => {};
export const setRefreshAll = (reload) => { refreshEverything = reload; };
export const refreshAll = () => refreshEverything();

export const errorText = (error) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// a button that shows `busy` while its async onClick runs; errors become a toast
export function BusyButton({ busy, onClick, children, disabled, ...buttonProps }) {
  const [isRunning, setIsRunning] = useState(false);
  const click = async (clickEvent) => {
    if (!busy) return onClick?.(clickEvent);
    setIsRunning(true);
    try { await onClick(clickEvent); } catch (error) { toast(errorText(error)); }
    setIsRunning(false);
  };
  return <button {...buttonProps} disabled={isRunning || disabled} onClick={click}>{isRunning ? busy : children}</button>;
}

// ---------- helpers ----------
export const decodeEntities = (encodedText) => { const textarea = document.createElement('textarea'); textarea.innerHTML = encodedText || ''; return textarea.value; };
export const htmlToText = (html) => new DOMParser().parseFromString(html, 'text/html').body.textContent || '';
export const key = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
export const sameDay = (firstDate, secondDate) => key(firstDate) === key(secondDate);
export const hue = (text) => [...(text || '')].reduce((accumulatedHue, character) => (accumulatedHue * 31 + character.charCodeAt(0)) % 360, 7);
export const initials = (fullName) => (fullName || '?').replace(/[^\p{L}\s]/gu, '').split(/\s+/).filter(Boolean).slice(0, 2).map((word) => word[0]).join('').toUpperCase() || '?';
export const formatTime = (date) => date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
export const formatShortDate = (date) => {
  const now = new Date();
  if (sameDay(date, now)) return formatTime(date);
  if (now - date < 6 * DAY) return date.toLocaleDateString([], { weekday: 'short' });
  return date.toLocaleDateString([], { day: 'numeric', month: 'short' });
};
export const allTasks = () => [...state.tasks, ...state.jira]; // Asana tasks and Jira issues, same shape
// tasks by gid, rebuilt only when state.tasks or state.jira is replaced (so replace those arrays, don't push into them)
let byId = new Map(), byIdFrom = [];
export const taskById = (gid) => {
  if (byIdFrom[0] !== state.tasks || byIdFrom[1] !== state.jira) { byId = new Map(allTasks().map((task) => [task.gid, task])); byIdFrom = [state.tasks, state.jira]; }
  return byId.get(gid);
};
export const isJira = (gid) => String(gid || '').startsWith('jira:');
export const tasksOn = () => state.config.asana.connected || state.config.jira.connected;
export const accountOf = (id) => state.config.accounts.find((account) => account.id === id);
export const primaryGoogle = () => state.config.accounts.find((account) => account.provider === 'google'); // the calendar comes from here
export const providerName = (provider) => (provider === 'microsoft' ? 'Outlook' : 'Gmail');
export const dueLabel = (task) => {
  const daysUntilDue = Urgency.daysUntil(task, new Date());
  if (daysUntilDue === null) return 'No due date';
  if (daysUntilDue < 0) return `Overdue ${-daysUntilDue}d`;
  if (daysUntilDue === 0) return 'Due today';
  if (daysUntilDue === 1) return 'Due tomorrow';
  return `Due ${Urgency.dueDate(task).toLocaleDateString([], { day: 'numeric', month: 'short' })}`;
};
export const dueClass = (task) => { const daysUntilDue = Urgency.daysUntil(task, new Date()); return daysUntilDue === null ? '' : daysUntilDue < 0 ? 'overdue' : daysUntilDue <= 1 ? 'soon' : ''; };
export const URGENCY_TONE = { urgent: 'red', high: 'orange', medium: 'blue', normal: 'gray', low: 'gray' };
export const capitalize = (text) => text[0].toUpperCase() + text.slice(1);
export const dueTone = (task) => ({ overdue: 'red', soon: 'orange' }[dueClass(task)] || 'gray');
export const formatFileSize = (sizeInBytes) => (sizeInBytes > 1048576 ? `${(sizeInBytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(sizeInBytes / 1024))} KB`);
export const classNames = (...classes) => classes.filter(Boolean).join(' ');

export async function pool(items, concurrency, processItem) {
  const results = new Array(items.length); let nextIndex = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) { const itemIndex = nextIndex++; try { results[itemIndex] = await processItem(items[itemIndex]); } catch { results[itemIndex] = null; } }
  }));
  return results.filter(Boolean);
}

export const Avatar = ({ name, seed, className: className = '' }) => <span className={classNames('avatar', className)} style={{ '--h': hue(seed ?? name) }}>{initials(name)}</span>;
// external links open in the default browser through main.js, never inside the app
export const openLink = (url) => (clickEvent) => { clickEvent?.preventDefault(); clickEvent?.stopPropagation(); api.open(url); };

export const icons = {
  refresh: <svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" /></svg>,
  pin: <svg viewBox="0 0 24 24"><path d="M9 4h6l-1 6 4 4H6l4-4zM12 14v7" /></svg>,
  widget: <svg viewBox="0 0 24 24"><rect x="4" y="4" width="7" height="7" rx="2" /><rect x="13" y="4" width="7" height="7" rx="2" /><rect x="4" y="13" width="16" height="7" rx="2" /></svg>,
  expand: <svg viewBox="0 0 24 24"><path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" /></svg>,
  gear: <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>,
  externalLink: <svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></svg>,
  spark: <svg viewBox="0 0 24 24"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></svg>,
  link: <svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></svg>,
  back: <svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7" /></svg>,
  stop: <svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor" stroke="none" /></svg>,
  play: <svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none" /></svg>,
  down: <svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6" /></svg>,
  check: <svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>,
  clip: <svg viewBox="0 0 24 24"><path d="M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l8-8" /></svg>,
  chev: <svg className="chev" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6" /></svg>,
  flag: <svg viewBox="0 0 24 24"><path d="M5 21V4m0 0h11l-2 4 2 4H5" /></svg>,
  eye: <svg viewBox="0 0 24 24"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>,
  forward: <svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7" /></svg>,
};

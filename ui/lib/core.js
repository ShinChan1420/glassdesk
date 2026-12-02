import { useState, useSyncExternalStore } from 'react';
import Urgency from './urgency';
// window.api comes from preload.js; in a plain browser (npm run dev:ui) a fake one with sample data stands in, never in a build
export const api = window.api || (process.env.NODE_ENV !== 'production' ? require('./devApi').default : undefined);

export const DAY = 86400000;

export const S = {
  cfg: null, ui: {}, view: 'mail', fromSettings: false,
  emails: [], tasks: [], events: [], links: {}, urg: { threads: {}, senders: {} }, muted: [], mailNext: {}, acctFilter: '', mailDays: 14, mailMax: 100,
  jira: [], cases: { list: [], q: '', scope: 'mine', sel: null, detail: null, form: null, meta: null, ownerQ: '', owners: [] },
  timer: null, ehTime: {}, sections: {}, att: {}, files: [], drafts: {}, completing: new Set(), taskQ: '', boardOpened: false, defaultBoard: null, utl: null, mySections: [], boards: [], boardSrc: 'my', board: null, taskSel: null, taskDetail: null, lastLoad: 0, teamView: false, doneView: false, done: null,
  sel: null, bodies: {}, ai: {}, aiPending: new Set(), aiErr: {},
  filter: 'all', q: '', showNoise: false, loading: false,
  calMonth: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  calDay: null, calItem: null, showRoutine: true, showHidden: false, hiddenEv: { ids: [], series: [] },
  toast: '', toastOn: false, closeAsk: false, lightbox: null,
};

// S is mutable, like the old renderer: change it, then render() redraws from the top
let version = 0;
const subs = new Set();
export function render() { version++; subs.forEach((f) => f()); }
const subscribe = (f) => { subs.add(f); return () => subs.delete(f); };
const snapshot = () => version;
export const useRender = () => useSyncExternalStore(subscribe, snapshot, snapshot);

export const store = { get: (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };

let toastTimer;
export function toast(msg) {
  S.toast = msg; S.toastOn = true; render();
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { S.toastOn = false; render(); }, 5000);
}

export const clean = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// a button that shows `busy` while its async onClick runs; errors become a toast
export function Btn({ busy, onClick, children, disabled, ...p }) {
  const [on, setOn] = useState(false);
  const click = async (e) => {
    if (!busy) return onClick?.(e);
    setOn(true);
    try { await onClick(e); } catch (err) { toast(clean(err)); }
    setOn(false);
  };
  return <button {...p} disabled={on || disabled} onClick={click}>{on ? busy : children}</button>;
}

// ---------- helpers ----------
export const decodeEntities = (s) => { const t = document.createElement('textarea'); t.innerHTML = s || ''; return t.value; };
export const htmlToText = (h) => new DOMParser().parseFromString(h, 'text/html').body.textContent || '';
export const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const sameDay = (a, b) => key(a) === key(b);
export const hue = (s) => [...(s || '')].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
export const initials = (n) => (n || '?').replace(/[^\p{L}\s]/gu, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
export const fmtTime = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
export const fmtShort = (d) => {
  const now = new Date();
  if (sameDay(d, now)) return fmtTime(d);
  if (now - d < 6 * DAY) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
};
export const allTasks = () => [...S.tasks, ...S.jira]; // Asana tasks and Jira issues, same shape
// tasks by gid, rebuilt only when S.tasks or S.jira is replaced (so replace those arrays, don't push into them)
let byId = new Map(), byIdFrom = [];
export const taskById = (gid) => {
  if (byIdFrom[0] !== S.tasks || byIdFrom[1] !== S.jira) { byId = new Map(allTasks().map((t) => [t.gid, t])); byIdFrom = [S.tasks, S.jira]; }
  return byId.get(gid);
};
export const isJira = (gid) => String(gid || '').startsWith('jira:');
export const tasksOn = () => S.cfg.asana.connected || S.cfg.jira.connected;
export const acctOf = (id) => S.cfg.accounts.find((a) => a.id === id);
export const primaryGoogle = () => S.cfg.accounts.find((a) => a.provider === 'google'); // the calendar comes from here
export const providerName = (p) => (p === 'microsoft' ? 'Outlook' : 'Gmail');
export const dueLabel = (t) => {
  const d = Urgency.daysUntil(t, new Date());
  if (d === null) return 'No due date';
  if (d < 0) return `Overdue ${-d}d`;
  if (d === 0) return 'Due today';
  if (d === 1) return 'Due tomorrow';
  return `Due ${Urgency.dueDate(t).toLocaleDateString([], { day: 'numeric', month: 'short' })}`;
};
export const dueClass = (t) => { const d = Urgency.daysUntil(t, new Date()); return d === null ? '' : d < 0 ? 'overdue' : d <= 1 ? 'soon' : ''; };
export const URG_TONE = { urgent: 'red', high: 'orange', normal: 'gray', low: 'gray' };
export const cap = (x) => x[0].toUpperCase() + x.slice(1);
export const dueTone = (t) => ({ overdue: 'red', soon: 'orange' }[dueClass(t)] || 'gray');
export const kb = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
export const cx = (...c) => c.filter(Boolean).join(' ');

export async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; try { out[k] = await fn(items[k]); } catch { out[k] = null; } }
  }));
  return out.filter(Boolean);
}

export const Avatar = ({ name, seed, cls = '' }) => <span className={cx('avatar', cls)} style={{ '--h': hue(seed ?? name) }}>{initials(name)}</span>;
// external links open in the default browser through main.js, never inside the app
export const openLink = (url) => (e) => { e?.preventDefault(); e?.stopPropagation(); api.open(url); };

export const I = {
  refresh: <svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" /></svg>,
  pin: <svg viewBox="0 0 24 24"><path d="M9 4h6l-1 6 4 4H6l4-4zM12 14v7" /></svg>,
  widget: <svg viewBox="0 0 24 24"><rect x="4" y="4" width="7" height="7" rx="2" /><rect x="13" y="4" width="7" height="7" rx="2" /><rect x="4" y="13" width="16" height="7" rx="2" /></svg>,
  expand: <svg viewBox="0 0 24 24"><path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" /></svg>,
  gear: <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>,
  ext: <svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></svg>,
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
  fwd: <svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7" /></svg>,
};

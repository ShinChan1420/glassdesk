import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { S, api, render, useRender, store, cx, fmtTime, fmtShort, sameDay, DAY, I, Avatar, tasksOn, openLink, dueClass } from '../lib/core';
import {
  boot, loadAll, gotoMail, gotoTask, showTasks, showCases, completeTask, rankedTasks, attentionMail, aiKey, groupUnread, visibleEmails, openMail,
  timerGid, elapsed, fmtClock, stopTimer, evStart, evEnd, declined, isHiddenEv,
} from '../lib/data';
import Mail from './Mail';
import Tasks from './Tasks';
import Calendar from './Calendar';
import Cases from './Cases';
import Setup from './Setup';

let booted = false; // React runs effects twice in development; start once

export default function App() {
  useRender();
  useEffect(() => { if (!booted) { booted = true; boot(); } }, []);
  useEffect(() => {
    // background motion only while the window has focus; a parked widget costs no GPU
    const still = () => document.body.classList.toggle('still', !document.hasFocus());
    still();
    window.addEventListener('focus', still); window.addEventListener('blur', still);
    return () => { window.removeEventListener('focus', still); window.removeEventListener('blur', still); };
  }, []);
  useEffect(() => { document.body.classList.toggle('is-widget', !!S.ui.widget && S.view !== 'setup'); });
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape' && S.lightbox) { S.lightbox = null; render(); return; }
      if (e.key === 'Escape' && S.closeAsk) { S.closeAsk = false; render(); return; }
      if (e.key === 'Escape' && S.boardMenu) { S.boardMenu = false; render(); return; }
      if (S.view !== 'mail' || S.ui.widget || e.target.matches('input,select,textarea')) return;
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const { list } = visibleEmails();
      const i = list.findIndex((m) => m.key === S.sel);
      const n = list[Math.max(0, Math.min(list.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
      if (n) { e.preventDefault(); openMail(n.key); requestAnimationFrame(() => document.querySelector('.mail-item.sel')?.scrollIntoView({ block: 'nearest' })); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  if (!S.cfg) return null;
  const widget = S.ui.widget && S.view !== 'setup';
  const View = { priority: Priority, mail: Mail, calendar: Calendar, tasks: Tasks, cases: Cases, setup: Setup }[S.view] || Mail;
  return <>
    <header className="titlebar" id="titlebar"><Titlebar /></header>
    <main id="app">{widget ? <Widget /> : <View />}</main>
    <div id="toast" className={S.toastOn ? 'show' : ''} role="status" aria-live="polite">{S.toast}</div>
    {S.closeAsk && <CloseDialog />}
    {S.lightbox && <div className="lightbox" id="lightbox" onClick={() => { S.lightbox = null; render(); }}><img src={S.lightbox.src} alt={S.lightbox.name} /><span className="lb-name">{S.lightbox.name}</span></div>}
  </>;
}

// ticks every second, like Everhour, without redrawing the rest of the app
export function Clock() {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) tick((n) => n + 1); }, 1000); return () => clearInterval(t); }, []);
  return <span className="timer-txt">{fmtClock(elapsed())}</span>;
}

const TABS = [['priority', 'Priority'], ['mail', 'Mail'], ['calendar', 'Calendar'], ['tasks', 'Tasks']];
function goTab(tab) {
  if (tab === 'tasks') return showTasks();
  if (tab === 'cases') return showCases();
  S.view = tab; render();
}

function Titlebar() {
  const setup = S.view === 'setup';
  const w = S.ui.widget && !setup;
  const tabs = [...TABS, ...(S.cfg.salesforce.connected ? [['cases', 'Cases']] : [])];
  return <>
    <div className="tb-app" title="Workmate Desk"><span className="tb-icon">{I.spark}</span>{w ? '' : 'Workmate Desk'}</div>
    {w || setup ? <div /> : <div className="seg" role="tablist">
      {tabs.map(([v, l]) => <button key={v} className={S.view === v ? 'on' : ''} onClick={() => goTab(v)}>{l}</button>)}
    </div>}
    <div className="tb-actions">
      {S.timer && !setup && <>
        <button className="timer-pill" onClick={() => timerGid() && gotoTask(timerGid())} title={`Tracking in Everhour: ${S.timer.task?.name || ''}`}>
          <span className="rec" /><Clock />{!w && <span className="tp-name">{S.timer.task?.name || 'Timer'}</span>}</button>
        <button className="icon" onClick={stopTimer} title="Stop Everhour timer">{I.stop}</button>
      </>}
      {!setup && <button className={cx('icon', S.loading && 'spin')} onClick={loadAll} title="Refresh">{I.refresh}</button>}
      <button className={cx('icon', S.ui.pinned && 'on')} onClick={async () => { S.ui = await api.pin(!S.ui.pinned); render(); }} title={S.ui.pinned ? 'Unpin from top' : 'Keep on top'}>{I.pin}</button>
      {!setup && <button className={cx('icon', w && 'on')} onClick={async () => { S.ui = await api.widget(!S.ui.widget); render(); }} title={w ? 'Full window' : 'Desktop widget'}>{w ? I.expand : I.widget}</button>}
      {!setup && !w && <button className="icon" onClick={() => { S.view = 'setup'; S.fromSettings = true; render(); }} title="Settings">{I.gear}</button>}
    </div>
  </>;
}

export const Check = ({ t }) => <button className="tc-check" title="Mark complete" aria-label={`Mark ${t.name} complete`} disabled={S.completing?.has(t.gid)}
  onClick={(e) => { e.stopPropagation(); completeTask(t.gid); }}>{I.check}</button>;

// one task in Focus, Priority and the widget
export const FocusItem = ({ t, s }) => <a href="#" className="focus-item" onClick={(e) => { e.preventDefault(); gotoTask(t.gid); }}>
  <span className={cx('tdot', dueClass(t))} /><span><span className="fi-name">{t.name}</span><span className="muted">{s.why}{t.projects?.[0] ? ' · ' + t.projects[0].name : ''}</span></span></a>;

// ---------- Priority: what to do today and which mail needs you ----------
function Priority() {
  const ranked = rankedTasks(3);
  const today = ranked.filter((x) => x.s.rank <= 2), week = ranked.filter((x) => x.s.rank === 3); // overdue, due by tomorrow, linked to mail
  const mails = attentionMail();
  const loading = S.loading && !S.emails.length;
  const row = (x) => <div key={x.t.gid} className={cx('pri-row', S.completing?.has(x.t.gid) && 'done')}><Check t={x.t} /><FocusItem {...x} /></div>;
  return <section className="prio">
    <div className="pane glass"><div className="pane-head"><div className="ph-row"><h2>Focus today</h2><span className="muted">{new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}</span></div></div>
      <div className="scroll">{!tasksOn() ? <div className="empty">Connect Asana or Jira in Settings to see tasks here.</div>
        : loading && !ranked.length ? <div className="empty">Loading tasks…</div>
        : <>{today.length ? today.map(row) : <div className="empty">Nothing due today. All clear.</div>}
          {!!week.length && <><div className="sub">Later this week {week.length}</div>{week.map(row)}</>}</>}</div></div>
    <div className="pane glass"><div className="pane-head"><div className="ph-row"><h2>Emails that need you</h2><span className="muted">{mails.length || ''}</span></div></div>
      <div className="scroll">{loading ? <div className="empty">Loading mail…</div> : mails.length ? mails.map((m) => <PriorityMail key={m.key} m={m} />) : <div className="empty">No email needs you right now.</div>}</div></div>
  </section>;
}

function PriorityMail({ m }) {
  const ai = S.ai[aiKey(m)];
  const next = ai?.action_needed && ai.action_needed !== 'None' ? ai.action_needed : '';
  return <button className={cx('pri-mail', `lv-${m.u.level}`, groupUnread(m) && 'unread')} onClick={() => gotoMail(m.key)}>
    <Avatar name={m.fromName} seed={m.fromAddr} cls="sm" />
    <span className="pm-main"><span className="mi-top"><span className="mi-from">{m.fromName}</span><span className="mi-time">{fmtShort(m.date)}</span></span>
      <span className="mi-subj">{m.subject}</span>
      <span className="muted">{ai?.summary || m.snippet}</span>
      {next && <span className="pm-next"><b>Next:</b> {next}</span>}
      <span className="chips"><span className={cx('chip', m.u.level === 'urgent' ? 'red' : 'orange')}>{m.u.level === 'urgent' ? 'Urgent' : 'High'}</span>
        {m.u.reasons.slice(0, 2).map((r) => <span key={r} className="chip gray">{r}</span>)}</span></span></button>;
}

// ---------- widget ----------
// A widget list shows everything; past 5 rows it scrolls (sized to exactly 5 rows), with a fade and an "N more" hint
function WList({ items, row, empty }) {
  if (!items.length) return <p className="muted">{empty}</p>;
  const more = items.length - 5;
  return <><div className={cx('w-list', more > 0 && 'scrolls')}>{items.map(row)}</div>
    {more > 0 && <div className="scroll-hint">{I.down}<span>{more} more</span></div>}</>;
}
const atEnd = (el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 4;

function Widget() {
  const ref = useRef(null);
  const now = new Date();
  // everything still to come in the next 24 hours (not all-day, declined or hidden by you)
  const upcoming = S.events.filter((e) => evEnd(e) > now && evStart(e) - now < DAY && !e.start.date && !declined(e) && !isHiddenEv(e)).sort((a, b) => evStart(a) - evStart(b));
  const urgent = attentionMail();
  const due = rankedTasks(3);
  const when = (e) => {
    const mins = Math.round((evStart(e) - now) / 60000);
    return mins <= 0 ? 'Now' : mins < 60 ? `in ${mins} min` : sameDay(evStart(e), now) ? fmtTime(evStart(e)) : `Tomorrow ${fmtTime(evStart(e))}`;
  };
  const markMore = () => { const w = ref.current; if (w) w.classList.toggle('has-more', w.scrollTop + w.clientHeight < w.scrollHeight - 4); };
  const fit = () => {
    ref.current?.querySelectorAll('.w-list.scrolls').forEach((el) => {
      const rows = el.children;
      el.style.maxHeight = `${rows[5].getBoundingClientRect().top - rows[0].getBoundingClientRect().top}px`;
      el.classList.toggle('at-end', atEnd(el));
    });
    markMore();
  };
  useLayoutEffect(fit);
  useEffect(() => { window.addEventListener('resize', fit); return () => window.removeEventListener('resize', fit); }, []);
  const onScroll = (e) => { if (e.target.classList.contains('w-list')) e.target.classList.toggle('at-end', atEnd(e.target)); markMore(); };
  return <section className="widget" ref={ref} onScrollCapture={onScroll}>
    {S.timer && <div className="glass w-card"><h3><span className="rec" />Tracking</h3><div className="w-next"><span className="w-when"><Clock /></span><b>{S.timer.task?.name || 'Timer'}</b>
      <button className="btn tiny" onClick={stopTimer}>{I.stop}Stop</button></div></div>}
    <div className="glass w-card"><h3>Up next <span className="count blue">{upcoming.length || ''}</span></h3>
      <WList items={upcoming} empty="No more meetings today" row={(e, i) => <div key={e.id} className={cx('w-ev', i === 0 && 'first')}><span className="w-when">{when(e)}</span><span className="w-ev-name">{e.summary || '(busy)'}</span>
        {e.hangoutLink && <button className="btn tiny" onClick={openLink(e.hangoutLink)}>Join</button>}</div>} /></div>
    <div className="glass w-card"><h3>Needs attention <span className="count">{urgent.length || ''}</span></h3>
      <WList items={urgent} empty="Inbox is calm" row={(m) => <button key={m.key} className={cx('w-mail', `lv-${m.u.level}`)} onClick={() => gotoMail(m.key)}><Avatar name={m.fromName} seed={m.fromAddr} cls="sm" />
        <span><b>{m.fromName}</b><span className="muted">{S.ai[aiKey(m)]?.summary || m.subject}</span></span></button>} /></div>
    {tasksOn() && <div className="glass w-card"><h3>Due soon <span className="count orange">{due.length || ''}</span></h3>
      <WList items={due} empty="Nothing due" row={(x) => <FocusItem key={x.t.gid} {...x} />} /></div>}
    <div className="w-more">{I.down}<span>More below</span></div>
  </section>;
}

// ---------- close dialog (full window only; closing the widget just returns to the full window) ----------
function CloseDialog() {
  const [remember, setRemember] = useState(false);
  const choose = async (choice) => {
    S.closeAsk = false; render();
    if (choice === 'cancel') return;
    if (remember) S.ui = await api.setCloseAction(choice);
    if (choice === 'quit') api.quit(); else { S.ui = await api.widget(true); render(); }
  };
  return <div className="modal-back" id="close-dialog"><div className="modal glass" role="dialog" aria-modal="true" aria-labelledby="close-title">
    <div className="app-icon sm">{I.spark}</div>
    <h2 id="close-title">Close Workmate Desk?</h2>
    <p>Keep it on your desktop as a widget, or quit it completely. You won't get notifications while it's closed.</p>
    <label className="check"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Don't ask again</label>
    <div className="modal-actions">
      <button className="btn primary" autoFocus onClick={() => choose('widget')}>Turn into widget</button>
      <button className="btn ghost" onClick={() => choose('quit')}>Quit</button>
      <button className="btn ghost" onClick={() => choose('cancel')}>Cancel</button>
    </div></div></div>;
}

// ---------- resizable panes (drag the edge; double-click resets) ----------
export function Resizer({ name, dir }) {
  const down = (e) => {
    const h = e.currentTarget, pane = h.parentElement, sign = dir === 'left' ? -1 : 1;
    const startX = e.clientX, startW = pane.getBoundingClientRect().width, prop = `--${name}`;
    // Pointer events only: cancelling pointerdown suppresses the legacy mouse events, so mixing the two
    // would never see the release and leave the drag stuck on. Any way the drag can end, ends it.
    e.preventDefault();
    try { h.setPointerCapture(e.pointerId); } catch {} // keeps the release even if it happens outside the window
    document.body.classList.add('resizing'); // also stops the email iframe from swallowing the drag
    const move = (ev) => document.documentElement.style.setProperty(prop, `${Math.round(Math.max(220, Math.min(900, startW + (ev.clientX - startX) * sign)))}px`);
    const end = () => {
      window.removeEventListener('pointermove', move);
      ['pointerup', 'pointercancel', 'blur'].forEach((t) => window.removeEventListener(t, end));
      h.removeEventListener('lostpointercapture', end);
      document.body.classList.remove('resizing');
      store.set('size' + prop, document.documentElement.style.getPropertyValue(prop));
    };
    window.addEventListener('pointermove', move);
    ['pointerup', 'pointercancel', 'blur'].forEach((t) => window.addEventListener(t, end));
    h.addEventListener('lostpointercapture', end);
  };
  const reset = () => { document.documentElement.style.removeProperty(`--${name}`); store.set(`size--${name}`, null); };
  return <div className={cx('resizer', dir)} onPointerDown={down} onDoubleClick={reset} title="Drag to resize, double-click to reset" />;
}

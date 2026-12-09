import { Component, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Provider } from 'react-redux';
import { state, api, render, useRender, reduxStore, classNames, formatTime, formatShortDate, sameDay, icons, Avatar, tasksOn, openLink, store, BusyButton } from '../models/core';
import {
  boot, loadAll, leaveSetup, closeTask, gotoMail, gotoTask, showTasks, showCases, rankedTasks, attentionMail, groupOf, aiKey, groupUnread, visibleEmails, openMail,
  focusPlan, planFocus, searchPriority, foldedText, liftFocus, releaseFocus, delayFocus, isPinned, delayedUntil,
  timerGid, stopTimer, eventStart, upcomingMeetings,
} from '../controllers/data';
import Mail from './Mail';
import Tasks from './Tasks';
import Calendar from './Calendar';
import Cases from './Cases';
import Code from './Code';
import { codeOn, showCode, closeCodeItem, gotoCode } from '../controllers/code';
import Setup from './Setup';
import SetupWizard from './SetupWizard';
import { Clock, Check, FocusItem, LevelChip, LevelSelect, PopMenu, HoverCardLayer, useDialog } from './shared';
import { useWindowEvent } from '../models/hooks';
import { aiReadOf } from '../controllers/categories';

let booted = false; // React runs effects twice in development; start once

// the whole window, inside the Redux store's Provider
export default function App() {
  return <Provider store={reduxStore}><Shell /></Provider>;
}

function Shell() {
  useRender();
  useEffect(() => { if (!booted) { booted = true; boot(); } }, []);
  useEffect(() => {
    // background motion only while the window has focus; a parked widget costs no GPU
    const still = () => document.body.classList.toggle('still', !document.hasFocus());
    still();
    window.addEventListener('focus', still); window.addEventListener('blur', still);
    return () => { window.removeEventListener('focus', still); window.removeEventListener('blur', still); };
  }, []);
  useLayoutEffect(() => { document.body.classList.toggle('is-widget', !!state.ui.widget && state.view !== 'setup'); }); // before paint: no frame with the wrong layout
  useEffect(() => {
    const onKey = (keyEvent) => {
      if (keyEvent.key === 'Escape' && state.lightbox) { state.lightbox = null; render(); return; }
      if (keyEvent.key === 'Escape' && state.closeAsk) { state.closeAsk = false; render(); return; }
      if (keyEvent.key === 'Escape' && !keyEvent.target.matches('input,select,textarea')) {
        if (state.view === 'setup' && state.fromSettings && state.config.accounts.length) { leaveSetup(); return; }
        if (state.view === 'tasks' && state.taskDetail) { closeTask(); return; }
        if (state.view === 'code' && state.code.selection) { closeCodeItem(); return; }
      }
      if (state.view !== 'mail' || state.ui.widget || keyEvent.target.matches('input,select,textarea')) return;
      if (keyEvent.key !== 'ArrowDown' && keyEvent.key !== 'ArrowUp') return;
      const { list } = visibleEmails();
      const selectedIndex = list.findIndex((email) => email.key === state.selection);
      const nextEmail = list[Math.max(0, Math.min(list.length - 1, selectedIndex + (keyEvent.key === 'ArrowDown' ? 1 : -1)))];
      if (nextEmail) { keyEvent.preventDefault(); openMail(nextEmail.key); requestAnimationFrame(() => document.querySelector('.mail-item.sel')?.scrollIntoView({ block: 'nearest' })); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  if (!state.config) return null;
  const widget = state.ui.widget && state.view !== 'setup';
  const View = { priority: Priority, mail: Mail, calendar: Calendar, tasks: Tasks, cases: Cases, code: Code, setup: state.fromSettings ? Setup : SetupWizard }[state.view] || Mail;
  return <>
    <header className="titlebar"><Titlebar /></header>
    <main id="app"><Guard key={widget ? 'widget' : state.view}>{widget ? <Widget /> : <View />}</Guard></main>
    <div id="toast" className={state.toastOn ? 'show' : ''} role="status" aria-live="polite">{state.toast}</div>
    <HoverCardLayer />
    {state.closeAsk && <CloseDialog />}
    {state.lightbox && <div className="lightbox" onClick={() => { state.lightbox = null; render(); }}><img src={state.lightbox.source} alt={state.lightbox.name} /><span className="lb-name">{state.lightbox.name}</span></div>}
  </>;
}

// a render error breaks this screen only; switching tabs (new key) tries again
class Guard extends Component {
  state = { error: null };
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error) { console.error(error); }
  render() { return this.state.error ? <div className="empty big">Something went wrong on this screen.<br /><span className="muted">{String(this.state.error.message || this.state.error)}</span></div> : this.props.children; }
}

const TABS = [['priority', 'Priority'], ['mail', 'Mail'], ['calendar', 'Calendar'], ['tasks', 'Tasks']];
function goTab(tab) {
  if (tab === 'tasks') return showTasks();
  if (tab === 'cases') return showCases();
  if (tab === 'code') return showCode();
  state.view = tab; render();
}

function Titlebar() {
  const setup = state.view === 'setup';
  const isWidget = state.ui.widget && !setup;
  const tabs = [...TABS, ...(state.config.salesforce.connected ? [['cases', 'Cases']] : []), ...(codeOn() ? [['code', 'Code']] : [])];
  return <>
    <div className="tb-app" title="Workmate Desk"><span className="tb-icon">{icons.spark}</span>{isWidget ? '' : 'Workmate Desk'}</div>
    {isWidget || setup ? <div /> : <div className="seg" role="tablist">
      {tabs.map(([view, label]) => <button key={view} className={state.view === view ? 'on' : ''} onClick={() => goTab(view)}>{label}</button>)}
    </div>}
    <div className="tb-actions">
      {state.timer && !setup && <>
        <button className="timer-pill" onClick={() => timerGid() && gotoTask(timerGid())} title={`Tracking in Everhour: ${state.timer.task?.name || ''}`}>
          <span className="rec" /><Clock />{!isWidget && <span className="tp-name">{state.timer.task?.name || 'Timer'}</span>}</button>
        <button className="icon" onClick={stopTimer} title="Stop Everhour timer">{icons.stop}</button>
      </>}
      {!setup && <button className={classNames('icon', state.loading && 'spin')} onClick={loadAll} title="Refresh">{icons.refresh}</button>}
      {setup && state.fromSettings && <button className="btn primary tiny tb-back" onClick={leaveSetup} disabled={!state.config.accounts.length} title="Back to Workmate Desk (Esc)">{icons.back}Back</button>}
      <button className={classNames('icon', state.ui.pinned && 'on')} onClick={async () => { state.ui = await api.pin(!state.ui.pinned); render(); }} title={state.ui.pinned ? 'Unpin from top' : 'Keep on top'}>{icons.pin}</button>
      {!setup && <button className={classNames('icon', isWidget && 'on')} onClick={async () => { state.ui = await api.widget(!state.ui.widget); render(); }} title={isWidget ? 'Full window' : 'Desktop widget'}>{isWidget ? icons.expand : icons.widget}</button>}
      {!setup && !isWidget && <button className="icon" onClick={() => { state.backTo = state.view; state.view = 'setup'; state.fromSettings = true; render(); }} title="Settings">{icons.gear}</button>}
    </div>
  </>;
}

// ---------- Priority: what to do today and which mail needs you ----------
const startOfDay = (offset) => { const day = new Date(); day.setHours(0, 0, 0, 0); day.setDate(day.getDate() + offset); return day.toISOString(); };
const LATER = { tomorrow: ['Tomorrow', () => startOfDay(1)], week: ['Next week', () => startOfDay((8 - new Date().getDay()) % 7 || 7)] };

// lift into today's focus, unpin, or delay; a delayed row says when it comes back
function FocusActions({ itemKey, where }) {
  if (where === 'delayed') return <><span className="muted small pri-back">Back {formatShortDate(new Date(delayedUntil(itemKey)))}</span>
    <button className="btn tiny ghost pri-act" onClick={() => releaseFocus(itemKey)}>Bring back</button></>;
  return <>{isPinned(itemKey) ? <button className="btn tiny pri-act on" onClick={() => releaseFocus(itemKey)} title="Stop keeping this in today's focus">Unpin</button>
    : where !== 'focus' && <button className="btn tiny ghost pri-act" onClick={() => liftFocus(itemKey)} title="Move into today's focus" aria-label="Move into today's focus"><span aria-hidden="true">↑</span> Focus</button>}
    <PopMenu title="Later: take it off your list until then" label="Later" options={Object.entries(LATER).map(([id, [label]]) => [id, label])} onPick={(id) => delayFocus(itemKey, LATER[id][1]())} /></>;
}

// Today's focus and Upcoming on top, picked by the AI when you ask (else by due dates, priority and dependencies)
function Priority() {
  const { focus, upcoming, rest, delayed, plan, noteOf } = focusPlan();
  const [query, setQuery] = useState('');
  const results = query.trim() ? searchPriority(query) : null;
  const loading = state.loading && !state.emails.length && !focus.length;
  const now = new Date(), meetings = upcomingMeetings(now);
  const open = store.get('priorityOpen') || {};
  const toggle = (name) => { store.set('priorityOpen', { ...open, [name]: !open[name] }); render(); };
  const renderItem = (where) => (item) => {
    const actions = <FocusActions itemKey={item.key} where={where} />, note = noteOf(item.key);
    switch (item.kind) {
      case 'task': return <div key={item.key} className={classNames('pri-row', state.completing.has(item.ranked.task.gid) && 'done')}><span className="chip blue pri-kind">Task</span><Check task={item.ranked.task} /><FocusItem {...item.ranked} note={note} code={item.code} folded={item.folded} />{actions}<LevelSelect kind="tasks" itemKey={item.ranked.task.gid} /></div>;
      case 'code': return <PriorityCode key={item.key} need={item} note={note} folded={item.folded}>{actions}</PriorityCode>;
      default: return <PriorityMail key={item.key} email={item.email} note={note}>{actions}</PriorityMail>;
    }
  };
  const counts = (list) => Object.entries(KIND_NAMES).map(([kind, name]) => { const count = list.filter((item) => item.kind === kind).length; return count && `${count} ${name}${count > 1 ? 's' : ''}`; }).filter(Boolean).join(' · ');
  const fold = (name, title, list) => !!list.length && <>
    <button className="sub pri-fold" onClick={() => toggle(name)} aria-expanded={!!open[name]}>{icons.chev}{title} · {counts(list)}</button>
    {open[name] && list.map(renderItem(name))}</>;
  return <section className="prio one">
    <div className="pane glass"><div className="pane-head"><div className="ph-row"><h2>Priority</h2><span className="muted">{new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}</span></div>
      <p className="muted small" style={{ margin: '2px 0 0' }}>Your focus for today, what comes next, then everything else.{!tasksOn() && ' Connect Asana, Jira, monday.com or a code host in Settings to see tasks here too.'}</p>
      <div className="pri-plan">
        <span className="muted small" aria-live="polite">{plan ? `Picked by ${plan.by} at ${formatTime(new Date(plan.at))}.${plan.notes ? ' ' + plan.notes : ''}` : 'Picked by due dates, priority and dependencies.'}</span>
        {state.config.ai?.connected && <BusyButton className="btn tiny cc" busy="Planning…" onClick={planFocus}>{icons.spark}{plan ? 'Plan again' : 'Plan my day with AI'}</BusyButton>}</div>
      <input aria-label="Search tasks, code and conversations" className="field search" type="search" placeholder="Search all your tasks, code and conversations" value={query} onChange={(changeEvent) => setQuery(changeEvent.target.value)} /></div>
      <div className="scroll">{loading ? <div className="empty">Loading…</div> : results ? <>
        <div className="sub">Results{results.length ? ` · ${counts(results)}` : ''}</div>
        {results.length ? results.map((item) => renderItem(delayedUntil(item.key) ? 'delayed' : focus.some((entry) => entry.key === item.key) ? 'focus' : 'search')(item)) : <div className="empty">No open task, code item or conversation matches</div>}</> : <>
        {!!meetings.length && <><div className="sub">Meetings · next 24 hours</div><div className="pri-meet">{meetings.map((calendarEvent) => <span key={calendarEvent.id} className="w-ev">
          <span className="w-when">{meetingWhen(calendarEvent, now)}</span><span className="w-ev-name">{calendarEvent.summary || '(busy)'}</span>
          {calendarEvent.hangoutLink && <button className="btn tiny" onClick={openLink(calendarEvent.hangoutLink)}>Join</button>}</span>)}</div></>}
        <div className="sub">Today's focus{focus.length ? ` · ${counts(focus)}` : ''}</div>
        {focus.length ? focus.map(renderItem('focus')) : <div className="empty">Nothing pressing right now. All clear.</div>}
        {!!upcoming.length && <><div className="sub">Upcoming · {counts(upcoming)}</div>{upcoming.map(renderItem('upcoming'))}</>}
        {fold('rest', 'Everything else', rest)}
        {fold('delayed', 'Delayed', delayed)}</>}</div></div>
  </section>;
}

const KIND_NAMES = { task: 'task', code: 'code item', mail: 'conversation' };

function PriorityCode({ need: { item, why }, note, folded, children }) {
  return <div className="pri-row"><span className="chip purple pri-kind">{item.kind === 'run' ? 'Build' : 'Pull request'}</span>
    <a href="#" className="focus-item" onClick={(clickEvent) => { clickEvent.preventDefault(); gotoCode(item.id); }}>
      <span className={classNames('tdot', item.status === 'Changes requested' ? 'soon' : 'overdue')} /><span><span className="fi-name">{item.title}</span><span className="muted">{why} · {item.repo}</span>
        {!!folded && <span className="fi-code">{foldedText(folded)}</span>}
        {note && <span className="fi-note">{note}</span>}</span></a>
    {children}</div>;
}

function PriorityMail({ email, note, children }) {
  const aiAnalysis = aiReadOf(email);
  const next = aiAnalysis?.action_needed && aiAnalysis.action_needed !== 'None' ? aiAnalysis.action_needed : '';
  return <div className="pri-row"><span className="chip gray pri-kind" title={groupOf(email).length > 1 ? `${groupOf(email).length} copies` : 'Email conversation'}>Conversation</span><button className={classNames('pri-mail', `lv-${email.urgency.level}`, groupUnread(email) && 'unread')} onClick={() => gotoMail(email.key)}>
    <Avatar name={email.fromName} seed={email.fromAddress} className="sm" />
    <span className="pm-main"><span className="mi-top"><span className="mi-from">{email.fromName}</span><span className="mi-time">{formatShortDate(email.date)}</span></span>
      <span className="mi-subj">{email.subject}</span>
      <span className="muted">{aiAnalysis?.summary || email.snippet}</span>
      {next && <span className="pm-next"><b>Next:</b> {next}</span>}
      {note && <span className="fi-note">{note}</span>}
      <span className="chips"><LevelChip level={email.urgency.level} />
        {email.urgency.reasons.slice(0, 2).map((reason) => <span key={reason} className="chip gray">{reason}</span>)}</span></span></button>
    {children}<LevelSelect kind="threads" itemKey={email.key} /></div>;
}

// ---------- widget ----------
// A widget list shows everything; past 5 rows it scrolls (sized to exactly 5 rows), with a fade and an "N more" hint
function WList({ items, row: renderRow, empty }) {
  if (!items.length) return <p className="muted">{empty}</p>;
  const more = items.length - 5;
  return <><div className={classNames('w-list', more > 0 && 'scrolls')}>{items.map(renderRow)}</div>
    {more > 0 && <div className="scroll-hint">{icons.down}<span>{more} more</span></div>}</>;
}
const atEnd = (listElement) => listElement.scrollTop + listElement.clientHeight >= listElement.scrollHeight - 4;

const meetingWhen = (calendarEvent, now) => {
  const minutes = Math.round((eventStart(calendarEvent) - now) / 60000);
  return minutes <= 0 ? 'Now' : minutes < 60 ? `in ${minutes} min` : sameDay(eventStart(calendarEvent), now) ? formatTime(eventStart(calendarEvent)) : `Tomorrow ${formatTime(eventStart(calendarEvent))}`;
};

function Widget() {
  const widgetRef = useRef(null);
  const now = new Date();
  const upcoming = upcomingMeetings(now);
  const urgent = attentionMail();
  const dueTasks = rankedTasks(3);
  const when = (calendarEvent) => meetingWhen(calendarEvent, now);
  const markMore = () => { const widgetSection = widgetRef.current; if (widgetSection) widgetSection.classList.toggle('has-more', widgetSection.scrollTop + widgetSection.clientHeight < widgetSection.scrollHeight - 4); };
  const fitListHeights = () => {
    widgetRef.current?.querySelectorAll('.w-list.scrolls').forEach((listElement) => {
      const rows = listElement.children;
      listElement.style.maxHeight = `${rows[5].getBoundingClientRect().top - rows[0].getBoundingClientRect().top}px`;
      listElement.classList.toggle('at-end', atEnd(listElement));
    });
    markMore();
  };
  useLayoutEffect(fitListHeights);
  useWindowEvent('resize', fitListHeights);
  const onScroll = (scrollEvent) => { if (scrollEvent.target.classList.contains('w-list')) scrollEvent.target.classList.toggle('at-end', atEnd(scrollEvent.target)); markMore(); };
  return <section className="widget" ref={widgetRef} onScrollCapture={onScroll}>
    {state.timer && <div className="glass w-card"><h3><span className="rec" />Tracking</h3><div className="w-next"><span className="w-when"><Clock /></span><b>{state.timer.task?.name || 'Timer'}</b>
      <button className="btn tiny" onClick={stopTimer}>{icons.stop}Stop</button></div></div>}
    <div className="glass w-card"><h3>Up next <span className="count blue">{upcoming.length || ''}</span></h3>
      <WList items={upcoming} empty="No more meetings today" row={(calendarEvent, index) => <div key={calendarEvent.id} className={classNames('w-ev', index === 0 && 'first')}><span className="w-when">{when(calendarEvent)}</span><span className="w-ev-name">{calendarEvent.summary || '(busy)'}</span>
        {calendarEvent.hangoutLink && <button className="btn tiny" onClick={openLink(calendarEvent.hangoutLink)}>Join</button>}</div>} /></div>
    <div className="glass w-card"><h3>Needs attention <span className="count">{urgent.length || ''}</span></h3>
      <WList items={urgent} empty="Inbox is calm" row={(email) => <button key={email.key} className={classNames('w-mail', `lv-${email.urgency.level}`)} onClick={() => gotoMail(email.key)}><Avatar name={email.fromName} seed={email.fromAddress} className="sm" />
        <span><b>{email.fromName}</b><span className="muted">{aiReadOf(email)?.summary || email.subject}</span></span></button>} /></div>
    {tasksOn() && <div className="glass w-card"><h3>Due soon <span className="count orange">{dueTasks.length || ''}</span></h3>
      <WList items={dueTasks} empty="Nothing due" row={(rankedTask) => <FocusItem key={rankedTask.task.gid} {...rankedTask} />} /></div>}
    <div className="w-more">{icons.down}<span>More below</span></div>
  </section>;
}

// ---------- close dialog (full window only; closing the widget just returns to the full window) ----------
function CloseDialog() {
  const [remember, setRemember] = useState(false);
  const choose = async (choice) => {
    state.closeAsk = false; render();
    if (choice === 'cancel') return;
    if (remember) state.ui = await api.setCloseAction(choice);
    if (choice === 'quit') api.quit(); else { state.ui = await api.widget(true); render(); }
  };
  const dialogRef = useDialog(() => choose('cancel'));
  return <div className="modal-back"><div ref={dialogRef} className="modal glass" role="dialog" aria-modal="true" aria-labelledby="close-title">
    <div className="app-icon sm">{icons.spark}</div>
    <h2 id="close-title">Close Workmate Desk?</h2>
    <p>Keep it on your desktop as a widget, or quit it completely. You won't get notifications while it's closed.</p>
    <label className="check"><input type="checkbox" checked={remember} onChange={(changeEvent) => setRemember(changeEvent.target.checked)} /> Don't ask again</label>
    <div className="modal-actions">
      <button className="btn primary" autoFocus onClick={() => choose('widget')}>Turn into widget</button>
      <button className="btn ghost" onClick={() => choose('quit')}>Quit</button>
      <button className="btn ghost" onClick={() => choose('cancel')}>Cancel</button>
    </div></div></div>;
}

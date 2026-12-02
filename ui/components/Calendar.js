import Urgency from '../lib/urgency';
import { S, render, store, cx, I, key, sameDay, fmtTime, htmlToText, allTasks, isJira, dueClass, openLink } from '../lib/core';
import { calGrid, itemsByDay, setCalMonth, setHidden, isHiddenEv, declined, evStart, evEnd, gotoMail, gotoTask, showTasks } from '../lib/data';
import { Resizer } from './App';
import { TaskRow } from './Mail';
import { RelatedMail } from './Tasks';

const pick = (it, day) => (e) => {
  e.stopPropagation();
  if (day) S.calDay = day;
  const same = S.calItem?.id === it.id && S.calItem?.kind === it.kind;
  S.calItem = same && !day ? null : { kind: it.kind, id: it.id };
  render();
};

function Chip({ it, day }) {
  if (it.kind === 'event') return <div className={cx('cchip ev', declined(it.e) && 'declined', isHiddenEv(it.e) && 'hidden-ev')} onClick={pick(it, day)}>{!it.allDay && <span>{fmtTime(evStart(it.e))}</span>}{it.e.summary || '(busy)'}</div>;
  return <div className={cx('cchip task', dueClass(it.t))} onClick={pick(it, day)}>◆ {it.t.name}</div>;
}

export default function Calendar() {
  const grid = calGrid(S.calMonth);
  const byDay = itemsByDay();
  const routineCount = S.events.filter((e) => e.recurringEventId).length;
  const hiddenCount = S.events.filter(isHiddenEv).length;
  const today = new Date();
  const selKey = S.calDay || key(today);
  const [y, mo, da] = selKey.split('-').map(Number);
  const selDate = new Date(y, mo - 1, da);
  const dayItems = byDay.get(selKey) || [];
  const undated = allTasks().filter((t) => !Urgency.dueDate(t)).length;
  const shift = (n) => setCalMonth(new Date(S.calMonth.getFullYear(), S.calMonth.getMonth() + n, 1));
  return <section className="cal">
    <div className="pane glass cal-main">
      <div className="cal-head">
        <h2><b>{S.calMonth.toLocaleDateString([], { month: 'long' })}</b> {S.calMonth.getFullYear()}</h2>
        <div className="legend"><span className="ldot ev" />Calendar<span className="ldot task" />Task due</div>
        {!!routineCount && <button className={cx('btn tiny', S.showRoutine ? 'ghost' : 'primary')} title="Recurring events such as standups and 1:1s"
          onClick={() => { S.showRoutine = !S.showRoutine; store.set('showRoutine', S.showRoutine); S.calItem = null; render(); }}>{S.showRoutine ? 'Hide routine' : `Show routine (${routineCount})`}</button>}
        {!!hiddenCount && <button className={cx('btn tiny', S.showHidden ? 'primary' : 'ghost')} title="Events you hid in Workmate Desk" onClick={() => { S.showHidden = !S.showHidden; render(); }}>{I.eye}Hidden ({hiddenCount})</button>}
        <div className="cal-nav"><button className="icon" onClick={() => shift(-1)}>{I.back}</button>
          <button className="btn ghost tiny" onClick={() => setCalMonth(new Date(today.getFullYear(), today.getMonth(), 1), key(today))}>Today</button>
          <button className="icon" onClick={() => shift(1)}>{I.fwd}</button></div>
      </div>
      <div className="cal-dow">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <span key={d}>{d}</span>)}</div>
      <div className="cal-grid">{grid.map((d) => {
        const k = key(d), items = byDay.get(k) || [];
        return <div key={k} className={cx('cell', d.getMonth() !== S.calMonth.getMonth() && 'out', sameDay(d, today) && 'today', k === selKey && 'sel')} onClick={() => { S.calDay = k; S.calItem = null; render(); }}>
          <span className="num">{d.getDate()}</span>
          <div className="cell-items">{items.slice(0, 3).map((it) => <Chip key={it.kind + it.id} it={it} day={k} />)}{items.length > 3 && <div className="more">+{items.length - 3} more</div>}</div></div>;
      })}</div>
    </div>
    <aside className="pane glass cal-side"><div className="scroll">
      <h2 className="side-date">{selDate.toLocaleDateString([], { weekday: 'long' })}<br /><span className="muted">{selDate.toLocaleDateString([], { day: 'numeric', month: 'long' })}</span></h2>
      {dayItems.length ? dayItems.map((it) => <DayItem key={it.kind + it.id} it={it} />) : <div className="empty">Nothing scheduled</div>}
      {!!undated && <button className="noise-toggle" onClick={showTasks}>{undated} open {undated === 1 ? 'task has' : 'tasks have'} no due date</button>}
    </div><Resizer name="w-cal" dir="left" /></aside>
  </section>;
}

const MiniMail = ({ m }) => <a href="#" className="mini-mail" onClick={(e) => { e.preventDefault(); e.stopPropagation(); gotoMail(m.key); }}><b>{m.fromName}</b> {m.subject}</a>;

function DayItem({ it }) {
  const open = S.calItem?.kind === it.kind && S.calItem?.id === it.id;
  const keep = (e) => e.stopPropagation(); // clicks on plain text inside an opened item don't collapse it
  const act = (fn) => (e) => { e.stopPropagation(); fn(); };
  if (it.kind === 'event') {
    const e = it.e;
    const time = it.allDay ? 'All day' : `${fmtTime(evStart(e))} – ${fmtTime(evEnd(e))}`;
    let detail = null;
    if (open) {
      const att = (e.attendees || []).filter((a) => !a.self);
      const addrs = new Set(att.map((a) => a.email.toLowerCase()));
      const mails = S.emails.filter((m) => addrs.has(m.fromAddr)).slice(0, 5);
      const tasks = Urgency.matchTasks({ subject: e.summary || '', snippet: '' }, allTasks());
      detail = <div className="di-detail" onClick={keep}>
        {e.location && <p>📍 {e.location}</p>}
        <div className="row">{e.hangoutLink && <button className="btn tiny" onClick={openLink(e.hangoutLink)}>Join Meet</button>}
          <button className="btn tiny ghost" onClick={openLink(e.htmlLink)}>{I.ext}Google Calendar</button></div>
        <div className="row">{isHiddenEv(e)
          ? <button className="btn tiny ghost" onClick={act(() => setHidden({ ids: S.hiddenEv.ids.filter((x) => x !== e.id), series: S.hiddenEv.series.filter((x) => x !== (e.recurringEventId || '')) }, 'Event shown again'))}>Unhide</button>
          : <><button className="btn tiny ghost" onClick={act(() => setHidden({ ids: [...S.hiddenEv.ids, e.id] }, 'Event hidden in Workmate Desk'))}>Hide this event</button>
            {e.recurringEventId && <button className="btn tiny ghost" onClick={act(() => setHidden({ series: [...S.hiddenEv.series, e.recurringEventId] }, 'Series hidden in Workmate Desk'))}>Hide whole series</button>}</>}
          <span className="muted hint-sm">Only in Workmate Desk. Your Google Calendar is not changed.</span></div>
        {!!att.length && <><div className="sub">{att.length} guests</div><p className="muted">{att.slice(0, 8).map((a) => a.displayName || a.email).join(', ')}{att.length > 8 ? '…' : ''}</p></>}
        {e.description && <p className="desc">{htmlToText(e.description).slice(0, 600)}</p>}
        {!!mails.length && <><div className="sub">Recent mail from guests</div>{mails.map((m) => <MiniMail key={m.key} m={m} />)}</>}
        {!!tasks.length && <><div className="sub">Related tasks</div>{tasks.map((t) => <TaskRow key={t.gid} t={t} />)}</>}
      </div>;
    }
    return <div className={cx('day-item ev', open && 'open', declined(e) && 'declined', isHiddenEv(e) && 'hidden-ev')} onClick={pick(it)}>
      <span className="bar" /><div><div className="di-time">{time}</div><div className="di-title">{e.summary || '(busy)'}</div>{detail}</div></div>;
  }
  const t = it.t;
  return <div className={cx('day-item task', dueClass(t), open && 'open')} onClick={pick(it)}>
    <span className="bar" /><div><div className="di-time">{t.due_at ? fmtTime(new Date(t.due_at)) : 'Due'} · {isJira(t.gid) ? 'Jira' : 'Asana'}</div><div className="di-title">{t.name}</div>
      {open && <div className="di-detail" onClick={keep}>
        {!!t.projects?.length && <p className="muted">{t.projects.map((p) => p.name).join(', ')}</p>}
        {t.notes && <p className="desc">{t.notes.slice(0, 500)}</p>}
        <div className="row"><button className="btn tiny" onClick={act(() => gotoTask(t.gid))}>Open task</button><button className="btn tiny ghost" onClick={openLink(t.permalink_url)}>{I.ext}{isJira(t.gid) ? 'Jira' : 'Asana'}</button></div>
        <RelatedMail gid={t.gid} />
      </div>}</div></div>;
}

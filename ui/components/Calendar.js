import Urgency from '../lib/urgency';
import { state, render, store, classNames, icons, key, sameDay, formatTime, htmlToText, allTasks, isJira, dueClass, openLink } from '../lib/core';
import { calendarGrid, itemsByDay, setCalendarMonth, setHidden, isHiddenEvent, declined, eventStart, eventEnd, gotoTask, showTasks } from '../lib/data';
import { Resizer, TaskRow, MiniMail, RelatedMail } from './shared';

const pick = (calendarItem, dayKey) => (clickEvent) => {
  clickEvent.stopPropagation();
  if (dayKey) state.calendarDay = dayKey;
  const same = state.calendarItem?.id === calendarItem.id && state.calendarItem?.kind === calendarItem.kind;
  state.calendarItem = same && !dayKey ? null : { kind: calendarItem.kind, id: calendarItem.id };
  render();
};

function Chip({ it: calendarItem, day: dayKey }) {
  if (calendarItem.kind === 'event') return <div className={classNames('cchip ev', declined(calendarItem.calendarEvent) && 'declined', isHiddenEvent(calendarItem.calendarEvent) && 'hidden-ev')} onClick={pick(calendarItem, dayKey)}>{!calendarItem.allDay && <span>{formatTime(eventStart(calendarItem.calendarEvent))}</span>}{calendarItem.calendarEvent.summary || '(busy)'}</div>;
  return <div className={classNames('cchip task', dueClass(calendarItem.task))} onClick={pick(calendarItem, dayKey)}>◆ {calendarItem.task.name}</div>;
}

export default function Calendar() {
  const grid = calendarGrid(state.calendarMonth);
  const byDay = itemsByDay();
  const routineCount = state.events.filter((calendarEvent) => calendarEvent.recurringEventId).length;
  const hiddenCount = state.events.filter(isHiddenEvent).length;
  const today = new Date();
  const selectedDayKey = state.calendarDay || key(today);
  const [year, month, dayOfMonth] = selectedDayKey.split('-').map(Number);
  const selectedDate = new Date(year, month - 1, dayOfMonth);
  const dayItems = byDay.get(selectedDayKey) || [];
  const undated = allTasks().filter((task) => !Urgency.dueDate(task)).length;
  const shift = (monthOffset) => setCalendarMonth(new Date(state.calendarMonth.getFullYear(), state.calendarMonth.getMonth() + monthOffset, 1));
  return <section className="cal">
    <div className="pane glass cal-main">
      <div className="cal-head">
        <h2><b>{state.calendarMonth.toLocaleDateString([], { month: 'long' })}</b> {state.calendarMonth.getFullYear()}</h2>
        <div className="legend"><span className="ldot ev" />Calendar<span className="ldot task" />Task due</div>
        {!!routineCount && <button className={classNames('btn tiny', state.showRoutine ? 'ghost' : 'primary')} title="Recurring events such as standups and 1:1s"
          onClick={() => { state.showRoutine = !state.showRoutine; store.set('showRoutine', state.showRoutine); state.calendarItem = null; render(); }}>{state.showRoutine ? 'Hide routine' : `Show routine (${routineCount})`}</button>}
        {!!hiddenCount && <button className={classNames('btn tiny', state.showHidden ? 'primary' : 'ghost')} title="Events you hid in Workmate Desk" onClick={() => { state.showHidden = !state.showHidden; render(); }}>{icons.eye}Hidden ({hiddenCount})</button>}
        <div className="cal-nav"><button className="icon" onClick={() => shift(-1)}>{icons.back}</button>
          <button className="btn ghost tiny" onClick={() => setCalendarMonth(new Date(today.getFullYear(), today.getMonth(), 1), key(today))}>Today</button>
          <button className="icon" onClick={() => shift(1)}>{icons.forward}</button></div>
      </div>
      <div className="cal-dow">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((weekday) => <span key={weekday}>{weekday}</span>)}</div>
      <div className="cal-grid">{grid.map((cellDate) => {
        const dayKey = key(cellDate), items = byDay.get(dayKey) || [];
        return <div key={dayKey} className={classNames('cell', cellDate.getMonth() !== state.calendarMonth.getMonth() && 'out', sameDay(cellDate, today) && 'today', dayKey === selectedDayKey && 'sel')} onClick={() => { state.calendarDay = dayKey; state.calendarItem = null; render(); }}>
          <span className="num">{cellDate.getDate()}</span>
          <div className="cell-items">{items.slice(0, 3).map((calendarItem) => <Chip key={calendarItem.kind + calendarItem.id} it={calendarItem} day={dayKey} />)}{items.length > 3 && <div className="more">+{items.length - 3} more</div>}</div></div>;
      })}</div>
    </div>
    <aside className="pane glass cal-side"><div className="scroll">
      <h2 className="side-date">{selectedDate.toLocaleDateString([], { weekday: 'long' })}<br /><span className="muted">{selectedDate.toLocaleDateString([], { day: 'numeric', month: 'long' })}</span></h2>
      {dayItems.length ? dayItems.map((calendarItem) => <DayItem key={calendarItem.kind + calendarItem.id} it={calendarItem} />) : <div className="empty">Nothing scheduled</div>}
      {!!undated && <button className="noise-toggle" onClick={showTasks}>{undated} open {undated === 1 ? 'task has' : 'tasks have'} no due date</button>}
    </div><Resizer name="w-cal" direction="left" /></aside>
  </section>;
}

function DayItem({ it: calendarItem }) {
  const open = state.calendarItem?.kind === calendarItem.kind && state.calendarItem?.id === calendarItem.id;
  const keep = (clickEvent) => clickEvent.stopPropagation(); // clicks on plain text inside an opened item don't collapse it
  const withoutCollapsing = (action) => (clickEvent) => { clickEvent.stopPropagation(); action(); };
  if (calendarItem.kind === 'event') {
    const calendarEvent = calendarItem.calendarEvent;
    const time = calendarItem.allDay ? 'All day' : `${formatTime(eventStart(calendarEvent))} – ${formatTime(eventEnd(calendarEvent))}`;
    let detail = null;
    if (open) {
      const attendees = (calendarEvent.attendees || []).filter((attendee) => !attendee.self);
      const attendeeAddresses = new Set(attendees.map((attendee) => attendee.email.toLowerCase()));
      const mails = state.emails.filter((email) => attendeeAddresses.has(email.fromAddress)).slice(0, 5);
      const tasks = Urgency.matchTasks({ subject: calendarEvent.summary || '', snippet: '' }, allTasks());
      detail = <div className="di-detail" onClick={keep}>
        {calendarEvent.location && <p>📍 {calendarEvent.location}</p>}
        <div className="row">{calendarEvent.hangoutLink && <button className="btn tiny" onClick={openLink(calendarEvent.hangoutLink)}>Join Meet</button>}
          <button className="btn tiny ghost" onClick={openLink(calendarEvent.htmlLink)}>{icons.externalLink}Google Calendar</button></div>
        <div className="row">{isHiddenEvent(calendarEvent)
          ? <button className="btn tiny ghost" onClick={withoutCollapsing(() => setHidden({ ids: state.hiddenEvents.ids.filter((hiddenId) => hiddenId !== calendarEvent.id), series: state.hiddenEvents.series.filter((hiddenSeriesId) => hiddenSeriesId !== (calendarEvent.recurringEventId || '')) }, 'Event shown again'))}>Unhide</button>
          : <><button className="btn tiny ghost" onClick={withoutCollapsing(() => setHidden({ ids: [...state.hiddenEvents.ids, calendarEvent.id] }, 'Event hidden in Workmate Desk'))}>Hide this event</button>
            {calendarEvent.recurringEventId && <button className="btn tiny ghost" onClick={withoutCollapsing(() => setHidden({ series: [...state.hiddenEvents.series, calendarEvent.recurringEventId] }, 'Series hidden in Workmate Desk'))}>Hide whole series</button>}</>}
          <span className="muted hint-sm">Only in Workmate Desk. Your Google Calendar is not changed.</span></div>
        {!!attendees.length && <><div className="sub">{attendees.length} guests</div><p className="muted">{attendees.slice(0, 8).map((attendee) => attendee.displayName || attendee.email).join(', ')}{attendees.length > 8 ? '…' : ''}</p></>}
        {calendarEvent.description && <p className="desc">{htmlToText(calendarEvent.description).slice(0, 600)}</p>}
        {!!mails.length && <><div className="sub">Recent mail from guests</div>{mails.map((email) => <MiniMail key={email.key} email={email} />)}</>}
        {!!tasks.length && <><div className="sub">Related tasks</div>{tasks.map((task) => <TaskRow key={task.gid} task={task} />)}</>}
      </div>;
    }
    return <div className={classNames('day-item ev', open && 'open', declined(calendarEvent) && 'declined', isHiddenEvent(calendarEvent) && 'hidden-ev')} onClick={pick(calendarItem)}>
      <span className="bar" /><div><div className="di-time">{time}</div><div className="di-title">{calendarEvent.summary || '(busy)'}</div>{detail}</div></div>;
  }
  const task = calendarItem.task;
  return <div className={classNames('day-item task', dueClass(task), open && 'open')} onClick={pick(calendarItem)}>
    <span className="bar" /><div><div className="di-time">{task.due_at ? formatTime(new Date(task.due_at)) : 'Due'} · {isJira(task.gid) ? 'Jira' : 'Asana'}</div><div className="di-title">{task.name}</div>
      {open && <div className="di-detail" onClick={keep}>
        {!!task.projects?.length && <p className="muted">{task.projects.map((project) => project.name).join(', ')}</p>}
        {task.notes && <p className="desc">{task.notes.slice(0, 500)}</p>}
        <div className="row"><button className="btn tiny" onClick={withoutCollapsing(() => gotoTask(task.gid))}>Open task</button><button className="btn tiny ghost" onClick={openLink(task.permalink_url)}>{icons.externalLink}{isJira(task.gid) ? 'Jira' : 'Asana'}</button></div>
        <RelatedMail gid={task.gid} />
      </div>}</div></div>;
}

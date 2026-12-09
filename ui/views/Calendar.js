import { useEffect } from 'react';
import Urgency from '../models/urgency';
import { state, shownAddress, api, render, store, hue, classNames, icons, key, sameDay, formatTime, htmlToText, allTasks, isJira, dueClass, dueLabel, openLink, DAY } from '../models/core';
import { loadMilestones, milestoneState } from '../controllers/milestones';
import { calendarGrid, itemsByDay, rangeTasks, hideTask, isHiddenTask, startOfDay, boardsOf, setCalendarMonth, setHidden, isHiddenEvent, declined, eventStart, eventEnd, gotoTask, showTasks, outlookWithoutCalendar } from '../controllers/data';
import { Resizer, TaskRow, MiniMail, RelatedMail, hoverCard, pressable, AccountProblems } from './shared';

const pick = (calendarItem, dayKey) => (clickEvent) => {
  clickEvent.stopPropagation();
  if (dayKey) { state.calendarDay = dayKey; state.calendarSide = null; }
  const same = state.calendarItem?.id === calendarItem.id && state.calendarItem?.kind === calendarItem.kind;
  state.calendarItem = same && !dayKey ? null : { kind: calendarItem.kind, id: calendarItem.id };
  render();
};

function Chip({ it: calendarItem, day: dayKey }) {
  if (calendarItem.kind === 'event') return <div className={classNames('cchip ev', declined(calendarItem.calendarEvent) && 'declined', isHiddenEvent(calendarItem.calendarEvent) && 'hidden-ev')} {...hoverCard(() => <EventCard calendarEvent={calendarItem.calendarEvent} allDay={calendarItem.allDay} />)} {...pressable(pick(calendarItem, dayKey))}>{!calendarItem.allDay && <span>{formatTime(eventStart(calendarItem.calendarEvent))}</span>}{calendarItem.calendarEvent.summary || '(busy)'}</div>;
  if (calendarItem.kind === 'milestone') return <div className={classNames('cchip ms', MILESTONE_TONE[milestoneState(calendarItem.milestone)])} {...hoverCard(() => lines(milestoneTip(calendarItem.milestone)))} {...pressable(pick(calendarItem, dayKey))}>⬥ {calendarItem.milestone.name}</div>;
  return <div className={classNames('cchip task', dueClass(calendarItem.task))} style={{ '--pc': projectColour(calendarItem.task) }} {...hoverCard(() => lines(taskTip(calendarItem.task)))} {...pressable(pick(calendarItem, dayKey))}>◆ {calendarItem.task.name}</div>;
}

// what each calendar item is, on hover
const projectNames = (task) => boardsOf(task).map((project) => project.name).filter(Boolean).join(', ');
const SOURCE_NAME = { jira: 'Jira', monday: 'monday.com', github: 'GitHub', azure: 'Azure DevOps' };
const taskTip = (task) => [task.name, `${SOURCE_NAME[task.source] || 'Asana'}  · ${projectNames(task) || 'no project'}`, task.start_on ? dateRange(task) : dueLabel(task),
  task.status && `Status: ${task.status}`, task.assignee?.name && `Assigned to ${task.assignee.name}`, isHiddenTask(task.gid) && 'Hidden on the calendar', 'Click for details'].filter(Boolean).join('\n');
// the guests besides you, counted the same way here and in the day panel
export const otherGuests = (calendarEvent) => (calendarEvent.attendees || []).filter((attendee) => !attendee.self);
const guestCount = (calendarEvent) => { const count = otherGuests(calendarEvent).length; return count ? `${count} guest${count === 1 ? '' : 's'} besides you` : ''; };
function EventCard({ calendarEvent, allDay }) {
  const start = eventStart(calendarEvent), guests = otherGuests(calendarEvent);
  const description = calendarEvent.description ? htmlToText(calendarEvent.description).trim() : '';
  return <>
    <b className="hc-title">{calendarEvent.summary || '(busy)'}</b>
    <p>{start.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} · {allDay ? 'all day' : `${formatTime(start)} – ${formatTime(eventEnd(calendarEvent))}`}</p>
    {calendarEvent.location && <p className="with-icon"><span aria-label="Location">{icons.mapPin}</span>{calendarEvent.location}</p>}
    {calendarEvent.organizer && !calendarEvent.organizer.self && <p>Organised by {calendarEvent.organizer.displayName || calendarEvent.organizer.email}</p>}
    {!!guests.length && <p>{guestCount(calendarEvent)}: {guests.slice(0, 6).map((attendee) => attendee.displayName || attendee.email).join(', ')}{guests.length > 6 ? ` and ${guests.length - 6} more` : ''}</p>}
    {calendarEvent.hangoutLink && <p>Has an online meeting link</p>}
    {calendarEvent.recurringEventId && <p>Repeats (routine)</p>}
    {declined(calendarEvent) && <p className="hc-warn">You declined</p>}
    {isHiddenEvent(calendarEvent) && <p>Hidden in Workmate Desk</p>}
    {description && <p className="hc-desc">{description.slice(0, 400)}{description.length > 400 ? '…' : ''}</p>}
    <p className="muted small">Click for details</p>
  </>;
}
const lines = (text) => { const [first, ...rest] = text.split('\n'); return <><b className="hc-title">{first}</b>{rest.map((line, index) => <p key={index} className={line === 'Click for details' ? 'muted small' : undefined}>{line}</p>)}</>; };
const milestoneTip = (milestone) => [`Milestone: ${milestone.name}`, `${milestone.source} · ${milestone.project}`, milestone.due ? `Due ${shortDate(milestone.due)} · ${milestoneState(milestone)}` : milestoneState(milestone),
  milestone.total && `${milestone.total - milestone.open} of ${milestone.total} issues done`].filter(Boolean).join('\n');
const itemName = (calendarItem) => ({ event: calendarItem.calendarEvent?.summary, milestone: calendarItem.milestone?.name }[calendarItem.kind] ?? calendarItem.task?.name) || '(busy)';

// each project its own colour; ServiceOps doesn't count, and a task with no other project is white
const SKIPPED_PROJECT = /service\s*ops/i;
const projectColour = (task) => { const project = boardsOf(task).find((candidate) => !SKIPPED_PROJECT.test(candidate.name || '')); return project ? `hsl(${hue(project.gid)} 72% 62%)` : '#ffffff'; };
const shortDate = (dateText) => new Date(`${dateText}T00:00`).toLocaleDateString([], { day: 'numeric', month: 'short' });
const dateRange = (task) => `${shortDate(task.start_on)} → ${dueLabel(task).replace(/^Due /, '')}`;
const MILESTONE_TONE = { Overdue: 'overdue', 'Due this week': 'soon', Done: 'done' };
const MILESTONE_GROUPS = ['Overdue', 'Due this week', 'Upcoming', 'No date', 'Done'];
const toggleStored = (stateKey) => () => { state[stateKey] = !state[stateKey]; store.set(stateKey, state[stateKey]); state.calendarItem = null; render(); };

const MAX_LANES = 3, MAX_ITEMS = 3;
const dayIndex = (date, weekStart) => Math.round((startOfDay(date) - weekStart) / DAY);
const selectDay = (dayKey) => () => { state.calendarDay = dayKey; state.calendarItem = null; state.calendarSide = null; render(); };

// one week row: day boxes underneath, task-range bars in lanes across them, then each day's own items
function Week({ days, byDay, ranges, today, selectedDayKey }) {
  const weekStart = startOfDay(days[0]);
  const segments = ranges.filter((range) => range.start <= days[6] && range.end >= weekStart)
    .map((range) => ({ ...range, from: Math.max(0, dayIndex(range.start, weekStart)), to: Math.min(6, dayIndex(range.end, weekStart)) }))
    .sort((first, second) => first.from - second.from || (second.to - second.from) - (first.to - first.from));
  const laneEnds = [];
  for (const segment of segments) {
    let lane = laneEnds.findIndex((lastDay) => lastDay < segment.from);
    if (lane < 0) { lane = laneEnds.length; laneEnds.push(-1); }
    laneEnds[lane] = segment.to; segment.lane = lane;
  }
  const lanes = Math.min(laneEnds.length, MAX_LANES), rangeIds = new Set(segments.map((segment) => segment.task.gid));
  return <div className="cal-week" style={{ gridTemplateRows: `28px ${lanes ? `repeat(${lanes}, 20px) ` : ''}minmax(0, 1fr)` }}>
    {days.map((cellDate, index) => {
      const dayKey = key(cellDate), milestones = (byDay.get(dayKey) || []).filter((item) => item.kind === 'milestone');
      return <div key={dayKey} className={classNames('cell', cellDate.getMonth() !== state.calendarMonth.getMonth() && 'out', sameDay(cellDate, today) && 'today', dayKey === selectedDayKey && 'sel', milestones.length && 'has-ms')}
        style={{ gridColumn: index + 1, gridRow: '1 / -1' }} {...pressable(selectDay(dayKey), cellDate.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' }))} aria-pressed={dayKey === selectedDayKey}>
        <span className="cell-top">{milestones.length ? <span className="ms-flag" {...hoverCard(() => milestones.map((item, index) => <div key={index}>{lines(milestoneTip(item.milestone))}</div>))}>⬥ {milestones.length > 1 ? milestones.length : 'Milestone'}</span> : <span />}<span className="num">{cellDate.getDate()}</span></span></div>;
    })}
    {segments.filter((segment) => segment.lane < MAX_LANES).map((segment) => {
      const starts = dayIndex(segment.start, weekStart) === segment.from, ends = dayIndex(segment.end, weekStart) === segment.to;
      return <div key={segment.task.gid} className={classNames('cbar', dueClass(segment.task), starts && 'starts', ends && 'ends', isHiddenTask(segment.task.gid) && 'hidden-ev')} style={{ '--pc': projectColour(segment.task), gridColumn: `${segment.from + 1} / ${segment.to + 2}`, gridRow: segment.lane + 2 }}
        {...hoverCard(() => lines(taskTip(segment.task)))} {...pressable(pick({ kind: 'task', id: segment.task.gid }, key(days[segment.from])), segment.task.name)}>
        <span className="cbar-name">{starts ? '' : '‹ '}{segment.task.name}</span>{ends && <span className="cbar-due">◆</span>}</div>;
    })}
    {days.map((cellDate, index) => {
      const dayKey = key(cellDate);
      const items = (byDay.get(dayKey) || []).filter((item) => !item.span && !(item.kind === 'task' && rangeIds.has(item.id)));
      const overflow = [...items.slice(MAX_ITEMS).map(itemName), ...segments.filter((segment) => segment.lane >= MAX_LANES && segment.from <= index && segment.to >= index).map((segment) => segment.task.name)];
      const hidden = overflow.length;
      return <div key={dayKey} className={classNames('cell-items', cellDate.getMonth() !== state.calendarMonth.getMonth() && 'out')} style={{ gridColumn: index + 1, gridRow: lanes + 2 }} onClick={selectDay(dayKey)}>
        {items.slice(0, MAX_ITEMS).map((calendarItem) => <Chip key={calendarItem.kind + calendarItem.id} it={calendarItem} day={dayKey} />)}{hidden > 0 && <div className="more" {...hoverCard(() => <><b className="hc-title">{hidden} more</b>{overflow.map((line, index) => <p key={index}>{line}</p>)}<p className="muted small">Click the day to see them all</p></>)}>+{hidden} more</div>}</div>;
    })}
  </div>;
}

export default function Calendar() {
  useEffect(() => { if (!state.milestones) loadMilestones(); }, []);
  const grid = calendarGrid(state.calendarMonth);
  const byDay = itemsByDay(), ranges = rangeTasks();
  const routineCount = state.events.filter((calendarEvent) => calendarEvent.recurringEventId).length;
  const hiddenCount = state.events.filter(isHiddenEvent).length + allTasks().filter((task) => isHiddenTask(task.gid)).length;
  const today = new Date();
  const selectedDayKey = state.calendarDay || key(today);
  const [year, month, dayOfMonth] = selectedDayKey.split('-').map(Number);
  const selectedDate = new Date(year, month - 1, dayOfMonth);
  const onSelectedDay = (byDay.get(selectedDayKey) || []), selectedIds = new Set(onSelectedDay.map((item) => item.id));
  const dayItems = [...onSelectedDay, ...ranges.filter((range) => range.start <= selectedDate && selectedDate < range.end && !selectedIds.has(range.task.gid)).map((range) => ({ kind: 'task', id: range.task.gid, task: range.task, sort: Infinity }))];
  const undated = allTasks().filter((task) => !Urgency.dueDate(task)).length;
  const milestoneAlerts = (state.milestones?.list || []).filter((milestone) => ['Overdue', 'Due this week'].includes(milestoneState(milestone))).length;
  const shift = (monthOffset) => setCalendarMonth(new Date(state.calendarMonth.getFullYear(), state.calendarMonth.getMonth() + monthOffset, 1));
  const noCalendar = outlookWithoutCalendar();
  return <section className="cal">
    <div className="pane glass cal-main">
      <AccountProblems part="calendar" />
      {!!noCalendar.length && <p className="muted small cal-note">{noCalendar.map((account) => shownAddress(account.email)).join(', ')} {noCalendar.length > 1 ? 'were' : 'was'} connected before Outlook calendars were supported. Reconnect {noCalendar.length > 1 ? 'them' : 'it'} in Settings → Accounts to show {noCalendar.length > 1 ? 'their' : 'its'} calendar here.</p>}
      <div className="cal-head">
        <h2><b>{state.calendarMonth.toLocaleDateString([], { month: 'long' })}</b> {state.calendarMonth.getFullYear()}</h2>
        <span className="legend-help" title="Blue: calendar events · Tasks: one colour per project (white when it has no project besides ServiceOps), red edge once overdue · Bars: a task from its start to its due date · Purple ⬥: milestones" aria-label="Colour key">?</span>
        <button className={classNames('btn tiny', state.showRanges ? 'primary' : 'ghost')} title="Show each task on every day from its start date to its due date" onClick={toggleStored('showRanges')}>Task ranges</button>
        <button className={classNames('btn tiny', state.calendarSide === 'milestones' ? 'primary' : 'ghost')} title="Quick check: which milestones are overdue, due this week or coming up"
          onClick={() => { state.calendarSide = state.calendarSide === 'milestones' ? null : 'milestones'; render(); }}>⬥ Milestones{milestoneAlerts ? ` (${milestoneAlerts})` : ''}</button>
        {!!routineCount && <button className={classNames('btn tiny', state.showRoutine ? 'ghost' : 'primary')} title="Recurring events such as standups and 1:1s"
          onClick={toggleStored('showRoutine')}>{state.showRoutine ? 'Hide routine' : `Show routine (${routineCount})`}</button>}
        {!!hiddenCount && <button className={classNames('btn tiny', state.showHidden ? 'primary' : 'ghost')} title="Events and tasks you hid on this calendar" onClick={() => { state.showHidden = !state.showHidden; render(); }}>{icons.eye}Hidden ({hiddenCount})</button>}
        <div className="cal-nav"><button className="icon" onClick={() => shift(-1)} aria-label="Previous month" title="Previous month">{icons.back}</button>
          <button className="btn ghost tiny" onClick={() => setCalendarMonth(new Date(today.getFullYear(), today.getMonth(), 1), key(today))}>Today</button>
          <button className="icon" onClick={() => shift(1)} aria-label="Next month" title="Next month">{icons.forward}</button></div>
      </div>
      <div className="cal-dow">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((weekday) => <span key={weekday}>{weekday}</span>)}</div>
      <div className="cal-grid">{Array.from({ length: 6 }, (_, weekIndex) => grid.slice(weekIndex * 7, weekIndex * 7 + 7))
        .map((days) => <Week key={key(days[0])} days={days} byDay={byDay} ranges={ranges} today={today} selectedDayKey={selectedDayKey} />)}</div>
    </div>
    <aside className="pane glass cal-side"><div className="scroll">{state.calendarSide === 'milestones' ? <MilestonePanel /> : <>
      <h2 className="side-date">{selectedDate.toLocaleDateString([], { weekday: 'long' })}<br /><span className="muted">{selectedDate.toLocaleDateString([], { day: 'numeric', month: 'long' })}</span></h2>
      {dayItems.length ? dayItems.map((calendarItem) => <DayItem key={calendarItem.kind + calendarItem.id} it={calendarItem} />) : <div className="empty">Nothing scheduled</div>}
      {!!undated && <button className="noise-toggle" onClick={showTasks}>{undated} open {undated === 1 ? 'task has' : 'tasks have'} no due date</button>}
    </>}</div><Resizer name="w-cal" direction="left" /></aside>
  </section>;
}

function MilestonePanel() {
  const milestones = state.milestones;
  const heading = <h2 className="side-date">Milestones<br /><span className="muted">Asana, Jira versions and GitHub</span></h2>;
  if (!milestones || (milestones.loading && !milestones.list.length)) return <>{heading}<div className="empty">Loading milestones…</div></>;
  if (!milestones.list.length) return <>{heading}<div className="empty">No milestones<br /><span className="muted">Asana milestones on your boards, Jira versions of your issues' projects and GitHub milestones of your repositories show here.</span></div></>;
  return <>{heading}{MILESTONE_GROUPS.map((group) => [group, milestones.list.filter((milestone) => milestoneState(milestone) === group)]).filter(([, list]) => list.length)
    .map(([group, list]) => <div key={group}><div className="sub">{group} {list.length}</div>{list.map((milestone) => <MilestoneRow key={milestone.id} milestone={milestone} />)}</div>)}</>;
}

// an Asana milestone opens as a task; Jira and GitHub ones open on the web
function MilestoneRow({ milestone }) {
  const status = milestoneState(milestone), finished = milestone.total ? milestone.total - milestone.open : 0;
  return <div className={classNames('day-item ms', MILESTONE_TONE[status])} {...pressable(milestone.gid ? () => gotoTask(milestone.gid) : () => api.open(milestone.url))}>
    <span className="bar" /><div><div className="di-time">{milestone.source} · {milestone.project}{milestone.due ? ` · ${shortDate(milestone.due)}` : ''}</div><div className="di-title">{milestone.name}</div>
      <div className="chips"><span className={classNames('chip', { Overdue: 'red', 'Due this week': 'orange', Done: 'green' }[status] || 'gray')}>{status}</span>
        {!!milestone.total && <span className="chip gray">{finished}/{milestone.total} issues done</span>}</div>
      {!!milestone.total && <div className="ms-progress"><span style={{ width: `${Math.round((100 * finished) / milestone.total)}%` }} /></div>}</div></div>;
}

function DayItem({ it: calendarItem }) {
  if (calendarItem.kind === 'milestone') return <MilestoneRow milestone={calendarItem.milestone} />;
  const open = state.calendarItem?.kind === calendarItem.kind && state.calendarItem?.id === calendarItem.id;
  const keep = (clickEvent) => clickEvent.stopPropagation(); // clicks on plain text inside an opened item don't collapse it
  const withoutCollapsing = (action) => (clickEvent) => { clickEvent.stopPropagation(); action(); };
  if (calendarItem.kind === 'event') {
    const calendarEvent = calendarItem.calendarEvent;
    const time = calendarItem.allDay ? 'All day' : `${formatTime(eventStart(calendarEvent))} – ${formatTime(eventEnd(calendarEvent))}`;
    let detail = null;
    if (open) {
      const attendees = otherGuests(calendarEvent);
      const attendeeAddresses = new Set(attendees.map((attendee) => attendee.email.toLowerCase()));
      const mails = state.emails.filter((email) => attendeeAddresses.has(email.fromAddress)).slice(0, 5);
      const tasks = Urgency.matchTasks({ subject: calendarEvent.summary || '', snippet: '' }, allTasks());
      detail = <div className="di-detail" onClick={keep}>
        {calendarEvent.location && <p className="with-icon"><span aria-label="Location">{icons.mapPin}</span>{calendarEvent.location}</p>}
        <div className="row">{calendarEvent.hangoutLink && <button className="btn tiny" onClick={openLink(calendarEvent.hangoutLink)}>{calendarEvent.provider === 'microsoft' ? 'Join meeting' : 'Join Meet'}</button>}
          <button className="btn tiny ghost" onClick={openLink(calendarEvent.htmlLink)}>{icons.externalLink}{calendarEvent.provider === 'microsoft' ? 'Outlook' : 'Google Calendar'}</button></div>
        <div className="row">{isHiddenEvent(calendarEvent)
          ? <button className="btn tiny ghost" onClick={withoutCollapsing(() => setHidden({ ids: state.hiddenEvents.ids.filter((hiddenId) => hiddenId !== calendarEvent.id), series: state.hiddenEvents.series.filter((hiddenSeriesId) => hiddenSeriesId !== (calendarEvent.recurringEventId || '')) }, 'Event shown again'))}>Unhide</button>
          : <><button className="btn tiny ghost" onClick={withoutCollapsing(() => setHidden({ ids: [...state.hiddenEvents.ids, calendarEvent.id] }, 'Event hidden in Workmate Desk'))}>Hide this event</button>
            {calendarEvent.recurringEventId && <button className="btn tiny ghost" onClick={withoutCollapsing(() => setHidden({ series: [...state.hiddenEvents.series, calendarEvent.recurringEventId] }, 'Series hidden in Workmate Desk'))}>Hide whole series</button>}</>}
          <span className="muted hint-sm hint-line">Hiding is only in Workmate Desk. Your {calendarEvent.provider === 'microsoft' ? 'Outlook' : 'Google'} calendar is not changed.</span></div>
        {!!attendees.length && <><div className="sub">{guestCount(calendarEvent)}</div><p className="muted">{attendees.slice(0, 8).map((attendee) => attendee.displayName || attendee.email).join(', ')}{attendees.length > 8 ? '…' : ''}</p></>}
        {calendarEvent.description && <p className="desc">{htmlToText(calendarEvent.description).slice(0, 600)}</p>}
        {!!mails.length && <><div className="sub">Recent mail from guests</div>{mails.map((email) => <MiniMail key={email.key} email={email} />)}</>}
        {!!tasks.length && <><div className="sub">Related tasks</div>{tasks.map((task) => <TaskRow key={task.gid} task={task} />)}</>}
      </div>;
    }
    return <div className={classNames('day-item ev', open && 'open', declined(calendarEvent) && 'declined', isHiddenEvent(calendarEvent) && 'hidden-ev')} {...pressable(pick(calendarItem))} aria-expanded={open}>
      <span className="bar" /><div><div className="di-time">{time}</div><div className="di-title">{calendarEvent.summary || '(busy)'}</div>{detail}</div></div>;
  }
  const task = calendarItem.task;
  return <div className={classNames('day-item task', dueClass(task), open && 'open')} style={{ '--pc': projectColour(task) }} {...pressable(pick(calendarItem))} aria-expanded={open}>
    <span className="bar" /><div><div className="di-time">{task.start_on ? dateRange(task) : task.due_at ? formatTime(new Date(task.due_at)) : 'Due'} · {SOURCE_NAME[task.source] || 'Asana'}</div><div className="di-title">{task.name}</div>
      {open && <div className="di-detail" onClick={keep}>
        {!!task.projects?.length && <p className="muted">{task.projects.map((project) => project.name).join(', ')}</p>}
        {task.notes && <p className="desc">{task.notes.slice(0, 500)}</p>}
        <div className="row"><button className="btn tiny" onClick={withoutCollapsing(() => gotoTask(task.gid))}>Open task</button><button className="btn tiny ghost" onClick={openLink(task.permalink_url)}>{icons.externalLink}{SOURCE_NAME[task.source] || 'Asana'}</button>
          <button className="btn tiny ghost" onClick={withoutCollapsing(() => hideTask(task.gid, !isHiddenTask(task.gid)))}>{isHiddenTask(task.gid) ? 'Show on calendar' : 'Hide on calendar'}</button></div>
        <RelatedMail gid={task.gid} />
      </div>}</div></div>;
}

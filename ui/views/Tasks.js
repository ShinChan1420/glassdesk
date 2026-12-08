import { useEffect, useState } from 'react';
import Urgency from '../models/urgency';
import { state, api, render, store, toast, BusyButton, classNames, icons, Avatar, formatShortDate, isJira, isIssue, tasksOn, allTasks, dueLabel, dueTone, formatFileSize, openLink } from '../models/core';
import {
  loadBoard, myColumns, jiraColumns, mondayColumns, statusColumns, OWN_BOARDS, homeBoard, allBoards, boardName, openTask, closeTask, moveTask, setDoneView, threadsForTask, openDependencies, taskUrl, timerGid, formatDuration, matchesQuery,
  startTimer, stopTimer, toggleComplete, loadSections, setSection, addToProject, setCustomField, postComment, saveCommentEdit, htmlLines, pickJiraTransition,
} from '../controllers/data';
import { Check, Clock, Resizer, RelatedMail, CommentRow, Composer, UrgencyPicker } from './shared';
import { CodeForTask, StartWork } from './Code';
import { TaskAssistant, taskAssistantName } from './AiSettings';
import { ContextPanel } from './Context';
import { HandoffsPanel } from './Handoffs';
import { loadHandoffs } from '../controllers/handoffs';
import { codeSnapshot } from '../controllers/context';

const isProject = (boardSource) => !OWN_BOARDS.includes(boardSource);

// the columns as shown: Me view of a project board keeps my tasks plus other people's that block or wait on mine
function shownColumns() {
  const query = state.taskQuery.trim();
  const showEveryone = state.teamView || !isProject(state.boardSource);
  const base = state.doneView ? [{ gid: 'done', name: 'Completed in the last 30 days', tasks: state.done?.tasks || [] }]
    : state.boardSource === 'my' ? myColumns() : state.boardSource === 'jira' ? jiraColumns() : state.boardSource === 'monday' ? mondayColumns()
    : state.boardSource === 'issues' ? statusColumns(allTasks().filter((task) => isIssue(task.gid))) : state.board?.columns || [];
  return base
    .map((column) => ({ ...column, tasks: column.tasks.filter((task) => (showEveryone || task.mine || task.blocksMe || task.waitsOnMe) && (!query || matchesQuery(task, query))) }))
    .filter((column) => !query || column.tasks.length); // while searching, hide columns with no hits
}

export default function Tasks() {
  const loading = state.doneView ? !state.done || state.done.source !== state.boardSource || state.done.loading
    : isProject(state.boardSource) && (!state.board || state.board.source !== state.boardSource || state.board.loading);
  const columns = loading ? [] : shownColumns();
  return <section className={classNames('tasks', !state.taskDetail && 'wide')}>
    <div className="pane glass board-pane"><BoardHead count={loading ? '' : `${columns.reduce((taskCount, column) => taskCount + column.tasks.length, 0)} ${state.taskQuery.trim() ? 'found' : state.doneView ? 'completed' : 'open'}`} /><Board columns={columns} loading={loading} /></div>
    {state.taskDetail && <aside className="pane glass task-pane"><button className="icon pane-close" onClick={closeTask} title="Close (Esc)" aria-label="Close task">×</button>
      <div className="scroll" key={state.taskDetail.gid}><TaskDetail /></div><Resizer name="w-task" direction="left" /></aside>}
  </section>;
}

function BoardHead({ count }) {
  const [menu, setMenu] = useState(false);
  const [boardQuery, setBoardQuery] = useState('');
  const rows = allBoards().filter((board) => matchesQuery(board, boardQuery));
  const pick = (gid) => { setMenu(false); state.pickedBoard = true; loadBoard(gid); };
  const setDefault = (clickEvent, gid) => { clickEvent.stopPropagation(); state.defaultBoard = gid; store.set('defaultBoard', gid); render(); toast(`${boardName(gid)} is now your default board`); };
  const setTeam = (showTeam) => { state.teamView = showTeam; store.set('teamView', showTeam); render(); };
  return <div className="board-head"><h2>Tasks</h2>
    {/* leaving the picker (click elsewhere, Tab, Escape) closes it */}
    <div className="bpick" onBlur={(focusEvent) => { if (!focusEvent.currentTarget.contains(focusEvent.relatedTarget)) setMenu(false); }}>
      <button className="field board-pick" onClick={() => { setMenu(!menu); setBoardQuery(''); }}>{boardName(state.boardSource)} <span className="caret">▾</span></button>
      {menu && <div className="bmenu"><input aria-label="Search boards" className="field search" type="search" autoFocus placeholder={`Search ${allBoards().length} boards`} value={boardQuery}
        onChange={(changeEvent) => setBoardQuery(changeEvent.target.value)} onKeyDown={(keyEvent) => { if (keyEvent.key === 'Enter' && rows[0]) pick(rows[0].gid); if (keyEvent.key === 'Escape') setMenu(false); }} />
        <div className="bm-list" tabIndex={-1}>{rows.length ? rows.map((board) => <div key={board.gid} className={classNames('bm-row', board.gid === state.boardSource && 'cur')} onClick={() => pick(board.gid)}>
          <span className="bm-name">{board.name}</span><span className="muted">{board.taskCount}</span>
          <button className={classNames('star', board.gid === homeBoard() && 'on')} onClick={(clickEvent) => setDefault(clickEvent, board.gid)} title={board.gid === homeBoard() ? 'Default board' : 'Make this my default board'}>{board.gid === state.defaultBoard ? '★' : '☆'}</button>
        </div>) : <div className="col-empty">No board matches</div>}</div></div>}
    </div>
    {state.boardSource !== homeBoard() && <button className="btn tiny ghost" onClick={() => pick(homeBoard())} title={`Back to ${boardName(state.defaultBoard)}`}>★ Default</button>}
    {isProject(state.boardSource) && <div className="seg mini" role="group" aria-label="Whose tasks">
      <button className={state.teamView ? '' : 'on'} onClick={() => setTeam(false)} title="Only tasks assigned to you">Me</button>
      <button className={state.teamView ? 'on' : ''} onClick={() => setTeam(true)} title="Everyone's tasks on this board">Team</button></div>}
    <div className="seg mini" role="group" aria-label="Open or completed">
      <button className={state.doneView ? '' : 'on'} onClick={() => setDoneView(false)} title="Tasks still to do">Open</button>
      <button className={state.doneView ? 'on' : ''} onClick={() => setDoneView(true)} title="Completed in the last 30 days: tick one to reopen it">Completed</button></div>
    <span className="muted">{count}</span>
    <input aria-label="Search tasks" className="field search" type="search" placeholder="Search tasks" value={state.taskQuery} onChange={(changeEvent) => { state.taskQuery = changeEvent.target.value; render(); }} />
  </div>;
}

let dragGid = null;

function Board({ columns, loading }) {
  const [dropColumnGid, setDropColumnGid] = useState(null);
  if (!tasksOn()) return <div className="board"><div className="empty big">Connect Asana, Jira, monday.com or a code host in Settings to see your boards.</div></div>;
  if (loading || (state.loading && !allTasks().length)) return <div className="board"><div className="empty">Loading board…</div></div>;
  const fixed = (column) => !dragGid || column.gid === 'none' || state.doneView;
  const over = (column) => (dragEvent) => { if (fixed(column)) return; dragEvent.preventDefault(); setDropColumnGid(column.gid); };
  // the moved card is re-created in its new column, so its dragend never fires: clear the drag here
  const drop = (column) => (dragEvent) => { if (fixed(column)) return; dragEvent.preventDefault(); setDropColumnGid(null); const gid = dragGid; dragGid = null; state.dragging = null; moveTask(gid, column.gid); };
  return <div className="board" onDragEnd={() => { dragGid = null; state.dragging = null; setDropColumnGid(null); render(); }}>
    {columns.length ? columns.map((column) => <div key={column.gid} className={classNames('col', dropColumnGid === column.gid && 'drop')} onDragOver={over(column)} onDrop={drop(column)}>
      <div className="col-head"><b>{column.name}</b><span className="muted">{column.tasks.length}</span></div>
      <div className="col-body">{column.tasks.length ? column.tasks.map((task) => <TaskCard key={task.gid} task={task} />) : <div className="col-empty">{state.doneView ? 'Nothing completed in the last 30 days' : 'No open tasks'}</div>}</div>
    </div>) : <div className="empty">{state.taskQuery.trim() ? 'No matching tasks' : 'This board has no sections.'}</div>}
  </div>;
}

const ASANA_TONE = { red: 'red', orange: 'orange', 'yellow-orange': 'orange', yellow: 'orange', 'yellow-green': 'green', green: 'green', 'blue-green': 'green', aqua: 'blue', blue: 'blue', indigo: 'purple', purple: 'purple', magenta: 'purple', 'hot-pink': 'red', pink: 'red' };
function StatusChip({ task }) {
  const statusField = (task.custom_fields || []).find((field) => /status/i.test(field.name) && field.enum_value);
  return statusField ? <span className={classNames('chip', ASANA_TONE[statusField.enum_value.color] || 'gray')}>{statusField.enum_value.name}</span> : null;
}

function TaskCard({ task }) {
  const mails = threadsForTask(task.gid).length;
  const dueDate = Urgency.dueDate(task);
  // someone else's task shown because it blocks or waits on yours: opens in Asana on the web (in Team view every card is yours to work on)
  const other = !state.teamView && (task.blocksMe || task.waitsOnMe);
  const blockedBy = openDependencies(task.dependencies).length, blocking = openDependencies(task.dependents).length;
  const someoneElse = !isJira(task.gid) && task.assignee && task.assignee.gid !== state.config.asana.user?.gid;
  return <div className={classNames('tc', state.completing.has(task.gid) && 'done')}>{!other && <Check task={task} />}
    <button className={classNames('tcard', other && 'other', state.taskSelection === task.gid && 'sel', !other && state.dragging === task.gid && 'dragging')} onClick={other ? openLink(taskUrl(task)) : () => openTask(task.gid)}
      draggable={!other && !task.completed} onDragStart={other || task.completed ? undefined : (dragEvent) => {
        dragGid = task.gid; dragEvent.dataTransfer.effectAllowed = 'move'; dragEvent.dataTransfer.setData('text/plain', task.gid);
        requestAnimationFrame(() => { state.dragging = task.gid; render(); }); // after the browser grabs the drag image
      }}
      title={`${task.name}${task.parent ? ' (subtask of ' + task.parent.name + ')' : ''}`}>
      <span className="tc-name">{task.name}{other && <> {icons.externalLink}</>}</span>
      <span className="tc-meta">
        {timerGid() === task.gid && <span className="chip green"><span className="rec" />Tracking</span>}
        <StatusChip task={task} />
        {task.parent && <span className="chip gray">Subtask</span>}
        {task.blocksMe ? <span className="chip red">Blocks you</span> : task.waitsOnMe ? <span className="chip orange">Waiting on you</span> : null}
        {!other && !!blockedBy && <span className="chip red">Blocked by {blockedBy}</span>}
        {!other && !!blocking && <span className="chip purple">Blocking {blocking}</span>}
        {task.completed ? <span className="chip green">Done{task.completed_at ? ' ' + formatShortDate(new Date(task.completed_at)) : ''}</span>
          : dueDate && <span className={classNames('chip', dueTone(task))}>{dueLabel(task)}</span>}
        {!!mails && <span className="chip blue">{icons.link}{mails}</span>}
        {someoneElse && <span title={task.assignee.name}><Avatar name={task.assignee.name} className="xs" /></span>}
      </span></button></div>;
}

// ---------- task detail ----------
function TaskDetail() {
  const taskDetail = state.taskDetail;
  if (taskDetail.loading) return <div className="shimmer-lines"><i /><i /><i /></div>;
  if (taskDetail.error) return <div className="empty">{taskDetail.error}</div>;
  if (taskDetail.jira) return <JiraDetail taskDetail={taskDetail} />;
  const task = taskDetail.task;
  const sections = (task.memberships || []).filter((membership) => membership.section).map((membership) => `${membership.project?.name ? membership.project.name + ' · ' : ''}${membership.section.name}`);
  return <>
    <h1 className="t-title">{task.name}</h1>
    <div className="chips">
      <span className={classNames('chip', dueTone(task))}>{dueLabel(task)}</span>
      {task.assignee && <span className="chip gray">{task.assignee.name}</span>}
      {sections.map((sectionName) => <span key={sectionName} className="chip blue">{sectionName}</span>)}
    </div>
    <div className="row"><button className="btn ghost tiny" onClick={openLink(task.permalink_url)}>{icons.externalLink}Open in Asana</button><EverhourControls gid={task.gid} /><StartWork key={task.gid} gid={task.gid} name={task.name} /></div>
    {<><div className="row"><BusyButton className="btn tiny cc" busy="Opening…" title="Opens the assistant routed for implementation in a new terminal, with this task's description, comments, blockers and linked emails"
      onClick={async () => { const opened = await api.handoff(task.gid, { codeItems: codeSnapshot(task.gid) }); toast(`${opened.by}${opened.model !== 'default' ? ` (${opened.model})` : ''} opened with this task: ${opened.reason}. Its notes go in ${opened.folder.split(/[\\/]/).slice(-2).join('/')}`); loadHandoffs(task.gid); }}>{icons.spark}Work on this{taskAssistantName(task.gid) ? ` in ${taskAssistantName(task.gid)}` : ''}</BusyButton></div>
      <TaskAssistant taskId={task.gid} /></>}
    <StatusControls task={task} />
    <UrgencyPicker kind="tasks" itemKey={task.gid} label="Priority in Workmate Desk" />
    <RelatedMail gid={task.gid} />
    <CodeForTask gid={task.gid} />
    <ContextPanel gid={task.gid} />
    <HandoffsPanel gid={task.gid} />
    <DependencyList title="Blocked by" dependencies={task.dependencies} />
    <DependencyList title="Blocking" dependencies={task.dependents} />
    {task.notes && <><div className="sub">Description</div><p className="t-notes">{task.notes}</p></>}
    <Attachments gid={task.gid} />
    <div className="sub">Comments {taskDetail.comments.length || ''}</div>
    {taskDetail.comments.length ? taskDetail.comments.map((comment) => <Comment key={comment.gid} comment={comment} />) : <p className="muted">No comments yet.</p>}
    <Composer id={task.gid} files onPost={postComment} placeholder={`Comment as ${state.config.asana.user?.name || 'you'}… paste or drop pictures and files here (Ctrl+Enter to post)`} />
  </>;
}

function EverhourControls({ gid }) {
  if (!state.config.everhour?.connected) return null;
  const trackedSeconds = state.everhourTime[gid];
  const logged = trackedSeconds === undefined ? '' : trackedSeconds === null ? 'Not in Everhour yet' : `${formatDuration(trackedSeconds)} logged`;
  return <>{timerGid() === gid ? <button className="btn tiny danger" onClick={stopTimer}>{icons.stop}Stop <Clock /></button>
    : <BusyButton className="btn tiny primary" busy="Starting…" onClick={() => startTimer(gid)}>{icons.play}Start timer</BusyButton>}
    {logged && <span className="muted eh-logged">{logged}</span>}</>;
}

function StatusControls({ task }) {
  const boards = (task.memberships || []).filter((membership) => membership.project?.gid && membership.section);
  const fields = (task.custom_fields || []).filter((field) => field.resource_subtype === 'enum' && field.enum_options?.length);
  useEffect(() => { boards.forEach((membership) => loadSections(membership.project.gid)); }, [task.gid]);
  const sectionsOf = (membership) => (Array.isArray(state.sections[membership.project.gid]) ? state.sections[membership.project.gid] : [membership.section]);
  const otherBoards = state.boards.filter((board) => !(task.memberships || []).some((membership) => membership.project?.gid === board.gid));
  return <div className="status-grid">
    <BusyButton className={classNames('btn tiny', task.completed ? 'success' : 'ghost')} busy="Saving…" onClick={toggleComplete}>{icons.check}{task.completed ? 'Completed' : 'Mark complete'}</BusyButton>
    {boards.map((membership) => <label key={membership.project.gid} className="lbl inline"><span className="st-label">{membership.project.name}</span>
      <select className="field" value={membership.section.gid} onChange={(changeEvent) => setSection(membership.project.gid, changeEvent.target.value)}>{sectionsOf(membership).map((section) => <option key={section.gid} value={section.gid}>{section.name}</option>)}</select></label>)}
    {!!otherBoards.length && <label className="lbl inline"><span className="st-label">Add to project</span>
      <select className="field" value="" onChange={(changeEvent) => addToProject(changeEvent.target.value)}><option value="">Choose a project…</option>
        {otherBoards.map((board) => <option key={board.gid} value={board.gid}>{board.name}</option>)}</select></label>}
    {fields.map((field) => <label key={field.gid} className="lbl inline"><span className="st-label">{field.name}</span>
      <select className="field" value={field.enum_value?.gid || ''} onChange={(changeEvent) => setCustomField(field.gid, changeEvent.target.value || null)}><option value="">None</option>
        {field.enum_options.filter((enumOption) => enumOption.enabled !== false || enumOption.gid === field.enum_value?.gid).map((enumOption) => <option key={enumOption.gid} value={enumOption.gid}>{enumOption.name}</option>)}</select></label>)}
  </div>;
}

// dependency rows always open in Asana on the web (they are usually someone else's task)
function DependencyList({ title, dependencies }) {
  if (!dependencies?.length) return null;
  return <><div className="sub">{title} {openDependencies(dependencies).length}</div>{dependencies.map((dependency) => <a key={dependency.gid} href="#" className={classNames('dep', dependency.completed && 'done')} onClick={openLink(taskUrl(dependency))}>
    <span className={classNames('tdot', !dependency.completed && (title === 'Blocked by' ? 'overdue' : 'soon'))} />
    <span className="dep-name">{dependency.name}</span><span className="muted">{dependency.completed ? 'Done' : dependency.assignee?.name || 'Unassigned'}</span>{icons.externalLink}</a>)}</>;
}

function Attachments({ gid }) {
  const list = state.attachments[gid];
  if (list === 'loading') return <><div className="sub">Attachments</div><p className="muted">Loading…</p></>;
  if (!list?.length) return null;
  const images = list.filter((attachment) => attachment.dataUrl), files = list.filter((attachment) => !attachment.dataUrl);
  return <><div className="sub">Attachments {list.length}</div>
    {!!images.length && <div className="att-grid">{images.map((attachment) => <button key={attachment.gid} className="att-img" title={attachment.name} onClick={() => { state.lightbox = { source: attachment.dataUrl, name: attachment.name }; render(); }}><img src={attachment.dataUrl} alt={attachment.name} /></button>)}</div>}
    {files.map((attachment) => <a key={attachment.gid} href="#" className="att-file" onClick={openLink(attachment.url)}>{icons.clip}<span>{attachment.name}</span><span className="muted">{attachment.size ? formatFileSize(attachment.size) : ''}</span>{icons.externalLink}</a>)}</>;
}

// your own comments can be edited in place (Asana only lets the author edit a comment)
function Comment({ comment }) {
  const [draft, setDraft] = useState(null); // null: not editing
  const mine = comment.created_by?.gid && comment.created_by.gid === state.config.asana.user?.gid;
  const save = async () => { await saveCommentEdit(comment, draft); setDraft(null); };
  const keys = (keyEvent) => {
    if (keyEvent.key === 'Enter' && keyEvent.ctrlKey) { keyEvent.preventDefault(); save().catch((error) => toast(error.message)); }
    if (keyEvent.key === 'Escape') setDraft(null);
  };
  return <CommentRow name={comment.created_by?.name || 'Asana automation'} avatar={!comment.created_by && <span className="avatar sm" style={{ '--h': 7 }}>{icons.spark}</span>}
    meta={`${formatShortDate(new Date(comment.created_at))}${comment.is_edited ? ' · edited' : ''}`}
    action={mine && draft === null && <button className="link-btn" onClick={() => setDraft(comment.text)}>Edit</button>}>
    {draft === null ? <p>{comment.text}</p> : <>
      <textarea aria-label="Edit comment" className="field" rows={3} autoFocus value={draft} onChange={(changeEvent) => setDraft(changeEvent.target.value)} onKeyDown={keys}
        onFocus={(focusEvent) => focusEvent.target.setSelectionRange(focusEvent.target.value.length, focusEvent.target.value.length)} />
      <div className="row end"><button className="btn tiny ghost" onClick={() => setDraft(null)}>Cancel</button><BusyButton className="btn tiny primary" busy="Saving…" onClick={save}>Save</BusyButton></div>
    </>}
  </CommentRow>;
}

// ---------- Jira issue ----------
function JiraDetail({ taskDetail }) {
  const task = taskDetail.task, issueFields = taskDetail.issue.fields;
  const chip = (label, tone = 'gray') => (label ? <span className={classNames('chip', tone)}>{label}</span> : null);
  return <>
    <h1 className="t-title">{issueFields.summary}</h1>
    <div className="chips">{chip(taskDetail.issue.key, 'blue')}{chip(issueFields.issuetype?.name)}{chip(issueFields.priority?.name, Urgency.HIGH_PRIORITY.test(issueFields.priority?.name || '') ? 'orange' : 'gray')}
      <span className={classNames('chip', dueTone(task))}>{dueLabel(task)}</span>{chip(issueFields.project?.name, 'blue')}</div>
    <div className="row"><button className="btn ghost tiny" onClick={openLink(task.permalink_url)}>{icons.externalLink}Open in Jira</button><StartWork key={task.gid} gid={task.gid} name={issueFields.summary || ''} /></div>
    <div className="row"><BusyButton className="btn tiny cc" busy="Opening…" title="Opens the assistant routed for implementation in a new terminal, with this issue's shared context"
      onClick={async () => { const opened = await api.handoff(task.gid, { codeItems: codeSnapshot(task.gid) }); toast(`${opened.by}${opened.model !== 'default' ? ` (${opened.model})` : ''} opened with this issue: ${opened.reason}. Its notes go in ${opened.folder.split(/[\\/]/).slice(-2).join('/')}`); loadHandoffs(task.gid); }}>{icons.spark}Work on this{taskAssistantName(task.gid) ? ` in ${taskAssistantName(task.gid)}` : ''}</BusyButton></div>
    <TaskAssistant taskId={task.gid} />
    <div className="status-grid">
      <label className="lbl inline"><span className="st-label">Status</span><select className="field" value="" onChange={(changeEvent) => changeEvent.target.value && pickJiraTransition(changeEvent.target.value)}><option value="">{issueFields.status?.name}</option>
        {taskDetail.transitions.map((transition) => <option key={transition.id} value={transition.id}>{transition.name}{transition.to?.name && transition.to.name !== transition.name ? ' → ' + transition.to.name : ''}</option>)}</select></label>
      <label className="lbl inline"><span className="st-label">Assignee</span><span>{issueFields.assignee?.displayName || 'Unassigned'}</span></label>
      {issueFields.reporter && <label className="lbl inline"><span className="st-label">Reporter</span><span>{issueFields.reporter.displayName}</span></label>}
    </div>
    <UrgencyPicker kind="tasks" itemKey={task.gid} label="Priority in Workmate Desk" />
    <RelatedMail gid={task.gid} />
    <CodeForTask gid={task.gid} />
    <ContextPanel gid={task.gid} />
    <HandoffsPanel gid={task.gid} />
    {taskDetail.issue.renderedFields?.description && <><div className="sub">Description</div><p className="t-notes">{htmlLines(taskDetail.issue.renderedFields.description)}</p></>}
    <div className="sub">Comments {taskDetail.comments.length || ''}</div>
    {taskDetail.comments.length ? taskDetail.comments.map((comment) => <CommentRow key={comment.id} name={comment.author?.displayName || 'Jira'} meta={formatShortDate(new Date(comment.created))}><p>{comment.renderedBody ? htmlLines(comment.renderedBody) : comment.plain || ''}</p></CommentRow>)
      : <p className="muted">No comments yet.</p>}
    <Composer id={task.gid} onPost={postComment} placeholder={`Comment as ${state.config.jira.user?.name || 'you'}… (Ctrl+Enter to post)`} />
  </>;
}

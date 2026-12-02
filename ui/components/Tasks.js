import { useEffect, useRef, useState } from 'react';
import Urgency from '../lib/urgency';
import { S, api, render, store, toast, Btn, cx, I, Avatar, fmtShort, isJira, tasksOn, allTasks, dueLabel, dueTone, kb, openLink } from '../lib/core';
import {
  loadBoard, myColumns, jiraColumns, homeBoard, allBoards, boardName, openTask, moveTask, threadsForTask, openDeps, taskUrl, timerGid, fmtDur,
  startTimer, stopTimer, toggleComplete, loadSections, setSection, setCustomField, postComment, saveCommentEdit, addFiles, htmlLines, pickJiraTransition, gotoMail,
} from '../lib/data';
import { Check, Clock, Resizer } from './App';
import { matchesQuery } from './Mail';

export default function Tasks() {
  // a click outside the board picker closes it
  useEffect(() => {
    const close = (e) => { if (S.boardMenu && !e.target.closest('.bpick')) { S.boardMenu = false; render(); } };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, []);
  return <section className="tasks">
    <div className="pane glass board-pane"><BoardHead /><Board /></div>
    <aside className="pane glass task-pane"><div className="scroll" id="task-detail" key={S.taskDetail?.gid || ''}><TaskDetail /></div><Resizer name="w-task" dir="left" /></aside>
  </section>;
}

const pickBoard = (gid) => { S.boardMenu = false; S.pickedBoard = true; loadBoard(gid); };

function BoardHead() {
  const q = S.boardQ.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = allBoards().filter((b) => q.every((w) => b.name.toLowerCase().includes(w)));
  const setDefault = (e, gid) => { e.stopPropagation(); S.defaultBoard = gid; store.set('defaultBoard', gid); render(); toast(`${boardName(gid)} is now your default board`); };
  const project = !['my', 'jira'].includes(S.boardSrc);
  const setTeam = (on) => { S.teamView = on; store.set('teamView', on); render(); };
  return <div className="board-head"><h2>Tasks</h2>
    <div className="bpick">
      <button className="field board-pick" onClick={() => { S.boardMenu = !S.boardMenu; S.boardQ = ''; render(); }}>{boardName(S.boardSrc)} <span className="caret">▾</span></button>
      {S.boardMenu && <div className="bmenu"><input className="field search" type="search" autoFocus placeholder={`Search ${allBoards().length} boards`} value={S.boardQ}
        onChange={(e) => { S.boardQ = e.target.value; render(); }} onKeyDown={(e) => { if (e.key === 'Enter' && rows[0]) pickBoard(rows[0].gid); }} />
        <div className="bm-list">{rows.length ? rows.map((b) => <div key={b.gid} className={cx('bm-row', b.gid === S.boardSrc && 'cur')} onClick={() => pickBoard(b.gid)}>
          <span className="bm-name">{b.name}</span><span className="muted">{b.n}</span>
          <button className={cx('star', b.gid === homeBoard() && 'on')} onClick={(e) => setDefault(e, b.gid)} title={b.gid === homeBoard() ? 'Default board' : 'Make this my default board'}>{b.gid === S.defaultBoard ? '★' : '☆'}</button>
        </div>) : <div className="col-empty">No board matches</div>}</div></div>}
    </div>
    {S.boardSrc !== homeBoard() && <button className="btn tiny ghost" onClick={() => pickBoard(homeBoard())} title={`Back to ${boardName(S.defaultBoard)}`}>★ Default</button>}
    {project && <div className="seg mini" role="group" aria-label="Whose tasks">
      <button className={S.teamView ? '' : 'on'} onClick={() => setTeam(false)} title="Only tasks assigned to you">Me</button>
      <button className={S.teamView ? 'on' : ''} onClick={() => setTeam(true)} title="Everyone's tasks on this board">Team</button></div>}
    <span className="muted" id="board-count">{boardCount()}</span>
    <input className="field search" type="search" placeholder="Search tasks" value={S.taskQ} onChange={(e) => { S.taskQ = e.target.value; render(); }} />
  </div>;
}

let dragGid = null;

// the columns as shown: Me view of a project board keeps my tasks plus other people's that block or wait on mine
function shownColumns() {
  const q = S.taskQ.trim();
  const me = S.cfg.asana.user?.gid, mine = new Set(S.tasks.map((t) => t.gid));
  const all = S.teamView || S.boardSrc === 'my' || S.boardSrc === 'jira';
  const shown = (t) => all || t.assignee?.gid === me || mine.has(t.gid) || t.blocksMe || t.waitsOnMe;
  return (S.boardSrc === 'my' ? myColumns() : S.boardSrc === 'jira' ? jiraColumns() : S.board?.columns || [])
    .map((c) => ({ ...c, tasks: c.tasks.filter((t) => shown(t) && (!q || matchesQuery(t, q))) }))
    .filter((c) => !q || c.tasks.length); // while searching, hide columns with no hits
}
const boardCount = () => `${shownColumns().reduce((n, c) => n + c.tasks.length, 0)} ${S.taskQ.trim() ? 'found' : 'open'}`;

function Board() {
  const [dropCol, setDropCol] = useState(null);
  if (!tasksOn()) return <div className="board"><div className="empty big">Connect Asana or Jira in Settings to see your boards.</div></div>;
  const loading = !['my', 'jira'].includes(S.boardSrc) && (!S.board || S.board.src !== S.boardSrc || S.board.loading);
  if (loading || (S.loading && !allTasks().length)) return <div className="board"><div className="empty">Loading board…</div></div>;
  const q = S.taskQ.trim();
  const cols = shownColumns();
  const over = (c) => (e) => { if (!dragGid || c.gid === 'none') return; e.preventDefault(); setDropCol(c.gid); };
  const drop = (c) => (e) => { if (!dragGid || c.gid === 'none') return; e.preventDefault(); setDropCol(null); moveTask(dragGid, c.gid); };
  return <div className="board" id="board" onDragEnd={() => { dragGid = null; S.dragging = null; setDropCol(null); render(); }}>
    {cols.length ? cols.map((c) => <div key={c.gid} className={cx('col', dropCol === c.gid && 'drop')} onDragOver={over(c)} onDrop={drop(c)}>
      <div className="col-head"><b>{c.name}</b><span className="muted">{c.tasks.length}</span></div>
      <div className="col-body">{c.tasks.length ? c.tasks.map((t) => <TaskCard key={t.gid} t={t} />) : <div className="col-empty">No open tasks</div>}</div>
    </div>) : <div className="empty">{q ? 'No matching tasks' : 'This board has no sections.'}</div>}
  </div>;
}

const ASANA_TONE = { red: 'red', orange: 'orange', 'yellow-orange': 'orange', yellow: 'orange', 'yellow-green': 'green', green: 'green', 'blue-green': 'green', aqua: 'blue', blue: 'blue', indigo: 'purple', purple: 'purple', magenta: 'purple', 'hot-pink': 'red', pink: 'red' };
function StatusChip({ t }) {
  const f = (t.custom_fields || []).find((x) => /status/i.test(x.name) && x.enum_value);
  return f ? <span className={cx('chip', ASANA_TONE[f.enum_value.color] || 'gray')}>{f.enum_value.name}</span> : null;
}

function TaskCard({ t }) {
  const mails = threadsForTask(t.gid).length;
  const due = Urgency.dueDate(t);
  // someone else's task shown because it blocks or waits on yours: opens in Asana on the web (in Team view every card is yours to work on)
  const other = !S.teamView && (t.blocksMe || t.waitsOnMe);
  const blockedBy = openDeps(t.dependencies).length, blocking = openDeps(t.dependents).length;
  const someoneElse = !isJira(t.gid) && t.assignee && t.assignee.gid !== S.cfg.asana.user?.gid;
  return <div className={cx('tc', S.completing?.has(t.gid) && 'done')}>{!other && <Check t={t} />}
    <button className={cx('tcard', other && 'other', S.taskSel === t.gid && 'sel', !other && S.dragging === t.gid && 'dragging')} onClick={other ? openLink(taskUrl(t)) : () => openTask(t.gid)}
      draggable={!other} onDragStart={other ? undefined : (e) => {
        dragGid = t.gid; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.gid);
        requestAnimationFrame(() => { S.dragging = t.gid; render(); }); // after the browser grabs the drag image
      }}
      title={`${t.name}${t.parent ? ' (subtask of ' + t.parent.name + ')' : ''}`}>
      <span className="tc-name">{t.name}{other && <> {I.ext}</>}</span>
      <span className="tc-meta">
        {timerGid() === t.gid && <span className="chip green"><span className="rec" />Tracking</span>}
        <StatusChip t={t} />
        {t.parent && <span className="chip gray">Subtask</span>}
        {t.blocksMe ? <span className="chip red">Blocks you</span> : t.waitsOnMe ? <span className="chip orange">Waiting on you</span> : null}
        {!other && !!blockedBy && <span className="chip red">Blocked by {blockedBy}</span>}
        {!other && !!blocking && <span className="chip purple">Blocking {blocking}</span>}
        {due && <span className={cx('chip', dueTone(t))}>{dueLabel(t)}</span>}
        {!!mails && <span className="chip blue">{I.link}{mails}</span>}
        {someoneElse && <span title={t.assignee.name}><Avatar name={t.assignee.name} cls="xs" /></span>}
      </span></button></div>;
}

// ---------- task detail ----------
function TaskDetail() {
  const d = S.taskDetail;
  if (!d) return <div className="empty big">Select a task<br /><span className="muted">Read the thread, see related mail and comment as yourself.</span></div>;
  if (d.loading) return <div className="shimmer-lines"><i /><i /><i /></div>;
  if (d.error) return <div className="empty">{d.error}</div>;
  if (d.jira) return <JiraDetail d={d} />;
  const t = d.task;
  const sections = (t.memberships || []).filter((m) => m.section).map((m) => `${m.project?.name ? m.project.name + ' · ' : ''}${m.section.name}`);
  return <>
    <h1 className="t-title">{t.name}</h1>
    <div className="chips">
      <span className={cx('chip', dueTone(t))}>{dueLabel(t)}</span>
      {t.assignee && <span className="chip gray">{t.assignee.name}</span>}
      {sections.map((s) => <span key={s} className="chip blue">{s}</span>)}
    </div>
    <div className="row"><button className="btn ghost tiny" onClick={openLink(t.permalink_url)}>{I.ext}Open in Asana</button><EverhourControls gid={t.gid} /></div>
    <div className="row"><Btn className="btn tiny cc" busy="Opening Claude Code…" title="Opens Claude Code in a new terminal with this task's description, comments, blockers and linked emails"
      onClick={async () => { const dir = await api.handoff(t.gid); toast(`Claude Code opened with this task. Its notes go in ${dir.split('\\').slice(-2).join('\\')}`); }}>{I.spark}Work on this in Claude Code</Btn></div>
    <StatusControls t={t} />
    {t.notes && <><div className="sub">Description</div><p className="t-notes">{t.notes}</p></>}
    <Attachments gid={t.gid} />
    <DepList title="Blocked by" deps={t.dependencies} />
    <DepList title="Blocking" deps={t.dependents} />
    <RelatedMail gid={t.gid} />
    <div className="sub">Comments {d.comments.length || ''}</div>
    {d.comments.length ? d.comments.map((c) => <Comment key={c.gid} c={c} />) : <p className="muted">No comments yet.</p>}
    <Composer files placeholder={`Comment as ${S.cfg.asana.user?.name || 'you'}… paste or drop pictures and files here (Ctrl+Enter to post)`} />
  </>;
}

export function RelatedMail({ gid }) {
  const mails = threadsForTask(gid);
  return mails.length ? <><div className="sub">Related mail</div>{mails.map((m) => <a key={m.key} href="#" className="mini-mail" onClick={(e) => { e.preventDefault(); gotoMail(m.key); }}><b>{m.fromName}</b> {m.subject}</a>)}</> : null;
}

function EverhourControls({ gid }) {
  if (!S.cfg.everhour?.connected) return null;
  const t = S.ehTime[gid];
  const logged = t === undefined ? '' : t === null ? 'Not in Everhour yet' : `${fmtDur(t)} logged`;
  return <>{timerGid() === gid ? <button className="btn tiny danger" onClick={stopTimer}>{I.stop}Stop <Clock /></button>
    : <Btn className="btn tiny primary" busy="Starting…" onClick={() => startTimer(gid)}>{I.play}Start timer</Btn>}
    {logged && <span className="muted eh-logged">{logged}</span>}</>;
}

function StatusControls({ t }) {
  const boards = (t.memberships || []).filter((m) => m.project?.gid && m.section);
  const fields = (t.custom_fields || []).filter((f) => f.resource_subtype === 'enum' && f.enum_options?.length);
  useEffect(() => { boards.forEach((m) => loadSections(m.project.gid)); }, [t.gid]);
  const secs = (m) => (Array.isArray(S.sections[m.project.gid]) ? S.sections[m.project.gid] : [m.section]);
  return <div className="status-grid">
    <Btn className={cx('btn tiny', t.completed ? 'success' : 'ghost')} busy="Saving…" onClick={toggleComplete}>{I.check}{t.completed ? 'Completed' : 'Mark complete'}</Btn>
    {boards.map((m) => <label key={m.project.gid} className="lbl inline"><span className="st-label">{m.project.name}</span>
      <select className="field" value={m.section.gid} onChange={(e) => setSection(m.project.gid, e.target.value)}>{secs(m).map((x) => <option key={x.gid} value={x.gid}>{x.name}</option>)}</select></label>)}
    {fields.map((f) => <label key={f.gid} className="lbl inline"><span className="st-label">{f.name}</span>
      <select className="field" value={f.enum_value?.gid || ''} onChange={(e) => setCustomField(f.gid, e.target.value || null)}><option value="">None</option>
        {f.enum_options.filter((o) => o.enabled !== false || o.gid === f.enum_value?.gid).map((o) => <option key={o.gid} value={o.gid}>{o.name}</option>)}</select></label>)}
  </div>;
}

// dependency rows always open in Asana on the web (they are usually someone else's task)
function DepList({ title, deps }) {
  if (!deps?.length) return null;
  return <><div className="sub">{title} {openDeps(deps).length}</div>{deps.map((d) => <a key={d.gid} href="#" className={cx('dep', d.completed && 'done')} onClick={openLink(taskUrl(d))}>
    <span className={cx('tdot', !d.completed && (title === 'Blocked by' ? 'overdue' : 'soon'))} />
    <span className="dep-name">{d.name}</span><span className="muted">{d.completed ? 'Done' : d.assignee?.name || 'Unassigned'}</span>{I.ext}</a>)}</>;
}

function Attachments({ gid }) {
  const list = S.att[gid];
  if (list === 'loading') return <><div className="sub">Attachments</div><p className="muted">Loading…</p></>;
  if (!list?.length) return null;
  const imgs = list.filter((a) => a.dataUrl), files = list.filter((a) => !a.dataUrl);
  return <><div className="sub">Attachments {list.length}</div>
    {!!imgs.length && <div className="att-grid">{imgs.map((a) => <button key={a.gid} className="att-img" title={a.name} onClick={() => { S.lightbox = { src: a.dataUrl, name: a.name }; render(); }}><img src={a.dataUrl} alt={a.name} /></button>)}</div>}
    {files.map((a) => <a key={a.gid} href="#" className="att-file" onClick={openLink(a.url)}>{I.clip}<span>{a.name}</span><span className="muted">{a.size ? kb(a.size) : ''}</span>{I.ext}</a>)}</>;
}

// your own comments can be edited in place (Asana only lets the author edit a comment)
function Comment({ c }) {
  const mine = c.created_by?.gid && c.created_by.gid === S.cfg.asana.user?.gid;
  const editing = mine && S.editing === c.gid;
  const ref = useRef(null);
  useEffect(() => { if (editing) { const ta = ref.current; ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } }, [editing]);
  const save = () => saveCommentEdit(c, S.editDraft);
  return <div className="comment">
    {c.created_by ? <Avatar name={c.created_by.name} cls="sm" /> : <span className="avatar sm" style={{ '--h': 7 }}>{I.spark}</span>}
    <div><div><b>{c.created_by?.name || 'Asana automation'}</b> <span className="muted">{fmtShort(new Date(c.created_at))}{c.is_edited ? ' · edited' : ''}</span>
      {mine && !editing && <button className="link-btn" onClick={() => { S.editing = c.gid; S.editDraft = c.text; render(); }}>Edit</button>}</div>
      {editing ? <>
        <textarea className="field" ref={ref} rows={3} value={S.editDraft} onChange={(e) => { S.editDraft = e.target.value; render(); }}
          onKeyDown={(e) => { if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); save().catch((err) => toast(err.message)); } if (e.key === 'Escape') { S.editing = null; render(); } }} />
        <div className="row end"><button className="btn tiny ghost" onClick={() => { S.editing = null; render(); }}>Cancel</button><Btn className="btn tiny primary" busy="Saving…" onClick={save}>Save</Btn></div>
      </> : <p>{c.text}</p>}</div>
  </div>;
}

// comment box; Asana's also takes pasted, dropped or picked files
function Composer({ files, placeholder }) {
  const [drop, setDrop] = useState(false);
  const btn = useRef(null);
  const post = () => postComment(S.draft);
  const paste = (e) => {
    if (!files || !e.clipboardData?.files?.length) return;
    if (!e.clipboardData.getData('text')) e.preventDefault(); // a pure picture/file paste: don't also paste text
    addFiles(e.clipboardData.files);
  };
  const dragOver = (e) => { if (files && e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); setDrop(true); } };
  const dropped = (e) => { if (!files || !e.dataTransfer?.files?.length) return; e.preventDefault(); setDrop(false); addFiles(e.dataTransfer.files); };
  return <div className={cx('composer', drop && 'drop')} onDragOver={dragOver} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDrop(false); }} onDrop={dropped}>
    <textarea className="field" rows={3} placeholder={placeholder} value={S.draft} onPaste={paste}
      onChange={(e) => { S.draft = e.target.value; render(); }} onKeyDown={(e) => { if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); btn.current?.click(); } }} />
    {files && <div className="pending">{S.files.map((f, i) => <span key={i} className="pend">{f.preview ? <img src={f.preview} alt="" /> : I.clip}<span>{f.name}</span><span className="muted">{kb(f.size)}</span>
      <button className="chip-x" title="Remove" onClick={() => { S.files = S.files.filter((_, j) => j !== i); render(); }}>×</button></span>)}</div>}
    <div className="row end">
      {files && <label className="btn ghost tiny attach-btn" title="Attach files">{I.clip}Attach<input type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} /></label>}
      <Btn className="btn primary tiny" busy={S.files.length ? 'Uploading…' : 'Posting…'} onClick={post} ref={btn}>Comment</Btn>
    </div>
  </div>;
}

// ---------- Jira issue ----------
function JiraDetail({ d }) {
  const t = d.task, f = d.issue.fields;
  const chip = (x, cls = 'gray') => (x ? <span className={cx('chip', cls)}>{x}</span> : null);
  return <>
    <h1 className="t-title">{f.summary}</h1>
    <div className="chips">{chip(d.issue.key, 'blue')}{chip(f.issuetype?.name)}{chip(f.priority?.name, /highest|high|critical|blocker/i.test(f.priority?.name || '') ? 'orange' : 'gray')}
      <span className={cx('chip', dueTone(t))}>{dueLabel(t)}</span>{chip(f.project?.name, 'blue')}</div>
    <div className="row"><button className="btn ghost tiny" onClick={openLink(t.permalink_url)}>{I.ext}Open in Jira</button></div>
    <div className="status-grid">
      <label className="lbl inline"><span className="st-label">Status</span><select className="field" value="" onChange={(e) => e.target.value && pickJiraTransition(e.target.value)}><option value="">{f.status?.name}</option>
        {d.transitions.map((x) => <option key={x.id} value={x.id}>{x.name}{x.to?.name && x.to.name !== x.name ? ' → ' + x.to.name : ''}</option>)}</select></label>
      <label className="lbl inline"><span className="st-label">Assignee</span><span>{f.assignee?.displayName || 'Unassigned'}</span></label>
      {f.reporter && <label className="lbl inline"><span className="st-label">Reporter</span><span>{f.reporter.displayName}</span></label>}
    </div>
    {d.issue.renderedFields?.description && <><div className="sub">Description</div><p className="t-notes">{htmlLines(d.issue.renderedFields.description)}</p></>}
    <RelatedMail gid={t.gid} />
    <div className="sub">Comments {d.comments.length || ''}</div>
    {d.comments.length ? d.comments.map((c) => <div key={c.id} className="comment"><Avatar name={c.author?.displayName || 'Jira'} cls="sm" />
      <div><div><b>{c.author?.displayName || 'Jira'}</b> <span className="muted">{fmtShort(new Date(c.created))}</span></div><p>{c.renderedBody ? htmlLines(c.renderedBody) : c.plain || ''}</p></div></div>)
      : <p className="muted">No comments yet.</p>}
    <Composer placeholder={`Comment as ${S.cfg.jira.user?.name || 'you'}… (Ctrl+Enter to post)`} />
  </>;
}

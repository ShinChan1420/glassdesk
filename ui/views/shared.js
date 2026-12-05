// Pieces several screens use. Kept apart from App.js so screens don't import each other.
import { useEffect, useRef, useState } from 'react';
import { state, render, store, BusyButton, classNames, icons, Avatar, URGENCY_TONE, capitalize, formatFileSize, dueLabel, dueClass } from '../models/core';
import { completeTask, reopenTask, gotoMail, gotoTask, threadsForTask, elapsed, formatClock, addFiles, setUrgency } from '../controllers/data';

// ticks every second, like Everhour, without redrawing the rest of the app
export function Card({ badge, badgeClassName, title, subtitle, status, children }) {
  return <div className="card glass">
    <div className="card-head"><span className={classNames('badge', badgeClassName)}>{badge}</span><div><h2>{title}</h2><p>{subtitle}</p></div>{status}</div>
    {children}
  </div>;
}
export const Status = ({ on: connected, off: offLabel = 'Optional', label = 'Connected' }) => (connected ? <span className="status ok">{label}</span> : <span className="status">{offLabel}</span>);

export function Clock() {
  const [, tick] = useState(0);
  useEffect(() => { const intervalId = setInterval(() => { if (!document.hidden) tick((tickCount) => tickCount + 1); }, 1000); return () => clearInterval(intervalId); }, []);
  return <span className="timer-txt">{formatClock(elapsed())}</span>;
}

// ticked = completed; clicking it again reopens the task
export const Check = ({ task }) => <button className={classNames('tc-check', task.completed && 'on')} title={task.completed ? 'Reopen' : 'Mark complete'} aria-label={`${task.completed ? 'Reopen' : 'Mark complete'} ${task.name}`}
  disabled={state.completing.has(task.gid)} onClick={(clickEvent) => { clickEvent.stopPropagation(); (task.completed ? reopenTask : completeTask)(task.gid); }}>{icons.check}</button>;

const LEVELS = [['', 'Auto'], ['urgent', 'Urgent'], ['high', 'High'], ['medium', 'Medium'], ['normal', 'Normal']];

// kind: 'threads' (one email), 'senders' or 'tasks'; autoLevel shows what Auto would pick when a manual choice hides it
export function UrgencyPicker({ kind, itemKey, label, autoLevel }) {
  const currentLevel = state.urgencyOverrides[kind]?.[itemKey] || '';
  return <div className="urg"><span className="muted">{label}</span><div className="seg mini">{LEVELS.map(([level, levelLabel]) =>
    <button key={level} className={classNames(currentLevel === level && 'on', level && 'lv-' + level)} onClick={() => setUrgency(kind, itemKey, level)}>{!level && autoLevel ? `Auto (${autoLevel})` : levelLabel}</button>)}</div></div>;
}

// the same choice as a compact menu for list rows
export const LevelSelect = ({ kind, itemKey }) => <select className={classNames('lv-select', state.urgencyOverrides[kind]?.[itemKey] && 'set')} title="Set priority" aria-label="Priority"
  value={state.urgencyOverrides[kind]?.[itemKey] || ''} onChange={(changeEvent) => setUrgency(kind, itemKey, changeEvent.target.value)}>{LEVELS.map(([level, levelLabel]) => <option key={level} value={level}>{levelLabel}</option>)}</select>;

export const LevelChip =({ level }) => (['urgent', 'high', 'medium'].includes(level) ? <span className={classNames('chip', URGENCY_TONE[level])}>{capitalize(level)}</span> : null);

const linkClickHandler = (action) => (clickEvent) => { clickEvent.preventDefault(); clickEvent.stopPropagation(); action(); };

// one task in Focus, Priority and the widget
export const FocusItem = ({ task, signal: urgency }) => <a href="#" className="focus-item" onClick={linkClickHandler(() => gotoTask(task.gid))}>
  <span className={classNames('tdot', dueClass(task))} /><span><span className="fi-name">{task.name}</span><span className="muted">{urgency.why}{task.projects?.[0] ? ' · ' + task.projects[0].name : ''}</span></span></a>;

export const TaskRow = ({ task, children }) => <div className="task-row">
  <span className={classNames('tdot', dueClass(task))} />
  <span className="tr-main"><a href="#" onClick={linkClickHandler(() => gotoTask(task.gid))}>{task.name}</a>
    <span className="muted">{dueLabel(task)}{task.projects?.[0] ? ' · ' + task.projects[0].name : ''}</span></span>
  {children}</div>;

export const MiniMail = ({ email }) => <a href="#" className="mini-mail" onClick={linkClickHandler(() => gotoMail(email.key))}><b>{email.fromName}</b> {email.subject}</a>;

export function RelatedMail({ gid, mails = threadsForTask(gid) }) {
  return mails.length ? <><div className="sub">Related mail {mails.length}</div>{mails.map((email) => <MiniMail key={email.key} email={email} />)}</> : null;
}

export const CommentRow = ({ name, avatar, meta, action, children }) => <div className="comment">
  {avatar || <Avatar name={name} className="sm" />}
  <div><div><b>{name}</b> <span className="muted">{meta}</span>{action}</div>{children}</div></div>;

// comment box; with `files`, it also takes pasted, dropped or picked files (into state.files)
export function Composer({ id, onPost, files, placeholder }) {
  const [text, setTextNow] = useState(state.drafts[id] || '');
  const setText = (newText) => { state.drafts[id] = newText; setTextNow(newText); }; // kept while you look at other tabs
  const [drop, setDrop] = useState(false);
  const postButtonRef = useRef(null);
  const post = async () => { await onPost(text); setText(''); };
  const paste = (clipboardEvent) => {
    if (!files || !clipboardEvent.clipboardData?.files?.length) return;
    if (!clipboardEvent.clipboardData.getData('text')) clipboardEvent.preventDefault(); // a pure picture/file paste: don't also paste text
    addFiles(clipboardEvent.clipboardData.files);
  };
  const dragOver = (dragEvent) => { if (files && dragEvent.dataTransfer?.types?.includes('Files')) { dragEvent.preventDefault(); setDrop(true); } };
  const dropped = (dragEvent) => { if (!files || !dragEvent.dataTransfer?.files?.length) return; dragEvent.preventDefault(); setDrop(false); addFiles(dragEvent.dataTransfer.files); };
  return <div className={classNames('composer', drop && 'drop')} onDragOver={dragOver} onDragLeave={(dragEvent) => { if (!dragEvent.currentTarget.contains(dragEvent.relatedTarget)) setDrop(false); }} onDrop={dropped}>
    <textarea className="field" rows={3} placeholder={placeholder} value={text} onPaste={paste}
      onChange={(changeEvent) => setText(changeEvent.target.value)} onKeyDown={(keyEvent) => { if (keyEvent.key === 'Enter' && keyEvent.ctrlKey) { keyEvent.preventDefault(); postButtonRef.current?.click(); } }} />
    {files && <div className="pending">{state.files.map((file, fileIndex) => <span key={fileIndex} className="pend">{file.preview ? <img src={file.preview} alt="" /> : icons.clip}<span>{file.name}</span><span className="muted">{formatFileSize(file.size)}</span>
      <button className="chip-x" title="Remove" onClick={() => { state.files = state.files.filter((otherFile, otherIndex) => otherIndex !== fileIndex); render(); }}>×</button></span>)}</div>}
    <div className="row end">
      {files && <label className="btn ghost tiny attach-btn" title="Attach files">{icons.clip}Attach<input type="file" multiple hidden onChange={(changeEvent) => { addFiles(changeEvent.target.files); changeEvent.target.value = ''; }} /></label>}
      <BusyButton ref={postButtonRef} className="btn primary tiny" busy={files && state.files.length ? 'Uploading…' : 'Posting…'} onClick={post}>Comment</BusyButton>
    </div>
  </div>;
}

// resizable pane edge: drag to resize, double-click to reset
export function Resizer({ name, direction }) {
  const down = (pointerEvent) => {
    const handle = pointerEvent.currentTarget, pane = handle.parentElement, sign = direction === 'left' ? -1 : 1;
    const startX = pointerEvent.clientX, startWidth = pane.getBoundingClientRect().width, prop = `--${name}`;
    // Pointer events only: cancelling pointerdown suppresses the legacy mouse events, so mixing the two
    // would never see the release and leave the drag stuck on. Any way the drag can end, ends it.
    pointerEvent.preventDefault();
    try { handle.setPointerCapture(pointerEvent.pointerId); } catch {} // keeps the release even if it happens outside the window
    document.body.classList.add('resizing'); // also stops the email iframe from swallowing the drag
    const move = (moveEvent) => document.documentElement.style.setProperty(prop, `${Math.round(Math.max(220, Math.min(900, startWidth + (moveEvent.clientX - startX) * sign)))}px`);
    const endDrag = () => {
      window.removeEventListener('pointermove', move);
      ['pointerup', 'pointercancel', 'blur'].forEach((eventType) => window.removeEventListener(eventType, endDrag));
      handle.removeEventListener('lostpointercapture', endDrag);
      document.body.classList.remove('resizing');
      store.set('size' + prop, document.documentElement.style.getPropertyValue(prop));
    };
    window.addEventListener('pointermove', move);
    ['pointerup', 'pointercancel', 'blur'].forEach((eventType) => window.addEventListener(eventType, endDrag));
    handle.addEventListener('lostpointercapture', endDrag);
  };
  const reset = () => { document.documentElement.style.removeProperty(`--${name}`); store.set(`size--${name}`, null); };
  return <div className={classNames('resizer', direction)} onPointerDown={down} onDoubleClick={reset} title="Drag to resize, double-click to reset" />;
}

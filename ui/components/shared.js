// Pieces several screens use. Kept apart from App.js so screens don't import each other.
import { useEffect, useRef, useState } from 'react';
import { S, render, store, Btn, cx, I, Avatar, URG_TONE, cap, kb, dueLabel, dueClass } from '../lib/core';
import { completeTask, reopenTask, gotoMail, gotoTask, threadsForTask, elapsed, fmtClock, addFiles, setUrgency } from '../lib/data';

// ticks every second, like Everhour, without redrawing the rest of the app
export function Clock() {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) tick((n) => n + 1); }, 1000); return () => clearInterval(t); }, []);
  return <span className="timer-txt">{fmtClock(elapsed())}</span>;
}

// ticked = completed; clicking it again reopens the task
export const Check = ({ t }) => <button className={cx('tc-check', t.completed && 'on')} title={t.completed ? 'Reopen' : 'Mark complete'} aria-label={`${t.completed ? 'Reopen' : 'Mark complete'} ${t.name}`}
  disabled={S.completing.has(t.gid)} onClick={(e) => { e.stopPropagation(); (t.completed ? reopenTask : completeTask)(t.gid); }}>{I.check}</button>;

const LEVELS = [['', 'Auto'], ['urgent', 'Urgent'], ['high', 'High'], ['normal', 'Normal']];

// kind: 'threads' (one email), 'senders' or 'tasks'; autoLevel shows what Auto would pick when a manual choice hides it
export function UrgencyPicker({ kind, k, label, autoLevel }) {
  const cur = S.urg[kind]?.[k] || '';
  return <div className="urg"><span className="muted">{label}</span><div className="seg mini">{LEVELS.map(([v, l]) =>
    <button key={v} className={cx(cur === v && 'on', v && 'lv-' + v)} onClick={() => setUrgency(kind, k, v)}>{!v && autoLevel ? `Auto (${autoLevel})` : l}</button>)}</div></div>;
}

// the same choice as a compact menu for list rows
export const LevelSelect = ({ kind, k }) => <select className={cx('lv-select', S.urg[kind]?.[k] && 'set')} title="Set priority" aria-label="Priority"
  value={S.urg[kind]?.[k] || ''} onChange={(e) => setUrgency(kind, k, e.target.value)}>{LEVELS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>;

export const LevelChip =({ level }) => (level === 'urgent' || level === 'high' ? <span className={cx('chip', URG_TONE[level])}>{cap(level)}</span> : null);

const go = (fn) => (e) => { e.preventDefault(); e.stopPropagation(); fn(); };

// one task in Focus, Priority and the widget
export const FocusItem = ({ t, s }) => <a href="#" className="focus-item" onClick={go(() => gotoTask(t.gid))}>
  <span className={cx('tdot', dueClass(t))} /><span><span className="fi-name">{t.name}</span><span className="muted">{s.why}{t.projects?.[0] ? ' · ' + t.projects[0].name : ''}</span></span></a>;

export const TaskRow = ({ t, children }) => <div className="task-row">
  <span className={cx('tdot', dueClass(t))} />
  <span className="tr-main"><a href="#" onClick={go(() => gotoTask(t.gid))}>{t.name}</a>
    <span className="muted">{dueLabel(t)}{t.projects?.[0] ? ' · ' + t.projects[0].name : ''}</span></span>
  {children}</div>;

export const MiniMail = ({ m }) => <a href="#" className="mini-mail" onClick={go(() => gotoMail(m.key))}><b>{m.fromName}</b> {m.subject}</a>;

export function RelatedMail({ gid }) {
  const mails = threadsForTask(gid);
  return mails.length ? <><div className="sub">Related mail</div>{mails.map((m) => <MiniMail key={m.key} m={m} />)}</> : null;
}

export const CommentRow = ({ name, avatar, meta, action, children }) => <div className="comment">
  {avatar || <Avatar name={name} cls="sm" />}
  <div><div><b>{name}</b> <span className="muted">{meta}</span>{action}</div>{children}</div></div>;

// comment box; with `files`, it also takes pasted, dropped or picked files (into S.files)
export function Composer({ id, onPost, files, placeholder }) {
  const [text, setTextNow] = useState(S.drafts[id] || '');
  const setText = (v) => { S.drafts[id] = v; setTextNow(v); }; // kept while you look at other tabs
  const [drop, setDrop] = useState(false);
  const btn = useRef(null);
  const post = async () => { await onPost(text); setText(''); };
  const paste = (e) => {
    if (!files || !e.clipboardData?.files?.length) return;
    if (!e.clipboardData.getData('text')) e.preventDefault(); // a pure picture/file paste: don't also paste text
    addFiles(e.clipboardData.files);
  };
  const dragOver = (e) => { if (files && e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); setDrop(true); } };
  const dropped = (e) => { if (!files || !e.dataTransfer?.files?.length) return; e.preventDefault(); setDrop(false); addFiles(e.dataTransfer.files); };
  return <div className={cx('composer', drop && 'drop')} onDragOver={dragOver} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDrop(false); }} onDrop={dropped}>
    <textarea className="field" rows={3} placeholder={placeholder} value={text} onPaste={paste}
      onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); btn.current?.click(); } }} />
    {files && <div className="pending">{S.files.map((f, i) => <span key={i} className="pend">{f.preview ? <img src={f.preview} alt="" /> : I.clip}<span>{f.name}</span><span className="muted">{kb(f.size)}</span>
      <button className="chip-x" title="Remove" onClick={() => { S.files = S.files.filter((_, j) => j !== i); render(); }}>×</button></span>)}</div>}
    <div className="row end">
      {files && <label className="btn ghost tiny attach-btn" title="Attach files">{I.clip}Attach<input type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} /></label>}
      <Btn ref={btn} className="btn primary tiny" busy={files && S.files.length ? 'Uploading…' : 'Posting…'} onClick={post}>Comment</Btn>
    </div>
  </div>;
}

// resizable pane edge: drag to resize, double-click to reset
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

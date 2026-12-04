import { useState } from 'react';
import { state, render, store, classNames, icons, formatShortDate, openLink, allTasks } from '../lib/core';
import {
  HOST_NAME, CODE_VIEWS, interest, isInterested, statusesOf, toggleInterest, codeMode, setCodeMode, openCodeItem, gotoCode, selectedCodeItem, linkedOf, codeForTask, postCodeComment, setIssueStatus,
  setCodeLinks, codeLinkKey, mailForCode, codeForMail, codeDays, openCodeSettings, markAllRead,
} from '../lib/code';
import { matchesQuery } from '../lib/data';
import { Resizer, CommentRow, Composer, TaskRow, MiniMail } from './shared';

// red: needs you now · orange: soon or waiting on you · green: done · gray: everything else
const STATUS_TONE = {
  'changes requested': 'red', 'checks failing': 'red', failed: 'red',
  'review requested': 'orange', running: 'orange', queued: 'orange',
  approved: 'green', merged: 'green', succeeded: 'green',
};
const tone = (status) => STATUS_TONE[String(status).toLowerCase()] || 'gray';
const needsYou = (item) => ['red', 'orange'].includes(tone(item.status));
const StatusChip = ({ status }) => <span className={classNames('chip', tone(status))}>{status}</span>;
const EMPTY = { pr: 'pull requests', run: 'pipeline runs', issue: 'issues' };

const GROUPS = { pr: ['Needs you', 'Your pull requests', 'Reviewing and others'], run: ['Needs you', 'Your runs', 'Other runs'], issue: ['Needs you', 'Assigned to you', 'Others'] };
const groupOf = (item) => (needsYou(item) ? 0 : item.mine ? 1 : 2);

export default function Code() {
  const code = state.code, view = code.view, interestedOnly = codeMode() === 'interested';
  const query = code.query.trim().toLowerCase();
  const ofView = code.items.filter((item) => item.kind === view);
  const shown = ofView.filter((item) => (!interestedOnly || isInterested(item)) && (!query || `${item.title} ${item.repo} ${item.branch} ${item.number}`.toLowerCase().includes(query)));
  const unreadIn = (kind) => code.items.filter((item) => item.kind === kind && code.unread.has(item.id)).length;
  return <section className="cases">
    <div className="pane glass list-pane">
      <div className="pane-head">
        <div className="ph-row"><h2>Code</h2><FilterButton view={view} ofView={ofView} /></div>
        <div className="seg small">{CODE_VIEWS.map(([kind, label]) => <button key={kind} className={view === kind ? 'on' : ''} onClick={() => { code.view = kind; render(); }}>{label}{unreadIn(kind) ? <span className="count blue">{unreadIn(kind)}</span> : null}</button>)}</div>
        <input className="field search" type="search" placeholder="Search title, repository or branch" value={code.query} onChange={(changeEvent) => { code.query = changeEvent.target.value; render(); }} />
        {!!unreadIn(view) && <div className="ph-row code-unread"><span className="muted">{unreadIn(view)} changed since you last looked</span><button className="link-btn" onClick={() => markAllRead(view)}>Mark all read</button></div>}
      </div>
      <div className="scroll code-list">{!code.loaded ? <div className="empty">Loading…</div>
        : !shown.length ? <div className="empty">{interestedOnly && ofView.length ? <>Nothing in the statuses you picked.<br /><button className="link-btn" onClick={() => setCodeMode('all')}>Show every status</button></>
          : view === 'pr' ? `No pull requests you opened or review in the last ${codeDays()} days` : `No ${EMPTY[view]} in the last ${codeDays()} days`}</div>
        : GROUPS[view].map((title, groupIndex) => <Group key={title} title={title} items={shown.filter((item) => groupOf(item) === groupIndex)} />)}
        {code.loaded && <Watching />}</div>
      <Resizer name="w-list" direction="right" />
    </div>
    <div className="pane glass detail-pane"><div className="scroll" key={code.selection || ''}><CodeDetail /></div></div>
  </section>;
}

// a section header you can fold; folded sections are remembered
function Group({ title, items }) {
  if (!items.length) return null;
  const folded = (store.get('codeFolded') || []).includes(title);
  const toggle = () => { const current = store.get('codeFolded') || []; store.set('codeFolded', folded ? current.filter((name) => name !== title) : [...current, title]); render(); };
  return <section className="code-group">
    <button className={classNames('group-head', folded && 'folded')} onClick={toggle} aria-expanded={!folded}>{icons.chev}<span>{title}</span><span className="count-pill">{items.length}</span></button>
    {!folded && items.map((item) => <CodeRow key={item.id} item={item} />)}
  </section>;
}

// All or Interested, and which statuses count as interesting; the same choice decides what notifies you
function FilterButton({ view, ofView }) {
  const [open, setOpen] = useState(false);
  const interestedOnly = codeMode() === 'interested', interested = interest(view);
  return <div className="bpick" onBlur={(focusEvent) => { if (!focusEvent.currentTarget.contains(focusEvent.relatedTarget)) setOpen(false); }}>
    <button className={classNames('btn tiny', interestedOnly ? 'primary' : 'ghost')} onClick={() => setOpen(!open)}>Filter: {interestedOnly ? 'Interested' : 'All'} <span className="caret">▾</span></button>
    {open && <div className="bmenu filter-menu" tabIndex={-1}>
      <label className="check"><input type="radio" checked={!interestedOnly} onChange={() => setCodeMode('all')} />Show every status</label>
      <label className="check"><input type="radio" checked={interestedOnly} onChange={() => setCodeMode('interested')} />Only the statuses ticked below</label>
      <div className="sub">Interested statuses</div>
      {statusesOf(view).map((status) => <label key={status} className="check"><input type="checkbox" checked={!interested || interested.includes(status)} onChange={() => toggleInterest(view, status)} />
        <StatusChip status={status} /><span className="muted">{ofView.filter((item) => item.status === status).length || ''}</span></label>)}
      <p className="hint">Changes in these statuses send a notification, and so does any change to code linked to your tasks.</p>
    </div>}
  </div>;
}

// which repositories and projects the lists come from, so an empty list is explained
function Watching() {
  const sources = state.code.sources;
  return <div className="watching">{Object.entries(sources).map(([host, names]) => <p key={host} className="muted">
    <b>{HOST_NAME[host]}</b> {names.length ? `reads ${names.length} ${host === 'azure' ? (names.length === 1 ? 'project' : 'projects') : names.length === 1 ? 'repository' : 'repositories'}: ${names.slice(0, 6).join(', ')}${names.length > 6 ? ` and ${names.length - 6} more` : ''}` : 'found no repositories for this token'}</p>)}
    <button className="link-btn" onClick={openCodeSettings}>Change what's watched</button></div>;
}

function CodeRow({ item }) {
  const linkCount = linkedOf(item).length;
  const meta = [HOST_NAME[item.host], item.repo, item.type, item.branch, item.comments ? `${item.comments} comment${item.comments === 1 ? '' : 's'}` : '', linkCount ? `${linkCount} linked` : '', item.updated ? formatShortDate(new Date(item.updated)) : ''];
  return <button className={classNames('mail-item code-row', state.code.selection === item.id && 'sel', state.code.unread.has(item.id) && 'unread')} onClick={() => openCodeItem(item.id)}>
    <span className="mi"><span className="mi-top"><span className="mi-subj">{item.title}</span><StatusChip status={item.status} /></span>
      <span className="code-meta">{meta.filter(Boolean).join(' · ')}</span></span></button>;
}

function CodeDetail() {
  const item = selectedCodeItem(), detail = state.code.detail;
  if (!item) return <div className="empty big">Pick something on the left<br /><span className="muted">You'll see its status, linked tasks, related mail and comments.</span></div>;
  const description = detail?.description || item.text;
  const meta = [HOST_NAME[item.host], item.repo, item.number && `#${item.number}`, item.branch, item.author].filter(Boolean).join(' · ');
  return <>
    <h1 className="t-title">{item.title}</h1>
    <div className="detail-meta"><StatusChip status={item.status} /><span className="muted">{meta}</span></div>
    <div className="row"><button className="btn ghost tiny" onClick={openLink(item.url)}>{icons.externalLink}Open in {HOST_NAME[item.host]}</button></div>
    {detail?.states && <div className="status-grid"><label className="lbl inline"><span className="st-label">Status</span>
      <select className="field" value={item.status} onChange={(changeEvent) => setIssueStatus(changeEvent.target.value)}>{[...new Set([item.status, ...detail.states])].map((status) => <option key={status}>{status}</option>)}</select></label></div>}
    <LinkedTasks item={item} />
    <RelatedMail item={item} />
    {description && <><div className="sub">Description</div><p className="t-notes">{description}</p></>}
    {item.kind !== 'run' && <Comments item={item} detail={detail} />}
  </>;
}

// found in the text, or linked by you here; only your own links can be removed
function LinkedTasks({ item }) {
  const [query, setQuery] = useState('');
  const linked = linkedOf(item), manual = state.links[codeLinkKey(item)] || [], linkedIds = new Set(linked.map((target) => target.id));
  const hits = query.trim() ? allTasks().filter((task) => !linkedIds.has(task.gid) && matchesQuery(task, query.trim())).slice(0, 8) : [];
  return <><div className="sub">Linked tasks {linked.length || ''}</div>
    {linked.map((target) => <div key={target.id} className="dep"><span className="tdot" /><a href="#" className="dep-name" onClick={(clickEvent) => { clickEvent.preventDefault(); target.open(); }}>{target.name}</a>
      {manual.includes(target.id) ? <button className="link-btn" onClick={() => setCodeLinks(item, manual.filter((gid) => gid !== target.id))}>Unlink</button> : <span className="muted">named in the text</span>}</div>)}
    <input className="field search" type="search" placeholder="Link a task: type part of its name" value={query} onChange={(changeEvent) => setQuery(changeEvent.target.value)} />
    {!!hits.length && <div className="search-results">{hits.map((task) => <TaskRow key={task.gid} task={task}><button className="btn tiny" onClick={() => { setQuery(''); setCodeLinks(item, [...manual, task.gid]); }}>Link</button></TaskRow>)}</div>}
    {query.trim() && !hits.length && <p className="muted">No matching task</p>}</>;
}

function RelatedMail({ item }) {
  const mails = mailForCode(item);
  return mails.length ? <><div className="sub">Related mail {mails.length}</div>{mails.map((email) => <MiniMail key={email.key} email={email} />)}</> : null;
}

function Comments({ item, detail }) {
  if (!detail || detail.loading) return <div className="shimmer-lines"><i /><i /><i /></div>;
  if (detail.error) return <div className="empty">{detail.error}</div>;
  const user = state.config[item.host]?.user;
  return <><div className="sub">Comments {detail.comments.length || ''}</div>
    {detail.comments.length ? detail.comments.map((comment) => <CommentRow key={comment.id} name={comment.author || HOST_NAME[item.host]} meta={comment.date ? formatShortDate(new Date(comment.date)) : ''}><p>{comment.text}</p></CommentRow>)
      : <p className="muted">No comments yet.</p>}
    <Composer id={'code:' + item.id} onPost={postCodeComment} placeholder={`Comment as ${user?.name || user?.login || 'you'}… (Ctrl+Enter to post)`} /></>;
}

const CodeLinkRow = ({ item }) => <a href="#" className="dep" onClick={(clickEvent) => { clickEvent.preventDefault(); gotoCode(item.id); }}>
  <span className={classNames('tdot', { red: 'overdue', orange: 'soon' }[tone(item.status)])} /><span className="dep-name">{HOST_NAME[item.host]} · {item.title}</span><span className="muted">{item.status}</span></a>;

// in a task's panel: the pull requests, runs and issues linked to it
export function CodeForTask({ gid }) {
  const items = codeForTask(gid);
  return items.length ? <><div className="sub">Code {items.length}</div>{items.map((item) => <CodeLinkRow key={item.id} item={item} />)}</> : null;
}

// in an email from GitHub, Bitbucket or Azure DevOps: the pull request or issue it's about
export function CodeForMail({ email }) {
  const items = codeForMail(email);
  return items.length ? <><div className="sub">In the Code tab</div>{items.map((item) => <CodeLinkRow key={item.id} item={item} />)}</> : null;
}

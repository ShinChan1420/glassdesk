import { useState } from 'react';
import Markdown from './Markdown';
import { state, api, render, store, toast, BusyButton, Avatar, classNames, icons, formatShortDate, openLink, allTasks, taskById, takesComments } from '../models/core';
import {
  HOST_NAME, CODE_VIEWS, interest, statusesOf, toggleInterest, shownStatuses, isShown, toggleShown, showAllStatuses, openCodeItem, gotoCode, selectedCodeItem, linkedOf, codeForTask, postCodeComment, setIssueStatus,
  setCodeLinks, manualLinks, suggestedTasks, statusComment, commentOnTask, CLOSED_PR, mailForCode, codeForMail, openCodeSettings, markAllRead, starredRepos, toggleStar, closeCodeItem,
  codeOn, repoChoices, branchName, lastRepo, startWork, choiceKey,
} from '../controllers/code';
import { matchesQuery } from '../controllers/data';
import { Resizer, CommentRow, Composer, TaskRow, RelatedMail, PopMenu, useDialog } from './shared';
import { useLoad } from '../models/hooks';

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

const repoName = (repo) => String(repo).split('/').pop();
const ago = (date) => {
  if (!date) return '';
  const hours = (Date.now() - new Date(date)) / 3600000;
  if (hours < 1) return 'just now';
  if (hours < 24) return `${Math.floor(hours)} hour${Math.floor(hours) === 1 ? '' : 's'} ago`;
  if (hours < 24 * 7) return `${Math.floor(hours / 24)} day${Math.floor(hours / 24) === 1 ? '' : 's'} ago`;
  return new Date(date).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
};

// one group per repository, starred first; open pull requests also put repositories that wait on you next, merged or closed ones fold away at the bottom
// "reads 3 repositories: a, b, c" for one code host
function readsLabel(host, names) {
  if (!names.length) return 'found no repositories for this token';
  const noun = host === 'azure' ? 'project' : 'repository';
  const plural = names.length === 1 ? noun : noun.replace(/y$/, 'ie') + 's';
  return `reads ${names.length} ${plural}: ${names.slice(0, 6).join(', ')}${names.length > 6 ? ` and ${names.length - 6} more` : ''}`;
}

// a pull request's part for you: 0 waits for your review, 1 you made it, 2 you're on it some other way
// your part in a pull request: a review is waiting for you, you opened it, you've reviewed it, or none
const prRole = (item) => (item.status === 'Review requested' && !item.mine ? 0 : item.mine ? 1 : item.reviewedByMe ? 2 : 3);
const ROLE_TAG = [['orange', 'Your review'], ['blue', 'Yours'], ['gray', 'You reviewed'], null];
// your own open pull request that sits with its reviewers, not with you
const waitsOnOthers = (item) => item.mine && ['Review requested', 'Open'].includes(item.status);
const roleTag = (item) => (waitsOnOthers(item) ? ['blue', "Others' review"] : ROLE_TAG[prRole(item)]);
const PR_COUNTS = [
  ['orange', 'your review', 'Waiting for you to review', (item) => prRole(item) === 0],
  ['red', 'to fix', 'Yours, with changes requested or failing checks', (item) => item.mine && tone(item.status) === 'red'],
  ['blue', "others' review", 'Yours, waiting for others to review', waitsOnOthers],
];
const updatedAt = (item) => +new Date(item.updated || item.created) || 0;

function groupsFor(view, items) {
  const isPr = view === 'pr';
  const open = isPr ? items.filter((item) => !CLOSED_PR.includes(item.status)) : items;
  const stars = starredRepos(), byRepo = new Map();
  open.forEach((item) => { if (!byRepo.has(item.repo)) byRepo.set(item.repo, []); byRepo.get(item.repo).push(item); });
  const latest = new Map([...byRepo].map(([repo, list]) => [repo, Math.max(...list.map(updatedAt))]));
  const waits = (repo) => (isPr ? +byRepo.get(repo).some((item) => prRole(item) === 0) : 0);
  const groups = [...byRepo].sort(([firstRepo], [secondRepo]) => stars.includes(secondRepo) - stars.includes(firstRepo) || waits(secondRepo) - waits(firstRepo) || latest.get(secondRepo) - latest.get(firstRepo))
    .map(([repo, list]) => ({
      id: `${view}:${repo}`, title: repoName(repo), repo,
      items: isPr ? [...list].sort((first, second) => prRole(first) - prRole(second) || updatedAt(second) - updatedAt(first)) : list,
      defaultFolded: !isPr && !!stars.length && !stars.includes(repo),
    }));
  if (isPr) groups.push({ id: 'pr:closed', title: 'Merged or closed', items: items.filter((item) => CLOSED_PR.includes(item.status)), defaultFolded: true });
  return groups;
}

export default function Code() {
  const code = state.code, view = code.view, filtered = !!shownStatuses(view);
  const query = code.query.trim().toLowerCase();
  const ofView = code.items.filter((item) => item.kind === view);
  const shown = ofView.filter((item) => isShown(item) && (!query || `${item.title} ${item.repo} ${item.branch} ${item.number}`.toLowerCase().includes(query)));
  const unreadCounts = {};
  code.items.forEach((item) => { if (code.unread.has(item.id)) unreadCounts[item.kind] = (unreadCounts[item.kind] || 0) + 1; });
  const unreadIn = (kind) => unreadCounts[kind] || 0;
  const wide = !code.selection;
  return <section className={classNames('cases code-view', wide && 'wide')}>
    <div className="pane glass list-pane">
      <div className="pane-head">
        <div className="ph-row"><h2>Code</h2><button className={classNames('btn tiny', filtered ? 'primary' : 'ghost')} onClick={() => { code.filterOpen = !code.filterOpen; render(); }} aria-expanded={!!code.filterOpen}>
          Filter{filtered ? ` · ${ofView.length - ofView.filter(isShown).length} hidden` : ''} <span className="caret">{code.filterOpen ? '▴' : '▾'}</span></button></div>
        {code.filterOpen && <FilterPanel view={view} ofView={ofView} />}
        <div className="seg small">{CODE_VIEWS.map(([kind, label]) => <button key={kind} className={view === kind ? 'on' : ''} onClick={() => { code.view = kind; render(); }}>{label}{unreadIn(kind) ? <span className="count blue">{unreadIn(kind)}</span> : null}</button>)}</div>
        <input aria-label="Search code" className="field search" type="search" placeholder="Search title, repository or branch" value={code.query} onChange={(changeEvent) => { code.query = changeEvent.target.value; render(); }} />
        {!!unreadIn(view) && <div className="ph-row code-unread"><span className="muted">{unreadIn(view)} changed since you last looked</span><button className="link-btn" onClick={() => markAllRead(view)}>Mark all read</button></div>}
      </div>
      <div className="scroll code-list">{!code.loaded ? <div className="empty">Loading…</div>
        : !shown.length ? <div className="empty">{filtered && ofView.length ? <>Nothing in the statuses you picked.<br /><button className="link-btn" onClick={() => showAllStatuses(view)}>Show every status</button></>
          : view === 'pr' ? 'No open pull requests that you made or need to review' : `No ${EMPTY[view]} in the look-back period`}</div>
        : <>{view === 'pr' && <div className="pr-cols pr-head"><span /><span>Created</span><span>Activity</span><span>Reviewers</span><span>Builds</span></div>}
          {groupsFor(view, shown).map((group) => <Group key={group.id} group={group} view={view} />)}</>}
        {code.loaded && <Watching />}</div>
      {!wide && <Resizer name="w-list" direction="right" />}
    </div>
    {!wide && <div className="pane glass detail-pane"><button className="icon pane-close" onClick={closeCodeItem} title="Close (Esc)" aria-label="Close">×</button><div className="scroll" key={code.selection}><CodeDetail /></div></div>}
  </section>;
}

// a section you can fold (remembered); repository sections carry a star
function Group({ group, view }) {
  if (!group.items.length) return null;
  const foldState = store.get('codeFoldState') || {};
  const folded = group.id in foldState ? foldState[group.id] : !!group.defaultFolded;
  const toggle = () => { store.set('codeFoldState', { ...foldState, [group.id]: !folded }); render(); };
  const starred = group.repo && starredRepos().includes(group.repo);
  const attention = group.items.filter(needsYou).length;
  return <section className="code-group">
    <div className={classNames('group-head', folded && 'folded')}>
      {group.repo && <button className={classNames('star', starred && 'on')} onClick={() => toggleStar(group.repo)} title={starred ? 'Unstar this repository' : 'Star this repository: it stays on top, and once any repository is starred only starred ones notify you about runs'}>{starred ? '★' : '☆'}</button>}
      <button className="group-toggle" onClick={toggle} aria-expanded={!folded} title={group.repo || group.title}>{icons.chev}<span>{group.title}</span></button>
      {group.repo && (view === 'pr' ? PR_COUNTS.map(([color, label, title, test]) => {
        const count = group.items.filter(test).length;
        return !!count && <span key={label} className={classNames('chip', color)} title={title}>{count} {label}</span>;
      }) : !!attention && <span className="chip red">{attention} need you</span>)}
      <span className="count-pill">{group.items.length}</span>
    </div>
    {!folded && group.items.map((item) => (view === 'pr' ? <PullRequestRow key={item.id} item={item} inRepo={!!group.repo} /> : <CodeRow key={item.id} item={item} />))}
  </section>;
}

const REVIEW_LABEL = { approved: 'approved', changes: 'requested changes', pending: 'not reviewed yet' };
const BUILD = { passed: ['✓', 'Builds passed'], failed: ['!', 'A build failed'], running: ['•', 'Builds running'] };
const commentIcon = <svg viewBox="0 0 24 24"><path d="M4 5h16v11H9l-5 4z" /></svg>;

// inside a repository group the repository name is in the header, so the row shows whose it is and where it goes
function PullRequestRow({ item, inRepo }) {
  const build = BUILD[item.checks], role = roleTag(item);
  return <button className={classNames('mail-item code-row pr-row pr-cols', state.code.selection === item.id && 'sel', state.code.unread.has(item.id) && 'unread')} onClick={() => openCodeItem(item.id)}>
    <span className="pr-main">
      <span className="mi-subj">{role && <span className={classNames('chip', role[0])}>{role[1]}</span>} {item.status === 'Draft' && <span className="chip gray">Draft</span>} {item.title}</span>
      <span className="code-meta">{item.author} · #{item.number}{!inRepo && <> · {repoName(item.repo)}</>} → <span className="branch">{item.target || '?'}</span>
        {!['Open', 'Draft'].includes(item.status) && <> · <StatusChip status={item.status} /></>}</span>
    </span>
    <span className="pr-created">{ago(item.created)}</span>
    <span className="pr-activity">{item.comments ? <>{commentIcon}{item.comments}</> : <span className="muted">No activity</span>}</span>
    <span className="pr-reviewers">{item.reviewers.length ? item.reviewers.slice(0, 4).map((reviewer) => <span key={reviewer.name} className={classNames('rv', reviewer.state)} title={`${reviewer.name}: ${REVIEW_LABEL[reviewer.state]}`}><Avatar name={reviewer.name} className="sm" /></span>)
      : <i className="muted">No reviewers</i>}{item.reviewers.length > 4 && <span className="muted">+{item.reviewers.length - 4}</span>}</span>
    <span className="pr-build">{build && <span className={classNames('build', item.checks)} title={build[1]}>{build[0]}</span>}</span>
  </button>;
}

// Show: which statuses the list shows. Notify: which changes send a Windows notification.
function FilterPanel({ view, ofView }) {
  const shownList = shownStatuses(view), notifyList = interest(view);
  return <div className="filter-panel">
    <div className="fp-row fp-head"><span>Status</span><span>Show</span><span>Notify</span></div>
    {statusesOf(view).map((status) => {
      const count = ofView.filter((item) => item.status === status).length;
      return <div key={status} className="fp-row"><span><StatusChip status={status} />{count ? <span className="muted"> {count}</span> : null}</span>
        <input type="checkbox" aria-label={`Show ${status}`} checked={!shownList || shownList.includes(status)} onChange={() => toggleShown(view, status)} />
        <input type="checkbox" aria-label={`Notify about ${status}`} checked={!notifyList || notifyList.includes(status)} onChange={() => toggleInterest(view, status)} /></div>;
    })}
    <div className="fp-foot">{shownList && <button className="link-btn" onClick={() => showAllStatuses(view)}>Show every status</button>}
      <span className="muted">Changes to code linked to your tasks always notify you.</span></div>
  </div>;
}

// which repositories and projects the lists come from, so an empty list is explained
function Watching() {
  const sources = state.code.sources;
  return <div className="watching">{Object.entries(sources).map(([host, names]) => <p key={host} className="muted">
    <b>{HOST_NAME[host]}</b> {readsLabel(host, names)}</p>)}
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
    <div className="row"><button className="btn ghost tiny" onClick={openLink(item.url)}>{icons.externalLink}Open in {HOST_NAME[item.host]}</button>
      {item.kind === 'pr' && <ReviewWithClaude item={item} />}{item.kind === 'issue' && item.mine && <StartWork key={item.id} gid={item.id} name={item.title} />}</div>
    {item.kind === 'pr' && <PullRequestFacts item={item} />}
    {detail?.states && <div className="status-grid"><label className="lbl inline"><span className="st-label">Status</span>
      <select className="field" value={item.status} onChange={(changeEvent) => setIssueStatus(changeEvent.target.value)}>{[...new Set([item.status, ...detail.states])].map((status) => <option key={status}>{status}</option>)}</select></label></div>}
    <LinkedTasks item={item} />
    <RelatedMail mails={mailForCode(item)} />
    {description && <><div className="sub">Description</div>{item.host === 'azure' && item.kind === 'issue' ? <p className="t-notes">{description}</p> : <Markdown text={description} />}</>}
    {item.kind === 'run' ? <RunSteps detail={detail} /> : <Comments item={item} detail={detail} />}
  </>;
}

// a pipeline run's jobs and their steps; a job that failed opens by itself, so the failing step is the first thing you see
const STEP_ICON = { Succeeded: '✓', Failed: '✕', Cancelled: '–', Skipped: '↷', Running: '●', Queued: '○' };
const took = (started, finished) => {
  if (!started || !finished) return '';
  const seconds = Math.max(0, Math.round((new Date(finished) - new Date(started)) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};
function RunSteps({ detail }) {
  if (!detail || detail.loading) return <div className="shimmer-lines"><i /><i /><i /></div>;
  if (detail.error) return <div className="empty">Couldn't read its steps: {detail.error}</div>;
  if (!detail.jobs?.length) return <p className="muted">No steps reported for this run.</p>;
  return <><div className="sub">Jobs and steps</div>
    {detail.jobs.map((job, index) => <details key={index} className="run-job" open={job.status !== 'Succeeded' || detail.jobs.length === 1}>
      <summary><span className={classNames('step-icon', job.status.toLowerCase())}>{STEP_ICON[job.status] || '•'}</span><b>{job.name}</b><StatusChip status={job.status} /><span className="muted small">{took(job.started, job.finished)}</span>
        {job.url && <button className="btn tiny ghost" onClick={openLink(job.url)}>Log</button>}</summary>
      <ol className="run-steps">{job.steps.map((step, stepIndex) => <li key={stepIndex} className={step.status.toLowerCase()}>
        <span className={classNames('step-icon', step.status.toLowerCase())}>{STEP_ICON[step.status] || '•'}</span>{step.name}<span className="muted small">{step.status !== 'Succeeded' ? step.status : ''} {took(step.started, step.finished)}</span></li>)}</ol>
    </details>)}</>;
}

const YOUR_PART = ['A review is waiting for you', 'You opened it', "You've reviewed it", 'Not yours, no review asked of you'];
function PullRequestFacts({ item }) {
  return <div className="status-grid">
    <label className="lbl inline"><span className="st-label">Your part</span><span>{YOUR_PART[prRole(item)]}</span></label>
    <label className="lbl inline"><span className="st-label">Created</span><span>{ago(item.created) || 'unknown'}</span></label>
    <label className="lbl inline"><span className="st-label">Reviewers</span><span className="rv-list">{item.reviewers.length ? item.reviewers.map((reviewer) => <span key={reviewer.name} className={classNames('rv-name', reviewer.state)}>{reviewer.name} · {REVIEW_LABEL[reviewer.state]}</span>) : 'No reviewers'}</span></label>
    <label className="lbl inline"><span className="st-label">Builds</span><span>{BUILD[item.checks]?.[1] || 'No builds reported'}</span></label>
  </div>;
}

// ---------- Review with Claude: the first time for a repository, you choose the skill and instructions; after that one click ----------
const reviewSetups = () => store.get('claudeReview') || {};
const reviewSetupFor = (repo) => reviewSetups()[repo] || null;

function ReviewWithClaude({ item }) {
  const [setupOpen, setSetupOpen] = useState(false);
  const setup = reviewSetupFor(item.repo);
  const start = async (chosen) => {
    const opened = await api.reviewStart({ pullRequest: { url: item.url, repo: item.repo, number: item.number, title: item.title, branch: item.branch, target: item.target, author: item.author, status: item.status, text: item.text }, ...chosen });
    const skillNote = chosen.invoke && opened.provider !== 'claude' ? ` ${opened.by} can't use the ${chosen.invoke} skill, so it got your instructions only.` : '';
    toast(`${opened.by}${opened.model !== 'default' ? ` (${opened.model})` : ''} opened to review #${item.number}: ${opened.reason}. Its brief is in ${opened.folder.split(/[\\/]/).slice(-2).join('/')}.${skillNote}`);
  };
  return <>
    {setup ? <BusyButton className="btn tiny cc" busy="Opening…" onClick={() => start(setup)} title={`Uses ${setup.invoke ? setup.invoke : 'no skill'}${setup.instructions ? ' with your instructions' : ''}`}>{icons.spark}Review with AI</BusyButton>
      : <button className="btn tiny cc" onClick={() => setSetupOpen(true)}>{icons.spark}Review with AI</button>}
    {setup && <button className="link-btn" onClick={() => setSetupOpen(true)}>Change review setup</button>}
    {setupOpen && <ReviewSetup item={item} onClose={() => setSetupOpen(false)} onStart={start} />}
  </>;
}

function ReviewSetup({ item, onClose, onStart }) {
  const saved = reviewSetupFor(item.repo) || store.get('claudeReviewDefault') || {};
  const [options] = useLoad(() => api.reviewOptions().then((list) => (Array.isArray(list) ? list : [])), { empty: [] });
  const [choice, setChoice] = useState(saved.invoke ? `${saved.kind}:${saved.invoke}` : '');
  const [instructions, setInstructions] = useState(saved.instructions || '');
  const [repoPath, setRepoPath] = useState(saved.repoPath || '');
  const [remember, setRemember] = useState(true);
  const [asDefault, setAsDefault] = useState(!store.get('claudeReviewDefault'));
  const chosen = () => { const [kind, ...rest] = choice.split(':'); return { kind: choice ? kind : '', invoke: choice ? rest.join(':') : '', instructions: instructions.trim(), repoPath: repoPath.trim() }; };
  const start = async () => {
    const setup = chosen();
    await onStart(setup);
    if (remember) store.set('claudeReview', { ...reviewSetups(), [item.repo]: setup });
    if (asDefault) store.set('claudeReviewDefault', { ...setup, repoPath: '' });
    onClose();
  };
  const dialogRef = useDialog(onClose);
  return <div className="modal-back" onClick={onClose}><div ref={dialogRef} className="modal glass review-setup" role="dialog" aria-modal="true" aria-labelledby="review-title" onClick={(clickEvent) => clickEvent.stopPropagation()}>
    <h2 id="review-title">How should Claude review {repoName(item.repo)}?</h2>
    <p className="muted">Claude Code opens in a terminal with this pull request. It won't comment, approve or push unless your instructions say so.</p>
    <label className="lbl">Skill or agent<select className="field" value={choice} onChange={(changeEvent) => setChoice(changeEvent.target.value)}>
      <option value="">No skill: a plain review</option>
      {(options || []).map((option) => <option key={`${option.kind}:${option.invoke}`} value={`${option.kind}:${option.invoke}`}>{option.kind === 'agent' ? 'Agent' : 'Skill'}: {option.name}</option>)}</select></label>
    {!options && <p className="muted">Looking for your skills…</p>}
    {choice && <p className="hint">{options?.find((option) => `${option.kind}:${option.invoke}` === choice)?.description?.slice(0, 240)}</p>}
    <label className="lbl">Your instructions (Claude always follows these)<textarea className="field" rows={4} value={instructions} placeholder="For example: focus on error handling, compare with the design doc in docs/, post the findings as one comment" onChange={(changeEvent) => setInstructions(changeEvent.target.value)} /></label>
    <label className="lbl">Repository on this computer (optional)<span className="row"><input className="field" value={repoPath} placeholder="Lets Claude read the code and the diff locally" onChange={(changeEvent) => setRepoPath(changeEvent.target.value)} spellCheck="false" />
      <button className="btn ghost tiny" onClick={async () => { const folder = await api.reviewPickFolder(); if (folder) setRepoPath(folder); }}>Browse…</button></span></label>
    <label className="check"><input type="checkbox" checked={remember} onChange={(changeEvent) => setRemember(changeEvent.target.checked)} /> Use this for every pull request in {repoName(item.repo)}</label>
    <label className="check"><input type="checkbox" checked={asDefault} onChange={(changeEvent) => setAsDefault(changeEvent.target.checked)} /> Suggest the same skill and instructions for other repositories</label>
    <div className="modal-actions"><BusyButton className="btn primary" busy="Opening Claude Code…" onClick={start}>Start review</BusyButton><button className="btn ghost" onClick={onClose}>Cancel</button></div>
  </div></div>;
}

// found in the text, or linked by you here; only your own links can be removed
function LinkedTasks({ item }) {
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState(null); // { gid, which, text } while writing a status comment
  const linked = linkedOf(item), manual = manualLinks(item), linkedIds = new Set(linked.map((target) => target.id)), suggestions = suggestedTasks(item);
  const startDraft = (gid, which) => setDraft({ gid, which, text: statusComment(item, which) });
  const hits = query.trim() ? allTasks().filter((task) => !linkedIds.has(task.gid) && matchesQuery(task, query.trim())).slice(0, 8) : [];
  return <><div className="sub">Linked tasks {linked.length || ''}</div>
    {linked.map((target) => <div key={target.id} className="dep"><span className="tdot" /><a href="#" className="dep-name" onClick={(clickEvent) => { clickEvent.preventDefault(); target.open(); }}>{target.name}</a>
      {item.kind === 'pr' && taskById(target.id) && takesComments(target.id) && <button className="link-btn" onClick={() => startDraft(target.id, item.status === 'Merged' ? 'merged' : 'review')} title="Comment on this task with the pull request's status">Post status</button>}
      {manual.includes(target.id) ? <button className="link-btn" onClick={() => setCodeLinks(item, manual.filter((gid) => gid !== target.id))}>Unlink</button> : <span className="muted">named in the text</span>}</div>)}
    {draft && <div className="status-post glass-inner">
      <div className="row"><b>Comment on {taskById(draft.gid)?.name}</b><span className="seg mini">{[['review', 'Under review'], ['merged', 'Merged']].map(([which, label]) => <button key={which} className={draft.which === which ? 'on' : ''} onClick={() => startDraft(draft.gid, which)}>{label}</button>)}</span></div>
      <textarea aria-label="Comment" className="field" rows={3} value={draft.text} onChange={(changeEvent) => setDraft({ ...draft, text: changeEvent.target.value })} />
      <p className="hint">[text](link) becomes a link. Change the templates in Settings → Code → Pull requests and tasks.</p>
      <div className="row end"><button className="btn ghost tiny" onClick={() => setDraft(null)}>Cancel</button>
        <BusyButton className="btn primary tiny" busy="Posting…" onClick={async () => { await commentOnTask(draft.gid, draft.text); toast(`Status posted on ${taskById(draft.gid)?.name}`); setDraft(null); }}>Post comment</BusyButton></div>
    </div>}
    {!!suggestions.length && <><p className="muted suggest-head">Suggested, from words in its title, branch and description</p>
      {suggestions.map((task) => <TaskRow key={task.gid} task={task}><button className="btn tiny" onClick={() => setCodeLinks(item, [...manual, task.gid])}>Link</button></TaskRow>)}</>}
    <input aria-label="Link a task" className="field search" type="search" placeholder="Link a task: type part of its name" value={query} onChange={(changeEvent) => setQuery(changeEvent.target.value)} />
    {!!hits.length && <div className="search-results">{hits.map((task) => <TaskRow key={task.gid} task={task}><button className="btn tiny" onClick={() => { setQuery(''); setCodeLinks(item, [...manual, task.gid]); }}>Link</button></TaskRow>)}</div>}
    {query.trim() && !hits.length && <p className="muted">No matching task</p>}</>;
}

function Comments({ item, detail }) {
  if (!detail || detail.loading) return <div className="shimmer-lines"><i /><i /><i /></div>;
  if (detail.error) return <div className="empty">{detail.error}</div>;
  const user = state.config[item.host]?.user;
  return <><div className="sub">Comments {detail.comments.length || ''}</div>
    {detail.comments.length ? detail.comments.map((comment) => <CommentRow key={comment.id} name={comment.author || HOST_NAME[item.host]} meta={comment.date ? formatShortDate(new Date(comment.date)) : ''}><Markdown text={comment.text} /></CommentRow>)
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

// a branch off the repo's default branch, linked to this item; the repo you used last for its project comes first
export function StartWork({ gid, name }) {
  const [choices] = useLoad(() => repoChoices(gid), { when: codeOn(), empty: [] });
  if (!choices?.length) return null;
  const byKey = new Map(choices.map((choice) => [choiceKey(choice), choice]));
  return <PopMenu className="start-work" label="Start work" title={`Create branch ${branchName(gid, name)} and start work`} value={lastRepo(gid)}
    options={[...byKey].map(([key, choice]) => [key, `${choice.repo} · ${HOST_NAME[choice.host]}`])} onPick={(key) => startWork(gid, name, byKey.get(key))} />;
}

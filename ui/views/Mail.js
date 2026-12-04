import { useEffect, useState } from 'react';
import Urgency from '../models/urgency';
import { state, api, render, store, toast, errorText, BusyButton, classNames, icons, Avatar, formatShortDate, providerName, accountOf, allTasks, taskById, tasksOn, openLink, URGENCY_TONE, capitalize, formatFileSize } from '../models/core';
import {
  visibleEmails, heads, inScope, isNoise, mutes, groupOf, groupUnread, mutedSources, selectedEmail, openMail, loadMore, loadBody, threadDocument, saveAttachment,
  aiKey, linkedTasks, analyze, cancelAnalysis, aiStale, setLinks, setUrgency, createTaskFromMail, caseFromMail, rankedTasks, setMuted, markSelectedRead, matchesQuery,
} from '../controllers/data';
import { FocusItem, Resizer, TaskRow, LevelChip, UrgencyPicker } from './shared';
import { CodeForMail } from './Code';

export default function Mail() {
  return <section className="mail">
    <div className="pane glass list-pane"><MailList /><Resizer name="w-list" direction="right" /></div>
    <div className="pane glass detail-pane"><div className="scroll" key={state.selection || ''}><DetailHead /><div id="detail-body">{selectedEmail() && <MailBody email={selectedEmail()} />}</div></div></div>
    <aside className="pane glass focus-pane">
      <div className="pane-head"><div className="ph-row"><h2>Focus</h2><span className="muted">Tasks</span></div></div>
      <div className="scroll" id="focus"><Focus /></div>
      <Resizer name="w-focus" direction="left" />
    </aside>
  </section>;
}

function MailList() {
  const { list, asana } = visibleEmails();
  const rows = heads(inScope()).filter((email) => !isNoise(email));
  const urgentCount = rows.filter((email) => email.urgency?.level !== 'normal').length;
  const unreadCount = rows.filter(groupUnread).length;
  const filters = [['all', 'All'], ['unread', `Unread${unreadCount ? ' ' + unreadCount : ''}`], ['urgent', `Urgent${urgentCount ? ' ' + urgentCount : ''}`], ['asana', `Muted${asana.length ? ' ' + asana.length : ''}`]];
  const setFilter = (filterKey) => { state.filter = filterKey; render(); };
  return <>
    <div className="pane-head">
      <div className="ph-row"><h2>Inbox</h2><span className="muted">{list.length}</span></div>
      <input className="field search" type="search" placeholder="Search" value={state.query} onChange={(changeEvent) => { state.query = changeEvent.target.value; render(); }} />
      {state.config.accounts.length > 1 && <select className="field acct-pick" value={state.accountFilter} onChange={(changeEvent) => { state.accountFilter = changeEvent.target.value; store.set('acctFilter', state.accountFilter); render(); }}>
        <option value="">All accounts</option>{state.config.accounts.map((account) => <option key={account.id} value={account.id}>{providerName(account.provider)} · {account.email}</option>)}</select>}
      <div className="seg small">{filters.map(([filterKey, label]) => <button key={filterKey} className={state.filter === filterKey ? 'on' : ''} onClick={() => setFilter(filterKey)}>{label}</button>)}</div>
    </div>
    <div className="scroll" id="mail-list">
      {state.loading && !state.emails.length ? <div className="empty">Loading mail…</div> : <>
        {state.filter === 'all' && !!asana.length && <button className="digest" onClick={() => setFilter('asana')}>
          <span className="badge a sm">a</span><span><b>{asana.length} notifications muted</b><br /><span className="muted">{mutedSources(asana)}</span></span>{icons.forward}</button>}
        {list.length ? list.map((email) => <MailItem key={email.key} email={email} />) : <div className="empty">Nothing here</div>}
        {Object.values(state.mailNext).some((nextPageCursor) => nextPageCursor !== null) ? <BusyButton className="noise-toggle" busy="Loading…" onClick={loadMore}>Load 50 more</BusyButton>
          : <p className="muted center">That's everything{state.mailDays ? ` from the last ${state.mailDays} days` : ''}</p>}
      </>}
    </div>
  </>;
}

function MailItem({ email }) {
  const linked = (state.links[email.key] || []).length;
  const aiAnalysis = state.ai[aiKey(email)];
  const copyCount = groupOf(email).length;
  return <button className={classNames('mail-item', `lv-${email.urgency.level}`, state.selection === email.key && 'sel', groupUnread(email) && 'unread')} onClick={() => openMail(email.key)} title={copyCount > 1 ? `${copyCount} copies of this email, shown once` : undefined}>
    <Avatar name={email.fromName} seed={email.fromAddress} />
    <span className="mi">
      <span className="mi-top"><span className="mi-from">{email.fromName}</span><span className="mi-time">{formatShortDate(email.date)}</span></span>
      <span className="mi-subj">{email.subject}</span>
      <span className="mi-snip">{aiAnalysis?.summary || email.snippet}</span>
      {state.config.accounts.length > 1 && <span className="mi-src"><span className={classNames('src', email.provider)}>{providerName(email.provider)}</span>{email.mailbox}</span>}
      <span className="chips">
        {copyCount > 1 && <span className="chip gray">×{copyCount}</span>}
        <LevelChip level={email.urgency.level} />
        {!!linked && <span className="chip blue">{icons.link}{linked}</span>}
        {!!aiAnalysis?.suggestions?.length && !linked && <span className="chip purple">{icons.spark}Task match</span>}
        {state.aiPending.has(aiKey(email)) && <span className="chip gray shimmer">Reading…</span>}
      </span>
    </span>
  </button>;
}

// Foldable section; folded, it keeps a one-line summary. What you fold is remembered.
function Fold({ name, className, head, hint, children, openByDefault }) {
  return <details className={classNames('ctx glass-inner fold', className)} open={!!(store.get('fold:' + name) ?? openByDefault)} onToggle={(toggleEvent) => store.set('fold:' + name, toggleEvent.currentTarget.open)}>
    <summary className="ctx-head">{icons.chev}{head}{hint && <span className="fold-hint">{hint}</span>}</summary>{children && <div className="fold-body">{children}</div>}</details>;
}
// a button inside a fold header acts without folding it
const inSummary = (action) => (clickEvent) => { clickEvent.preventDefault(); clickEvent.stopPropagation(); action(); };


// which AI card an email shows: keyword matches (no assistant), reading, failed, its read, or a button to read it
function aiCardState(analysisKey, aiAnalysis) {
  if (!state.config.ai.connected) return 'keywords';
  if (state.aiPending.has(analysisKey)) return 'reading';
  if (state.aiErrors[analysisKey]) return 'failed';
  return aiAnalysis ? 'read' : 'unread';
}

function DetailHead() {
  const [linkQuery, setLinkQuery] = useState(''); // the pane remounts per email, so this resets
  const email = selectedEmail();
  if (!email) return <div className="empty big">Select an email<br /><span className="muted">Urgent mail is marked red. Linked tasks and Jira issues show up here.</span></div>;
  const linked = linkedTasks(email);
  const linkedSet = new Set(linked.map((task) => task.gid));
  const analysisKey = aiKey(email), aiAnalysis = state.ai[analysisKey];
  const link = (gid) => { setLinkQuery(''); setLinks(email.key, [...(state.links[email.key] || []), gid]); };
  const linkButton = (task) => <button className="btn tiny" onClick={() => link(task.gid)}>Link</button>;

  let aiCard;
  switch (aiCardState(analysisKey, aiAnalysis)) {
    case 'keywords': {
      const local = Urgency.matchTasks(email, allTasks()).filter((task) => !linkedSet.has(task.gid));
      aiCard = <Fold name="ai" head={<>{icons.spark}<b>Suggestions</b></>} hint={local.length ? `${local.length} possible task${local.length > 1 ? 's' : ''}` : 'No obvious matching task'} openByDefault>
        <p className="muted">Keyword match. Add an AI assistant in Settings for better advice.</p>{local.map((task) => <TaskRow key={task.gid} task={task}>{linkButton(task)}</TaskRow>)}</Fold>;
      break;
    }
    case 'reading': {
      aiCard = <Fold name="ai" className="ai" head={<>{icons.spark}<b>AI context</b><button className="btn tiny ghost" onClick={inSummary(() => cancelAnalysis(email))}>Stop</button></>} hint="Reading…" openByDefault><div className="shimmer-lines"><i /><i /><i /></div></Fold>;
      break;
    }
    case 'failed': {
      aiCard = <Fold name="ai" className="ai" head={<>{icons.spark}<b>AI context</b><button className="btn tiny" onClick={inSummary(() => analyze(email, true))}>Retry</button></>} hint={state.aiErrors[analysisKey]} openByDefault><p className="muted">{state.aiErrors[analysisKey]}</p></Fold>;
      break;
    }
    case 'read': {
      const suggestions = aiAnalysis.suggestions.filter((suggestion) => !linkedSet.has(suggestion.task_gid));
      aiCard = <Fold name="ai" className="ai" hint={aiAnalysis.summary} openByDefault
        head={<>{icons.spark}<b>AI context</b><span className={classNames('chip', URGENCY_TONE[aiAnalysis.urgency])}>{capitalize(aiAnalysis.urgency)}</span><button className="btn tiny ghost" onClick={inSummary(() => analyze(email, true))} title="Analyse again">{icons.refresh}</button></>}>
        <p className="summary">{aiAnalysis.summary}</p>
        <p className="muted">{aiAnalysis.urgency_reason}{aiAnalysis.action_needed && aiAnalysis.action_needed !== 'None' && <> · <b>Next:</b> {aiAnalysis.action_needed}</>}</p>
        {aiAnalysis.by && <p className="muted small" title={aiAnalysis.reason || ''}>Read by {aiAnalysis.by}{aiAnalysis.model && aiAnalysis.model !== 'default' ? ` (${aiAnalysis.model})` : ''}{aiAnalysis.reason ? ` · ${aiAnalysis.reason}` : ''}{aiAnalysis.readOn ? ` · ${aiAnalysis.readOn}` : ''}</p>}
        {aiStale(email, aiAnalysis) && <p className="muted small">Read before today or before its tasks' due dates changed. Click ↻ to read it again.</p>}
        {suggestions.length ? <><div className="sub">Might belong to</div>{suggestions.map((suggestion) => { const task = taskById(suggestion.task_gid); return task && <div key={task.gid}>
          <TaskRow task={task}><span className={classNames('conf', suggestion.confidence)} title={suggestion.reason}>{suggestion.confidence}</span>{linkButton(task)}</TaskRow><p className="reason">{suggestion.reason}</p></div>; })}</>
          : <p className="muted">No existing task looks related.</p>}
        {aiAnalysis.new_task?.suggested && state.config.asana.connected && <div className="row"><span className="muted">No task yet: “{aiAnalysis.new_task.name}”</span><BusyButton className="btn tiny" busy="Creating…" onClick={() => createTaskFromMail(email, aiAnalysis.new_task.name)}>Create task</BusyButton></div>}
      </Fold>;
      break;
    }
    default: {
      aiCard = <Fold name="ai" className="ai" head={<>{icons.spark}<b>AI context</b><button className="btn tiny" onClick={inSummary(() => analyze(email, true))}>Analyse</button></>} hint="Not read yet" openByDefault />;
    }
  }

  const unlinked = allTasks().length - linked.length;
  const hits = linkQuery.trim() ? allTasks().filter((task) => !linkedSet.has(task.gid) && matchesQuery(task, linkQuery)) : [];
  const account = accountOf(email.accountId);
  const muted = isNoise(email);
  return <>
    {account && (!account.canModify || account.needsReconnect) && <div className="ctx glass-inner"><div className="row" style={{ margin: 0 }}>
      <span>{account.needsReconnect ? `Sign-in for ${account.email} expired.` : 'Reconnect Google once so opening an email marks it read in Gmail.'}</span>
      <BusyButton className="btn tiny primary" busy="Waiting for browser…" onClick={async () => { state.config = await api.accountReconnect(account.id); render(); markSelectedRead(); }}>Reconnect</BusyButton></div></div>}
    <div className="d-head">
      <h1>{email.subject}</h1>
      <div className="d-from"><Avatar name={email.fromName} seed={email.fromAddress} />
        <span><b>{email.fromName}</b> <span className="muted">{email.fromAddress}</span><br /><span className="muted">{email.date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} · to <span className={classNames('src', email.provider)}>{providerName(email.provider)}</span> {email.mailbox}</span></span></div>
      <div className="row"><button className="btn ghost" onClick={openLink(email.webUrl)}>{icons.externalLink}Open in {providerName(email.provider)}</button>
        <BusyButton className="btn ghost" busy="Saving…" onClick={async () => { await setMuted(muted ? state.muted.filter((mutedSender) => !mutes(email.fromAddress, mutedSender)) : [...state.muted, email.fromAddress]); toast(muted ? 'Sender unmuted' : 'Sender muted. Manage the list in Settings'); }}>{muted ? 'Unmute sender' : 'Mute sender'}</BusyButton>
        {state.config.asana.connected && <BusyButton className="btn ghost" busy="Creating…" onClick={() => createTaskFromMail(email)}>Create Asana task</BusyButton>}
        {state.config.salesforce.connected && <button className="btn ghost" onClick={() => caseFromMail(email)}>Create Salesforce case</button>}</div>
    </div>
    <Fold name="urg" className="urg" head={<>{icons.flag}<b>Urgency</b><span className={classNames('chip', URGENCY_TONE[email.urgency.level] || 'gray')}>{capitalize(email.urgency.level)}</span></>} hint={email.urgency.reasons.join(' · ') || 'Automatic'} openByDefault={false}>
      <div className="chips">{email.urgency.reasons.map((reason) => <span key={reason} className={classNames('chip', URGENCY_TONE[email.urgency.level])}>{reason}</span>)}</div>
      <UrgencyPicker kind="threads" itemKey={email.key} label="This email" autoLevel={email.urgency.manual === 'thread' ? email.urgency.auto?.level : null} />
      <UrgencyPicker kind="senders" itemKey={email.fromAddress} label={`All mail from ${email.fromName}`} />
    </Fold>
    {aiCard}
    <CodeForMail email={email} />
    {tasksOn() && <Fold name="link" className="links" head={<>{icons.link}<b>Linked tasks</b><span className="count-pill">{linked.length}</span></>} hint={linked.map((task) => task.name).join(' · ') || 'None yet'} openByDefault>
      {linked.length ? linked.map((task) => <TaskRow key={task.gid} task={task}><button className="btn tiny ghost" onClick={() => setLinks(email.key, (state.links[email.key] || []).filter((linkedGid) => linkedGid !== task.gid))}>Unlink</button></TaskRow>)
        : <p className="muted">None yet. Saved on this computer.</p>}
      {unlinked > 0 && <>
        <input className="field search" type="search" placeholder={`Search your ${unlinked} tasks and issues to link…`} value={linkQuery} onChange={(changeEvent) => setLinkQuery(changeEvent.target.value)} style={{ marginTop: 10 }} />
        {linkQuery.trim() && <div className="search-results">
          {hits.slice(0, 8).map((task) => <TaskRow key={task.gid} task={task}>{linkButton(task)}</TaskRow>)}
          {hits.length > 8 && <p className="muted">{hits.length - 8} more, keep typing to narrow down</p>}
          {!hits.length && <p className="muted">No matching task</p>}</div>}
      </>}
    </Fold>}
  </>;
}

// the conversation in a sandboxed iframe: no scripts, no same-origin
function MailBody({ email }) {
  const [conversation, setConversation] = useState(null);
  useEffect(() => {
    let live = true;
    setConversation(null);
    loadBody(email).then((body) => live && setConversation({ html: threadDocument(body), files: threadFiles(body) }), (error) => live && setConversation({ error: errorText(error) }));
    return () => { live = false; };
  }, [email.key]);
  if (!conversation) return <div className="paper loading">Loading…</div>;
  if (conversation.error) return <div className="paper loading">{conversation.error}</div>;
  return <>
    {!!conversation.files.length && <div className="mail-att"><div className="sub">Attachments {conversation.files.length}</div>
      {conversation.files.map((attachment, index) => <a key={index} href="#" className="att-file" title={`Download ${attachment.name}`}
        onClick={(event) => { event.preventDefault(); saveAttachment(email, attachment).catch((error) => toast(errorText(error))); }}>
        {icons.clip}<span>{attachment.name}</span><span className="muted">{attachment.size ? formatFileSize(attachment.size) : ''}</span></a>)}</div>}
    <iframe className="paper" sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={conversation.html} title="Email conversation" />
  </>;
}

// newest first; a file forwarded again further down the thread is listed once
const threadFiles = (body) => [...new Map([...body.messages].reverse().flatMap((message) => message.files)
  .map((attachment) => [`${attachment.name}|${attachment.size}`, attachment])).values()];

function Focus() {
  if (!tasksOn()) return <div className="empty">Connect Asana or Jira in Settings to see tasks here.</div>;
  const rated = rankedTasks();
  const signalTasks = rated.filter((rankedTask) => rankedTask.signal.signal), noise = rated.filter((rankedTask) => !rankedTask.signal.signal);
  return <>
    {signalTasks.length ? signalTasks.map((rankedTask) => <FocusItem key={rankedTask.task.gid} {...rankedTask} />) : <div className="empty">All clear</div>}
    {!!noise.length && <button className="noise-toggle" onClick={() => { state.showNoise = !state.showNoise; render(); }}>{state.showNoise ? 'Hide' : 'Show'} {noise.length} quiet tasks</button>}
    {state.showNoise && <div className="noise">{noise.map((rankedTask) => <FocusItem key={rankedTask.task.gid} {...rankedTask} />)}</div>}
  </>;
}

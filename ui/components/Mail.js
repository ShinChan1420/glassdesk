import { useEffect, useState } from 'react';
import Urgency from '../lib/urgency';
import { S, api, render, store, toast, clean, Btn, cx, I, Avatar, fmtShort, providerName, acctOf, allTasks, taskById, tasksOn, openLink, URG_TONE, cap, kb } from '../lib/core';
import {
  visibleEmails, heads, inScope, isNoise, mutes, groupOf, groupUnread, mutedSources, selectedEmail, openMail, loadMore, loadBody, threadDoc, saveAttachment,
  aiKey, linkedTasks, analyze, setLinks, setUrgency, createTaskFromMail, caseFromMail, rankedTasks, setMuted, markSelectedRead, matchesQuery,
} from '../lib/data';
import { FocusItem, Resizer, TaskRow, LevelChip, UrgencyPicker } from './shared';

export default function Mail() {
  return <section className="mail">
    <div className="pane glass list-pane"><MailList /><Resizer name="w-list" dir="right" /></div>
    <div className="pane glass detail-pane"><div className="scroll" key={S.sel || ''}><DetailHead /><div id="detail-body">{selectedEmail() && <MailBody m={selectedEmail()} />}</div></div></div>
    <aside className="pane glass focus-pane">
      <div className="pane-head"><div className="ph-row"><h2>Focus</h2><span className="muted">Tasks</span></div></div>
      <div className="scroll" id="focus"><Focus /></div>
      <Resizer name="w-focus" dir="left" />
    </aside>
  </section>;
}

function MailList() {
  const { list, asana } = visibleEmails();
  const rows = heads(inScope()).filter((m) => !isNoise(m));
  const urgentCount = rows.filter((m) => m.u?.level !== 'normal').length;
  const unreadCount = rows.filter(groupUnread).length;
  const filters = [['all', 'All'], ['unread', `Unread${unreadCount ? ' ' + unreadCount : ''}`], ['urgent', `Urgent${urgentCount ? ' ' + urgentCount : ''}`], ['asana', `Muted${asana.length ? ' ' + asana.length : ''}`]];
  const setFilter = (f) => { S.filter = f; render(); };
  return <>
    <div className="pane-head">
      <div className="ph-row"><h2>Inbox</h2><span className="muted">{list.length}</span></div>
      <input className="field search" type="search" placeholder="Search" value={S.q} onChange={(e) => { S.q = e.target.value; render(); }} />
      {S.cfg.accounts.length > 1 && <select className="field acct-pick" value={S.acctFilter} onChange={(e) => { S.acctFilter = e.target.value; store.set('acctFilter', S.acctFilter); render(); }}>
        <option value="">All accounts</option>{S.cfg.accounts.map((a) => <option key={a.id} value={a.id}>{providerName(a.provider)} · {a.email}</option>)}</select>}
      <div className="seg small">{filters.map(([f, l]) => <button key={f} className={S.filter === f ? 'on' : ''} onClick={() => setFilter(f)}>{l}</button>)}</div>
    </div>
    <div className="scroll" id="mail-list">
      {S.loading && !S.emails.length ? <div className="empty">Loading mail…</div> : <>
        {S.filter === 'all' && !!asana.length && <button className="digest" onClick={() => setFilter('asana')}>
          <span className="badge a sm">a</span><span><b>{asana.length} notifications muted</b><br /><span className="muted">{mutedSources(asana)}</span></span>{I.fwd}</button>}
        {list.length ? list.map((m) => <MailItem key={m.key} m={m} />) : <div className="empty">Nothing here</div>}
        {Object.values(S.mailNext).some((v) => v !== null) ? <Btn className="noise-toggle" busy="Loading…" onClick={loadMore}>Load 50 more</Btn>
          : <p className="muted center">That's everything{S.mailDays ? ` from the last ${S.mailDays} days` : ''}</p>}
      </>}
    </div>
  </>;
}

function MailItem({ m }) {
  const linked = (S.links[m.key] || []).length;
  const ai = S.ai[aiKey(m)];
  const n = groupOf(m).length;
  return <button className={cx('mail-item', `lv-${m.u.level}`, S.sel === m.key && 'sel', groupUnread(m) && 'unread')} onClick={() => openMail(m.key)} title={n > 1 ? `${n} copies of this email, shown once` : undefined}>
    <Avatar name={m.fromName} seed={m.fromAddr} />
    <span className="mi">
      <span className="mi-top"><span className="mi-from">{m.fromName}</span><span className="mi-time">{fmtShort(m.date)}</span></span>
      <span className="mi-subj">{m.subject}</span>
      <span className="mi-snip">{ai?.summary || m.snippet}</span>
      {S.cfg.accounts.length > 1 && <span className="mi-src"><span className={cx('src', m.provider)}>{providerName(m.provider)}</span>{m.mailbox}</span>}
      <span className="chips">
        {n > 1 && <span className="chip gray">×{n}</span>}
        <LevelChip level={m.u.level} />
        {!!linked && <span className="chip blue">{I.link}{linked}</span>}
        {!!ai?.suggestions?.length && !linked && <span className="chip purple">{I.spark}Task match</span>}
        {S.aiPending.has(aiKey(m)) && <span className="chip gray shimmer">Reading…</span>}
      </span>
    </span>
  </button>;
}

// Foldable section; folded, it keeps a one-line summary. What you fold is remembered.
function Fold({ name, cls, head, hint, children, dflt }) {
  return <details className={cx('ctx glass-inner fold', cls)} open={!!(store.get('fold:' + name) ?? dflt)} onToggle={(e) => store.set('fold:' + name, e.currentTarget.open)}>
    <summary className="ctx-head">{I.chev}{head}{hint && <span className="fold-hint">{hint}</span>}</summary>{children && <div className="fold-body">{children}</div>}</details>;
}
// a button inside a fold header acts without folding it
const inSummary = (fn) => (e) => { e.preventDefault(); e.stopPropagation(); fn(); };


function DetailHead() {
  const [linkQ, setLinkQ] = useState(''); // the pane remounts per email, so this resets
  const m = selectedEmail();
  if (!m) return <div className="empty big">Select an email<br /><span className="muted">Urgent mail is marked red. Linked tasks and Jira issues show up here.</span></div>;
  const linked = linkedTasks(m);
  const linkedSet = new Set(linked.map((t) => t.gid));
  const k = aiKey(m), ai = S.ai[k];
  const link = (gid) => { setLinkQ(''); setLinks(m.key, [...(S.links[m.key] || []), gid]); };
  const linkBtn = (t) => <button className="btn tiny" onClick={() => link(t.gid)}>Link</button>;

  let aiCard;
  if (!S.cfg.ai.connected) {
    const local = Urgency.matchTasks(m, allTasks()).filter((t) => !linkedSet.has(t.gid));
    aiCard = <Fold name="ai" head={<>{I.spark}<b>Suggestions</b></>} hint={local.length ? `${local.length} possible task${local.length > 1 ? 's' : ''}` : 'No obvious matching task'} dflt>
      <p className="muted">Keyword match. Add an AI assistant in Settings for better advice.</p>{local.map((t) => <TaskRow key={t.gid} t={t}>{linkBtn(t)}</TaskRow>)}</Fold>;
  } else if (S.aiPending.has(k)) {
    aiCard = <Fold name="ai" cls="ai" head={<>{I.spark}<b>AI context</b></>} hint="Reading…" dflt><div className="shimmer-lines"><i /><i /><i /></div></Fold>;
  } else if (S.aiErr[k]) {
    aiCard = <Fold name="ai" cls="ai" head={<>{I.spark}<b>AI context</b><button className="btn tiny" onClick={inSummary(() => analyze(m, true))}>Retry</button></>} hint={S.aiErr[k]} dflt><p className="muted">{S.aiErr[k]}</p></Fold>;
  } else if (ai) {
    const sugg = ai.suggestions.filter((s) => !linkedSet.has(s.task_gid));
    aiCard = <Fold name="ai" cls="ai" hint={ai.summary} dflt
      head={<>{I.spark}<b>AI context</b><span className={cx('chip', URG_TONE[ai.urgency])}>{cap(ai.urgency)}</span><button className="btn tiny ghost" onClick={inSummary(() => analyze(m, true))} title="Analyse again">{I.refresh}</button></>}>
      <p className="summary">{ai.summary}</p>
      <p className="muted">{ai.urgency_reason}{ai.action_needed && ai.action_needed !== 'None' && <> · <b>Next:</b> {ai.action_needed}</>}{ai.by && <> · Read by {ai.by}</>}</p>
      {sugg.length ? <><div className="sub">Might belong to</div>{sugg.map((s) => { const t = taskById(s.task_gid); return t && <div key={t.gid}>
        <TaskRow t={t}><span className={cx('conf', s.confidence)} title={s.reason}>{s.confidence}</span>{linkBtn(t)}</TaskRow><p className="reason">{s.reason}</p></div>; })}</>
        : <p className="muted">No existing task looks related.</p>}
      {ai.new_task?.suggested && S.cfg.asana.connected && <div className="row"><span className="muted">No task yet: “{ai.new_task.name}”</span><Btn className="btn tiny" busy="Creating…" onClick={() => createTaskFromMail(m, ai.new_task.name)}>Create task</Btn></div>}
    </Fold>;
  } else {
    aiCard = <Fold name="ai" cls="ai" head={<>{I.spark}<b>AI context</b><button className="btn tiny" onClick={inSummary(() => analyze(m, true))}>Analyse</button></>} hint="Not read yet" dflt />;
  }

  const unlinked = allTasks().length - linked.length;
  const hits = linkQ.trim() ? allTasks().filter((t) => !linkedSet.has(t.gid) && matchesQuery(t, linkQ)) : [];
  const acct = acctOf(m.acct);
  const muted = isNoise(m);
  return <>
    {acct && (!acct.canModify || acct.needsReconnect) && <div className="ctx glass-inner"><div className="row" style={{ margin: 0 }}>
      <span>{acct.needsReconnect ? `Sign-in for ${acct.email} expired.` : 'Reconnect Google once so opening an email marks it read in Gmail.'}</span>
      <Btn className="btn tiny primary" busy="Waiting for browser…" onClick={async () => { S.cfg = await api.accountReconnect(acct.id); render(); markSelectedRead(); }}>Reconnect</Btn></div></div>}
    <div className="d-head">
      <h1>{m.subject}</h1>
      <div className="d-from"><Avatar name={m.fromName} seed={m.fromAddr} />
        <span><b>{m.fromName}</b> <span className="muted">{m.fromAddr}</span><br /><span className="muted">{m.date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} · to <span className={cx('src', m.provider)}>{providerName(m.provider)}</span> {m.mailbox}</span></span></div>
      <div className="row"><button className="btn ghost" onClick={openLink(m.webUrl)}>{I.ext}Open in {providerName(m.provider)}</button>
        <Btn className="btn ghost" busy="Saving…" onClick={async () => { await setMuted(muted ? S.muted.filter((p) => !mutes(m.fromAddr, p)) : [...S.muted, m.fromAddr]); toast(muted ? 'Sender unmuted' : 'Sender muted. Manage the list in Settings'); }}>{muted ? 'Unmute sender' : 'Mute sender'}</Btn>
        {S.cfg.asana.connected && <Btn className="btn ghost" busy="Creating…" onClick={() => createTaskFromMail(m)}>Create Asana task</Btn>}
        {S.cfg.salesforce.connected && <button className="btn ghost" onClick={() => caseFromMail(m)}>Create Salesforce case</button>}</div>
    </div>
    <Fold name="urg" cls="urg" head={<>{I.flag}<b>Urgency</b><span className={cx('chip', URG_TONE[m.u.level] || 'gray')}>{cap(m.u.level)}</span></>} hint={m.u.reasons.join(' · ') || 'Automatic'} dflt={false}>
      <div className="chips">{m.u.reasons.map((r) => <span key={r} className={cx('chip', URG_TONE[m.u.level])}>{r}</span>)}</div>
      <UrgencyPicker kind="threads" k={m.key} label="This email" autoLevel={m.u.manual === 'thread' ? m.u.auto?.level : null} />
      <UrgencyPicker kind="senders" k={m.fromAddr} label={`All mail from ${m.fromName}`} />
    </Fold>
    {aiCard}
    {tasksOn() && <Fold name="link" cls="links" head={<>{I.link}<b>Linked tasks</b><span className="count-pill">{linked.length}</span></>} hint={linked.map((t) => t.name).join(' · ') || 'None yet'} dflt>
      {linked.length ? linked.map((t) => <TaskRow key={t.gid} t={t}><button className="btn tiny ghost" onClick={() => setLinks(m.key, (S.links[m.key] || []).filter((g) => g !== t.gid))}>Unlink</button></TaskRow>)
        : <p className="muted">None yet. Saved on this computer.</p>}
      {unlinked > 0 && <>
        <input className="field search" type="search" placeholder={`Search your ${unlinked} tasks and issues to link…`} value={linkQ} onChange={(e) => setLinkQ(e.target.value)} style={{ marginTop: 10 }} />
        {linkQ.trim() && <div className="search-results">
          {hits.slice(0, 8).map((t) => <TaskRow key={t.gid} t={t}>{linkBtn(t)}</TaskRow>)}
          {hits.length > 8 && <p className="muted">{hits.length - 8} more, keep typing to narrow down</p>}
          {!hits.length && <p className="muted">No matching task</p>}</div>}
      </>}
    </Fold>}
  </>;
}

// the conversation in a sandboxed iframe: no scripts, no same-origin
function MailBody({ m }) {
  const [doc, setDoc] = useState(null);
  useEffect(() => {
    let live = true;
    setDoc(null);
    loadBody(m).then((body) => live && setDoc({ html: threadDoc(body), files: threadFiles(body) }), (e) => live && setDoc({ err: clean(e) }));
    return () => { live = false; };
  }, [m.key]);
  if (!doc) return <div className="paper loading">Loading…</div>;
  if (doc.err) return <div className="paper loading">{doc.err}</div>;
  return <>
    {!!doc.files.length && <div className="mail-att"><div className="sub">Attachments {doc.files.length}</div>
      {doc.files.map((attachment, index) => <a key={index} href="#" className="att-file" title={`Download ${attachment.name}`}
        onClick={(event) => { event.preventDefault(); saveAttachment(m, attachment).catch((error) => toast(clean(error))); }}>
        {I.clip}<span>{attachment.name}</span><span className="muted">{attachment.size ? kb(attachment.size) : ''}</span></a>)}</div>}
    <iframe className="paper" sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={doc.html} title="Email conversation" />
  </>;
}

// newest first; a file forwarded again further down the thread is listed once
const threadFiles = (body) => [...new Map([...body.messages].reverse().flatMap((message) => message.files)
  .map((attachment) => [`${attachment.name}|${attachment.size}`, attachment])).values()];

function Focus() {
  if (!tasksOn()) return <div className="empty">Connect Asana or Jira in Settings to see tasks here.</div>;
  const rated = rankedTasks();
  const sig = rated.filter((x) => x.s.signal), noise = rated.filter((x) => !x.s.signal);
  return <>
    {sig.length ? sig.map((x) => <FocusItem key={x.t.gid} {...x} />) : <div className="empty">All clear</div>}
    {!!noise.length && <button className="noise-toggle" onClick={() => { S.showNoise = !S.showNoise; render(); }}>{S.showNoise ? 'Hide' : 'Show'} {noise.length} quiet tasks</button>}
    {S.showNoise && <div className="noise">{noise.map((x) => <FocusItem key={x.t.gid} {...x} />)}</div>}
  </>;
}

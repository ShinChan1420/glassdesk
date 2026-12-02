import { useRef } from 'react';
import { S, render, toast, clean, Btn, cx, I, Avatar, fmtShort, openLink } from '../lib/core';
import { loadCases, searchCasesSoon, searchOwnersSoon, openCase, caseMeta, patchCase, createCase, commentCase, caseUrl } from '../lib/data';
import { Resizer } from './App';

const CASE_SCOPES = [['mine', 'My open'], ['open', 'All open'], ['all', 'All']];
const prioTone = (p) => (/critical|urgent/i.test(p || '') ? 'red' : /high/i.test(p || '') ? 'orange' : 'gray');

export default function Cases() {
  const c = S.cases;
  const newCase = async () => {
    try { await caseMeta(); } catch (e) { toast(clean(e)); return; }
    c.form = { Subject: '', Description: '', Priority: c.meta.defPriority }; render();
  };
  return <section className="cases">
    <div className="pane glass list-pane">
      <div className="pane-head">
        <div className="ph-row"><h2>Cases</h2><button className="btn tiny primary" onClick={newCase}>New case</button></div>
        <input className="field search" type="search" placeholder="Search subject or case number" value={c.q} onChange={(e) => { c.q = e.target.value; render(); searchCasesSoon(); }} />
        <div className="seg small">{CASE_SCOPES.map(([v, l]) => <button key={v} className={c.scope === v ? 'on' : ''} onClick={() => { c.scope = v; loadCases(); }}>{l}</button>)}</div>
      </div>
      <div className="scroll" id="cases-list">{c.error ? <div className="empty">{c.error}</div> : !c.loaded ? <div className="empty">Loading cases…</div>
        : c.list.length ? c.list.map((r) => <button key={r.Id} className={cx('mail-item', c.sel === r.Id && 'sel')} onClick={() => openCase(r.Id)}>
          <span className="mi"><span className="mi-top"><span className="mi-from">{r.CaseNumber}{r.Account?.Name ? ' · ' + r.Account.Name : ''}</span><span className="mi-time">{fmtShort(new Date(r.LastModifiedDate))}</span></span>
            <span className="mi-subj">{r.Subject || '(no subject)'}</span>
            <span className="chips"><span className={cx('chip', r.IsClosed ? 'green' : 'blue')}>{r.Status}</span>{r.Priority && <span className={cx('chip', prioTone(r.Priority))}>{r.Priority}</span>}{r.Owner?.Name && <span className="chip gray">{r.Owner.Name}</span>}</span></span></button>)
        : <div className="empty">No cases here</div>}</div>
      <Resizer name="w-list" dir="right" />
    </div>
    <div className="pane glass detail-pane"><div className="scroll" id="case-detail" key={c.form ? 'form' : c.sel || ''}>{c.form ? <CaseForm /> : <CaseDetail />}</div></div>
  </section>;
}

function CaseForm() {
  const c = S.cases, f = c.form;
  const set = (k) => (e) => { f[k] = e.target.value; render(); };
  return <>
    <h1 className="t-title">New case</h1>
    {f.fromMail && <p className="muted">From the email “{f.fromMail}”</p>}
    <label className="lbl">Subject<input className="field" autoFocus value={f.Subject} onChange={set('Subject')} /></label>
    <label className="lbl">Description<textarea className="field" rows={8} value={f.Description} onChange={set('Description')} /></label>
    <label className="lbl">Priority<select className="field" value={f.Priority} onChange={set('Priority')}>{(c.meta?.priority || []).map((p) => <option key={p}>{p}</option>)}</select></label>
    <div className="row end"><button className="btn ghost" onClick={() => { c.form = null; render(); }}>Cancel</button><Btn className="btn primary" busy="Creating…" onClick={createCase}>Create case</Btn></div>
  </>;
}

function CaseDetail() {
  const c = S.cases, d = c.detail;
  const btn = useRef(null);
  if (!d) return <div className="empty big">Select a case<br /><span className="muted">Change its status, priority or owner, and comment as yourself.</span></div>;
  if (d.loading) return <div className="shimmer-lines"><i /><i /><i /></div>;
  if (d.error) return <div className="empty">{d.error}</div>;
  const r = d.rec;
  const pick = (field, opts) => <label className="lbl inline"><span className="st-label">{field}</span>
    <select className="field" value={r[field] || ''} onChange={(e) => { const v = e.target.value; patchCase({ [field]: v }, `${field}: ${v}`).catch((err) => { toast(`Couldn't change it: ${clean(err)}`); render(); }); }}>
      {[...new Set([r[field], ...opts].filter(Boolean))].map((o) => <option key={o}>{o}</option>)}</select></label>;
  return <>
    <h1 className="t-title">{r.Subject || '(no subject)'}</h1>
    <div className="chips"><span className="chip blue">Case {r.CaseNumber}</span>{r.Type && <span className="chip gray">{r.Type}</span>}{r.Account?.Name && <span className="chip gray">{r.Account.Name}</span>}
      {r.Contact?.Name && <span className="chip gray">{r.Contact.Name}{r.ContactEmail ? ' · ' + r.ContactEmail : ''}</span>}</div>
    <div className="row"><button className="btn ghost tiny" onClick={openLink(caseUrl(r.Id))}>{I.ext}Open in Salesforce</button></div>
    <div className="status-grid">
      {pick('Status', c.meta.status)}
      {pick('Priority', c.meta.priority)}
      <label className="lbl inline"><span className="st-label">Owner</span><span className="grow">{r.Owner?.Name || ''}</span>
        {r.OwnerId !== S.cfg.salesforce.user?.id && <Btn className="btn tiny ghost" busy="Assigning…" onClick={() => patchCase({ OwnerId: S.cfg.salesforce.user.id }, 'Case assigned to you')}>Assign to me</Btn>}</label>
      <input className="field search wide" type="search" placeholder="Reassign: search people by name" value={c.ownerQ} onChange={(e) => { c.ownerQ = e.target.value; render(); searchOwnersSoon(); }} />
      <div className="search-results wide">{c.owners.map((u) => <div key={u.Id} className="task-row"><span className="tr-main">{u.Name}</span>
        <Btn className="btn tiny" busy="Assigning…" onClick={() => patchCase({ OwnerId: u.Id }, `Case assigned to ${u.Name}`)}>Assign</Btn></div>)}
        {!c.owners.length && c.ownerQ.trim() && <p className="muted">Nobody matches</p>}</div>
    </div>
    {r.Description && <><div className="sub">Description</div><p className="t-notes">{r.Description}</p></>}
    <div className="sub">Comments {d.comments.length || ''}</div>
    {d.comments.length ? d.comments.map((x) => <div key={x.Id} className="comment"><Avatar name={x.CreatedBy?.Name || 'Salesforce'} cls="sm" />
      <div><div><b>{x.CreatedBy?.Name || 'Salesforce'}</b> <span className="muted">{fmtShort(new Date(x.CreatedDate))}{x.IsPublished ? ' · public' : ''}</span></div><p>{x.CommentBody || ''}</p></div></div>)
      : <p className="muted">No comments yet.</p>}
    <div className="composer">
      <textarea className="field" rows={3} placeholder={`Internal comment as ${S.cfg.salesforce.user?.name || 'you'}… (Ctrl+Enter to post)`} value={c.draft}
        onChange={(e) => { c.draft = e.target.value; render(); }} onKeyDown={(e) => { if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); btn.current?.click(); } }} />
      <div className="row end"><Btn ref={btn} className="btn primary tiny" busy="Posting…" onClick={() => commentCase(c.draft)}>Comment</Btn></div>
    </div>
  </>;
}

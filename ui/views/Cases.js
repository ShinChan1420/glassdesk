import { state, render, toast, errorText, BusyButton, classNames, icons, formatShortDate, openLink } from '../models/core';
import { loadCases, searchCasesSoon, searchOwnersSoon, openCase, caseMeta, patchCase, createCase, commentCase, caseUrl } from '../controllers/data';
import { Resizer, CommentRow, Composer } from './shared';

const CASE_SCOPES = [['mine', 'My open'], ['open', 'All open'], ['all', 'All']];
const priorityTone = (priority) => (/critical|urgent/i.test(priority || '') ? 'red' : /high/i.test(priority || '') ? 'orange' : 'gray');

export default function Cases() {
  const cases = state.cases;
  const newCase = async () => {
    try { await caseMeta(); } catch (error) { toast(errorText(error)); return; }
    cases.form = { Subject: '', Description: '', Priority: cases.meta.defaultPriority }; render();
  };
  return <section className="cases">
    <div className="pane glass list-pane">
      <div className="pane-head">
        <div className="ph-row"><h2>Cases</h2><button className="btn tiny primary" onClick={newCase}>New case</button></div>
        <input aria-label="Search cases" className="field search" type="search" placeholder="Search subject or case number" value={cases.query} onChange={(changeEvent) => { cases.query = changeEvent.target.value; render(); searchCasesSoon(); }} />
        <div className="seg small">{CASE_SCOPES.map(([scope, label]) => <button key={scope} className={cases.scope === scope ? 'on' : ''} onClick={() => { cases.scope = scope; loadCases(); }}>{label}</button>)}</div>
      </div>
      <div className="scroll" id="cases-list">{cases.error ? <div className="empty">{cases.error}</div> : !cases.loaded ? <div className="empty">Loading cases…</div>
        : cases.list.length ? cases.list.map((caseRecord) => <button key={caseRecord.Id} className={classNames('mail-item', cases.selection === caseRecord.Id && 'sel')} onClick={() => openCase(caseRecord.Id)}>
          <span className="mi"><span className="mi-top"><span className="mi-from">{caseRecord.CaseNumber}{caseRecord.Account?.Name ? ' · ' + caseRecord.Account.Name : ''}</span><span className="mi-time">{formatShortDate(new Date(caseRecord.LastModifiedDate))}</span></span>
            <span className="mi-subj">{caseRecord.Subject || '(no subject)'}</span>
            <span className="chips"><span className={classNames('chip', caseRecord.IsClosed ? 'green' : 'blue')}>{caseRecord.Status}</span>{caseRecord.Priority && <span className={classNames('chip', priorityTone(caseRecord.Priority))}>{caseRecord.Priority}</span>}{caseRecord.Owner?.Name && <span className="chip gray">{caseRecord.Owner.Name}</span>}</span></span></button>)
        : <div className="empty">No cases here</div>}</div>
      <Resizer name="w-list" direction="right" />
    </div>
    <div className="pane glass detail-pane"><div className="scroll" key={cases.form ? 'form' : cases.selection || ''}>{cases.form ? <CaseForm /> : <CaseDetail />}</div></div>
  </section>;
}

function CaseForm() {
  const cases = state.cases, form = cases.form;
  const setField = (fieldName) => (changeEvent) => { form[fieldName] = changeEvent.target.value; render(); };
  return <>
    <h1 className="t-title">New case</h1>
    {form.fromMail && <p className="muted">From the email “{form.fromMail}”</p>}
    <label className="lbl">Subject<input className="field" autoFocus value={form.Subject} onChange={setField('Subject')} /></label>
    <label className="lbl">Description<textarea className="field" rows={8} value={form.Description} onChange={setField('Description')} /></label>
    <label className="lbl">Priority<select className="field" value={form.Priority} onChange={setField('Priority')}>{(cases.meta?.priority || []).map((priority) => <option key={priority}>{priority}</option>)}</select></label>
    <div className="row end"><button className="btn ghost" onClick={() => { cases.form = null; render(); }}>Cancel</button><BusyButton className="btn primary" busy="Creating…" onClick={createCase}>Create case</BusyButton></div>
  </>;
}

function CaseDetail() {
  const cases = state.cases, detail = cases.detail;
  if (!detail) return <div className="empty big">Select a case<br /><span className="muted">Change its status, priority or owner, and comment as yourself.</span></div>;
  if (detail.loading) return <div className="shimmer-lines"><i /><i /><i /></div>;
  if (detail.error) return <div className="empty">{detail.error}</div>;
  const caseRecord = detail.rec;
  const pick = (field, options) => <label className="lbl inline"><span className="st-label">{field}</span>
    <select className="field" value={caseRecord[field] || ''} onChange={(changeEvent) => { const selectedValue = changeEvent.target.value; patchCase({ [field]: selectedValue }, `${field}: ${selectedValue}`).catch((error) => { toast(`Couldn't change it: ${errorText(error)}`); render(); }); }}>
      {[...new Set([caseRecord[field], ...options].filter(Boolean))].map((option) => <option key={option}>{option}</option>)}</select></label>;
  return <>
    <h1 className="t-title">{caseRecord.Subject || '(no subject)'}</h1>
    <div className="chips"><span className="chip blue">Case {caseRecord.CaseNumber}</span>{caseRecord.Type && <span className="chip gray">{caseRecord.Type}</span>}{caseRecord.Account?.Name && <span className="chip gray">{caseRecord.Account.Name}</span>}
      {caseRecord.Contact?.Name && <span className="chip gray">{caseRecord.Contact.Name}{caseRecord.ContactEmail ? ' · ' + caseRecord.ContactEmail : ''}</span>}</div>
    <div className="row"><button className="btn ghost tiny" onClick={openLink(caseUrl(caseRecord.Id))}>{icons.externalLink}Open in Salesforce</button></div>
    <div className="status-grid">
      {pick('Status', cases.meta.status)}
      {pick('Priority', cases.meta.priority)}
      <label className="lbl inline"><span className="st-label">Owner</span><span className="grow">{caseRecord.Owner?.Name || ''}</span>
        {caseRecord.OwnerId !== state.config.salesforce.user?.id && <BusyButton className="btn tiny ghost" busy="Assigning…" onClick={() => patchCase({ OwnerId: state.config.salesforce.user.id }, 'Case assigned to you')}>Assign to me</BusyButton>}</label>
      <input aria-label="Reassign to" className="field search wide" type="search" placeholder="Reassign: search people by name" value={cases.ownerQuery} onChange={(changeEvent) => { cases.ownerQuery = changeEvent.target.value; render(); searchOwnersSoon(); }} />
      <div className="search-results wide">{cases.owners.map((owner) => <div key={owner.Id} className="task-row"><span className="tr-main">{owner.Name}</span>
        <BusyButton className="btn tiny" busy="Assigning…" onClick={() => patchCase({ OwnerId: owner.Id }, `Case assigned to ${owner.Name}`)}>Assign</BusyButton></div>)}
        {!cases.owners.length && cases.ownerQuery.trim() && <p className="muted">Nobody matches</p>}</div>
    </div>
    {caseRecord.Description && <><div className="sub">Description</div><p className="t-notes">{caseRecord.Description}</p></>}
    <div className="sub">Comments {detail.comments.length || ''}</div>
    {detail.comments.length ? detail.comments.map((comment) => <CommentRow key={comment.Id} name={comment.CreatedBy?.Name || 'Salesforce'} meta={`${formatShortDate(new Date(comment.CreatedDate))}${comment.IsPublished ? ' · public' : ''}`}><p>{comment.CommentBody || ''}</p></CommentRow>)
      : <p className="muted">No comments yet.</p>}
    <Composer id={'case:' + caseRecord.Id} onPost={commentCase} placeholder={`Internal comment as ${state.config.salesforce.user?.name || 'you'}… (Ctrl+Enter to post)`} />
  </>;
}

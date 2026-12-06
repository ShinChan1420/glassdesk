// Handoffs in a task's panel: start a plan, implement or review stage (after seeing who gets it and with what limits),
// then follow each one: its result, problems, conflicts held for you, and what your rules want to do next.
import { useEffect } from 'react';
import { state, BusyButton, classNames } from '../models/core';
import { STAGES, loadHandoffs, previewStage, chooseReviewFolder, startStage, checkResult, approveNext, declineNext, resolveConflict, inspectHandoff, cancelHandoff, openHandoffFolder } from '../controllers/handoffs';
import { HandoffStatus, NextStatus, ChecksStatus, ResultStatus } from '../models/statuses';

const when = (time) => new Date(time).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const STATUS = {
  running: ['blue', 'Working'], waiting: ['blue', 'In a terminal'], returned: ['green', 'Returned'], conflict: ['orange', 'Held: context changed'], invalid: ['red', 'Result refused'],
  failed: ['red', 'Failed'], cancelled: ['gray', 'Cancelled'], accepted: ['green', 'Accepted by you'], rejected: ['gray', 'Rejected by you'],
};

function Preview({ gid, preview }) {
  return <div className="ctx-box">
    {preview.ok ? <>
      <b>{preview.recipient.by}{preview.recipient.model !== 'default' ? ` (${preview.recipient.model})` : ''}</b> would {preview.label.toLowerCase()} this: {preview.limits}. It sees {preview.sees.join(', ') || 'only your own entries'}.
      <span className="muted"> {preview.recipient.reason}{preview.recipient.fallbacks.length ? `; then ${preview.recipient.fallbacks.join(', ')}` : ''}.</span>
      {preview.stage === 'review' && <div className="row"><span className="muted small">May read: {state.handoffs?.reviewFolder || 'the task folder (where implementation works)'}</span><button className="btn tiny ghost" onClick={() => chooseReviewFolder(gid)}>Choose folder</button></div>}
      {preview.contextNotes.length > 0 && <ul className="ctx-notes">{preview.contextNotes.slice(0, 4).map((note, index) => <li key={index}>{note}</li>)}</ul>}
      <div className="row end"><BusyButton className="btn tiny primary" busy="Starting…" onClick={() => startStage(gid, preview.stage)}>Start {preview.label.toLowerCase()}</BusyButton></div>
    </> : <><b>Nobody can {preview.label.toLowerCase()} this right now.</b> <span className="muted">{preview.blockedBy}</span></>}
  </div>;
}

function Handoff({ gid, record }) {
  const [tone, label] = STATUS[record.status] || ['gray', record.status];
  const result = record.result, next = record.next;
  return <div className="handoff">
    <div className="row" style={{ marginTop: 0 }}>
      <span><b>{STAGES.find(([id]) => id === record.stage)?.[1]}</b> by {record.recipient.by}{record.recipient.model !== 'default' ? ` (${record.recipient.model})` : ''} <span className={classNames('chip', tone)}>{label}</span></span>
      <span className="muted small">{when(record.createdAt)} · {record.createdBy === 'you' ? 'you started it' : `started by ${record.createdBy.replace('rule:', 'rule ')}`} · context rev {record.context.revision}</span>
    </div>
    <p className="muted small" title={record.explanation}>{record.explanation}</p>
    {result && <p className="ctx-text"><span className={classNames('chip', result.status === ResultStatus.DONE ? 'green' : result.status === ResultStatus.PARTIAL ? 'orange' : 'red')}>{result.status}</span> {result.summary}</p>}
    {record.problems?.length > 0 && <ul className="ctx-notes stale">{record.problems.map((problem, index) => <li key={index} className="warn">{problem}</li>)}</ul>}
    {record.ignored?.length > 0 && <p className="muted small">Ignored fields an agent can't set: {record.ignored.join(', ')}</p>}
    {record.error && <p className="muted small">{record.error}</p>}
    {record.note && <p className="muted small">{record.note}</p>}
    {record.status === HandoffStatus.CONFLICT && <div className="ctx-box"><b>The context changed while it worked</b>, so its result wasn't added:
      <ul className="steps">{record.conflict.changes.map((change, index) => <li key={index}>{change.change} {change.origin === 'human' ? 'by you' : 'by an assistant'}: {change.text}</li>)}</ul>
      <div className="row end"><button className="btn tiny ghost" onClick={() => resolveConflict(gid, record.id, 'reject')}>Drop it</button><button className="btn tiny" onClick={() => resolveConflict(gid, record.id, 'apply')}>Add it beside the changes</button></div></div>}
    {record.appChecks && <div className="ctx-box"><span className="muted small">{record.appChecks.status === ChecksStatus.RUNNING ? 'Workmate Desk is running your checks…' : 'Workmate Desk ran your checks:'}</span>
      {record.appChecks.results.map((check, index) => <div key={index} className="row" style={{ marginTop: 2 }} title={check.output || ''}>
        <span><span className={classNames('chip', check.result === 'passed' ? 'green' : 'red')}>{check.result === 'passed' ? 'passed' : check.timedOut ? 'timed out' : `failed · exit ${check.exitCode}`}</span> {check.name} <code className="muted small">{check.command}</code></span></div>)}</div>}
    {next && <div className={classNames('ctx-box', next.status === NextStatus.BLOCKED && 'warn')}>
      <span className="muted small">{next.explanation}</span>
      {next.status === NextStatus.WAITING_APPROVAL && <div className="row"><span>Next: <b>{next.stage}</b>{next.recipient ? ` by ${next.recipient}` : ''}{next.note ? ` (${next.note})` : ''}</span>
        <button className="btn tiny ghost" onClick={() => declineNext(gid, record.id)}>Not now</button><BusyButton className="btn tiny primary" busy="Starting…" onClick={() => approveNext(gid, record.id)}>Approve</BusyButton></div>}
      {next.status === NextStatus.BLOCKED && <p className="muted small">Next step blocked: {next.blockedBy}</p>}
      {next.status === NextStatus.STARTED && <p className="muted small">Next step started.</p>}
      {next.status === NextStatus.DECLINED && <p className="muted small">You stopped here.</p>}
    </div>}
    <div className="row">
      {record.status === HandoffStatus.WAITING && <button className="btn tiny" onClick={() => checkResult(gid, record.id)}>Check for result</button>}
      {[HandoffStatus.RUNNING, HandoffStatus.WAITING].includes(record.status) && <button className="btn tiny ghost" onClick={() => cancelHandoff(gid, record.id)}>Cancel</button>}
      {record.status === HandoffStatus.RETURNED && <><button className="btn tiny" onClick={() => inspectHandoff(gid, record.id, 'accepted')}>Accept</button><button className="btn tiny ghost" onClick={() => inspectHandoff(gid, record.id, 'rejected')}>Reject</button></>}
      <button className="link-btn" onClick={() => openHandoffFolder(record.id)}>Open folder</button>
    </div>
  </div>;
}

export function HandoffsPanel({ gid }) {
  useEffect(() => { if (state.handoffs?.gid !== gid) loadHandoffs(gid); }, [gid]);
  const handoffs = state.handoffs?.gid === gid ? state.handoffs : null;
  if (!state.config.ai?.connected) return null;
  return <>
    <div className="sub ctx-head">Handoffs<span className="ctx-actions">{STAGES.map(([stage, label]) =>
      <button key={stage} className={classNames('btn tiny ghost', handoffs?.preview?.stage === stage && 'on')} onClick={() => previewStage(gid, stage)}>{label}…</button>)}</span></div>
    {handoffs?.preview && <Preview gid={gid} preview={handoffs.preview} />}
    {handoffs?.list?.length ? handoffs.list.map((record) => <Handoff key={record.id} gid={gid} record={record} />)
      : <p className="muted small">Hand a stage of this task to an assistant. Each one gets the task's context and returns a checked, structured result that goes back into the context, credited to it. Your rules (Settings → AI assistants) decide what happens next.</p>}
  </>;
}

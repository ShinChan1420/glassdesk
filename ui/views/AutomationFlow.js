// An automation drawn as a flow: Start → Only when → its steps → Done, joined by arrows. Drag a step type from the
// palette into any gap to add it there, or drag a step card to another gap to move it (clicking a step type adds it
// at the end, for the keyboard). Hovering or focusing any card shows everything in it; clicking a step opens its
// fields below the diagram.
import { useState } from 'react';
import { classNames, icons } from '../models/core';

const MAX_STEPS = 8; // models/Automation.js
const ICON = { ask: icons.spark, notify: icons.bell, 'task.comment': icons.pencil, 'task.move': icons.forward, 'handoff.start': icons.swap, webhook: icons.link, http: icons.externalLink };
const FIELD = { webhook: ['url', 'https://hooks.example.com/…'], http: ['url', 'https://api.example.com/…'], ask: ['instructions', 'What should the assistant do?'], notify: ['text', 'Notification text, e.g. {answer.summary}'], 'task.comment': ['text', 'Comment, e.g. {answer.comment}'], 'task.move': ['to', 'Column or status'] };
const NEW_STEP = {
  ask: { type: 'ask', instructions: '' }, notify: { type: 'notify', text: '{answer.summary}' },
  'task.comment': { type: 'task.comment', task: 'task', text: '{answer.comment}' }, 'task.move': { type: 'task.move', task: 'task', to: '' },
  'handoff.start': { type: 'handoff.start', task: 'task', stage: 'plan' },
  webhook: { type: 'webhook', url: '', body: '{"text": "{answer.summary}"}', confirm: true },
  http: { type: 'http', method: 'GET', url: '', headers: [], body: '', confirm: true },
};
const DRAG_TYPE = 'application/x-workmate-step';
const AI_NAME = { claude: 'Claude', codex: 'Codex', copilot: 'Copilot' };

// does this step wait for you? (the same rule as models/AutomationSteps.js)
const waits = (draft, meta, step) => (step.type === 'handoff.start' && step.stage === 'implement') || draft.approval === 'always'
  || (draft.approval !== 'none' && (meta.steps[step.type]?.api ? step.confirm !== false : !!meta.steps[step.type]?.external));
const brief = (step) => (step.type === 'handoff.start' ? `${step.stage || '?'} stage` : step.type === 'http' && step.url ? `${step.method || 'GET'} ${step.url}` : String(step[FIELD[step.type]?.[0]] || '').trim() || 'Not filled in yet');

export function StepsFlow({ draft, meta, set }) {
  const [selected, setSelected] = useState(null);
  const [hovered, setHovered] = useState(null);
  const [dropAt, setDropAt] = useState(null);
  const steps = draft.steps;
  const full = steps.length >= MAX_STEPS;

  const insert = (type, at) => { if (full) return; const next = [...steps]; next.splice(at, 0, structuredClone(NEW_STEP[type])); set({ steps: next }); setSelected(at); };
  const move = (from, to) => {
    const next = [...steps]; const [step] = next.splice(from, 1); const target = to > from ? to - 1 : to; next.splice(target, 0, step);
    set({ steps: next }); setSelected(target);
  };
  const change = (index, patch) => set({ steps: steps.map((step, position) => (position === index ? { ...step, ...patch } : step)) });
  const remove = (index) => { set({ steps: steps.filter((_step, position) => position !== index) }); setSelected(null); };

  const dragStart = (payload) => (dragEvent) => { dragEvent.dataTransfer.setData(DRAG_TYPE, JSON.stringify(payload)); dragEvent.dataTransfer.effectAllowed = 'copyMove'; setHovered(null); };
  const drop = (at) => (dropEvent) => {
    dropEvent.preventDefault(); setDropAt(null);
    let payload; try { payload = JSON.parse(dropEvent.dataTransfer.getData(DRAG_TYPE)); } catch { return; }
    if (payload.type) insert(payload.type, at); else if (Number.isInteger(payload.from) && payload.from !== at && payload.from + 1 !== at) move(payload.from, at);
  };
  const Gap = ({ at }) => <div className={classNames('flow-gap', dropAt === at && 'over')} aria-hidden="true"
    onDragOver={(dragEvent) => { if ([...dragEvent.dataTransfer.types].includes(DRAG_TYPE)) { dragEvent.preventDefault(); setDropAt(at); } }}
    onDragLeave={() => setDropAt((current) => (current === at ? null : current))} onDrop={drop(at)}><span className="flow-arrow">→</span></div>;

  const hover = (key) => ({ onMouseEnter: () => setHovered(key), onMouseLeave: () => setHovered((current) => (current === key ? null : current)), onFocus: () => setHovered(key), onBlur: () => setHovered((current) => (current === key ? null : current)) });
  const Node = ({ id, className, icon, title, detail, children, ...rest }) => <div className={classNames('flow-node', className)} tabIndex={0} {...hover(id)} {...rest}>
    <span className="flow-icon" aria-hidden="true">{icon}</span><b>{title}</b><span className="flow-detail">{detail}</span>
    {hovered === id && <div className="flow-pop" role="tooltip">{children}</div>}</div>;

  const assistant = draft.ai.provider ? `${AI_NAME[draft.ai.provider] || draft.ai.provider}${draft.ai.model ? ` (${draft.ai.model})` : ''}` : `routing's choice for ${draft.ai.activity}`;
  const sees = ['tasks', 'email', 'code'].filter((kind) => draft.context[kind]);
  return <>
    <div className="flow-palette" aria-label="Step types: drag one into the flow, or click to add it at the end">
      {Object.entries(meta.steps).map(([type, info]) => <button key={type} className="flow-chip" draggable={!full} disabled={full} onDragStart={dragStart({ type })} onClick={() => insert(type, steps.length)} title={full ? `At most ${MAX_STEPS} steps` : 'Drag into the flow, or click to add at the end'}>
        <span aria-hidden="true">{ICON[type]}</span>{info.label}</button>)}
    </div>
    <div className="flow" role="list" aria-label="The automation, start to finish">
      <Node id="start" className="start" icon={icons.play} title="Start" detail={draft.entryPoints.join(', ')} role="listitem">
        <b>Who may start it</b><ul>{draft.entryPoints.map((entry) => <li key={entry}>{meta.entryPoints[entry] || entry}</li>)}</ul>
        <b>Inputs</b>{draft.inputs.length ? <ul>{draft.inputs.map((input, index) => <li key={index}>{input.name || '(unnamed)'}: {input.type}{input.required ? ', required' : ''}</li>)}</ul> : <p>None</p>}
      </Node>
      {draft.conditions.length > 0 && <><span className="flow-arrow">→</span>
        <Node id="when" className="when" icon={icons.filter} title="Only when" detail={`${draft.conditions.length} condition${draft.conditions.length > 1 ? 's' : ''}`} role="listitem">
          <b>All must hold</b><ul>{draft.conditions.map((condition, index) => <li key={index}>{condition.field} {condition.op}{condition.op !== 'exists' ? ` ${condition.value}` : ''}</li>)}</ul>
        </Node></>}
      <Gap at={0} />
      {steps.map((step, index) => <div key={index} className="flow-step" role="listitem">
        <Node id={`step-${index}`} className={classNames('step', selected === index && 'sel', waits(draft, meta, step) && 'waits')} icon={ICON[step.type]} title={`${index + 1}. ${meta.steps[step.type]?.label || step.type}`} detail={brief(step)}
          draggable onDragStart={dragStart({ from: index })} onClick={() => setSelected(selected === index ? null : index)}
          onKeyDown={(keyEvent) => { if (keyEvent.key === 'Enter') setSelected(selected === index ? null : index); }} aria-label={`Step ${index + 1}: ${meta.steps[step.type]?.label}. Drag to move, Enter to edit`}>
          <b>{meta.steps[step.type]?.label || step.type}</b>
          {step.type === 'ask' ? <>
            <p className="flow-text">{step.instructions || 'No instructions yet'}</p>
            <p>Asks {assistant}; it may see {sees.length ? sees.join(', ') : 'no task, email or code context'}. Its answer fills {'{answer.summary}'} and {'{answer.comment}'} for later steps.</p></>
            : step.type === 'handoff.start' ? <p>Starts the <b>{step.stage || '?'}</b> stage on the task in input <b>{step.task || 'task'}</b>.</p>
            : <><p className="flow-text">{brief(step)}</p>{step.task && <p>On the task in input <b>{step.task}</b>.</p>}</>}
          {meta.steps[step.type]?.external && <p>Changes {step.type === 'task.move' ? 'the task' : 'Asana or Jira'}.</p>}
          <p>{waits(draft, meta, step) ? 'Waits for your approval first.' : 'Runs without asking.'}</p>
        </Node>
        <Gap at={index + 1} />
      </div>)}
      {!steps.length && <span className="muted small flow-empty">Drag a step type here</span>}
      <Node id="done" className="done" icon={icons.stop} title="Done" detail={meta.approvals[draft.approval]} role="listitem">
        <b>Approval</b><p>{meta.approvals[draft.approval]}</p>
        <b>Limits</b><p>At most {draft.limits.maxRunsPerHour} runs an hour, {draft.limits.timeoutMinutes} minutes each. Tasks it may change: {(draft.targets || []).length ? draft.targets.join(', ') : 'any task you give it (only for automations just you start)'}.</p>
      </Node>
    </div>
    {selected !== null && steps[selected] && <StepFields step={steps[selected]} index={selected} meta={meta} change={(patch) => change(selected, patch)} remove={() => remove(selected)} close={() => setSelected(null)} draft={draft}
      earlier={selected > 0 ? () => move(selected, selected - 1) : null} later={selected < steps.length - 1 ? () => move(selected, selected + 2) : null} />}
  </>;
}

// the fields of the step you clicked
function StepFields({ step, index, meta, change, remove, close, earlier, later, draft }) {
  const [field, placeholder] = FIELD[step.type] || [];
  return <div className="ctx-box flow-edit">
    <div className="row"><b>Step {index + 1}</b>
      <select aria-label="Step type" className="field" value={step.type} onChange={(changeEvent) => change({ ...NEW_STEP[changeEvent.target.value], ...(step.task ? { task: step.task } : {}) })}>
        {Object.entries(meta.steps).map(([type, info]) => <option key={type} value={type}>{info.label}</option>)}</select>
      {/* the same as dragging the step, for the keyboard and for anyone who can't drag */}
      <button className="btn tiny ghost" disabled={!earlier} onClick={earlier || undefined} aria-label={`Move step ${index + 1} earlier`}>Move earlier</button>
      <button className="btn tiny ghost" disabled={!later} onClick={later || undefined} aria-label={`Move step ${index + 1} later`}>Move later</button>
      <button className="btn tiny ghost" onClick={remove}>Remove</button><button className="btn tiny ghost" onClick={close}>Done</button></div>
    {step.type === 'handoff.start'
      ? <select aria-label="Stage" className="field" value={step.stage || ''} onChange={(changeEvent) => change({ stage: changeEvent.target.value })}><option value="">stage…</option>{['plan', 'implement', 'review'].map((stage) => <option key={stage} value={stage}>{stage}</option>)}</select>
      : field && !meta.steps[step.type]?.api && (step.type === 'ask' || step.type === 'task.comment'
        ? <textarea aria-label={placeholder || field} className="field" rows={3} value={step[field] || ''} placeholder={placeholder} onChange={(changeEvent) => change({ [field]: changeEvent.target.value })} />
        : <input aria-label={placeholder || field} className="field" value={step[field] || ''} placeholder={placeholder} onChange={(changeEvent) => change({ [field]: changeEvent.target.value })} />)}
    {meta.steps[step.type]?.api && <ApiFields step={step} change={change} draft={draft} />}
    {['task.comment', 'task.move', 'handoff.start'].includes(step.type) && <label className="lbl inline">Which task input<input className="field" value={step.task || 'task'} onChange={(changeEvent) => change({ task: changeEvent.target.value })} /></label>}
    {meta.steps[step.type]?.external && !meta.steps[step.type]?.api && <span className="chip orange">changes {step.type === 'task.move' ? 'the task' : 'Asana or Jira'}</span>}
  </div>;
}

// A call to an address you typed: where it goes, how, what it sends, and whether it waits for you each time.
// The checks (the site is fixed, keys only by name in a header, JSON bodies) are models/AutomationSteps.js.
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
function ApiFields({ step, change, draft }) {
  const webhook = step.type === 'webhook', headers = step.headers || [];
  const hasBody = webhook || !['GET', 'DELETE'].includes(step.method || 'GET');
  const setHeader = (index, patch) => change({ headers: headers.map((header, position) => (position === index ? { ...header, ...patch } : header)) });
  const decided = draft.approval === 'always' ? 'Every step of this automation waits for you (Approval, above).' : draft.approval === 'none' ? 'Nothing in this automation waits for you (Approval, above).' : null;
  return <div className="api-fields">
    <div className="rule-line"><span className="rule-label">Address</span>
      {!webhook && <select aria-label="Method" className="field" value={step.method || 'GET'} onChange={(changeEvent) => change({ method: changeEvent.target.value })}>{METHODS.map((method) => <option key={method}>{method}</option>)}</select>}
      <input aria-label="Address" className="field api-url" value={step.url || ''} placeholder={webhook ? 'https://hooks.example.com/…' : 'https://api.example.com/items/{input.id}'} spellCheck="false" onChange={(changeEvent) => change({ url: changeEvent.target.value })} /></div>
    <p className="fcard-note">The site is fixed: {'{…}'} values can fill the path and query only. https://, or http:// to this computer.</p>
    {!webhook && <div className="api-headers"><span className="rule-label">Headers</span>
      {headers.map((header, index) => <div key={index} className="row cond">
        <input aria-label={`Header ${index + 1} name`} className="field" value={header.name} placeholder="Authorization" spellCheck="false" onChange={(changeEvent) => setHeader(index, { name: changeEvent.target.value })} />
        <input aria-label={`Header ${index + 1} value`} className="field" value={header.value} placeholder="Bearer {secret.MY_KEY}" spellCheck="false" onChange={(changeEvent) => setHeader(index, { value: changeEvent.target.value })} />
        <button className="btn tiny ghost" aria-label={`Remove header ${index + 1}`} title="Remove this header" onClick={() => change({ headers: headers.filter((_header, position) => position !== index) })}>×</button></div>)}
      <div><button className="btn tiny ghost" disabled={headers.length >= 10} onClick={() => change({ headers: [...headers, { name: '', value: '' }] })}>Add header</button></div>
      <p className="fcard-note">Put a key in as {'{secret.NAME}'}: save it under Keys for API steps, at the bottom of this page. It's added only when the call is sent, never shown in approvals or the run history.</p></div>}
    {hasBody && <label className="api-body"><span className="rule-label">Body (JSON)</span>
      <textarea className="field mono" rows={4} value={step.body || ''} placeholder={'{"text": "{answer.summary}"}'} spellCheck="false" onChange={(changeEvent) => change({ body: changeEvent.target.value })} /></label>}
    {!webhook && <p className="fcard-note">Its reply is {'{response.status}'} and {'{response.body.…}'} for the steps after it.</p>}
    <label className="check fcard-check"><input type="checkbox" checked={step.confirm !== false} disabled={!!decided} onChange={(changeEvent) => change({ confirm: changeEvent.target.checked })} />
      Ask me before each call, showing exactly what it sends</label>
    {decided && <p className="fcard-note">{decided}</p>}
  </div>;
}

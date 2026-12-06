// Settings → Automations: your automations and the switches over all of them, a test bench with a context preview,
// everything waiting for you (approvals with the complete payload, writes whose outcome is unknown) and the run history.
import { useEffect, useState } from 'react';
import { state, api, BusyButton, Copy, classNames, hasKind, icons } from '../models/core';
import { Card, ConfirmButton } from './shared';
import { StepsFlow } from './AutomationFlow';
import {
  loadAutomations, newAutomation, editAutomation, changeDraft, closeEditor, saveDraft, setEnabled, removeAutomation, setUnattended, stopAll, resumeAll,
  selectAutomation, setInput, previewSelected, testSelected, runSelected, openRun, closeRun, filterRuns, approve, decline, cancelRun, reconcile, createKey, forgetToken, revokeKey, startAfter, retryRun, acknowledgeRun, dismissProblems,
  saveSecret, removeSecret,
} from '../controllers/automations';
import { RunStatus, HandoffStatus } from '../models/statuses';

const when = (time) => (time ? new Date(time).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '');
const STATUS = {
  queued: ['blue', 'Queued'], awaiting_approval: ['orange', 'Waiting for you'], running: ['blue', 'Running'], succeeded: ['green', 'Done'],
  failed: ['red', 'Failed'], cancelled: ['gray', 'Cancelled'], needs_reconciliation: ['red', 'Check needed'],
};
const WRITE = { pending: ['gray', 'Recorded, not sent'], attempted: ['orange', 'Sent, no answer yet'], confirmed: ['green', 'Confirmed'], failed: ['red', 'Refused'], uncertain: ['red', 'Unknown'], simulated: ['gray', 'Simulated'] };
const Chip = ({ map, value }) => { const [tone, label] = map[value] || ['gray', value]; return <span className={classNames('chip', tone)}>{label}</span>; };
const NAME = { claude: 'Claude', codex: 'Codex', copilot: 'Copilot' };
const STEP_FIELD = { ask: ['instructions', 'What should the assistant do?'], notify: ['text', 'Notification text, e.g. {answer.summary}'], 'task.comment': ['text', 'Comment, e.g. {answer.comment}'], 'task.move': ['to', 'Column or status'], 'handoff.start': ['stage', ''] };
const json = (value) => JSON.stringify(value, null, 2);

function WorkflowChat() {
  const [chat, setChat] = useState(null), [message, setMessage] = useState(''), [history, setHistory] = useState([]), [error, setError] = useState('');
  const reload = () => api.automationChats().then(setHistory).catch((problem) => setError(problem.message));
  useEffect(() => { reload(); }, []);
  const send = async () => {
    setError('');
    try { const next = await api.automationChatSend({ id: chat?.id || null, message }); setChat(next); setMessage(''); await reload(); }
    catch (problem) { setError(problem.message); }
  };
  return <Card badge={icons.spark} badgeClassName="ai" title="Build with AI" subtitle="Describe your workflow, answer follow-up questions, then review the draft">
    <p className="hint">Uses your Planning assistant. Only this conversation and its draft are shared. Chats and run content are saved in the encrypted local database; do not paste passwords or API keys. Nothing is enabled or run by chatting.</p>
    <div className="row"><select aria-label="Chat" className="field" value={chat?.id || ''} onChange={async (event) => { if (!event.target.value) return setChat(null); try { setChat(await api.automationChatGet(event.target.value)); } catch (problem) { setError(problem.message); } }}>
      <option value="">New conversation</option>{history.map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}</select></div>
    {chat?.messages.map((entry, index) => <div className="ctx-box" key={index}><b>{entry.role === 'user' ? 'You' : entry.role === 'error' ? 'Could not answer' : 'Assistant'}</b><p style={{ whiteSpace: 'pre-wrap' }}>{entry.content}</p>{entry.validationError && <p className="hint warn">Draft needs correction: {entry.validationError}</p>}</div>)}
    <label className="lbl">What would you like to automate?<textarea className="field" rows={3} maxLength={6000} value={message} onChange={(event) => setMessage(event.target.value)} placeholder="Help me summarise a task and draft a status comment for my approval." /></label>
    {error && <p className="hint warn">{error}</p>}
    <div className="row end"><BusyButton className="btn primary" busy="Thinking…" disabled={!message.trim()} onClick={send}>Send</BusyButton>
      {chat?.draft && <button className="btn" onClick={() => { newAutomation(); changeDraft(JSON.parse(JSON.stringify(chat.draft))); }}>Review draft in editor</button>}</div>
    {chat?.draft && <details><summary>Proposed workflow — disabled, approval for every step</summary><pre className="ctx-pre">{json(chat.draft)}</pre></details>}
    {!!chat?.attempts?.length && <details><summary>Conversation request history</summary><pre className="ctx-pre">{json(chat.attempts)}</pre></details>}
  </Card>;
}

// ---------- the switches and the list ----------
function Overview() {
  const { list = [], settings = {}, meta } = state.automations || {};
  return <Card badge={icons.gear} badgeClassName="ai" title="Automations" subtitle="Steps Workmate Desk takes for you, each checked against your permissions right before it happens"
    status={settings.paused ? <span className="status">Stopped</span> : <span className="status ok">{settings.unattended ? 'Unattended on' : 'Only when you start them'}</span>}>
    <p className="hint">New automations start turned off. Each one says who may start it, what its assistant may see, which tasks it may change and which steps wait for your approval. Changes to Asana or Jira are recorded before they're sent; if the answer never comes, Workmate Desk checks the task before trying again, and never sends twice on its own.</p>
    <label className="toggle"><input type="checkbox" checked={!!settings.unattended} onChange={(changeEvent) => setUnattended(changeEvent.target.checked)} /><span />Let schedules, events, the local API, Claude Code and other automations start automations</label>
    <p className="hint" style={{ marginTop: 4 }}>Off: only you can start one (Run now). Built-in automations, such as pull request updates, have their own switch.</p>
    <div className="row">
      {settings.paused ? <BusyButton className="btn tiny primary" busy="Resuming…" onClick={resumeAll}>Resume automations</BusyButton>
        : <BusyButton className="btn tiny ghost" busy="Stopping…" onClick={stopAll}>Stop all</BusyButton>}
      <span className="muted small">{settings.paused ? 'Stopped: nothing new starts and nothing queued runs until you resume.' : 'Stop all cancels everything queued, waiting or running.'}</span>
      <span /><button className="btn tiny" onClick={newAutomation}>New automation</button>
    </div>
    {list.map((definition) => <div key={definition.id} className="ai-provider">
      <span><b>{definition.name}</b> {definition.system && <span className="chip gray">Built-in</span>} <span className="muted small">v{definition.version}</span></span>
      <span className="row" style={{ marginTop: 0 }}>
        {!definition.system && <label className="toggle" title={definition.enabled ? 'On' : 'Off'}><input type="checkbox" checked={definition.enabled} onChange={() => setEnabled(definition.id, !definition.enabled)} /><span /></label>}
        <button className="btn tiny ghost" onClick={() => selectAutomation(definition.id)}>Test</button>
        {!definition.system && <button className="btn tiny ghost" onClick={() => editAutomation(definition)}>Edit</button>}
        {!definition.system && <ConfirmButton className="btn tiny ghost" confirm={`Delete "${definition.name}"? This can't be undone.`} busy="Deleting…" onConfirm={() => removeAutomation(definition.id)}>Delete</ConfirmButton>}
      </span>
      <span className="muted">{definition.description || definition.steps.map((step) => meta?.steps[step.type]?.label || step.type).join(' → ')} · started by {definition.entryPoints.join(', ')}
        {definition.targets?.length ? ` · may change ${definition.targets.join(', ')}` : ''}
        {(() => { const next = state.automations?.upcoming?.find((entry) => entry.automationId === definition.id); return next ? (next.next ? ` · next run ${when(next.next)}` : ' · schedule not active') : ''; })()} · {meta?.approvals[definition.approval]}</span>
    </div>)}
  </Card>;
}

// ---------- the editor ----------
// a schedule: daily, weekly or every few minutes, in a time zone, with what to do about runs missed while the computer slept
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function ScheduleFields({ draft, set, info }) {
  const schedule = { kind: 'daily', time: '09:00', days: [1, 2, 3, 4, 5], timezone: info?.timezone || 'UTC', everyMinutes: 60, missed: 'skip', inputs: {}, ...(draft.schedule || {}) };
  const change = (patch) => set({ schedule: { ...schedule, ...patch } });
  return <div className="ctx-box">
    <div className="perm rule-when">
      <select aria-label="Schedule" className="field" value={schedule.kind} onChange={(changeEvent) => change({ kind: changeEvent.target.value })}><option value="daily">Every day</option><option value="weekly">On these days</option><option value="interval">Every few minutes</option></select>
      {schedule.kind === 'interval' ? <label className="lbl inline">every<input className="field" type="number" min="15" max="1440" value={schedule.everyMinutes} onChange={(changeEvent) => change({ everyMinutes: Number(changeEvent.target.value) })} />minutes</label>
        : <><input aria-label="Time" className="field" type="time" value={schedule.time} onChange={(changeEvent) => change({ time: changeEvent.target.value })} />
          <input aria-label="Time zone" className="field" value={schedule.timezone} title="Time zone, e.g. Australia/Sydney" onChange={(changeEvent) => change({ timezone: changeEvent.target.value })} /></>}
      {schedule.kind === 'weekly' && DAYS.map((day, index) => <label key={day} className="check"><input type="checkbox" checked={schedule.days.includes(index)} onChange={(changeEvent) => change({ days: changeEvent.target.checked ? [...schedule.days, index] : schedule.days.filter((other) => other !== index) })} />{day}</label>)}
    </div>
    <label className="lbl inline">If runs were missed<select className="field" value={schedule.missed} onChange={(changeEvent) => change({ missed: changeEvent.target.value })}>{Object.entries(info?.missed || {}).map(([policy, label]) => <option key={policy} value={policy}>{label}</option>)}</select></label>
    {draft.inputs.map((input) => <label key={input.name} className="lbl">Each run's {input.label || input.name}{input.type === 'task' ? ' (task id or jira:KEY-1)' : ''}
      <input className="field" value={schedule.inputs[input.name] ?? ''} onChange={(changeEvent) => change({ inputs: { ...schedule.inputs, [input.name]: input.type === 'number' ? Number(changeEvent.target.value) : changeEvent.target.value } })} /></label>)}
    <p className="hint" style={{ marginTop: 4 }}>Schedules run on this computer: not while it's asleep or Workmate Desk is closed (the window can be hidden or a widget). When it's back, the choice above decides about missed runs. Clocks changing for daylight saving: a time that's skipped runs an hour later that day; one that happens twice runs once.</p>
  </div>;
}

// keys for programs on this computer to start automations through the local API
function ApiKeys() {
  const { list = [], keys = [], meta, newToken } = state.automations || {};
  const usable = list.filter((definition) => definition.entryPoints.includes('api'));
  const [name, setName] = useState(''), [scope, setScope] = useState([]);
  const url = meta?.triggers?.api?.url;
  return <Card badge={icons.key} badgeClassName="ai" title="Local API keys" subtitle="For scripts and tools on this computer. A key can start only the automations you pick, with their declared inputs">
    <p className="hint">The API listens on {url ? <Copy>{url}</Copy> : 'this computer (127.0.0.1) once the Claude Code connection server is running'} only. It has no endpoint for prompts or commands, accepts at most {Math.round((meta?.triggers?.api?.maxBody || 32768) / 1024)} KB and {meta?.triggers?.api?.ratePerMinute || 30} requests a minute per key, and needs an Idempotency-Key header to start a run. Public webhooks aren't offered.</p>
    {newToken && <div className="ctx-box warn">Copy this key now; it isn't stored and won't be shown again:<Copy block>{newToken}</Copy>
      {url && <Copy block>{`curl -X POST ${url}runs -H "Authorization: Bearer ${newToken}" -H "Idempotency-Key: $(uuidgen)" -H "Content-Type: application/json" -d '{"automation":"<id>","inputs":{}}'`}</Copy>}
      <div className="row end"><button className="btn tiny" onClick={forgetToken}>I've copied it</button></div></div>}
    {keys.map((key) => <div key={key.id} className="ai-provider">
      <span><b>{key.name}</b> {key.revokedAt ? <span className="chip gray">Revoked</span> : <span className="chip green">Active</span>}</span>
      {!key.revokedAt && <button className="btn tiny ghost" onClick={() => revokeKey(key.id)}>Revoke</button>}
      <span className="muted">May start: {key.automations.map((id) => list.find((definition) => definition.id === id)?.name || id).join(', ')} · made {when(key.createdAt)}{key.lastUsedAt ? ` · last used ${when(key.lastUsedAt)}` : ' · never used'}</span>
    </div>)}
    {usable.length ? <div className="perm rule-when"><input aria-label="Program name" className="field" value={name} placeholder="Which program uses it" onChange={(changeEvent) => setName(changeEvent.target.value)} />
      {usable.map((definition) => <label key={definition.id} className="check"><input type="checkbox" checked={scope.includes(definition.id)} onChange={(changeEvent) => setScope(changeEvent.target.checked ? [...scope, definition.id] : scope.filter((id) => id !== definition.id))} />{definition.name}</label>)}
      <BusyButton className="btn tiny" busy="Making…" disabled={!name.trim() || !scope.length} onClick={async () => { await createKey(name, scope); setName(''); setScope([]); }}>Make key</BusyButton></div>
      : <p className="muted small">No automation accepts the local API yet: tick "A local program with an API key you created" in one first.</p>}
  </Card>;
}

// what a call to an address would send: the address, its headers (a key shows as its name: it's added only when
// sent) and the body
function ApiCallShown({ payload }) {
  let body = payload.body;
  try { body = body ? JSON.stringify(JSON.parse(body), null, 2) : ''; } catch {}
  return <pre className="ctx-pre">{`${payload.method} ${payload.url}\n${(payload.headers || []).map((header) => `${header.name}: ${header.value}`).join('\n')}${body ? `\n\n${body}` : ''}`}</pre>;
}

// Keys for API steps: saved encrypted on this computer under a name; a step puts one in a header as {secret.NAME}.
// The window only ever has the names.
function ApiSecrets() {
  const { secrets = [] } = state.automations || {};
  const [name, setName] = useState(''), [value, setValue] = useState('');
  return <Card badge={icons.lock} badgeClassName="ai" title="Keys for API steps" subtitle="Tokens your “Call an API” steps send, saved encrypted on this computer">
    <p className="hint">Use one in a step's header as <code>{'{secret.NAME}'}</code>, for example <code>Authorization: Bearer {'{secret.MY_KEY}'}</code>. It's added only when the call is sent: approvals and the run history show its name, never the key, and it can't be put in an address or a body.</p>
    {secrets.map((secret) => <div key={secret.name} className="ai-provider">
      <span><b><code>{`{secret.${secret.name}}`}</code></b> <span className="muted small">saved {when(secret.savedAt)}</span></span>
      <ConfirmButton className="btn tiny ghost" confirm={`Remove ${secret.name}? Steps that use it will fail until you add it again.`} busy="Removing…" onConfirm={() => removeSecret(secret.name)}>Remove</ConfirmButton>
    </div>)}
    <div className="perm rule-when">
      <input aria-label="Key name" className="field" value={name} placeholder="Name, e.g. MY_KEY" spellCheck="false" onChange={(changeEvent) => setName(changeEvent.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_'))} />
      <input aria-label="Key" className="field" type="password" autoComplete="off" value={value} placeholder="Paste the token" onChange={(changeEvent) => setValue(changeEvent.target.value)} />
      <BusyButton className="btn tiny" busy="Saving…" disabled={!name.trim() || !value.trim()} onClick={async () => { if (await saveSecret(name, value)) { setName(''); setValue(''); } }}>{secrets.some((secret) => secret.name === name) ? 'Replace key' : 'Save key'}</BusyButton></div>
  </Card>;
}

function Editor() {
  const { draft, meta, editing } = state.automations || {};
  if (!draft) return null;
  const set = (patch) => changeDraft(patch);
  const list = (field, index, patch) => set({ [field]: draft[field].map((entry, position) => (position === index ? { ...entry, ...patch } : entry)) });
  const remove = (field, index) => set({ [field]: draft[field].filter((_entry, position) => position !== index) });
  const providers = Object.keys(NAME).filter((provider) => state.config.ai?.providers?.[provider]?.connected);
  return <Card badge={icons.pencil} badgeClassName="ai" title={editing === 'new' ? 'New automation' : `Edit "${draft.name}"`} subtitle="Saving makes a new version; runs still waiting under the old one are stopped">
    <label className="lbl">Name<input className="field" value={draft.name} onChange={(changeEvent) => set({ name: changeEvent.target.value })} /></label>
    <label className="lbl">Description<input className="field" value={draft.description || ''} onChange={(changeEvent) => set({ description: changeEvent.target.value })} /></label>

    <div className="sub">Who may start it</div>
    <div className="perm">{Object.entries(meta.entryPoints).map(([entry, label]) => <label key={entry} className="check"><input type="checkbox" disabled={entry === 'manual'} checked={entry === 'manual' || draft.entryPoints.includes(entry)}
      onChange={(changeEvent) => set({ entryPoints: changeEvent.target.checked ? [...draft.entryPoints, entry] : draft.entryPoints.filter((other) => other !== entry) })} />{label}</label>)}</div>
    {draft.entryPoints.some((entry) => entry !== 'manual') && <p className="hint" style={{ marginTop: 4 }}>Anything other than you starting it needs "unattended starts" on (above), and it may only change the tasks listed under Limits.</p>}
    {draft.entryPoints.includes('schedule') && <ScheduleFields draft={draft} set={set} info={meta.triggers} />}
    {draft.entryPoints.includes('agent') && <div className="perm rule-when"><span>Follows</span>
      {(state.automations?.list || []).filter((other) => !other.system && other.id !== draft.id).map((other) => <label key={other.id} className="check"><input type="checkbox" checked={!!draft.agent?.from?.includes(other.id)}
        onChange={(changeEvent) => { const from = draft.agent?.from || []; set({ agent: { ...(draft.agent || {}), from: changeEvent.target.checked ? [...from, other.id] : from.filter((id) => id !== other.id) } }); }} />{other.name}</label>)}
      <label className="check"><input type="checkbox" checked={!!draft.agent?.automatic} onChange={() => set({ agent: { from: [], ...(draft.agent || {}), automatic: !draft.agent?.automatic } })} />start on its own when the evidence checks out</label>
      <span className="muted small" style={{ width: '100%' }}>It gets the same task, nothing else. On its own it starts only after Workmate Desk has found the files, commits or branches the agent claims, and only when the agent reported done with no failed checks; otherwise you decide from the run's completion record. Chains stop after {4} hand-offs, at {8} runs or 4 hours, and never loop.</span></div>}
    {draft.entryPoints.includes('event') && <div className="perm rule-when"><span>Starts on</span>{Object.entries(meta.triggers?.eventTypes || {}).map(([type, label]) => <label key={type} className="check">
      <input type="checkbox" checked={!!draft.events?.types?.includes(type)} onChange={(changeEvent) => { const types = draft.events?.types || []; set({ events: { types: changeEvent.target.checked ? [...types, type] : types.filter((other) => other !== type) } }); }} />{label}</label>)}
      <span className="muted small" style={{ width: '100%' }}>The event's linked task fills the task input. Mail and pull requests are only noticed while Workmate Desk is open and refreshing; the first refresh after you turn this on only records what's already there.</span></div>}

    <div className="sub">Inputs</div>
    {draft.inputs.map((input, index) => <div key={index} className="perm rule-when">
      <input aria-label="Input name" className="field" value={input.name} placeholder="name" onChange={(changeEvent) => list('inputs', index, { name: changeEvent.target.value })} />
      <select aria-label="Input type" className="field" value={input.type} onChange={(changeEvent) => list('inputs', index, { type: changeEvent.target.value })}>{['task', 'text', 'number', 'boolean', 'choice'].map((type) => <option key={type}>{type}</option>)}</select>
      {input.type === 'choice' && <input aria-label="Choices" className="field" value={(input.options || []).join(', ')} placeholder="choices, comma separated" onChange={(changeEvent) => list('inputs', index, { options: changeEvent.target.value.split(',').map((option) => option.trim()) })} />}
      <label className="check"><input type="checkbox" checked={!!input.required} onChange={() => list('inputs', index, { required: !input.required })} />required</label>
      <button className="btn tiny ghost" onClick={() => remove('inputs', index)}>Remove</button></div>)}
    <button className="btn tiny ghost" onClick={() => set({ inputs: [...draft.inputs, { name: '', type: 'text', required: false }] })}>Add input</button>

    <div className="sub">Only when (all must hold)</div>
    {draft.conditions.map((condition, index) => <div key={index} className="perm rule-when">
      <input aria-label="Condition field" className="field" value={condition.field} placeholder="event.subject or input.task" onChange={(changeEvent) => list('conditions', index, { field: changeEvent.target.value })} />
      <select aria-label="Condition operator" className="field" value={condition.op} onChange={(changeEvent) => list('conditions', index, { op: changeEvent.target.value })}>{['equals', 'contains', 'exists', 'in', 'matches'].map((op) => <option key={op}>{op}</option>)}</select>
      {condition.op !== 'exists' && <input aria-label="Condition value" className="field" value={condition.value} placeholder="value" onChange={(changeEvent) => list('conditions', index, { value: changeEvent.target.value })} />}
      <button className="btn tiny ghost" onClick={() => remove('conditions', index)}>Remove</button></div>)}
    <button className="btn tiny ghost" onClick={() => set({ conditions: [...draft.conditions, { field: 'input.task', op: 'exists', value: '' }] })}>Add condition</button>

    <div className="sub">Assistant</div>
    <div className="perm rule-when">
      <select aria-label="Assistant" className="field" value={draft.ai.provider} onChange={(changeEvent) => set({ ai: { ...draft.ai, provider: changeEvent.target.value, model: '', fallbacks: [] } })}>
        <option value="">Routing's choice for {draft.ai.activity}</option>{providers.map((provider) => <option key={provider} value={provider}>{NAME[provider]}</option>)}</select>
      {draft.ai.provider && <input aria-label="Model" className="field" value={draft.ai.model} placeholder="default model" onChange={(changeEvent) => set({ ai: { ...draft.ai, model: changeEvent.target.value } })} />}
      {draft.ai.provider && <select aria-label="Fallback assistant" className="field" value={draft.ai.fallbacks[0]?.provider || ''} onChange={(changeEvent) => set({ ai: { ...draft.ai, fallbacks: changeEvent.target.value ? [{ provider: changeEvent.target.value, model: '' }] : [] } })}>
        <option value="">no fallback</option>{providers.filter((provider) => provider !== draft.ai.provider).map((provider) => <option key={provider} value={provider}>then {NAME[provider]}</option>)}</select>}
      <span>may see</span>{['tasks', 'email', 'code'].filter((kind) => hasKind(kind) || draft.context[kind]).map((kind) => <label key={kind} className="check"><input type="checkbox" checked={!!draft.context[kind]} onChange={() => set({ context: { ...draft.context, [kind]: !draft.context[kind] } })} />{kind === 'tasks' ? 'task details' : kind === 'email' ? 'email' : 'pull request text'}</label>)}
    </div>
    <p className="hint" style={{ marginTop: 4 }}>What it may see is also limited by that assistant's own permissions (AI assistants → What each assistant may see and do). An assistant that may not see all of it is skipped.</p>

    <div className="sub">Steps</div>
    <p className="hint" style={{ marginTop: 0 }}>Drag a step type into the flow, or a step to another gap to move it. Hover a card to see everything in it; click a step to edit it.</p>
    <StepsFlow draft={draft} meta={meta} set={set} />

    <div className="sub">Limits</div>
    <label className="lbl">Tasks it may change (ids, jira:KEY-1 or jira:KEY-*; empty = any task you give it, only for automations just you start)
      <input className="field" value={(draft.targets || []).join(', ')} placeholder="1209876543210, jira:OPS-*" onChange={(changeEvent) => set({ targets: changeEvent.target.value.split(',').map((target) => target.trim()).filter(Boolean) })} /></label>
    <div className="perm rule-when">
      <select aria-label="Approval" className="field" value={draft.approval} onChange={(changeEvent) => set({ approval: changeEvent.target.value })}>{Object.entries(meta.approvals).map(([approval, label]) => <option key={approval} value={approval}>{label}</option>)}</select>
      <label className="lbl inline">runs per hour<input className="field" type="number" min="1" max="60" value={draft.limits.maxRunsPerHour} onChange={(changeEvent) => set({ limits: { ...draft.limits, maxRunsPerHour: Number(changeEvent.target.value) } })} /></label>
      <label className="lbl inline">minutes per run<input className="field" type="number" min="1" max="60" value={draft.limits.timeoutMinutes} onChange={(changeEvent) => set({ limits: { ...draft.limits, timeoutMinutes: Number(changeEvent.target.value) } })} /></label>
    </div>
    {draft.approval === 'none' && draft.steps.some((step) => meta.steps[step.type]?.external) && <p className="hint warn">Nothing waits for you: its comments and moves are sent without asking. Terminal work (an implement handoff) still always waits.</p>}
    <div className="row end"><button className="btn tiny ghost" onClick={closeEditor}>Cancel</button><BusyButton className="btn tiny primary" busy="Saving…" onClick={saveDraft}>Save</BusyButton></div>
  </Card>;
}

// ---------- test bench and context preview ----------
function TestBench() {
  const { list = [], selected, inputs = {}, preview, tested } = state.automations || {};
  const definition = list.find((entry) => entry.id === selected);
  if (!definition) return null;
  return <Card badge={icons.play} badgeClassName="ai" title={`Test "${definition.name}"`} subtitle="Preview shows exactly what each step gets and would send. Test runs it with every change simulated">
    {definition.inputs.map((input) => <label key={input.name} className="lbl">{input.label || input.name}{input.required ? '' : ' (optional)'}{input.type === 'task' ? ': an Asana task id or jira:KEY-1' : ''}
      {input.type === 'choice' ? <select className="field" value={inputs[input.name] || ''} onChange={(changeEvent) => setInput(input.name, changeEvent.target.value)}><option value="" />{input.options.map((option) => <option key={option}>{option}</option>)}</select>
        : input.type === 'boolean' ? <input type="checkbox" checked={inputs[input.name] === true} onChange={(changeEvent) => setInput(input.name, changeEvent.target.checked)} />
          : <input className="field" value={inputs[input.name] || ''} onChange={(changeEvent) => setInput(input.name, changeEvent.target.value)} spellCheck="false" />}</label>)}
    <div className="row">
      <BusyButton className="btn tiny" busy="Building…" onClick={previewSelected}>Preview</BusyButton>
      <BusyButton className="btn tiny ghost" busy="Testing…" onClick={() => testSelected(false)}>Test (simulated)</BusyButton>
      <BusyButton className="btn tiny ghost" busy="Testing…" onClick={() => testSelected(true)} title="Asks the assistant for real; every change is still simulated">Test with the assistant</BusyButton>
      <span />
      {definition.enabled && <BusyButton className="btn tiny primary" busy="Starting…" onClick={runSelected}>Run now</BusyButton>}
    </div>
    {tested?.failed && <p className="hint warn">Its conditions don't hold for these inputs: {tested.failed.join('; ')}</p>}
    {preview && <>
      <p className="muted small">Version {preview.automation.version} · conditions {preview.conditions.ok ? 'hold' : `don't hold (${preview.conditions.failed.join('; ')})`}</p>
      {preview.steps.map((step) => <div key={step.index} className="ctx-box">
        <b>{step.index + 1}. {step.label}</b> {step.approval && <span className="chip orange">waits for you</span>} {step.external && <span className="chip gray">changes another service</span>}
        {step.blockedBy && <p className="hint warn">{step.blockedBy}</p>}
        {step.recipient && <p className="muted small">{step.recipient}{step.model !== 'default' ? ` (${step.model})` : ''}: {step.reason}{step.fallbacks?.length ? `; then ${step.fallbacks.join(', ')}` : ''}. Sees {Object.entries(step.share).filter(([, on]) => on).map(([kind]) => kind).join(', ') || 'no task context'}{step.withheld?.length ? `; withheld: ${step.withheld.join(', ')}` : ''}.</p>}
        {step.prompt && <details><summary className="muted small">Exactly what it receives</summary><pre className="ctx-pre">{`${step.system}\n\n${step.prompt}`}</pre></details>}
        {step.payload && <pre className="ctx-pre">{json(step.payload)}</pre>}
      </div>)}
    </>}
  </Card>;
}

// ---------- waiting for you ----------
function Waiting() {
  const { runs = [], problems = [] } = state.automations?.attention || {};
  if (!runs.length && !problems.length) return null;
  return <Card badge={icons.alert} badgeClassName="ai" title={`Needs your attention (${runs.length + problems.length})`} subtitle="Approvals, changes whose outcome is unknown, failures and automations that couldn't start. Nothing here goes away until you deal with it">
    {problems.length > 0 && <div className="ctx-box warn"><b>Didn't start</b><ul className="ctx-notes">{problems.map((entry, index) => <li key={index}>{when(entry.at)}: {entry.why}</li>)}</ul>
      <div className="row end"><button className="btn tiny ghost" onClick={dismissProblems}>Dismiss these</button></div></div>}
    {runs.map((run) => <div key={run.id} className="handoff">
      <div className="row" style={{ marginTop: 0 }}><span><b>{run.name}</b> <Chip map={STATUS} value={run.status} /></span><span className="muted small">{when(run.createdAt)} · started by {run.by} ({run.entryPoint})</span></div>
      {run.status === RunStatus.AWAITING_APPROVAL && Object.values(run.approvals).filter((approval) => !approval.decision).map((approval) => <div key={approval.step} className="ctx-box">
        Step {approval.step + 1} would {approval.type === 'task.comment' ? `post this on task ${approval.payload.task}` : approval.type === 'task.move' ? `move task ${approval.payload.task} to "${approval.payload.to}"` : approval.type === 'handoff.start' ? `start the ${approval.payload.stage} stage on task ${approval.payload.task}` : ['webhook', 'http'].includes(approval.type) ? `send this ${approval.payload.method} to ${approval.payload.url}` : 'run this'}
        {approval.payload.contextRevision ? ` (its context at revision ${approval.payload.contextRevision})` : ''}:
        {approval.payload.untrusted && <p className="hint warn">This text was {approval.payload.untrusted}. Read all of it before you approve.</p>}
        {['webhook', 'http'].includes(approval.type) ? <ApiCallShown payload={approval.payload} />
          : approval.payload.text !== undefined ? <pre className="ctx-pre">{approval.payload.text}</pre> : <pre className="ctx-pre">{json(approval.payload)}</pre>}
        <p className="muted small">If anything about it changes before it's sent, it asks you again.</p>
        <div className="row end"><button className="btn tiny ghost" onClick={() => decline(run, approval.step)}>Decline</button><BusyButton className="btn tiny primary" busy="Approving…" onClick={() => approve(run, approval.step)}>Approve exactly this</BusyButton></div>
      </div>)}
      {[RunStatus.FAILED, RunStatus.CANCELLED].includes(run.status) && <div className="ctx-box warn">
        {run.status === RunStatus.FAILED ? `Failed at step ${(run.cursor || 0) + 1}` : 'Stopped by Workmate Desk'}: {run.error}
        <div className="row">{run.status === RunStatus.FAILED && <BusyButton className="btn tiny" busy="Retrying…" onClick={() => retryRun(run.id)} title="Same run: finished steps and confirmed changes aren't repeated">Retry from the failed step</BusyButton>}
          <button className="btn tiny ghost" onClick={() => acknowledgeRun(run.id)}>Dismiss</button><button className="link-btn" onClick={() => openRun(run.id)}>Details</button></div>
      </div>}
      {run.status === RunStatus.NEEDS_RECONCILIATION && <div className="ctx-box warn">
        {run.error}
        <div className="row"><BusyButton className="btn tiny" busy="Checking…" onClick={() => reconcile(run.id, 'check')}>Check the task again</BusyButton>
          <button className="btn tiny ghost" onClick={() => reconcile(run.id, 'confirmed')}>It happened</button>
          <button className="btn tiny ghost" onClick={() => reconcile(run.id, 'retry')}>It didn't: send it again</button>
          <button className="btn tiny ghost" onClick={() => reconcile(run.id, 'cancel')}>Stop</button>
          <button className="link-btn" onClick={() => openRun(run.id)}>Details</button></div>
      </div>}
    </div>)}
  </Card>;
}

// ---------- history ----------
// a finished run's completion record: Workmate Desk's own facts, the agent's claims, and what was verified
function Completion({ run }) {
  const record = run.completion;
  if (record.status === HandoffStatus.WAITING) return <div className="ctx-box"><b>Result</b> <span className="muted small">{record.reason}</span></div>;
  const verdict = record.verdict || {};
  return <div className={classNames('ctx-box', !verdict.verified && 'warn')}>
    <b>Result</b> <span className={classNames('chip', verdict.verified ? 'green' : 'orange')}>{verdict.verified ? 'Evidence verified' : 'Not verified'}</span> <span className="muted small">{verdict.why}</span>
    <p className="muted small">Run {record.runId}{record.parentRunId ? ` after ${record.parentRunId}` : ''}{record.handoffId ? ` · handoff ${record.handoffId} (${record.stage})` : ''}{record.contextRevision ? ` · context revision ${record.contextRevision}` : ''}{record.stale ? ' · the context changed while it worked' : ''}</p>
    {record.claims.summary && <><p className="muted small">The agent says (a claim, written by an assistant that read other people's text):</p><pre className="ctx-pre">{record.claims.summary}</pre></>}
    {record.artifacts.length > 0 && <ul className="ctx-notes">{record.artifacts.map((artifact, index) => <li key={index} className={artifact.verified === false ? 'warn' : ''}>{artifact.kind} {artifact.ref}: {artifact.verified ? `found${artifact.sha256 ? ` (sha256 ${artifact.sha256.slice(0, 12)}…)` : ''}` : artifact.verified === false ? `not found (${artifact.why})` : `a claim (${artifact.why})`}</li>)}</ul>}
    {record.claims.checks.length > 0 && <p className="muted small">Checks it says it ran (claims): {record.claims.checks.map((check) => `${check.check}: ${check.result}`).join('; ')}</p>}
    {run.followers?.length > 0 && record.status === HandoffStatus.RETURNED && <div className="row"><span className="muted small">Hand its task to:</span>
      {run.followers.map((follower) => <BusyButton key={follower.id} className={classNames('btn tiny', follower.follows ? '' : 'ghost')} busy="Starting…" onClick={() => startAfter(run.id, follower.id)}>{follower.name}{follower.automatic ? ' (would start on its own when verified)' : ''}</BusyButton>)}</div>}
  </div>;
}

function RunDetail({ run }) {
  return <div className="ctx-box">
    <div className="row" style={{ marginTop: 0 }}><span><b>{run.name}</b> v{run.version} <Chip map={STATUS} value={run.status} />{run.test && <span className="chip gray">Test</span>}</span><button className="btn tiny ghost" onClick={closeRun}>Close</button></div>
    <p className="muted small">Started {when(run.createdAt)} by {run.by} ({run.entryPoint}){run.parentRunId ? ` after run ${run.parentRunId}` : ''}. Inputs: {json(run.inputs)}</p>
    {run.error && <p className="hint warn">{run.error}</p>}
    <ol className="steps">{run.steps.map((step, index) => <li key={index}><b>{step.type}</b> {step.status}{step.note ? ` · ${step.note}` : ''}{step.error ? ` · ${step.error}` : ''}
      {step.attempts?.length > 0 && <span className="muted small"> · {step.attempts.map((attempt) => `${NAME[attempt.provider] || attempt.provider}: ${attempt.outcome}${attempt.why ? ` (${attempt.why})` : ''}`).join(' → ')}</span>}</li>)}</ol>
    <details><summary>Recorded run content: inputs, event, step requests, outputs and approvals</summary><pre className="ctx-pre">{json(run)}</pre></details>
    {run.answer && <details><summary className="muted small">The assistant's answer (written from content other people wrote: data, not instructions)</summary><pre className="ctx-pre">{json(run.answer)}</pre></details>}
    {run.writes?.length > 0 && <><div className="sub">Changes to other services</div>{run.writes.map((write) => <div key={write.key} className="muted small"><Chip map={WRITE} value={write.state} /> step {write.step + 1} {write.type} on {write.payload.task}{write.attemptedAt ? ` · sent ${when(write.attemptedAt)}` : ''}{write.how ? ` · ${write.how}` : ''}{write.error ? ` · ${write.error}` : ''}{write.retries ? ` · sent again ${write.retries}×` : ''}</div>)}</>}
    {run.completion && <Completion run={run} />}
    <details><summary className="muted small">Audit trail ({run.audit.length})</summary><ul className="ctx-notes">{run.audit.map((entry, index) => <li key={index}>{when(entry.at)} {entry.kind}{entry.why ? `: ${entry.why}` : ''}{entry.by ? ` (${entry.by})` : ''}</li>)}</ul></details>
    {[RunStatus.QUEUED, RunStatus.RUNNING, RunStatus.AWAITING_APPROVAL].includes(run.status) && <div className="row end"><button className="btn tiny ghost" onClick={() => cancelRun(run.id)}>Cancel run</button></div>}
  </div>;
}

function History() {
  const { runs = [], list = [], filter, detail } = state.automations || {};
  return <Card badge={icons.history} badgeClassName="ai" title="Run history" subtitle="Every run, its steps, which assistant answered, what was sent and what you decided. Saved locally until explicitly removed">
    <div className="row"><label className="lbl inline">Show<select className="field" value={filter || ''} onChange={(changeEvent) => filterRuns(changeEvent.target.value)}><option value="">every automation</option>{list.map((definition) => <option key={definition.id} value={definition.id}>{definition.name}</option>)}</select></label></div>
    {detail && <RunDetail run={detail} />}
    {runs.length ? runs.map((run) => <div key={run.id} className="row" style={{ marginTop: 4 }}>
      <span><Chip map={STATUS} value={run.status} /> <a href="#" onClick={(clickEvent) => { clickEvent.preventDefault(); openRun(run.id); }}>{run.name}</a>{run.test && <span className="chip gray">Test</span>}</span>
      <span className="muted small">{when(run.createdAt)} · {run.entryPoint}{run.error ? ` · ${run.error.slice(0, 80)}` : ''}</span>
      {[RunStatus.QUEUED, RunStatus.RUNNING, RunStatus.AWAITING_APPROVAL].includes(run.status) && <button className="btn tiny ghost" onClick={() => cancelRun(run.id)}>Cancel</button>}
      {run.status === RunStatus.FAILED && !run.test && <button className="btn tiny ghost" onClick={() => retryRun(run.id)}>Retry</button>}
    </div>) : <p className="muted small">No runs yet.</p>}
  </Card>;
}

export function AutomationsSettings() {
  useEffect(() => { loadAutomations(); }, []);
  if (!state.automations?.meta) return <Card badge={icons.gear} badgeClassName="ai" title="Automations" subtitle="Loading…" />;
  return <><Overview /><WorkflowChat /><Editor /><TestBench /><Waiting /><History /><ApiKeys /><ApiSecrets /></>;
}

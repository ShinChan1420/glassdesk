// Settings → AI assistants: which assistants are connected and signed in, which one handles each activity
// (with model, fallbacks and when it runs), and what each one may see and do. main.js checks every choice again.
import { useEffect, useState } from 'react';
import { state, api, render, toast, errorText, BusyButton, classNames, icons, openLink } from '../models/core';
import { Card } from './shared';

const IS_WINDOWS = typeof api.platform !== 'string' || api.platform === 'win32';
const PROVIDERS = ['claude', 'codex', 'copilot'];
const NAME = { claude: 'Claude', codex: 'Codex', copilot: 'Copilot' };
const ExternalLink = ({ url, children }) => <a href="#" onClick={openLink(url)}>{children}</a>;
const ai = () => state.config.ai;
const connected = () => PROVIDERS.filter((provider) => ai().providers[provider]?.connected);
const apply = (config) => { state.config = config; render(); };

// a failed Connect says why; "not installed" and "not signed in" also open the matching steps
async function tryConnect(provider, request) {
  try { apply(await request()); state.aiHelp = { ...state.aiHelp, [provider]: null }; toast(`${NAME[provider]} connected`); } catch (error) {
    const message = errorText(error);
    state.aiHelp = { ...state.aiHelp, [provider]: /not installed|ANT_MISSING/.test(message) ? 'install' : /not signed in/.test(message) ? 'signin' : null };
    render();
    if (message !== 'ANT_MISSING') toast(message);
  }
}

const STEPS = {
  claude: {
    install: <><li>Open a terminal and run the official installer from the <ExternalLink url="https://code.claude.com/docs">Claude Code docs</ExternalLink>: {IS_WINDOWS ? <>in <b>PowerShell</b>, <code>irm https://claude.ai/install.ps1 | iex</code></> : <code>curl -fsSL https://claude.ai/install.sh | bash</code>}. The Claude desktop app alone isn't enough.</li><li>Then sign in as below.</li></>,
    signin: <li>Open a new terminal, run <code>claude</code> and sign in once (or <code>claude auth login</code>).</li>,
  },
  codex: {
    install: <li>Install Codex from the <ExternalLink url="https://developers.openai.com/codex">Codex page</ExternalLink> (or run <code>npm install -g @openai/codex</code>).</li>,
    signin: <li>Open a new terminal, run <code>codex login</code> and sign in with your ChatGPT account.</li>,
  },
  copilot: {
    install: <li>Open a terminal and run <code>npm install -g @github/copilot</code> (needs <ExternalLink url="https://nodejs.org">Node.js</ExternalLink>).</li>,
    signin: <li>Run <code>copilot login</code> and sign in with the GitHub account that has Copilot.</li>,
  },
};
const SAFETY = {
  claude: 'Reading email, tools are switched off and your Claude Code settings, hooks and plugins are skipped.',
  codex: 'Reading email, it runs in a read-only sandbox with no network and every tool off, and saves nothing.',
  copilot: 'Reading email, it gets no tool permissions, so it can only answer in text. Checking its sign-in uses one small request.',
};

function SignIn({ info }) {
  if (info.ready === true) return <span className="chip green">Signed in</span>;
  if (info.ready === false) return <span className="chip red">Signed out</span>;
  return <span className="chip gray">Sign-in not checked</span>;
}

function Provider({ provider }) {
  const info = ai().providers[provider];
  const help = state.aiHelp?.[provider];
  const resting = ai().restingUntil?.[provider] > Date.now();
  if (info.connected) {
    const how = provider !== 'claude' ? `Your ${NAME[provider]} on this computer` : { 'claude-code': 'Your Claude Code on this computer', platform: 'Your Claude Platform account', key: 'A Claude API key' }[info.mode];
    return <div className="ai-provider">
      <span><b>{NAME[provider]}</b> <SignIn info={info} />{resting && <span className="chip orange" title="It failed recently, so routing skips it for a few minutes">Resting</span>}</span>
      <span className="row" style={{ marginTop: 0 }}>
        <BusyButton className="btn tiny" busy="Checking…" onClick={async () => apply(await api.aiRecheck(provider))}>Check again</BusyButton>
        <button className="btn tiny ghost" onClick={async () => apply(await api.aiDisconnect(provider))}>{info.mode === 'key' ? 'Remove key' : 'Stop using'}</button>
      </span>
      <span className="muted">{how}{info.version ? ` (${info.version})` : ''}. {SAFETY[provider]}{info.detail ? ` · ${info.detail}` : ''}</span>
      {info.ready === false && <ol className="steps muted">{STEPS[provider].signin}<li>Click <i>Check again</i>.</li></ol>}
    </div>;
  }
  return <div className="ai-provider">
    <span><b>{NAME[provider]}</b> <span className="chip gray">Not connected</span></span>
    <BusyButton className="btn tiny primary" busy="Checking…" onClick={() => tryConnect(provider, () => api.aiConnect(provider, { mode: provider === 'claude' ? 'claude-code' : 'cli' }))}>Connect</BusyButton>
    <span className="muted">{provider === 'claude' ? 'Reuses the Claude Code you use in a terminal, with its sign-in. No key needed.' : `Reuses your ${NAME[provider]} sign-in on this computer. No key needed.`}</span>
    {help && <ol className="steps muted">{help === 'install' && STEPS[provider].install}{STEPS[provider].signin}<li>Click <i>Connect</i> again.</li></ol>}
    {provider === 'claude' && <details className="help" style={{ gridColumn: '1 / -1' }}><summary>Other ways to connect Claude</summary>
      <div className="row"><span className="muted">Claude Platform account (pay-as-you-go API), signed in through the browser. Answers only: it can't work in a terminal.</span>
        <BusyButton className="btn ghost" busy="Waiting for browser…" onClick={() => tryConnect('claude', api.aiPlatform)}>Sign in with Claude Platform</BusyButton></div>
      {help === 'install' && state.aiHelp?.ant !== false && <p className="muted">Platform sign-in needs the <code>ant</code> CLI: download it from <ExternalLink url="https://github.com/anthropics/anthropic-cli/releases">anthropics/anthropic-cli releases</ExternalLink> and put it on your PATH.</p>}
      <label className="lbl">Or an API key from the <ExternalLink url="https://console.anthropic.com/settings/keys">Claude Console</ExternalLink><input className="field" id="ai-key" type="password" placeholder="sk-ant-…" spellCheck="false" /></label>
      <div className="row end"><BusyButton className="btn ghost" busy="Checking…" onClick={() => tryConnect('claude', () => api.aiConnect('claude', { mode: 'key', key: document.getElementById('ai-key').value.trim() }))}>Save key</BusyButton></div>
    </details>}
  </div>;
}

// only: one assistant (the setup wizard); without it every assistant shows, with "connect all available" (Settings)
export function AiAssistants({ only = null } = {}) {
  if (only) return <Card badge={icons.spark} badgeClassName="ai" title={NAME[only]} subtitle="Workmate Desk reuses the assistant already signed in on this computer: it uses that account and counts toward its usage.">
    <Provider provider={only} />
  </Card>;
  const missing = PROVIDERS.filter((provider) => !ai().providers[provider]?.connected);
  return <Card badge={icons.spark} badgeClassName="ai" title="AI assistants" subtitle="Read each email and advise which task it belongs to, how urgent it is and what to do next. Open a task or pull request in an assistant to work on it."
    status={<span className={classNames('status', connected().some((provider) => ai().providers[provider].ready) && 'ok')}>{connected().length ? `${connected().length} connected` : 'Optional'}</span>}>
    <p className="hint">Connected means installed and signed in. Each assistant uses its own account and counts toward its usage; Workmate Desk never sees those sign-ins.</p>
    {missing.length > 0 && <div className="row"><span><b>Connect available assistants</b><br /><span className="muted">Finds {missing.map((provider) => NAME[provider]).join(', ')} on this computer and connects each one that's installed and signed in.</span></span>
      <BusyButton className="btn primary" busy="Looking…" onClick={async () => {
        const result = await api.aiDetect();
        const added = PROVIDERS.filter((provider) => result.ai.providers[provider]?.connected && !ai().providers[provider]?.connected);
        apply(result);
        toast([added.length ? `Connected: ${added.map((provider) => NAME[provider]).join(', ')}` : 'Nothing new connected', ...(result.aiSkipped || []).map((entry) => entry.why)].join('. '));
      }}>Connect</BusyButton></div>}
    {PROVIDERS.map((provider) => <Provider key={provider} provider={provider} />)}
  </Card>;
}

// ---------- routing ----------
const blankSetting = (activity) => ({ provider: '', model: '', mode: ai().activities[activity].modes[0], fallbacks: [] });

function ModelField({ provider, value, onChange, id }) {
  const suggestions = ai().providerInfo[provider]?.modelSuggestions || [];
  return <><input className="field" list={`${id}-models`} value={value} placeholder="Default model" spellCheck="false" disabled={!provider} onChange={(changeEvent) => onChange(changeEvent.target.value)} />
    <datalist id={`${id}-models`}>{suggestions.map((model) => <option key={model} value={model} />)}</datalist></>;
}

export function AiRouting() {
  const saved = ai().routing;
  const [draft, setDraft] = useState(saved);
  useEffect(() => setDraft(saved), [JSON.stringify(saved)]);
  if (!connected().length) return null;
  const change = (activity, patch) => setDraft({ ...draft, activities: { ...draft.activities, [activity]: { ...(draft.activities[activity] || blankSetting(activity)), ...patch } } });
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  return <Card badge="⇄" badgeClassName="ai" title="Routing" subtitle="Which assistant handles each activity, with which model, and who takes over if it fails">
    <p className="hint">A fallback is only ever one you list here, and only if it's allowed to see that activity's data below. An assistant that fails rests for 10 minutes. Every result says which assistant and model produced it, and why.</p>
    <div className="route">
      <span className="head">Activity</span><span className="head">Assistant</span><span className="head">Model</span><span className="head">Runs</span>
      {Object.entries(ai().activities).map(([activity, meta]) => {
        const setting = draft.activities[activity] || blankSetting(activity);
        const usable = connected().filter((provider) => meta.needs !== 'terminal' || ai().providers[provider].capabilities.terminal);
        const fallbackChoices = usable.filter((provider) => provider !== setting.provider && !setting.fallbacks.some((fallback) => fallback.provider === provider));
        return [
          <span key={`${activity}-l`}><b>{meta.label}</b><br /><span className="muted small">{meta.needs === 'terminal' ? 'Opens in a terminal' : 'Answers in the app'} · sees {meta.data.join(' and ')}</span></span>,
          <select key={`${activity}-p`} className="field" value={setting.provider} onChange={(changeEvent) => change(activity, { provider: changeEvent.target.value, model: '' })}>
            <option value="">Off</option>{usable.map((provider) => <option key={provider} value={provider}>{NAME[provider]}</option>)}</select>,
          <ModelField key={`${activity}-m`} id={`route-${activity}`} provider={setting.provider} value={setting.model} onChange={(model) => change(activity, { model })} />,
          meta.modes.length > 1 ? <select key={`${activity}-r`} className="field" value={setting.mode} onChange={(changeEvent) => change(activity, { mode: changeEvent.target.value })}>
            <option value="auto">Automatically</option><option value="on-demand">When I ask</option></select> : <span key={`${activity}-r`} className="muted">When I ask</span>,
          <span key={`${activity}-f`} />,
          <div key={`${activity}-fb`} className="fallbacks">
            {setting.provider && <>Then try:{setting.fallbacks.length ? setting.fallbacks.map((fallback, index) => <span key={fallback.provider} className="chip gray">{index + 1}. {NAME[fallback.provider]}{fallback.model ? ` (${fallback.model})` : ''}
              <button aria-label={`Remove ${NAME[fallback.provider]}`} onClick={() => change(activity, { fallbacks: setting.fallbacks.filter((other) => other !== fallback) })}>×</button></span>) : <span className="muted">nobody</span>}
              {fallbackChoices.length > 0 && <select className="field" style={{ width: 'auto' }} value="" onChange={(changeEvent) => change(activity, { fallbacks: [...setting.fallbacks, { provider: changeEvent.target.value, model: '' }] })}>
                <option value="">Add fallback…</option>{fallbackChoices.map((provider) => <option key={provider} value={provider}>{NAME[provider]}</option>)}</select>}</>}
          </div>,
        ];
      })}
    </div>
    {ai().problems?.length > 0 && <ul className="problems">{ai().problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>}
    <div className="row end">
      {dirty && <button className="btn ghost" onClick={() => setDraft(saved)}>Undo changes</button>}
      <BusyButton className="btn primary" busy="Saving…" disabled={!dirty} onClick={async () => { apply(await api.aiRouting(draft)); toast('Routing saved'); }}>Save routing</BusyButton>
    </div>
  </Card>;
}

// ---------- permissions ----------
const SHARE = [['email', 'Email content'], ['tasks', 'Task details'], ['code', 'Pull request text']];

const TERMINAL_LEVELS = [
  ['launch', 'Work in your folders', 'Read-only: code review (in a terminal or as a handoff) may read files and git history, but not change, commit, push or post'],
  ['modify', 'Change files', 'Implementation: may edit files in the task folder; every command still asks you first'],
  ['publish', 'Publish', 'Push, open or merge pull requests, post comments. Off means those commands are denied outright'],
];

export function AiPermissions() {
  if (!connected().length) return null;
  const set = (provider, next) => async () => { try { apply(await api.aiPermissions(provider, next)); } catch (error) { toast(errorText(error)); } };
  return <Card badge="🔒" badgeClassName="ai" title="What each assistant may see and do" subtitle="Kept apart from routing: choosing an assistant never widens what it's allowed. Changing this stops any request still waiting.">
    {connected().map((provider) => {
      const permission = ai().permissions[provider] || { share: {}, terminal: {} };
      const terminal = permission.terminal || {};
      const canTerminal = ai().providers[provider].capabilities.terminal;
      // each level needs the one before it; turning one off turns off those after it
      const setLevel = (level, on) => {
        const order = TERMINAL_LEVELS.map(([key]) => key), index = order.indexOf(level);
        const next = Object.fromEntries(order.map((key, position) => [key, position < index ? !!terminal[key] || on : position === index ? on : on ? !!terminal[key] : false]));
        return set(provider, { ...permission, terminal: next });
      };
      return <div key={provider} className="ai-provider"><span><b>{NAME[provider]}</b></span><span />
        <div className="perm" style={{ gridColumn: '1 / -1' }}>
          <span className="muted small" style={{ width: '100%' }}>May see</span>
          {SHARE.map(([kind, label]) => <label key={kind} className="check"><input type="checkbox" checked={!!permission.share[kind]}
            onChange={set(provider, { ...permission, share: { ...permission.share, [kind]: !permission.share[kind] } })} />{label}</label>)}
          <span className="muted small" style={{ width: '100%' }}>In a terminal{canTerminal ? '' : ' (not possible with this connection)'}</span>
          {TERMINAL_LEVELS.map(([level, label, hint], index) => <label key={level} className="check" title={hint}>
            <input type="checkbox" disabled={!canTerminal || (index > 0 && !terminal[TERMINAL_LEVELS[index - 1][0]])} checked={!!terminal[level]} onChange={setLevel(level, !terminal[level])} />{label}</label>)}
        </div></div>;
    })}
  </Card>;
}

// ---------- handoff rules (lib/handoff-model.js): what happens after a stage returns a valid result ----------
const RULE_STAGES = [['any', 'any stage'], ['plan', 'plan'], ['implement', 'implement'], ['review', 'review']];
const OUTCOMES = [['any', 'any outcome'], ['done', 'done'], ['partial', 'partial'], ['blocked', 'blocked']];
const pick = (value, options, onChange) => <select className="field" value={value} onChange={(changeEvent) => onChange(changeEvent.target.value)}>{options.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>;

export function HandoffRules() {
  const [loaded, setLoaded] = useState(null);
  const [draft, setDraft] = useState(null);
  const [test, setTest] = useState({ stage: 'implement', outcome: 'done', checksPassed: true, project: '' });
  const [verdict, setVerdict] = useState('');
  useEffect(() => { api.handoffRules().then((data) => { setLoaded(data); setDraft(data.rules); }).catch((error) => toast(errorText(error))); }, []);
  if (!connected().length || !draft) return null;
  const change = (index, patch) => setDraft(draft.map((rule, position) => (position === index ? { ...rule, ...patch, when: { ...rule.when, ...patch.when }, then: { ...rule.then, ...patch.then } } : rule)));
  const move = (index, step) => { const next = [...draft]; [next[index], next[index + step]] = [next[index + step], next[index]]; setDraft(next); };
  const dirty = JSON.stringify(draft) !== JSON.stringify(loaded.rules);
  return <Card badge="↳" badgeClassName="ai" title="Handoff rules" subtitle="After a stage returns a valid result, the first matching rule decides what happens next">
    <p className="hint">Rules only act on results that passed the format check and didn't conflict with your changes. They pick the next stage; routing picks the assistant, and your permissions still apply, so a rule can't widen what anyone may do. After {loaded.maxAutomatic} automatic steps in a row, the next one waits for you. "Work on this" and the Plan / Implement / Review buttons always work by hand.</p>
    {draft.map((rule, index) => <div key={rule.id} className="ai-provider rule">
      <span><label className="check" style={{ marginBottom: 0 }}><input type="checkbox" checked={rule.enabled} onChange={() => change(index, { enabled: !rule.enabled })} /><b>{index + 1}.</b></label>
        <input className="field" value={rule.name} placeholder="Name" onChange={(changeEvent) => change(index, { name: changeEvent.target.value })} /></span>
      <span className="row" style={{ marginTop: 0 }}>
        <button className="btn tiny ghost" disabled={!index} onClick={() => move(index, -1)} aria-label="Move up">↑</button>
        <button className="btn tiny ghost" disabled={index === draft.length - 1} onClick={() => move(index, 1)} aria-label="Move down">↓</button>
        <button className="btn tiny ghost" onClick={() => setDraft(draft.filter((_rule, position) => position !== index))}>Remove</button></span>
      <div className="perm rule-when" style={{ gridColumn: '1 / -1' }}>
        <span>After</span>{pick(rule.when.stage, RULE_STAGES, (stage) => change(index, { when: { stage } }))}
        <span>with</span>{pick(rule.when.outcome, OUTCOMES, (outcome) => change(index, { when: { outcome } }))}
        {pick(rule.when.checks, [['any', 'whatever the checks'], ['all-passed', 'and every check passed']], (checks) => change(index, { when: { checks } }))}
        <input className="field" value={rule.when.project} placeholder="in any project" title="Words in the task's project name" onChange={(changeEvent) => change(index, { when: { project: changeEvent.target.value } })} />
        <span>then</span>{pick(rule.then.action === 'stop' ? 'stop' : rule.then.stage, [['stop', 'stop for me'], ['plan', 'plan'], ['implement', 'implement'], ['review', 'review']],
          (value) => change(index, { then: value === 'stop' ? { action: 'stop', stage: undefined, checkpoint: undefined } : { action: 'handoff', stage: value, checkpoint: rule.then.checkpoint ?? true } }))}
        {rule.then.action === 'handoff' && <label className="check"><input type="checkbox" checked={rule.then.checkpoint} onChange={() => change(index, { then: { checkpoint: !rule.then.checkpoint } })} />ask me first</label>}
      </div></div>)}
    <div className="row">
      <button className="btn tiny ghost" onClick={() => setDraft([...draft, { id: `rule-${Date.now().toString(36)}`, enabled: true, name: '', when: { stage: 'any', outcome: 'any', checks: 'any', project: '' }, then: { action: 'stop' } }])}>Add rule</button>
      <button className="btn tiny ghost" onClick={() => setDraft(loaded.defaults)}>Use the defaults</button>
      <span />
      {dirty && <button className="btn tiny ghost" onClick={() => setDraft(loaded.rules)}>Undo changes</button>}
      <BusyButton className="btn tiny primary" busy="Saving…" disabled={!dirty} onClick={async () => { const saved = await api.handoffSetRules(draft); setLoaded({ ...loaded, rules: saved.rules }); setDraft(saved.rules); toast('Rules saved'); }}>Save rules</BusyButton>
    </div>
    <div className="perm rule-when"><span className="muted small" style={{ width: '100%' }}>Try the saved rules:</span>
      <span>After</span>{pick(test.stage, RULE_STAGES.slice(1), (stage) => setTest({ ...test, stage }))}{pick(test.outcome, OUTCOMES.slice(1), (outcome) => setTest({ ...test, outcome }))}
      <label className="check"><input type="checkbox" checked={test.checksPassed} onChange={() => setTest({ ...test, checksPassed: !test.checksPassed })} />checks passed</label>
      <input className="field" value={test.project} placeholder="project name" onChange={(changeEvent) => setTest({ ...test, project: changeEvent.target.value })} />
      <button className="btn tiny" onClick={async () => setVerdict(await api.handoffTestRule(test))}>What happens?</button></div>
    {verdict && <p className="muted small">{verdict}</p>}
  </Card>;
}

// ---------- your own checks: what Workmate Desk runs itself before trusting "every check passed" ----------
export function HandoffChecks() {
  const [loaded, setLoaded] = useState(null);
  const [draft, setDraft] = useState(null);
  useEffect(() => { api.handoffRules().then((data) => { setLoaded(data); setDraft(data.checks || []); }).catch((error) => toast(errorText(error))); }, []);
  if (!connected().length || !draft) return null;
  const change = (index, patch) => setDraft(draft.map((check, position) => (position === index ? { ...check, ...patch } : check)));
  const dirty = JSON.stringify(draft) !== JSON.stringify(loaded.checks || []);
  return <Card badge="✓" badgeClassName="ai" title="Checks Workmate Desk runs" subtitle="After an implement stage returns, before any rule moves on">
    <p className="hint">An assistant's "every check passed" is its own claim. These commands are yours: Workmate Desk runs each one in the stage's work folder and goes by its exit code. A rule's "every check passed" then needs these to pass too, and the next stage is told their results. They run the code the assistant wrote, on this computer, through your shell. No assistant can add, change or skip one.</p>
    {draft.map((check, index) => <div key={index} className="perm rule-when">
      <input className="field" style={{ maxWidth: 160 }} value={check.name} placeholder="Name, e.g. Tests" onChange={(changeEvent) => change(index, { name: changeEvent.target.value })} />
      <input className="field" style={{ flex: 1, fontFamily: 'var(--mono, monospace)' }} value={check.command} placeholder="Command, e.g. npm test" spellCheck="false" onChange={(changeEvent) => change(index, { command: changeEvent.target.value })} />
      <button className="btn tiny ghost" onClick={() => setDraft(draft.filter((_check, position) => position !== index))}>Remove</button></div>)}
    {!draft.length && <p className="muted small">No checks yet: rules go by what the assistant reports.</p>}
    <div className="row">
      <button className="btn tiny ghost" disabled={draft.length >= (loaded.maxChecks || 10)} onClick={() => setDraft([...draft, { name: '', command: '' }])}>Add check</button>
      <span />
      {dirty && <button className="btn tiny ghost" onClick={() => setDraft(loaded.checks || [])}>Undo changes</button>}
      <BusyButton className="btn tiny primary" busy="Saving…" disabled={!dirty} onClick={async () => { const saved = await api.handoffSetChecks(draft); setLoaded({ ...loaded, checks: saved.checks }); setDraft(saved.checks); toast('Checks saved'); }}>Save checks</BusyButton>
    </div>
  </Card>;
}

// ---------- one task: which assistant "Work on this" opens ----------
export function TaskAssistant({ taskId }) {
  if (!ai()?.connected) return null;
  const override = ai().routing.overrides?.[taskId]?.implementation;
  const fallback = ai().routing.activities.implementation;
  const usable = connected().filter((provider) => ai().providers[provider].capabilities.terminal && ai().permissions[provider]?.terminal?.modify);
  const save = async (choice) => { try { apply(await api.aiOverride(taskId, 'implementation', choice)); } catch (error) { toast(errorText(error)); } };
  return <div className="row" style={{ marginTop: 6 }}>
    <label className="lbl inline">Assistant for this task
      <select className="field" value={override?.provider || ''} onChange={(changeEvent) => save(changeEvent.target.value ? { provider: changeEvent.target.value, model: '' } : null)}>
        <option value="">Default{fallback?.provider ? ` (${NAME[fallback.provider]})` : ''}</option>{usable.map((provider) => <option key={provider} value={provider}>{NAME[provider]}</option>)}</select></label>
    {override?.provider && <input className="field" style={{ width: 140 }} defaultValue={override.model} key={override.provider} placeholder="Default model" spellCheck="false"
      onBlur={(blurEvent) => blurEvent.target.value.trim() !== (override.model || '') && save({ provider: override.provider, model: blurEvent.target.value.trim() })} />}
  </div>;
}

// the assistant "Work on this" will open for a task, for the button's label
export function taskAssistantName(taskId) {
  const routing = ai()?.routing;
  const provider = routing?.overrides?.[taskId]?.implementation?.provider || routing?.activities?.implementation?.provider;
  return provider ? NAME[provider] : '';
}

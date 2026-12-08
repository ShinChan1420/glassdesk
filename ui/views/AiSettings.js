// Settings → AI assistants: which assistants are connected and signed in, which one handles each activity
// (with model, fallbacks and when it runs), and what each one may see and do. main.js checks every choice again.
import { useState } from 'react';
import { state, api, render, toast, errorText, isCancelledSignIn, Copy, BusyButton, SignInButton, WaitButton, classNames, icons, openLink, hasKind, tasksOn } from '../models/core';
import { Card, FoldCard, FoldListHead, useFolds } from './shared';
import { useLoad, useDraft } from '../models/hooks';

const IS_WINDOWS = typeof api.platform !== 'string' || api.platform === 'win32';
const PROVIDERS = ['claude', 'codex', 'copilot'];
const NAME = { claude: 'Claude', codex: 'Codex', copilot: 'Copilot', auto: 'Auto' };
const ExternalLink = ({ url, children }) => <a href="#" onClick={openLink(url)}>{children}</a>;
const ai = () => state.config.ai;
const connected = () => PROVIDERS.filter((provider) => ai().providers[provider]?.connected);
const apply = (config) => { state.config = config; render(); };

// a failed Connect says why; "not installed" and "not signed in" also open the matching steps
async function tryConnect(provider, request) {
  try { apply(await request()); state.aiHelp = { ...state.aiHelp, [provider]: null }; toast(`${NAME[provider]} connected`); } catch (error) {
    if (isCancelledSignIn(error)) return; // you chose Cancel or Try again
    const message = errorText(error);
    state.aiHelp = { ...state.aiHelp, [provider]: /not installed|ANT_MISSING/.test(message) ? 'install' : /not signed in/.test(message) ? 'signin' : null };
    render();
    if (message !== 'ANT_MISSING') toast(message);
  }
}

const STEPS = {
  claude: {
    install: <><li>Open a terminal and run the official installer from the <ExternalLink url="https://code.claude.com/docs">Claude Code docs</ExternalLink>: {IS_WINDOWS ? <>in <b>PowerShell</b>, <Copy>{'irm https://claude.ai/install.ps1 | iex'}</Copy></> : <Copy>{'curl -fsSL https://claude.ai/install.sh | bash'}</Copy>}. The Claude desktop app alone isn't enough.</li><li>Then sign in as below.</li></>,
    signin: <li>Open a new terminal, run <Copy>claude</Copy> and sign in once (or <Copy>{'claude auth login'}</Copy>).</li>,
  },
  codex: {
    install: <li>Install Codex from the <ExternalLink url="https://developers.openai.com/codex">Codex page</ExternalLink> (or run <Copy>{'npm install -g @openai/codex'}</Copy>).</li>,
    signin: <li>Open a new terminal, run <Copy>{'codex login'}</Copy> and sign in with your ChatGPT account.</li>,
  },
  copilot: {
    install: <li>Open a terminal and run <Copy>{'npm install -g @github/copilot'}</Copy> (needs <ExternalLink url="https://nodejs.org">Node.js</ExternalLink>).</li>,
    signin: <li>Run <Copy>{'copilot login'}</Copy> and sign in with the GitHub account that has Copilot.</li>,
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
        <WaitButton className="btn tiny" busy="Checking…" question="Still checking. Is it installed and signed in on this computer?" onClick={async () => apply(await api.aiRecheck(provider))}>Check again</WaitButton>
        <button className="btn tiny ghost" onClick={async () => apply(await api.aiDisconnect(provider))}>{info.mode === 'key' ? 'Remove key' : 'Stop using'}</button>
      </span>
      <span className="muted">{how}{info.version ? ` (${info.version})` : ''}. {SAFETY[provider]}{info.detail ? ` · ${info.detail}` : ''}</span>
      {info.ready === false && <ol className="steps muted">{STEPS[provider].signin}<li>Click <i>Check again</i>.</li></ol>}
    </div>;
  }
  return <div className="ai-provider">
    <span><b>{NAME[provider]}</b> <span className="chip gray">Not connected</span></span>
    <WaitButton className="btn tiny primary" busy="Checking…" question="Still checking. Is it installed and signed in on this computer?" onClick={() => tryConnect(provider, () => api.aiConnect(provider, { mode: provider === 'claude' ? 'claude-code' : 'cli' }))}>Connect</WaitButton>
    <span className="muted">{provider === 'claude' ? 'Reuses the Claude Code you use in a terminal, with its sign-in. No key needed.' : `Reuses your ${NAME[provider]} sign-in on this computer. No key needed.`}</span>
    {help && <ol className="steps muted">{help === 'install' && STEPS[provider].install}{STEPS[provider].signin}<li>Click <i>Connect</i> again.</li></ol>}
    {provider === 'claude' && <details className="help" style={{ gridColumn: '1 / -1' }}><summary>Other ways to connect Claude</summary>
      <div className="row"><span className="muted">Claude Platform account (pay-as-you-go API), signed in through the browser. Answers only: it can't work in a terminal.</span>
        <SignInButton className="btn ghost" onClick={() => tryConnect('claude', api.aiPlatform)}>Sign in with Claude Platform</SignInButton></div>
      {help === 'install' && state.aiHelp?.ant !== false && <p className="muted">Platform sign-in needs the <code>ant</code> CLI: download it from <ExternalLink url="https://github.com/anthropics/anthropic-cli/releases">anthropics/anthropic-cli releases</ExternalLink> and put it on your PATH.</p>}
      <label className="lbl">Or an API key from the <ExternalLink url="https://console.anthropic.com/settings/keys">Claude Console</ExternalLink><input className="field" id="ai-key" type="password" placeholder="sk-ant-…" spellCheck="false" /></label>
      <div className="row end"><WaitButton className="btn ghost" busy="Checking…" question="Still checking the key. Check your connection and the key." onClick={() => tryConnect('claude', () => api.aiConnect('claude', { mode: 'key', key: document.getElementById('ai-key').value.trim() }))}>Save key</WaitButton></div>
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
      <WaitButton className="btn primary" busy="Looking…" question="Still checking. Is it installed and signed in on this computer?" onClick={async () => {
        const result = await api.aiDetect();
        const added = PROVIDERS.filter((provider) => result.ai.providers[provider]?.connected && !ai().providers[provider]?.connected);
        apply(result);
        toast([added.length ? `Connected: ${added.map((provider) => NAME[provider]).join(', ')}` : 'Nothing new connected', ...(result.aiSkipped || []).map((entry) => entry.why)].join('. '));
      }}>Connect</WaitButton></div>}
    {PROVIDERS.map((provider) => <Provider key={provider} provider={provider} />)}
  </Card>;
}

// ---------- routing ----------
const blankSetting = (activity) => ({ provider: '', model: '', mode: ai().activities[activity].modes[0], fallbacks: [] });

function ModelField({ provider, value, onChange, id }) {
  const suggestions = ai().providerInfo[provider]?.modelSuggestions || [];
  return <><input aria-label="Model" className="field" list={`${id}-models`} value={value} placeholder="Default model" spellCheck="false" disabled={!provider} onChange={(changeEvent) => onChange(changeEvent.target.value)} />
    <datalist id={`${id}-models`}>{suggestions.map((model) => <option key={model} value={model} />)}</datalist></>;
}

const EFFORT_NAME = { none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra (delegates tasks)' };
// Codex says which levels each model takes; Claude and Copilot share one list
function EffortField({ provider, model, value, onChange, label }) {
  const info = ai().providerInfo[provider] || {};
  const levels = [...new Set([...(info.modelEfforts?.[model] || info.efforts || []), ...(value ? [value] : [])])];
  return <select aria-label={label} className="field" value={value || ''} disabled={!provider} onChange={(changeEvent) => onChange(changeEvent.target.value)}>
    <option value="">Default effort</option>{levels.map((level) => <option key={level} value={level}>{EFFORT_NAME[level] || level}</option>)}</select>;
}

// the handoff rules and checks: both cards load them, with one request between them
let handoffSettingsRequest = null;
const handoffSettings = () => (handoffSettingsRequest ||= api.handoffRules().finally(() => { handoffSettingsRequest = null; }));

// an activity shows only once you've connected what it works on: triage needs mail, planning and implementation
// need tasks, code review needs a code host
const ACTIVITY_NEEDS = { triage: 'email', planning: 'tasks', implementation: 'tasks', review: 'code' };
const activityAvailable = (activity) => !ACTIVITY_NEEDS[activity] || hasKind(ACTIVITY_NEEDS[activity]);
// an activity that can't run yet says what it needs and where to set it up: [what, settings tab, button]
const NEEDS_TEXT = { email: ['Connect a mail account', 'email', 'Set up email'], tasks: ['Connect Asana, Jira, monday.com or a code host', 'tasks', 'Set up tasks'], code: ['Connect GitHub, Bitbucket or Azure DevOps', 'code', 'Set up code'] };

// assistants resting right now: out of usage (until the limit resets) or after a failure
function Resting() {
  const until = ai().restingUntil || {}, why = ai().restingWhy || {};
  const resting = Object.entries(until).filter(([, time]) => time > Date.now());
  if (!resting.length) return null;
  return <ul className="problems">{resting.map(([provider, time]) => <li key={provider}>
    <b>{NAME[provider] || provider}</b> {why[provider] === 'quota' ? 'is out of usage' : 'failed and is resting'} until {new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}: routing skips it until then{why[provider] === 'quota' ? ', and uses a fallback you listed or, where you allowed it, any other assistant' : ''}.</li>)}</ul>;
}

export function AiRouting() {
  const saved = ai().routing;
  const [draft, setDraft, dirty] = useDraft(saved);
  const folds = useFolds();
  if (!connected().length) return null;
  const change = (activity, patch) => setDraft({ ...draft, activities: { ...draft.activities, [activity]: { ...(draft.activities[activity] || blankSetting(activity)), ...patch } } });
  const activities = Object.entries(ai().activities);
  const available = activities.filter(([activity]) => activityAvailable(activity)), unavailable = activities.filter(([activity]) => !activityAvailable(activity));
  return <Card badge={icons.swap} badgeClassName="ai" title="Routing" subtitle="Which assistant handles each activity, with which model, and who takes over if it fails">
    <p className="hint">A fallback is only ever one you list here, and only if it's allowed to see that activity's data below. An assistant that fails rests for 10 minutes; one that runs out of usage rests until its limit resets (as its own message says, else an hour). Every result says which assistant and model produced it, and why.</p>
    <FoldListHead title="Activities" ids={available.map(([activity]) => activity)} folds={folds} />
    {available.map(([activity, meta]) => {
      const setting = draft.activities[activity] || blankSetting(activity);
      const usable = connected().filter((provider) => meta.needs !== 'terminal' || ai().providers[provider].capabilities.terminal);
      const fallbackChoices = usable.filter((provider) => provider !== setting.provider && !setting.fallbacks.some((fallback) => fallback.provider === provider));
      const runs = meta.modes.length > 1 && setting.mode === 'auto' ? 'runs automatically' : 'when you ask';
      const then = setting.fallbacks.length ? `then ${setting.fallbacks.map((fallback) => NAME[fallback.provider]).join(', ')}` : 'no fallback';
      const auto = setting.provider === 'auto';
      const runsLine = <div className="rule-line"><span className="rule-label">Runs</span>
        {meta.modes.length > 1 ? <select aria-label={`${meta.label}: when it runs`} className="field" value={setting.mode} onChange={(changeEvent) => change(activity, { mode: changeEvent.target.value })}>
          <option value="auto">Automatically</option><option value="on-demand">When I ask</option></select> : <span className="rule-note">When you ask (the only way this one runs)</span>}</div>;
      return <FoldCard key={activity} id={activity} folds={folds} off={!setting.provider} title={meta.label}
        summary={!setting.provider ? 'Off: nothing runs for this' : auto ? `Any allowed assistant · ${runs}`
          : `${setting.model || 'Default model'}${setting.effort ? ` · ${EFFORT_NAME[setting.effort] || setting.effort} effort` : ''} · ${runs} · ${then}`}
        aside={<span className={classNames('chip', setting.provider ? 'purple' : 'gray')}>{setting.provider ? <>{icons.spark}{NAME[setting.provider]}</> : 'Off'}</span>}>
        <p className="fcard-note">{meta.needs === 'terminal' ? 'Opens in a terminal' : 'Answers in the app'} · sees {meta.data.join(' and ')}</p>
        <div className="rule-line"><span className="rule-label">Assistant</span>
          <select aria-label={`${meta.label}: assistant`} className="field" value={setting.provider} onChange={(changeEvent) => change(activity, { provider: changeEvent.target.value, model: '', effort: '' })}>
            <option value="">Off</option>{usable.length > 1 && <option value="auto">Auto (any allowed assistant)</option>}{usable.map((provider) => <option key={provider} value={provider}>{NAME[provider]}</option>)}</select></div>
        {auto && <>
          <p className="rule-note">Tries {usable.map((provider) => NAME[provider]).join(', then ')} in that order, and uses the first one that's signed in, not resting, and allowed to see {meta.data.join(' and ')}. Each uses its own default model and effort.</p>
          {runsLine}
        </>}
        {setting.provider && !auto && <>
          <div className="rule-line"><span className="rule-label">Model</span>
            <ModelField id={`route-${activity}`} provider={setting.provider} value={setting.model} onChange={(model) => change(activity, { model })} /></div>
          <div className="rule-line"><span className="rule-label">Effort</span>
            <EffortField label={`${meta.label}: effort`} provider={setting.provider} model={setting.model} value={setting.effort} onChange={(effort) => change(activity, { effort })} /></div>
          {runsLine}
          <div className="rule-line"><span className="rule-label">If it fails</span>
            {setting.fallbacks.map((fallback, index) => <span key={fallback.provider} className="chip gray">{index + 1}. {NAME[fallback.provider]}{fallback.model ? ` (${fallback.model})` : ''}
              <button className="chip-x" aria-label={`Remove ${NAME[fallback.provider]}`} onClick={() => change(activity, { fallbacks: setting.fallbacks.filter((other) => other !== fallback) })}>×</button></span>)}
            {fallbackChoices.length > 0 ? <select aria-label={`${meta.label}: add a fallback assistant`} className="field" value="" onChange={(changeEvent) => change(activity, { fallbacks: [...setting.fallbacks, { provider: changeEvent.target.value, model: '' }] })}>
              <option value="">{setting.fallbacks.length ? 'Then try…' : 'Try another assistant…'}</option>{fallbackChoices.map((provider) => <option key={provider} value={provider}>{NAME[provider]}</option>)}</select>
              : !setting.fallbacks.length && <span className="rule-note">No other assistant can do this</span>}</div>
          {usable.length > 1 && <label className="check fcard-check" title="Only when every assistant listed here is out of usage; never for other failures">
            <input type="checkbox" checked={setting.whenOut === 'any'} onChange={(changeEvent) => change(activity, { whenOut: changeEvent.target.checked ? 'any' : 'stop' })} />
            When they're all out of usage, use any other connected assistant allowed to see this data</label>}
        </>}
      </FoldCard>;
    })}
    {unavailable.map(([activity, meta]) => <div key={activity} className="fcard unavailable">
      <div className="fcard-top"><span className="fcard-toggle as-static"><span className="fcard-text"><span className="fcard-name">{meta.label}</span>
        <span className="fcard-sum">{NEEDS_TEXT[ACTIVITY_NEEDS[activity]][0]} first</span></span>
        <button className="btn tiny" onClick={() => { state.setupTab = NEEDS_TEXT[ACTIVITY_NEEDS[activity]][1]; render(); }}>{NEEDS_TEXT[ACTIVITY_NEEDS[activity]][2]}</button></span></div></div>)}
    {ai().problems?.length > 0 && <ul className="problems">{ai().problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>}
    <Resting />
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
  return <Card badge={icons.lock} badgeClassName="ai" title="What each assistant may see and do" subtitle="Kept apart from routing: choosing an assistant never widens what it's allowed. Changing this stops any request still waiting.">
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
          {SHARE.filter(([kind]) => hasKind(kind) || permission.share[kind]).map(([kind, label]) => <label key={kind} className="check"><input type="checkbox" checked={!!permission.share[kind]}
            onChange={set(provider, { ...permission, share: { ...permission.share, [kind]: !permission.share[kind] } })} />{label}</label>)}
          <span className="muted small" style={{ width: '100%' }}>In a terminal{canTerminal ? '' : ' (not possible with this connection)'}</span>
          {TERMINAL_LEVELS.map(([level, label, hint], index) => <label key={level} className="check" title={hint}>
            <input type="checkbox" disabled={!canTerminal || (index > 0 && !terminal[TERMINAL_LEVELS[index - 1][0]])} checked={!!terminal[level]} onChange={setLevel(level, !terminal[level])} />{label}</label>)}
        </div></div>;
    })}
  </Card>;
}

// ---------- handoff rules (lib/handoff-model.js): what happens after a stage returns a valid result ----------
const RULE_STAGES = [['any', 'any stage'], ['plan', 'Plan'], ['implement', 'Implement'], ['review', 'Review']];
const OUTCOMES = [['any', 'any outcome'], ['done', 'done'], ['partial', 'partial'], ['blocked', 'blocked']];
const pick = (value, options, onChange, label) => <select aria-label={label} className="field" value={value} onChange={(changeEvent) => onChange(changeEvent.target.value)}>{options.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>;

// one rule in words, e.g. "When the Plan stage comes back done, start the Implement stage after asking me."
const STAGE_NAME = { plan: 'Plan', implement: 'Implement', review: 'Review' };
function ruleSentence(rule) {
  const { stage, outcome, checks, project } = rule.when;
  const when = `When ${stage === 'any' ? 'any stage' : `the ${STAGE_NAME[stage]} stage`} comes back${outcome === 'any' ? '' : ` ${outcome}`}`
    + `${checks === 'all-passed' ? ' with every check passed' : ''}${project ? ` (in a project named like "${project}")` : ''}`;
  const then = rule.then.action === 'stop' ? 'stop and wait for me' : `start the ${STAGE_NAME[rule.then.stage]} stage${rule.then.checkpoint ? ' after asking me' : ' on its own'}`;
  return `${when}, ${then}.`;
}

export function HandoffRules() {
  const [loaded, setLoaded] = useLoad(handoffSettings);
  const [draft, setDraft, dirty] = useDraft(loaded ? loaded.rules : null);
  const [editing, setEditing] = useState(null);
  const [test, setTest] = useState({ stage: 'implement', outcome: 'done', checksPassed: true, project: '' });
  const [verdict, setVerdict] = useState('');
  if (!connected().length || !draft || !tasksOn()) return null; // handoffs work on tasks
  const change = (index, patch) => setDraft(draft.map((rule, position) => (position === index ? { ...rule, ...patch, when: { ...rule.when, ...patch.when }, then: { ...rule.then, ...patch.then } } : rule)));
  const move = (index, step) => { const next = [...draft]; [next[index], next[index + step]] = [next[index + step], next[index]]; setDraft(next); setEditing(null); };
  return <Card badge={icons.route} badgeClassName="ai" title="Handoff rules" subtitle="What happens after an assistant finishes one stage of a task">
    <p className="hint">Work on a task goes in stages: <b>Plan</b>, <b>Implement</b>, <b>Review</b>. When an assistant finishes a stage, these rules are read top to bottom and the first one that fits decides what's next: start another stage, or stop for you. Rules only choose the stage; which assistant does it comes from Routing, and nothing here can widen what an assistant may do. After {loaded.maxAutomatic} stages in a row without you, it always stops and asks.</p>
    <ol className="rule-list">{draft.map((rule, index) => <li key={rule.id} className={classNames('ctx-box', 'rule', !rule.enabled && 'off')}>
      <div className="row" style={{ marginTop: 0 }}>
        <label className="check" title={rule.enabled ? 'On' : 'Off'} style={{ marginBottom: 0 }}><input type="checkbox" checked={rule.enabled} onChange={() => change(index, { enabled: !rule.enabled })} /></label>
        <span className="rule-sentence">{ruleSentence(rule)}</span>
        <button className="btn tiny ghost" onClick={() => setEditing(editing === index ? null : index)}>{editing === index ? 'Done' : 'Edit'}</button>
        <button className="btn tiny ghost" disabled={!index} onClick={() => move(index, -1)} aria-label="Move up">↑</button>
        <button className="btn tiny ghost" disabled={index === draft.length - 1} onClick={() => move(index, 1)} aria-label="Move down">↓</button>
        <button className="btn tiny ghost" onClick={() => { setDraft(draft.filter((_rule, position) => position !== index)); setEditing(null); }}>Remove</button></div>
      {editing === index && <div className="perm rule-when">
        <span>When</span>{pick(rule.when.stage, RULE_STAGES, (stage) => change(index, { when: { stage } }), 'Stage')}
        <span>comes back</span>{pick(rule.when.outcome, OUTCOMES, (outcome) => change(index, { when: { outcome } }), 'Outcome')}
        {pick(rule.when.checks, [['any', 'whatever the checks'], ['all-passed', 'with every check passed']], (checks) => change(index, { when: { checks } }), 'Checks')}
        <input aria-label="Only for projects whose name contains" className="field" value={rule.when.project} placeholder="in any project" title="Only for tasks whose project name contains these words" onChange={(changeEvent) => change(index, { when: { project: changeEvent.target.value } })} />
        <span>then</span>{pick(rule.then.action === 'stop' ? 'stop' : rule.then.stage, [['stop', 'stop and wait for me'], ['plan', 'start Plan'], ['implement', 'start Implement'], ['review', 'start Review']],
          (value) => change(index, { then: value === 'stop' ? { action: 'stop', stage: undefined, checkpoint: undefined } : { action: 'handoff', stage: value, checkpoint: rule.then.checkpoint ?? true } }), 'Then')}
        {rule.then.action === 'handoff' && <label className="check"><input type="checkbox" checked={rule.then.checkpoint} onChange={() => change(index, { then: { checkpoint: !rule.then.checkpoint } })} />ask me first</label>}
        <input aria-label="Rule name" className="field" value={rule.name} placeholder="Name (optional)" onChange={(changeEvent) => change(index, { name: changeEvent.target.value })} />
      </div>}</li>)}</ol>
    <div className="row">
      <button className="btn tiny ghost" onClick={() => { setDraft([...draft, { id: `rule-${Date.now().toString(36)}`, enabled: true, name: '', when: { stage: 'any', outcome: 'any', checks: 'any', project: '' }, then: { action: 'stop' } }]); setEditing(draft.length); }}>Add rule</button>
      <button className="btn tiny ghost" onClick={() => { setDraft(loaded.defaults); setEditing(null); }}>Use the defaults</button>
      <span />
      {dirty && <button className="btn tiny ghost" onClick={() => { setDraft(loaded.rules); setEditing(null); }}>Undo changes</button>}
      <BusyButton className="btn tiny primary" busy="Saving…" disabled={!dirty} onClick={async () => { const saved = await api.handoffSetRules(draft); setLoaded({ ...loaded, rules: saved.rules }); setDraft(saved.rules); setEditing(null); toast('Rules saved'); }}>Save rules</BusyButton>
    </div>
    <div className="sub">Try your saved rules</div>
    <div className="perm rule-when">
      <span>If the</span>{pick(test.stage, RULE_STAGES.slice(1), (stage) => setTest({ ...test, stage }), 'Test: stage')}<span>stage came back</span>{pick(test.outcome, OUTCOMES.slice(1), (outcome) => setTest({ ...test, outcome }), 'Test: outcome')}
      <label className="check"><input type="checkbox" checked={test.checksPassed} onChange={() => setTest({ ...test, checksPassed: !test.checksPassed })} />with every check passed</label>
      <input aria-label="Test: project name" className="field" value={test.project} placeholder="in project (optional)" onChange={(changeEvent) => setTest({ ...test, project: changeEvent.target.value })} />
      <button className="btn tiny" onClick={async () => setVerdict(await api.handoffTestRule(test))}>What would happen?</button></div>
    {verdict && <p className="muted small">{verdict}</p>}
  </Card>;
}

// ---------- your own checks: what Workmate Desk runs itself before trusting "every check passed" ----------
export function HandoffChecks() {
  const [loaded, setLoaded] = useLoad(handoffSettings);
  const [draft, setDraft, dirty] = useDraft(loaded ? loaded.checks || [] : null);
  if (!connected().length || !draft || !tasksOn()) return null; // handoffs work on tasks
  const change = (index, patch) => setDraft(draft.map((check, position) => (position === index ? { ...check, ...patch } : check)));
  return <Card badge={icons.check} badgeClassName="ai" title="Checks Workmate Desk runs" subtitle="After an implement stage returns, before any rule moves on">
    <p className="hint">An assistant's "every check passed" is its own claim. These commands are yours: Workmate Desk runs each one in the stage's work folder and goes by its exit code. A rule's "every check passed" then needs these to pass too, and the next stage is told their results. They run the code the assistant wrote, on this computer, through your shell. No assistant can add, change or skip one.</p>
    {draft.map((check, index) => <div key={index} className="perm rule-when">
      <input aria-label="Check name" className="field" style={{ maxWidth: 160 }} value={check.name} placeholder="Name, e.g. Tests" onChange={(changeEvent) => change(index, { name: changeEvent.target.value })} />
      <input aria-label="Check command" className="field" style={{ flex: 1, fontFamily: 'var(--mono, monospace)' }} value={check.command} placeholder="Command, e.g. npm test" spellCheck="false" onChange={(changeEvent) => change(index, { command: changeEvent.target.value })} />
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
    {override?.provider && <input aria-label="Model for this task" className="field" style={{ width: 140 }} defaultValue={override.model} key={override.provider} placeholder="Default model" spellCheck="false"
      onBlur={(blurEvent) => blurEvent.target.value.trim() !== (override.model || '') && save({ provider: override.provider, model: blurEvent.target.value.trim() })} />}
  </div>;
}

// the assistant "Work on this" will open for a task, for the button's label
export function taskAssistantName(taskId) {
  const routing = ai()?.routing;
  const provider = routing?.overrides?.[taskId]?.implementation?.provider || routing?.activities?.implementation?.provider;
  return provider ? NAME[provider] : '';
}

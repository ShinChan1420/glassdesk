// First-run setup as a linear wizard: every step and what it connects on the left, the current step's settings on the
// right, Back / Skip / Next at the bottom. Only mail is required; every other step can be skipped and done later in
// Settings. The step you reached is remembered, so closing the app mid-way picks up where you were.
import { useEffect, useRef, useState } from 'react';
import { state, store, render, classNames, icons } from '../models/core';
import { leaveSetup } from '../controllers/data';
import { AiAssistants } from './AiSettings';
import { Accounts, Asana, Jira, Salesforce, GitHub, Bitbucket, AzureDevOps, Everhour, McpConnection, importTeamSetup } from './Setup';

const config = () => state.config;
const connected = {
  gmail: () => config().accounts.some((account) => account.provider === 'google'),
  outlook: () => config().accounts.some((account) => account.provider === 'microsoft'),
  asana: () => !!config().asana?.connected,
  jira: () => !!config().jira?.connected,
  salesforce: () => !!config().salesforce?.connected,
  github: () => !!config().github?.connected,
  bitbucket: () => !!config().bitbucket?.connected,
  azure: () => !!config().azure?.connected,
  everhour: () => !!config().everhour?.connected,
  assistants: () => !!config().ai?.connected,
  claudeCode: () => !!config().mcp?.enabled,
};

// each step: what it's for, its parts (shown under it in the tree), and the cards that set them up
const STEPS = [
  { id: 'mail', title: 'Mail', required: true, intro: 'Setup takes about 10 minutes and you only do it once; every key stays on this computer, encrypted by your operating system. Start with at least one mailbox: add as many Gmail and Outlook accounts as you like, and they all land in one inbox.',
    items: [['gmail', 'Gmail'], ['outlook', 'Outlook']], cards: () => <Accounts /> },
  { id: 'tasks', title: 'Tasks', intro: 'Where your work is tracked. Each one is optional.',
    items: [['asana', 'Asana'], ['jira', 'Jira'], ['salesforce', 'Salesforce cases']], cards: () => <><Asana /><Jira /><Salesforce /></> },
  { id: 'code', title: 'Code', intro: 'Pull requests, pipelines and issues. Each one is optional.',
    items: [['github', 'GitHub'], ['bitbucket', 'Bitbucket'], ['azure', 'Azure DevOps']], cards: () => <><GitHub /><Bitbucket /><AzureDevOps /></> },
  { id: 'time', title: 'Time tracking', intro: 'Start and stop Everhour timers from tasks, the widget and the dock. Optional.',
    items: [['everhour', 'Everhour']], cards: () => <Everhour /> },
  { id: 'ai', title: 'AI assistants', intro: 'Assistants read new mail and help plan, implement and review. Workmate Desk reuses the Claude Code, Codex or Copilot already signed in on this computer. Optional.',
    items: [['assistants', 'Claude, Codex, Copilot'], ['claudeCode', 'Claude Code connection']], cards: () => <><AiAssistants /><McpConnection /></> },
  { id: 'finish', title: 'Finish', intro: 'You can change all of this later under Settings.', items: [], cards: () => <Summary /> },
];
const indexOf = (id) => Math.max(0, STEPS.findIndex((step) => step.id === id));
const stepDone = (step) => (step.required ? step.items.some(([item]) => connected[item]()) : true);
const anyConnected = (step) => step.items.some(([item]) => connected[item]());

function go(index) {
  const step = STEPS[Math.max(0, Math.min(STEPS.length - 1, index))];
  store.set('setupStep', step.id);
  store.set('setupFurthest', STEPS[Math.max(indexOf(store.get('setupFurthest')), indexOf(step.id))].id);
  render();
}

function Summary() {
  return <div className="card glass"><div className="wizard-summary">
    {STEPS.filter((step) => step.items.length).map((step) => <div key={step.id}><b>{step.title}</b>
      <ul>{step.items.map(([item, label]) => <li key={item} className={connected[item]() ? 'on' : ''}>{connected[item]() ? icons.check : <span className="dot" />}{label}<span className="muted small">{connected[item]() ? 'Connected' : step.required ? 'Required' : 'Not set up'}</span></li>)}</ul></div>)}
  </div></div>;
}

// When setup opens: a team setup file, if you have one, fills in the company's app registrations so you only sign in.
// Asked once, for 5 seconds; the sidebar link does the same afterwards.
const PROMPT_SECONDS = 5;
function TeamPrompt() {
  const [open, setOpen] = useState(() => !store.get('teamPromptSeen') && !(state.teamImports > 0));
  useEffect(() => {
    if (!open) return undefined;
    store.set('teamPromptSeen', true);
    const timer = setTimeout(() => setOpen(false), PROMPT_SECONDS * 1000);
    return () => clearTimeout(timer);
  }, [open]);
  if (!open) return null;
  return <div className="wizard-prompt glass" role="dialog" aria-label="Team setup file">
    <div><b>Got a team setup file?</b><p className="muted small">If IT or a colleague set up Workmate Desk already, import their file: it fills in the Google, Microsoft, Salesforce and Jira details, so you only sign in.</p></div>
    <div className="row end" style={{ marginTop: 0 }}>
      <button className="btn ghost tiny" onClick={() => setOpen(false)}>Not now</button>
      <button className="btn primary tiny" onClick={async () => { setOpen(false); await importTeamSetup(); }}>Import</button>
    </div>
    <span className="wizard-prompt-timer" style={{ animationDuration: `${PROMPT_SECONDS}s` }} />
  </div>;
}

function StepTree({ current, furthest }) {
  return <nav className="wizard-tree" aria-label="Setup steps"><ol>
    {STEPS.map((step, index) => {
      const reachable = index <= furthest, done = index < current && stepDone(step);
      return <li key={step.id} className={classNames(index === current && 'current', done && 'done', !reachable && 'locked')}>
        <button className="wizard-step" disabled={!reachable} onClick={() => go(index)} aria-current={index === current ? 'step' : undefined}>
          <span className="wizard-number">{done ? icons.check : index + 1}</span>
          <span className="wizard-title">{step.title}{step.required && <span className="wizard-required">Required</span>}</span>
        </button>
        {step.items.length > 0 && <ul className="wizard-items">{step.items.map(([item, label]) =>
          <li key={item} className={connected[item]() ? 'on' : ''}><span className="dot" />{label}</li>)}</ul>}
      </li>;
    })}
  </ol></nav>;
}

export default function SetupWizard() {
  const current = indexOf(store.get('setupStep')), furthest = Math.max(current, indexOf(store.get('setupFurthest')));
  const step = STEPS[current], last = current === STEPS.length - 1;
  const body = useRef(null);
  useEffect(() => { body.current?.scrollTo({ top: 0 }); }, [current]);
  const blocked = step.required && !stepDone(step);
  return <section className="wizard">
    <aside className="wizard-side glass">
      <div className="wizard-brand"><div className="app-icon">{icons.spark}</div><div><b>Workmate Desk</b><span className="muted small">Setup</span></div></div>
      <StepTree current={current} furthest={furthest} />
      <button className="link-btn wizard-team" onClick={importTeamSetup}>Import a team setup file</button>
    </aside>
    <TeamPrompt />
    <div className="wizard-main">
      <header className="wizard-head"><span className="muted small">Step {current + 1} of {STEPS.length}</span><h1>{step.title}</h1><p>{step.intro}</p></header>
      <div className="wizard-body" ref={body} key={`${step.id}-${state.teamImports || 0}`}>{step.cards()}</div>
      <footer className="wizard-foot">
        <button className="btn ghost" disabled={current === 0} onClick={() => go(current - 1)}>Back</button>
        <span className="muted small">{blocked ? 'Connect a Gmail or Outlook account to go on.' : ''}</span>
        {!last && !step.required && !anyConnected(step) && <button className="btn ghost" onClick={() => go(current + 1)}>Skip</button>}
        {last ? <button className="btn primary" disabled={!stepDone(STEPS[indexOf('mail')])} onClick={leaveSetup}>Open Workmate Desk</button>
          : <button className="btn primary" disabled={blocked} onClick={() => go(current + 1)}>Next</button>}
      </footer>
    </div>
  </section>;
}

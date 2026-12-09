// First-run setup as a linear wizard: every step and what it connects on the left, the current step on the right,
// Back / Skip / Next at the bottom. Each step asks you to choose one thing first (which email, which task tool…),
// shows only that one's setup, and once it's connected asks whether you'd like to add another. Only mail is
// required; every other step can be skipped and done later in Settings. The step you reached is remembered.
import { useEffect, useRef, useState } from 'react';
import { state, shownAddress, store, render, classNames, icons } from '../models/core';
import { leaveSetup } from '../controllers/data';
import { AiAssistants } from './AiSettings';
import { Accounts, Asana, Jira, Monday, Salesforce, GitHub, Bitbucket, AzureDevOps, Everhour, McpConnection, importTeamSetup } from './Setup';

const config = () => state.config;
const mailboxes = (provider) => config().accounts.filter((account) => account.provider === provider);
const assistant = (provider) => config().ai?.providers?.[provider];

// What each option is, how many of it are connected, who it's connected as, and the card that sets it up
const OPTIONS = {
  gmail: { label: 'Gmail', badge: 'G', blurb: 'Google Workspace or a personal Gmail', count: () => mailboxes('google').length, who: () => mailboxes('google').map((account) => shownAddress(account.email)), card: () => <Accounts only="google" /> },
  outlook: { label: 'Outlook', badge: 'O', blurb: 'Outlook or Microsoft 365', count: () => mailboxes('microsoft').length, who: () => mailboxes('microsoft').map((account) => shownAddress(account.email)), card: () => <Accounts only="microsoft" /> },
  asana: { label: 'Asana', badge: 'A', blurb: 'Tasks and boards', count: () => +!!config().asana?.connected, who: () => [config().asana?.user?.name].filter(Boolean), card: () => <Asana /> },
  jira: { label: 'Jira', badge: 'J', blurb: 'Jira Cloud issues', count: () => +!!config().jira?.connected, who: () => [config().jira?.site].filter(Boolean), card: () => <Jira /> },
  monday: { label: 'monday.com', badge: 'M', blurb: 'Items on your monday.com boards', count: () => +!!config().monday?.connected, who: () => [config().monday?.user?.name].filter(Boolean), card: () => <Monday /> },
  salesforce: { label: 'Salesforce', badge: 'SF', blurb: 'Your open cases', count: () => +!!config().salesforce?.connected, who: () => [config().salesforce?.user?.name].filter(Boolean), card: () => <Salesforce /> },
  github: { label: 'GitHub', badge: 'GH', blurb: 'Pull requests, Actions and issues', count: () => +!!config().github?.connected, who: () => [config().github?.user?.login].filter(Boolean), card: () => <GitHub /> },
  bitbucket: { label: 'Bitbucket', badge: 'BB', blurb: 'Pull requests and Pipelines', count: () => +!!config().bitbucket?.connected, who: () => [config().bitbucket?.user?.name].filter(Boolean), card: () => <Bitbucket /> },
  azure: { label: 'Azure DevOps', badge: 'AZ', blurb: 'Pull requests, pipelines and Boards', count: () => +!!config().azure?.connected, who: () => [config().azure?.org].filter(Boolean), card: () => <AzureDevOps /> },
  everhour: { label: 'Everhour', badge: 'EH', blurb: 'Timers on tasks, the widget and the dock', count: () => +!!config().everhour?.connected, who: () => [config().everhour?.user?.name].filter(Boolean), card: () => <Everhour /> },
  claude: { label: 'Claude', badge: 'C', blurb: 'Claude Code on this computer, or an API key', count: () => +!!assistant('claude')?.connected, who: () => [], card: () => <AiAssistants only="claude" /> },
  codex: { label: 'Codex', badge: 'CX', blurb: 'The Codex CLI, signed in with ChatGPT', count: () => +!!assistant('codex')?.connected, who: () => [], card: () => <AiAssistants only="codex" /> },
  copilot: { label: 'Copilot', badge: 'CP', blurb: 'The GitHub Copilot CLI', count: () => +!!assistant('copilot')?.connected, who: () => [], card: () => <AiAssistants only="copilot" /> },
  claudeCode: { label: 'Claude Code connection', badge: 'MCP', blurb: 'Let Claude Code read your day, tasks and mail', count: () => +!!config().mcp?.enabled, who: () => [], card: () => <McpConnection /> },
};

const STEPS = [
  { id: 'mail', title: 'Mail', required: true, noun: 'email', question: 'Which email do you want to add?',
    intro: 'Setup takes about 10 minutes and you only do it once; every key stays on this computer, encrypted by your operating system. Start with a mailbox: you can add as many as you like, Gmail and Outlook together in one inbox.',
    options: ['gmail', 'outlook'] },
  { id: 'tasks', title: 'Tasks', noun: 'task tool', question: 'Which task tool do you use?', intro: 'Where your work is tracked. Optional: skip it if you don\'t use one.', options: ['asana', 'jira', 'monday', 'salesforce'] },
  { id: 'code', title: 'Code', noun: 'code host', question: 'Where is your code?', intro: 'Pull requests, pipelines and issues. Optional.', options: ['github', 'bitbucket', 'azure'] },
  { id: 'time', title: 'Time tracking', noun: 'time tracker', question: 'Do you track time in Everhour?', intro: 'Start and stop timers from tasks, the widget and the dock. Optional.', options: ['everhour'] },
  { id: 'ai', title: 'AI assistants', noun: 'assistant', question: 'Which assistant do you want to use?', intro: 'Assistants read new mail and help plan, implement and review. Workmate Desk reuses the ones already signed in on this computer. Optional.', options: ['claude', 'codex', 'copilot', 'claudeCode'] },
  { id: 'finish', title: 'Finish', intro: 'You can change all of this later under Settings.', options: [] },
];
const indexOf = (id) => Math.max(0, STEPS.findIndex((step) => step.id === id));
const connectedCount = (step) => step.options.reduce((sum, option) => sum + OPTIONS[option].count(), 0);
const stepDone = (step) => (step.required ? connectedCount(step) > 0 : true);

function go(index) {
  const step = STEPS[Math.max(0, Math.min(STEPS.length - 1, index))];
  store.set('setupStep', step.id);
  store.set('setupFurthest', STEPS[Math.max(indexOf(store.get('setupFurthest')), indexOf(step.id))].id);
  render();
}

// One step: choose one → set it up → "added; would you like to add another?"
function ChoiceStep({ step, onContinue }) {
  const [chosen, setChosen] = useState(null); // the option being set up
  const [baseline, setBaseline] = useState(0); // how many of it were connected when you chose it
  const [added, setAdded] = useState(null); // the option just connected
  const option = chosen && OPTIONS[chosen];
  useEffect(() => { if (option && option.count() > baseline) { setAdded(chosen); setChosen(null); } });
  const choose = (id) => { setAdded(null); setBaseline(OPTIONS[id].count()); setChosen(id); };
  const done = step.options.filter((id) => OPTIONS[id].count() > 0);
  const single = step.options.length === 1;

  if (option) {
    return <>
      <button className="link-btn wizard-back" onClick={() => setChosen(null)}>{single ? '← Back' : `← Choose a different ${step.noun}`}</button>
      {option.card()}
    </>;
  }
  const anotherQuestion = single ? `Add another ${OPTIONS[step.options[0]].label} account?` : `Would you like to add another ${step.noun}?`;
  return <div className="wizard-choice">
    {added && <div className="wizard-added glass">{icons.check}<div><b>{OPTIONS[added].label} added{OPTIONS[added].who().length ? `: ${OPTIONS[added].who().slice(-1)[0]}` : ''}</b>
      <span className="muted small">{anotherQuestion}</span></div>
      <div className="row" style={{ marginTop: 0 }}><button className="btn ghost" onClick={() => setAdded(null)}>Add another</button><button className="btn primary" onClick={onContinue}>Continue</button></div></div>}
    {!added && <>
      <h2 className="wizard-question">{done.length ? anotherQuestion : step.question}</h2>
      {done.length > 0 && <p className="muted small">Added so far: {done.map((id) => `${OPTIONS[id].label}${OPTIONS[id].who().length ? ` (${OPTIONS[id].who().join(', ')})` : ''}`).join(' · ')}</p>}
      <div className="wizard-tiles">{step.options.map((id) => { const tile = OPTIONS[id], count = tile.count(); return (
        <button key={id} className={classNames('wizard-tile glass', count && 'on')} onClick={() => choose(id)}>
          <span className="wizard-tile-badge">{tile.badge}</span>
          <span className="wizard-tile-text"><b>{tile.label}</b><span className="muted small">{tile.blurb}</span></span>
          {count > 0 && <span className="chip green">{id === 'gmail' || id === 'outlook' ? `${count} added` : 'Connected'}</span>}
        </button>); })}</div>
      {done.length > 0 && <div className="row end"><button className="btn primary" onClick={onContinue}>No, continue</button></div>}
    </>}
  </div>;
}

function Summary() {
  return <div className="card glass"><div className="wizard-summary">
    {STEPS.filter((step) => step.options.length).map((step) => <div key={step.id}><b>{step.title}</b>
      <ul>{step.options.map((id) => { const option = OPTIONS[id], on = option.count() > 0; return <li key={id} className={on ? 'on' : ''}>{on ? icons.check : <span className="dot" />}{option.label}<span className="muted small">{on ? (option.who().join(', ') || 'Connected') : step.required ? 'Required' : 'Not set up'}</span></li>; })}</ul></div>)}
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
        {step.options.length > 0 && <ul className="wizard-items">{step.options.map((id) =>
          <li key={id} className={OPTIONS[id].count() ? 'on' : ''}><span className="dot" />{OPTIONS[id].label}</li>)}</ul>}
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
      <div className="wizard-body" ref={body} key={`${step.id}-${state.teamImports || 0}`}>
        {last ? <Summary /> : <ChoiceStep step={step} onContinue={() => go(current + 1)} />}
      </div>
      <footer className="wizard-foot">
        <button className="btn ghost" disabled={current === 0} onClick={() => go(current - 1)}>Back</button>
        <span className="muted small">{blocked ? 'Add a Gmail or Outlook account to go on.' : ''}</span>
        {!last && !step.required && connectedCount(step) === 0 && <button className="btn ghost" onClick={() => go(current + 1)}>Skip</button>}
        {last ? <button className="btn primary" disabled={!stepDone(STEPS[indexOf('mail')])} onClick={leaveSetup}>Open Workmate Desk</button>
          : <button className="btn primary" disabled={blocked} onClick={() => go(current + 1)}>Next</button>}
      </footer>
    </div>
  </section>;
}

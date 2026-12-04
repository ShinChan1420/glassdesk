import { useEffect, useRef, useState } from 'react';
import { state, api, render, store, toast, errorText, BusyButton, classNames, icons, providerName, openLink } from '../lib/core';
import { leaveSetup, setTheme, applyTheme, setMuted, rescore, contrast as contrastOf, parseColor } from '../lib/data';
import { DEFAULT_TEMPLATES, taskTemplates, taskActions, forgetHost, HOST_NAME, connectedHosts, CODE_DAYS, RUN_COUNTS, codeDays, runsPerSource, watched, setWatched, codeSources } from '../lib/code';
import { milestoneBoards, setMilestoneBoards, asanaProjects } from '../lib/milestones';

const IS_WINDOWS = typeof api.platform !== 'string' || api.platform === 'win32'; // the sample app in a browser counts as Windows

const fieldValue = (id) => document.getElementById(id).value; // setup fields are uncontrolled: read when you click
const ExternalLink = ({ url, children }) => <a href="#" onClick={openLink(url)}>{children}</a>;
const connect = (connectRequest) => async () => { state.config = await connectRequest(); render(); };

const BACKGROUND_CHOICES = [['aurora', 'Aurora'], ['morandi', 'Morandi'], ['mist', 'Mist'], ['graphite', 'Graphite'],['picture', 'Your picture']];

function Card({ badge, badgeClassName, title, subtitle, status, children }) {
  return <div className="card glass">
    <div className="card-head"><span className={classNames('badge', badgeClassName)}>{badge}</span><div><h2>{title}</h2><p>{subtitle}</p></div>{status}</div>
    {children}
  </div>;
}
const Status = ({ on: connected, off: offLabel = 'Optional', label = 'Connected' }) => (connected ? <span className="status ok">{label}</span> : <span className="status">{offLabel}</span>);

function Appearance() {
  const theme = state.ui.theme || { bg: 'aurora', mode: 'system', dim: 35 };
  const pickPicture = async () => {
    try {
      const wallpaperResult = await api.pickWallpaper();
      if (!wallpaperResult) return; // cancelled
      state.pic = wallpaperResult.url; state.ui = wallpaperResult.ui; applyTheme(); render();
    } catch (error) { toast(errorText(error)); }
  };
  return <Card badge={icons.spark} badgeClassName="look" title="Appearance" subtitle="Background and light or dark mode. Changes apply straight away.">
    <div className="swatches">{BACKGROUND_CHOICES.map(([backgroundId, backgroundLabel]) => <button key={backgroundId} className={classNames('swatch', theme.bg === backgroundId && 'on')} onClick={backgroundId === 'picture' && !state.pic ? pickPicture : () => setTheme({ bg: backgroundId })}>
      <span className={`sw-prev sw-${backgroundId}`} style={backgroundId === 'picture' && state.pic ? { backgroundImage: `url('${state.pic}')` } : undefined}>{backgroundId === 'picture' && !state.pic ? '+' : ''}</span><span>{backgroundLabel}</span></button>)}</div>
    {theme.bg === 'picture' && state.pic && <div className="row"><label className="lbl inline">Dim the picture<input type="range" id="pic-dim" min="0" max="80" defaultValue={theme.dim}
      onInput={(inputEvent) => document.documentElement.style.setProperty('--dim', String(inputEvent.target.value / 100))} onChange={(changeEvent) => setTheme({ dim: +changeEvent.target.value })} /></label>
      <button className="btn ghost tiny" onClick={pickPicture}>Choose another picture</button></div>}
    <div className="row"><label className="lbl inline">Panels<input type="range" min="40" max="100" defaultValue={theme.glass ?? 82} title="See-through to solid"
      onInput={(inputEvent) => document.documentElement.style.setProperty('--glass-alpha', String(inputEvent.target.value / 100))} onChange={(changeEvent) => setTheme({ glass: +changeEvent.target.value })} /></label>
      <span className="muted">See-through ← → Solid. Solid keeps text the same on any background.</span></div>
    <TextColour theme={theme} />
    <div className="row"><span className="muted">Mode</span><div className="seg mini">{[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(([mode, modeLabel]) => <button key={mode} className={theme.mode === mode ? 'on' : ''} onClick={() => setTheme({ mode })}>{modeLabel}</button>)}</div></div>
  </Card>;
}

// WCAG contrast between the chosen text colour and the panel colour of the current mode
const contrast = (firstHex, secondHex) => contrastOf(parseColor(firstHex), parseColor(secondHex));
const TEXT_PRESETS = [['#1d1d1f', 'Black'], ['#3a3a3c', 'Graphite'], ['#1c3d6e', 'Navy'], ['#f5f5f7', 'White'], ['#ffe9a8', 'Cream']];

function TextColour({ theme }) {
  const dark = theme.mode === 'dark' || (theme.mode !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const ratio = theme.text ? contrast(theme.text, dark ? '#22222a' : '#ffffff') : 21;
  // panels switch to whichever of light or dark makes the chosen colour easier to read
  const pick = (hex) => setTheme({ text: hex, mode: contrast(hex, '#ffffff') >= contrast(hex, '#22222a') ? 'light' : 'dark' });
  return <div className="row"><span className="muted">Text</span>
    <div className="text-swatches">
      <button className={classNames('text-swatch auto', !theme.text && 'on')} onClick={() => setTheme({ text: '' })} title="Dark text in Light mode, light text in Dark mode">Auto</button>
      {TEXT_PRESETS.map(([hex, name]) => <button key={hex} className={classNames('text-swatch', theme.text === hex && 'on')} style={{ background: hex }} title={name} aria-label={`${name} text`} onClick={() => pick(hex)} />)}
      <input type="color" value={theme.text || (dark ? '#f5f5f7' : '#1d1d1f')} title="Any colour" aria-label="Pick any text colour" onChange={(changeEvent) => pick(changeEvent.target.value)} />
      {ratio < 4.5 && <span className="contrast-warn">Hard to read on {dark ? 'dark' : 'light'} panels. Switch Mode below, or pick another colour.</span>}
    </div></div>;
}

function Accounts() {
  const googleConfig = state.config.google, microsoftConfig = state.config.microsoft, list = state.config.accounts;
  const remove = async (id) => {
    state.config = await api.accountRemove(id);
    state.emails = state.emails.filter((email) => email.accountId !== id); delete state.mailNext[id];
    if (state.accountFilter === id) state.accountFilter = '';
    rescore(); render();
  };
  return <Card badge="✉" badgeClassName="g" title="Mail accounts" subtitle="Gmail and Outlook in one inbox, as many accounts as you like. Calendar comes from your first Gmail account."
    status={list.length ? <span className="status ok">{list.length} connected</span> : <span className="status">Required</span>}>
    {list.map((account) => <div key={account.id} className="row acct-row"><span><span className={classNames('src', account.provider)}>{providerName(account.provider)}</span> <b>{account.email}</b>
      {account.needsReconnect ? <span className="chip red">Sign-in expired</span> : !account.canModify ? <span className="chip orange">Reconnect to mark mail read</span> : null}</span>
      <span className="acct-btns"><BusyButton className="btn ghost tiny" busy="Waiting for browser…" onClick={connect(() => api.accountReconnect(account.id))}>Reconnect</BusyButton><button className="btn ghost tiny" onClick={() => remove(account.id)}>Disconnect</button></span></div>)}

    <div className="sub">Add a Gmail account</div>
    <details className="help" open={!(state.fromSettings || googleConfig.hasSecret)}><summary>Step by step: get a Google client ID (about 5 minutes, once per company)</summary>
      <p className="hint">Already have one? If a colleague or your IT admin set Workmate Desk up before, ask them for the client ID and secret and jump to step 6. One pair works for the whole company.</p>
      <ol className="steps">
        <li>Sign in to <ExternalLink url="https://console.cloud.google.com/projectcreate">Google Cloud Console</ExternalLink> with your work Google account and create a project. Any name works, for example <i>Workmate Desk</i>.</li>
        <li>Turn on the two APIs Workmate Desk uses. Open <ExternalLink url="https://console.cloud.google.com/apis/library/gmail.googleapis.com">Gmail API</ExternalLink> and click <b>Enable</b>, then open <ExternalLink url="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com">Google Calendar API</ExternalLink> and click <b>Enable</b>.</li>
        <li>Open <ExternalLink url="https://console.cloud.google.com/auth/overview">Google Auth Platform</ExternalLink> and click <b>Get started</b>. Enter <i>Workmate Desk</i> as the app name and your email as the support email. For <b>Audience</b> choose <b>Internal</b>, so only people in your Workspace can use it and Google doesn't need to review it. (Personal Gmail can't pick Internal: choose External, then add your own address under Audience → Test users.)</li>
        <li>Go to <ExternalLink url="https://console.cloud.google.com/auth/clients/create">Clients → Create client</ExternalLink>. Set <b>Application type</b> to <b>Desktop app</b>, name it <i>Workmate Desk</i> and click <b>Create</b>.</li>
        <li>A box shows the <b>Client ID</b> (ends in <code>.apps.googleusercontent.com</code>) and the <b>Client secret</b> (starts with <code>GOCSPX-</code>). Copy both.</li>
        <li>Paste them below and click <b>Sign in with Google</b>. Your browser opens: pick your account and click <b>Allow</b>. If Google warns the app isn't verified, that's your own app: click <b>Advanced</b>, then <b>Go to Workmate Desk</b>.</li>
        <li>Come back here. The account appears in the list above. Repeat step 6 for each extra Gmail account.</li>
      </ol>
      <p className="hint">Older Google Cloud screens call steps 3 and 4 <i>OAuth consent screen</i> and <i>Credentials → Create credentials → OAuth client ID</i>.</p></details>
    <label className="lbl">Client ID<input className="field" id="g-id" defaultValue={googleConfig.clientId} placeholder="1234-abc.apps.googleusercontent.com" spellCheck="false" /></label>
    <label className="lbl">Client secret<input className="field" id="g-secret" type="password" placeholder={googleConfig.hasSecret ? 'Saved (leave blank to keep)' : 'GOCSPX-…'} spellCheck="false" /></label>
    <div className="row end"><BusyButton className="btn primary" busy="Waiting for browser…" onClick={connect(() => api.googleConnect(fieldValue('g-id'), fieldValue('g-secret')))}>Sign in with Google</BusyButton></div>

    <div className="sub">Add an Outlook / Microsoft 365 account</div>
    <details className="help" open={!microsoftConfig.clientId}><summary>Step by step: register Workmate Desk with Microsoft (about 5 minutes, once per company)</summary>
      <p className="hint">Your IT admin may already have done this: ask for the application (client) ID and directory (tenant) ID and jump to step 5.</p>
      <ol className="steps">
        <li>Open <ExternalLink url="https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade">Microsoft Entra admin center → App registrations</ExternalLink> and click <b>New registration</b>. Name it <i>Workmate Desk</i>.</li>
        <li>Under <b>Supported account types</b> pick <b>Accounts in this organizational directory only</b>. Under <b>Redirect URI</b> pick <b>Public client/native (mobile &amp; desktop)</b> and enter <code>http://localhost</code>. Click <b>Register</b>.</li>
        <li>Open <b>API permissions</b> → <b>Add a permission</b> → <b>Microsoft Graph</b> → <b>Delegated permissions</b>, tick <b>Mail.ReadWrite</b>, <b>User.Read</b> and <b>offline_access</b>, and click <b>Add permissions</b>. If your organisation requires it, an admin clicks <b>Grant admin consent</b>.</li>
        <li>On <b>Overview</b>, copy the <b>Application (client) ID</b> and the <b>Directory (tenant) ID</b>.</li>
        <li>Paste them below and click <b>Sign in with Microsoft</b>. Pick your account in the browser and accept.</li>
      </ol>
      <p className="hint">Mail.ReadWrite is only used to mark mail read. Workmate Desk never sends, moves or deletes mail.</p></details>
    <label className="lbl">Application (client) ID<input className="field" id="ms-id" defaultValue={microsoftConfig.clientId} placeholder="00000000-0000-0000-0000-000000000000" spellCheck="false" /></label>
    <label className="lbl">Directory (tenant) ID<input className="field" id="ms-tenant" defaultValue={microsoftConfig.tenant} placeholder="Tenant ID, or common for personal Outlook.com" spellCheck="false" /></label>
    <div className="row end"><BusyButton className="btn primary" busy="Waiting for browser…" onClick={connect(() => api.microsoftConnect(fieldValue('ms-id'), fieldValue('ms-tenant')))}>Sign in with Microsoft</BusyButton></div>
  </Card>;
}

function Asana() {
  const asanaConfig = state.config.asana;
  return <Card badge="a" badgeClassName="a" title="Asana" subtitle="Your open tasks, due dates and links" status={<Status on={asanaConfig.connected} />}>
    {asanaConfig.connected ? <>
      <div className="row"><span>Signed in as <b>{asanaConfig.user?.name}</b></span><button className="btn ghost" onClick={async () => { state.config = await api.asanaDisconnect(); state.tasks = []; state.boards = []; state.userTaskList = null; render(); }}>Disconnect</button></div>
      <label className="lbl">Workspace<select className="field" value={asanaConfig.workspaceGid || ''} onChange={async (changeEvent) => { state.config = await api.asanaWorkspace(changeEvent.target.value); state.userTaskList = null; render(); }}>
        {asanaConfig.workspaces.map((workspace) => <option key={workspace.gid} value={workspace.gid}>{workspace.name}</option>)}</select></label>
    </> : <>
      <details className="help" open={!state.fromSettings}><summary>Step by step: get an Asana token (1 minute)</summary><ol className="steps">
        <li>Open <ExternalLink url="https://app.asana.com/0/my-apps">Asana developer console</ExternalLink>. (In Asana: your profile photo → <b>My settings</b> → <b>Apps</b> → <b>Manage developer apps</b>.)</li>
        <li>Under <b>Personal access tokens</b>, click <b>+ Create new token</b>, name it <i>Workmate Desk</i>, tick the agreement and click <b>Create token</b>.</li>
        <li>Click <b>Copy</b>. Asana shows the token only once; if you lose it, just make another.</li>
        <li>Paste it below, click <b>Connect Asana</b>, then pick your workspace.</li>
      </ol><p className="hint">The token acts as you: comments and changes you make here appear in Asana under your name.</p></details>
      <label className="lbl">Personal access token<input className="field" id="a-pat" type="password" placeholder="2/1234…" spellCheck="false" /></label>
      <div className="row end"><BusyButton className="btn primary" busy="Checking…" onClick={async () => { state.config = await api.asanaConnect(fieldValue('a-pat')); state.userTaskList = null; render(); }}>Connect Asana</BusyButton></div>
    </>}
  </Card>;
}

function Jira() {
  const jiraConfig = state.config.jira;
  return <Card badge="J" badgeClassName="jira" title="Jira" subtitle="Issues assigned to you, alongside your Asana tasks" status={<Status on={jiraConfig.connected} />}>
    {jiraConfig.connected ? <div className="row"><span>Signed in to <b>{jiraConfig.site.replace('https://', '')}</b> as <b>{jiraConfig.user?.name}</b></span>
      <button className="btn ghost" onClick={async () => { state.config = await api.jiraDisconnect(); state.jira = []; state.jiraLoaded = false; if (state.boardSource === 'jira') state.boardSource = 'my'; render(); }}>Disconnect</button></div> : <>
      <details className="help" open={!state.fromSettings}><summary>Step by step: connect Jira Cloud (1 minute)</summary><ol className="steps">
        <li>Open <ExternalLink url="https://id.atlassian.com/manage-profile/security/api-tokens">Atlassian API tokens</ExternalLink> and click <b>Create API token</b>. Name it <i>Workmate Desk</i> and copy it.</li>
        <li>Enter your Jira site (the address you open Jira at), your Atlassian email and the token below, then click <b>Connect Jira</b>.</li>
      </ol><p className="hint">The token acts as you: comments and status changes you make here appear in Jira under your name.</p></details>
      <label className="lbl">Jira site<input className="field" id="j-site" defaultValue={jiraConfig.site} placeholder="your-company.atlassian.net" spellCheck="false" /></label>
      <label className="lbl">Atlassian email<input className="field" id="j-email" defaultValue={jiraConfig.email} spellCheck="false" /></label>
      <label className="lbl">API token<input className="field" id="j-token" type="password" spellCheck="false" /></label>
      <div className="row end"><BusyButton className="btn primary" busy="Checking…" onClick={connect(() => api.jiraConnect(fieldValue('j-site'), fieldValue('j-email'), fieldValue('j-token')))}>Connect Jira</BusyButton></div>
    </>}
  </Card>;
}

function Salesforce() {
  const salesforceConfig = state.config.salesforce;
  const disconnect = async () => {
    state.config = await api.salesforceDisconnect();
    Object.assign(state.cases, { list: [], loaded: false, selection: null, detail: null, form: null, meta: null });
    render();
  };
  return <Card badge="☁" badgeClassName="sf" title="Salesforce" subtitle="Search, update and comment on Cases" status={<Status on={salesforceConfig.connected} />}>
    {salesforceConfig.connected ? <div className="row"><span>Signed in as <b>{salesforceConfig.user?.name}</b> on {salesforceConfig.instanceUrl.replace('https://', '')}</span><button className="btn ghost" onClick={disconnect}>Disconnect</button></div> : <>
      <details className="help" open={!(state.fromSettings || salesforceConfig.clientId)}><summary>Step by step: set up Salesforce (admin, about 10 minutes, once per company)</summary>
        <p className="hint">Your Salesforce admin does steps 1 to 3 once; then everyone only needs the consumer key.</p>
        <ol className="steps">
          <li>In Salesforce Setup, open <b>App Manager</b> and create a <b>New External Client App</b> (or <b>New Connected App</b> in older orgs) named <i>Workmate Desk</i>.</li>
          <li>Turn on OAuth. Set the callback URL to <code>http://localhost:{salesforceConfig.port}/callback</code> and add the scopes <b>Manage user data via APIs (api)</b> and <b>Perform requests at any time (refresh_token, offline_access)</b>.</li>
          <li>Tick <b>Require Proof Key for Code Exchange (PKCE)</b>, untick <b>Require secret for Web Server Flow</b> and <b>Require secret for Refresh Token Flow</b>, and save. Copy the <b>Consumer Key</b>. A new app can take up to 10 minutes to start working.</li>
          <li>Paste the consumer key below. Leave the login URL as is, or use <code>test.salesforce.com</code> for a sandbox or your My Domain address. Click <b>Sign in with Salesforce</b>.</li>
        </ol></details>
      <label className="lbl">Consumer key<input className="field" id="sf-id" defaultValue={salesforceConfig.clientId} spellCheck="false" /></label>
      <label className="lbl">Login URL<input className="field" id="sf-login" defaultValue={salesforceConfig.loginUrl || 'https://login.salesforce.com'} spellCheck="false" /></label>
      <div className="row end"><BusyButton className="btn primary" busy="Waiting for browser…" onClick={connect(() => api.salesforceConnect(fieldValue('sf-id'), fieldValue('sf-login')))}>Sign in with Salesforce</BusyButton></div>
    </>}
  </Card>;
}

// ---------- code hosts ----------
const disconnectCode = (host) => async () => { state.config = await api.codeDisconnect(host); forgetHost(host); state.code.items = state.code.items.filter((item) => item.host !== host); render(); };
const connectCode = (host, fieldIds) => connect(() => api.codeConnect(host, Object.fromEntries(Object.entries(fieldIds).map(([fieldName, id]) => [fieldName, fieldValue(id)]))));

function CodeHostCard({ host, badge, title, subtitle, signedIn, steps, children, fieldIds }) {
  const hostConfig = state.config[host] || {};
  return <Card badge={badge} badgeClassName={badge.toLowerCase()} title={title} subtitle={subtitle} status={<Status on={hostConfig.connected} />}>
    {hostConfig.connected ? <div className="row"><span>Signed in as <b>{signedIn(hostConfig)}</b></span><button className="btn ghost" onClick={disconnectCode(host)}>Disconnect</button></div> : <>
      <details className="help" open={!state.fromSettings}><summary>Step by step: connect {title} (2 minutes)</summary><ol className="steps">{steps}</ol>
        <p className="hint">The token acts as you: comments and status changes you make here appear in {title} under your name.</p></details>
      {children}
      <div className="row end"><BusyButton className="btn primary" busy="Checking…" onClick={connectCode(host, fieldIds)}>Connect {title}</BusyButton></div>
    </>}
  </Card>;
}

const GitHub = () => <CodeHostCard host="github" badge="GH" title="GitHub" subtitle="Your pull requests, reviews asked of you, Actions runs and assigned issues"
  signedIn={(hostConfig) => hostConfig.user?.login} fieldIds={{ token: 'gh-token' }}
  steps={<><li>Open <ExternalLink url="https://github.com/settings/tokens/new?scopes=repo,read:org&description=Workmate%20Desk">GitHub → New personal access token (classic)</ExternalLink>. The <b>repo</b> and <b>read:org</b> scopes are already ticked. Pick an expiry and click <b>Generate token</b>.</li>
    <li>If your company signs in to GitHub through single sign-on, click <b>Configure SSO</b> next to the new token and <b>Authorize</b> it for your organisation.</li>
    <li>Copy the token (it starts with <code>ghp_</code>), paste it below and click <b>Connect GitHub</b>.</li></>}>
  <label className="lbl">Personal access token<input className="field" id="gh-token" type="password" placeholder="ghp_…" spellCheck="false" /></label>
</CodeHostCard>;

const Bitbucket = () => <CodeHostCard host="bitbucket" badge="BB" title="Bitbucket" subtitle="Pull requests you opened or review, and Pipelines runs, in your recently updated repositories"
  signedIn={(hostConfig) => hostConfig.user?.name} fieldIds={{ email: 'bb-email', token: 'bb-token' }}
  steps={<><li>Open <ExternalLink url="https://id.atlassian.com/manage-profile/security/api-tokens">Atlassian API tokens</ExternalLink> and click <b>Create API token with scopes</b>. Name it <i>Workmate Desk</i>, pick an expiry and choose <b>Bitbucket</b>.</li>
    <li>Tick <code>read:user:bitbucket</code>, <code>read:workspace:bitbucket</code>, <code>read:repository:bitbucket</code>, <code>read:pullrequest:bitbucket</code>, <code>write:pullrequest:bitbucket</code> and <code>read:pipeline:bitbucket</code>, then create the token and copy it.</li>
    <li>Enter your Atlassian account email and the token below, then click <b>Connect Bitbucket</b>.</li></>}>
  <label className="lbl">Atlassian email<input className="field" id="bb-email" defaultValue={state.config.bitbucket?.email} spellCheck="false" /></label>
  <label className="lbl">API token<input className="field" id="bb-token" type="password" spellCheck="false" /></label>
</CodeHostCard>;

const AzureDevOps = () => <CodeHostCard host="azure" badge="AZ" title="Azure DevOps" subtitle="Pull requests, pipeline runs and Boards work items assigned to you"
  signedIn={(hostConfig) => `${hostConfig.user?.name} in ${hostConfig.org}`} fieldIds={{ org: 'az-org', token: 'az-token' }}
  steps={<><li>In Azure DevOps, click <b>User settings</b> (top right) → <b>Personal access tokens</b> → <b>New Token</b>. Name it <i>Workmate Desk</i> and pick your organisation.</li>
    <li>Under <b>Scopes</b> choose <b>Custom defined</b> and tick <b>Work Items: Read &amp; write</b>, <b>Code: Read &amp; write</b>, <b>Build: Read</b> and <b>Project and Team: Read</b>. Click <b>Create</b> and copy the token.</li>
    <li>Enter your organisation (the name after <code>dev.azure.com/</code>) and the token below, then click <b>Connect Azure DevOps</b>.</li></>}>
  <label className="lbl">Organization<input className="field" id="az-org" defaultValue={state.config.azure?.org} placeholder="contoso" spellCheck="false" /></label>
  <label className="lbl">Personal access token<input className="field" id="az-token" type="password" spellCheck="false" /></label>
</CodeHostCard>;

// automatic, or tick any number from the full list; value is [{ id, name }] or null
function PickList({ label, autoLabel, value, onChange, loadOptions, hint }) {
  const [options, setOptions] = useState(null);
  const [query, setQuery] = useState('');
  const choosing = value !== null;
  useEffect(() => { if (choosing && !options) loadOptions().then(setOptions).catch((error) => { toast(errorText(error)); setOptions([]); }); }, [choosing]);
  const chosen = new Set((value || []).map((option) => option.id));
  const shown = (options || []).filter((option) => option.name.toLowerCase().includes(query.trim().toLowerCase()));
  const toggle = (option) => onChange(chosen.has(option.id) ? value.filter((picked) => picked.id !== option.id) : [...value, option]);
  return <div className="pick">
    <label className="lbl inline">{label}<select className="field" value={choosing ? 'pick' : 'auto'} onChange={(changeEvent) => onChange(changeEvent.target.value === 'auto' ? null : [])}>
      <option value="auto">{autoLabel}</option><option value="pick">Let me choose</option></select></label>
    {choosing && (!options ? <p className="muted">Loading the full list…</p> : <>
      <div className="row"><input className="field search" type="search" placeholder={`Search ${options.length}`} value={query} onChange={(changeEvent) => setQuery(changeEvent.target.value)} />
        <span className="muted">{chosen.size} chosen</span>
        <button className="link-btn" onClick={() => onChange([...value, ...shown.filter((option) => !chosen.has(option.id))])}>Tick all shown</button>
        <button className="link-btn" onClick={() => onChange([])}>Clear</button></div>
      <div className="pick-list">{shown.map((option) => <label key={option.id} className="check"><input type="checkbox" checked={chosen.has(option.id)} onChange={() => toggle(option)} />{option.name}</label>)}
        {!shown.length && <p className="muted">Nothing matches</p>}</div></>)}
    {hint && <p className="hint">{hint}</p>}
  </div>;
}

const SOURCE_NOUN = { github: 'repositories', bitbucket: 'repositories', azure: 'projects' };
const CALLS_PER_SOURCE = { github: 'one call', bitbucket: 'two calls', azure: 'four or more calls' };

function CodeWatch() {
  const hosts = connectedHosts();
  if (!hosts.length) return null;
  const setNumber = (storeKey) => (changeEvent) => { store.set(storeKey, +changeEvent.target.value); render(); };
  return <Card badge={icons.eye} badgeClassName="look" title="What to watch" subtitle="How far back the Code tab looks, and which repositories and projects it reads. Pick as many as you like.">
    <details className="help"><summary>Change what the Code tab reads ({codeDays()} days, {hosts.map((host) => `${HOST_NAME[host]}: ${watched(host) ? `${watched(host).length} chosen` : 'automatic'}`).join(', ')})</summary>
    <div className="row">
      <label className="lbl inline" title="For merged and closed pull requests and for runs. Open pull requests always show, however old.">Look back<select className="field" value={codeDays()} onChange={setNumber('codeDays')}>{CODE_DAYS.map((days) => <option key={days} value={days}>{{ 365: 'a year', 0: 'all time' }[days] || `${days} days`}</option>)}</select></label>
      <label className="lbl inline">Runs per repository<select className="field" value={runsPerSource()} onChange={setNumber('codeRuns')}>{RUN_COUNTS.map((count) => <option key={count} value={count}>{count}</option>)}</select></label>
    </div>
    {hosts.map((host) => <PickList key={host} label={`${HOST_NAME[host]} ${SOURCE_NOUN[host]}`} autoLabel={`The 10 most recently active ${SOURCE_NOUN[host]}`}
      value={watched(host)} onChange={(list) => setWatched(host, list)} loadOptions={() => codeSources(host)}
      hint={`Each one costs ${CALLS_PER_SOURCE[host]} on every refresh (every 3 minutes). There's no cap. If ${HOST_NAME[host]} turns a request away, for example over its hourly limit, the Code tab keeps what it showed. Review requests in other ${SOURCE_NOUN[host]} are looked for 10 at a time on each refresh.${host === 'github' ? ' Pull requests and issues come from every repository; this choice is for Actions runs and milestones.' : ''}`} />)}
    </details>
  </Card>;
}

// status comments for a pull request's linked tasks, and what may happen on their own
function PullRequestTasks() {
  if (!connectedHosts().length) return null;
  const templates = taskTemplates(), actions = taskActions();
  const saveTemplate = (which) => (blurEvent) => store.set('taskTemplates', { ...taskTemplates(), [which]: blurEvent.target.value.trim() || DEFAULT_TEMPLATES[which] });
  const setAction = (patch) => { store.set('taskActions', { ...taskActions(), ...patch }); render(); };
  return <Card badge={icons.link} badgeClassName="look" title="Pull requests and tasks" subtitle="What a pull request posts on its linked tasks, by hand from its panel or on its own">
    <label className="lbl">While it's under review<textarea className="field" rows={2} defaultValue={templates.review} onBlur={saveTemplate('review')} /></label>
    <label className="lbl">Once it's merged<textarea className="field" rows={2} defaultValue={templates.merged} onBlur={saveTemplate('merged')} /></label>
    <p className="hint">Fill-ins: {'{pr} {link} {title} {reviewers} {branch} {source} {author} {repo}'}. Write [text](link) for a link. Clear a box to get the default back.</p>
    <div className="sub">On its own (your pull requests only)</div>
    <label className="toggle"><input type="checkbox" checked={actions.onReview} onChange={(changeEvent) => setAction({ onReview: changeEvent.target.checked })} /><span />Post the review comment on linked tasks once it has reviewers</label>
    <label className="toggle" style={{ marginTop: 10 }}><input type="checkbox" checked={actions.onMerge} onChange={(changeEvent) => setAction({ onMerge: changeEvent.target.checked })} /><span />Post the merged comment on linked tasks when it merges</label>
    <label className="lbl">Then move linked tasks to (column or status name; leave empty to not move them)<input className="field" defaultValue={actions.moveTo} placeholder="Done" onBlur={(blurEvent) => setAction({ moveTo: blurEvent.target.value.trim() })} /></label>
    <p className="hint">A task only moves where its board allows it: the Asana board needs a column with that name, and Jira's workflow must allow that status. Otherwise it stays put and you get a message. Each comment is posted once per task.</p>
  </Card>;
}

function CalendarMilestones() {
  if (!state.config.asana.connected) return null;
  return <Card badge="⬥" badgeClassName="look" title="Calendar milestones" subtitle="Which Asana projects the calendar checks for milestones. Jira versions and GitHub milestones come from your issues and repositories.">
    <PickList label="Asana projects" autoLabel="My 10 busiest boards" value={milestoneBoards()} onChange={setMilestoneBoards} loadOptions={asanaProjects}
      hint="Each project costs one call per 100 tasks when the calendar loads or refreshes. Pick as many as you like." />
  </Card>;
}

function AiAssistants() {
  const aiConfig = state.config.ai;
  // Claude Code / ant CLI missing comes back as a coded error: show the install help instead of a toast
  const tryConnect = (connectRequest, flag, code) => async () => {
    try { state.config = await connectRequest(); state[flag] = false; render(); } catch (error) {
      if (errorText(error) === code) { state[flag] = true; render(); } else throw error;
    }
  };
  const claudeConfig = aiConfig.claude;
  const names = { claude: 'Claude', codex: 'Codex', copilot: 'Copilot' };
  return <Card badge={icons.spark} badgeClassName="ai" title="AI assistants" subtitle="Read each email and advise which task or issue it belongs to, how urgent it is and what to do next"
    status={<Status on={aiConfig.connected} />}>
    <p className="hint">Email text goes to the assistant only for emails you open, plus up to 8 new unread ones per refresh. Every assistant gets the same instructions and the same structured context.
      {aiConfig.order.length > 1 && <> <b>Auto route:</b> {aiConfig.order.map((assistantId) => names[assistantId]).join(', then ')}. If one fails (signed out, out of quota, too slow), the next one answers and the failed one rests for 10 minutes.</>}</p>
    {aiConfig.order.length < 3 && <div className="row"><span><b>Connect available assistants</b><br /><span className="muted">Finds Claude Code, Codex and Copilot on this computer and connects every one that's installed and signed in.</span></span>
      <BusyButton className="btn primary" busy="Looking…" onClick={async () => {
        const before = state.config.ai.order.length;
        state.config = await api.aiDetect(); render();
        const added = state.config.ai.order.length - before;
        toast(added ? `Connected: ${state.config.ai.order.map((assistantId) => names[assistantId]).join(', ')}` : 'No other assistant found on this computer. The steps below show how to install one.');
      }}>Connect</BusyButton></div>}
    <div className="sub">Claude</div>
    {claudeConfig ? <>
      <div className="row"><span>{{ 'claude-code': `Using your Claude Code on this computer${claudeConfig.version ? ' (' + claudeConfig.version + ')' : ''}`, platform: 'Signed in with your Claude Platform account' }[claudeConfig.mode] || 'Claude API key saved'}</span>
        <button className="btn ghost" onClick={connect(() => api.aiDisconnect('claude'))}>{claudeConfig.mode === 'key' ? 'Remove' : 'Stop using'}</button></div>
      {claudeConfig.mode === 'claude-code' && <p className="hint">Uses the account Claude Code is signed in with, and counts toward its usage. Tools are switched off and your Claude Code settings, hooks and plugins are skipped, so an email can only be read, never acted on.</p>}
    </> : <>
      <details className="help" open={!state.fromSettings}><summary>Step by step: use Claude Code (2 minutes)</summary><ol className="steps">
        <li>Already use Claude Code in a terminal? Click <b>Connect</b> below. That's all.</li>
        <li>If not, open a terminal and run the official installer from the <ExternalLink url="https://code.claude.com/docs">Claude Code docs</ExternalLink>: {IS_WINDOWS ? <>in <b>PowerShell</b>, <code>irm https://claude.ai/install.ps1 | iex</code></> : <><code>curl -fsSL https://claude.ai/install.sh | bash</code></>}. Then open a new terminal, type <code>claude</code> and sign in once. The Claude desktop app alone isn't enough: Workmate Desk needs this command-line version.</li>
        <li>Come back and click <b>Connect</b>. Workmate Desk finds it automatically, even if you have more than one install.</li>
      </ol></details>
      <div className="row"><span><b>Claude Code on this computer</b><br /><span className="muted">Reuses the Claude Code you already use in the terminal, with the same sign-in. No key needed.</span></span>
        <BusyButton className="btn primary" busy="Checking…" onClick={tryConnect(api.aiClaudeCode, 'claudeCodeMissing', 'CLAUDE_MISSING')}>Connect</BusyButton></div>
      {state.claudeCodeMissing && <div className="ctx glass-inner"><b>Claude Code not found</b><p className="muted">Install Claude Code and sign in once in a terminal (run <code>claude</code>), then click <i>Connect</i> again.</p></div>}
      <details className="help"><summary>Other ways to connect</summary>
        <div className="row"><span className="muted">Claude Platform account (pay-as-you-go API), sign in through the browser.</span>
          <BusyButton className="btn ghost" busy="Waiting for browser…" onClick={tryConnect(api.aiPlatform, 'antMissing', 'ANT_MISSING')}>Sign in with Claude Platform</BusyButton></div>
        {state.antMissing && <div className="ctx glass-inner"><b>One-time setup: install the ant CLI</b>
          <ol className="steps"><li>Download the build for your system from <ExternalLink url="https://github.com/anthropics/anthropic-cli/releases">anthropics/anthropic-cli releases</ExternalLink>.</li>
            <li>Put <code>{IS_WINDOWS ? 'ant.exe' : 'ant'}</code> in a folder on your PATH.</li><li>Click <i>Sign in with Claude Platform</i> again.</li></ol></div>}
        <label className="lbl">Or an API key from the <ExternalLink url="https://console.anthropic.com/settings/keys">Claude Console</ExternalLink><input className="field" id="ai-key" type="password" placeholder="sk-ant-…" spellCheck="false" /></label>
        <div className="row end"><BusyButton className="btn ghost" busy="Checking…" onClick={connect(() => api.aiConnect(fieldValue('ai-key')))}>Save key</BusyButton></div></details>
    </>}
    <CliAssistant id="codex" name="Codex" account="ChatGPT" flag="codexMissing"
      note="Runs in a read-only sandbox with no network, without your Codex settings or rules, and saves nothing."
      steps={<><li>Install Codex from the <ExternalLink url="https://developers.openai.com/codex">Codex page</ExternalLink> (or run <code>npm install -g @openai/codex</code>).</li>
        <li>Open a new terminal, type <code>codex</code> and sign in with your ChatGPT account once.</li></>}
      tryConnect={tryConnect} />
    <CliAssistant id="copilot" name="Copilot" account="GitHub Copilot" flag="copilotMissing"
      note="Gets no tool permissions, so it can only answer in text, never run commands, read files or browse."
      steps={<><li>Open a terminal and run <code>npm install -g @github/copilot</code> (needs <ExternalLink url="https://nodejs.org">Node.js</ExternalLink>).</li>
        <li>Run <code>copilot login</code> and sign in with the GitHub account that has Copilot.</li></>}
      tryConnect={tryConnect} />
  </Card>;
}

// Codex and Copilot: both reuse a CLI already signed in on this computer
function CliAssistant({ id, name, account, flag, note, steps, tryConnect }) {
  const assistantConfig = state.config.ai[id];
  return <><div className="sub">{name}</div>
    {assistantConfig ? <><div className="row"><span>Using your {name} on this computer ({assistantConfig.version})</span>
      <button className="btn ghost" onClick={connect(() => api.aiDisconnect(id))}>Stop using</button></div>
      <p className="hint">Uses the {account} account {name} is signed in with, and counts toward its usage. {note}</p></>
      : <><div className="row"><span><b>{name} on this computer</b><br /><span className="muted">Reuses your {account} sign-in. No key needed.</span></span>
        <BusyButton className="btn primary" busy="Checking…" onClick={tryConnect(() => api.aiCli(id), flag, `${id.toUpperCase()}_MISSING`)}>Connect</BusyButton></div>
        {state[flag] && <div className="ctx glass-inner"><b>{name} not found</b><ol className="steps">{steps}<li>Click <i>Connect</i> again.</li></ol></div>}</>}
  </>;
}

function McpConnection() {
  const mcpConfig = state.config.mcp || {};
  return <Card badge={icons.spark} badgeClassName="ai" title="Claude Code connection" subtitle="Let Claude Code search and use your mail, tasks, calendar and timers"
    status={mcpConfig.enabled ? <span className={classNames('status', mcpConfig.running && 'ok')}>{mcpConfig.running ? 'Connected' : 'Starting…'}</span> : <span className="status">Optional</span>}>
    {mcpConfig.enabled ? <div className="row"><span>Claude Code can use Workmate Desk{mcpConfig.port ? ` (local port ${mcpConfig.port})` : ''}. New Claude Code sessions pick it up; restart open ones.</span>
      <button className="btn ghost" onClick={async () => { state.config = await api.mcpDisable(); render(); toast('Claude Code connection removed'); }}>Disconnect</button></div> : <>
      <p className="hint">Adds Workmate Desk as a tool in every Claude Code session on this computer, in the terminal or the desktop app. Then ask things like <i>"what's on my plate today?"</i>, <i>"what's the latest on the Dynalite task?"</i> or <i>"link Priya's email to the budget task"</i>.</p>
      <details className="help" open={!state.fromSettings}><summary>What Claude Code can do</summary><ol className="steps">
        <li><b>Read:</b> your day at a glance, search tasks and email, read a task's full context or an email thread, your calendar.</li>
        <li><b>Act, only with your OK:</b> link an email to a task, comment on a task, start or stop an Everhour timer. Claude Code asks before each one.</li>
        <li>It stays on this computer: Claude Code talks to Workmate Desk locally with a private key, and Workmate Desk must be running.</li>
      </ol></details>
      <div className="row end"><BusyButton className="btn primary" busy="Connecting…" onClick={async () => { state.config = await api.mcpEnable(); render(); toast('Claude Code can now use Workmate Desk. Start a new Claude Code session to try it.'); }}>Connect to Claude Code</BusyButton></div>
    </>}
  </Card>;
}

function Everhour() {
  const everhourConfig = state.config.everhour;
  return <Card badge={icons.play} badgeClassName="eh" title="Everhour" subtitle="Start and stop timers on your Asana tasks" status={<Status on={everhourConfig?.connected} />}>
    {everhourConfig?.connected ? <div className="row"><span>Signed in as <b>{everhourConfig.user?.name}</b></span><button className="btn ghost" onClick={async () => { state.config = await api.everhourDisconnect(); state.timer = null; render(); }}>Disconnect</button></div> : <>
      <details className="help" open={!state.fromSettings}><summary>Step by step: connect Everhour (1 minute)</summary><ol className="steps">
        <li>Open your <ExternalLink url="https://app.everhour.com/#/account/profile">Everhour profile</ExternalLink> (in Everhour: your avatar → <b>My profile</b>).</li>
        <li>Scroll to the bottom to <b>API key</b> and copy it.</li>
        <li>Paste it below and click <b>Connect Everhour</b>.</li>
        <li>Timers only work on tasks whose Asana project is connected in Everhour. If a task says it isn't in Everhour yet, add its project under <b>Projects</b> in Everhour.</li>
      </ol></details>
      <label className="lbl">API key<input className="field" id="eh-key" type="password" spellCheck="false" /></label>
      <div className="row end"><BusyButton className="btn primary" busy="Checking…" onClick={connect(() => api.everhourConnect(fieldValue('eh-key')))}>Connect Everhour</BusyButton></div>
    </>}
  </Card>;
}

function MailSettings() {
  const setRange = (stateKey, storeKey) => (changeEvent) => { state[stateKey] = +changeEvent.target.value; store.set(storeKey, state[stateKey]); state.emails = []; rescore(); render(); }; // start fresh with the new range on the next load
  const addMutedSender = () => {
    const mutedSender = fieldValue('mute-add').trim().toLowerCase().replace(/^@/, '');
    if (!/^[^\s@]+(@[^\s@]+)?\.[^\s@]+$/.test(mutedSender) && !/^[^\s@]+@[^\s@]+$/.test(mutedSender)) { toast('Enter an email address or a domain like everhour.com'); return; }
    setMuted([...state.muted, mutedSender]);
  };
  return <Card badge="✉" badgeClassName="g" title="Mail" subtitle="How much to load, and which senders to keep out of the inbox">
    <div className="row">
      <label className="lbl inline">From the last<select className="field" value={state.mailDays} onChange={setRange('mailDays', 'mailDays')}>{[[7, '7 days'], [14, '14 days'], [30, '30 days'], [90, '90 days'], [365, 'year'], [0, 'all time']].map(([days, daysLabel]) => <option key={days} value={days}>{daysLabel}</option>)}</select></label>
      <label className="lbl inline">Load up to<select className="field" value={state.mailMax} onChange={setRange('mailMax', 'mailMax')}>{[50, 100, 200, 500].map((emailLimit) => <option key={emailLimit} value={emailLimit}>{emailLimit} emails</option>)}</select></label>
    </div>
    <p className="hint">"Load more" at the bottom of the inbox always fetches older mail on top of this.</p>
    <div className="sub">Muted senders</div>
    <p className="hint" style={{ marginTop: 0 }}>Mail from these goes into one "Muted" row instead of your inbox. Use a full address or a whole domain.</p>
    <div className="chips mute-list">{state.muted.length ? state.muted.map((mutedSender) => <span key={mutedSender} className="chip gray">{mutedSender}<button className="chip-x" title="Unmute" onClick={() => setMuted(state.muted.filter((otherSender) => otherSender !== mutedSender))}>×</button></span>) : <span className="muted">Nothing muted</span>}</div>
    <div className="row"><input className="field" id="mute-add" placeholder="everhour.com or name@company.com" spellCheck="false" /><button className="btn ghost" onClick={addMutedSender}>Mute</button></div>
  </Card>;
}

function General() {
  return <><Appearance />
    <Card badge={icons.gear} badgeClassName="look" title="App" subtitle="Window, start-up and notifications">
      <label className="lbl inline" style={{ marginBottom: 14 }}>When I close the window<select className="field" value={state.ui.closeAction || 'ask'} onChange={async (changeEvent) => { state.ui = await api.setCloseAction(changeEvent.target.value); render(); }}>
        {[['ask', 'Ask me'], ['widget', 'Turn into widget'], ['quit', 'Quit Workmate Desk']].map(([closeAction, closeActionLabel]) => <option key={closeAction} value={closeAction}>{closeActionLabel}</option>)}</select></label>
      <label className="toggle"><input type="checkbox" checked={!!state.ui.openAtLogin} onChange={async (changeEvent) => { state.ui = await api.openAtLogin(changeEvent.target.checked); render(); }} /><span />Open when I sign in to this computer</label>
      <label className="toggle" style={{ marginTop: 12 }}><input type="checkbox" defaultChecked={store.get('notify') !== false} onChange={(changeEvent) => store.set('notify', changeEvent.target.checked)} /><span />Notify me about new tasks, Jira issues, urgent email and Code updates</label>
    </Card></>;
}

const SECTIONS = [
  ['email', 'Email', () => <><Accounts /><MailSettings /></>],
  ['tasks', 'Tasks', () => <><Asana /><Jira /><Salesforce /><CalendarMilestones /></>],
  ['code', 'Code', () => <><GitHub /><Bitbucket /><AzureDevOps /><CodeWatch /><PullRequestTasks /></>],
  ['ai', 'AI assistants', () => <><AiAssistants /><McpConnection /></>],
  ['time', 'Time tracking', () => <Everhour />],
  ['general', 'App general', General],
];

// a bouncing "more below" arrow when the page scrolls on and you haven't scrolled for 5 seconds
function MoreBelow({ box: scrollBoxRef }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const scrollBox = scrollBoxRef.current;
    let idleTimer;
    const restartIdleTimer = () => { setShow(false); clearTimeout(idleTimer); idleTimer = setTimeout(() => setShow(scrollBox.scrollTop + scrollBox.clientHeight < scrollBox.scrollHeight - 40), 5000); };
    restartIdleTimer();
    scrollBox.addEventListener('scroll', restartIdleTimer, { passive: true });
    return () => { clearTimeout(idleTimer); scrollBox.removeEventListener('scroll', restartIdleTimer); };
  }, [scrollBoxRef]);
  return show && <button className="more-below" aria-label="More settings below" onClick={() => scrollBoxRef.current.scrollBy({ top: scrollBoxRef.current.clientHeight * 0.7, behavior: 'smooth' })}>{icons.down}<span>More below</span></button>;
}

export default function Setup() {
  const scrollBoxRef = useRef(null);
  if (!state.fromSettings) return <section className="setup" ref={scrollBoxRef}> {/* first run: one page, top to bottom */}
    <MoreBelow box={scrollBoxRef} />
    <div className="hero">
      <div className="app-icon">{icons.spark}</div>
      <h1>Welcome to Workmate Desk</h1>
      <p>Setup takes about 10 minutes and you only do it once. You need one Gmail or Outlook account; Asana, Jira, Salesforce, GitHub, Bitbucket, Azure DevOps, Everhour and the AI assistant are optional. Every key stays on this computer, encrypted by your operating system.</p>
    </div>
    <Accounts /><Asana /><Jira /><Salesforce /><GitHub /><Bitbucket /><AzureDevOps /><AiAssistants /><McpConnection /><Everhour />
    <div className="row center"><button className="btn primary big" onClick={leaveSetup} disabled={!state.config.accounts.length}>Continue</button></div>
  </section>;
  const currentSection = SECTIONS.find(([sectionKey]) => sectionKey === state.setupTab) || SECTIONS[0];
  const Body = currentSection[2];
  return <section className="setup" key={currentSection[0]} ref={scrollBoxRef}>
    <MoreBelow box={scrollBoxRef} />
    <div className="hero small"><h1>Settings</h1><p>Keys stay on this computer, encrypted by your operating system.</p></div>
    <nav className="set-nav"><div className="seg small" role="tablist">{SECTIONS.map(([sectionKey, sectionLabel]) =>
      <button key={sectionKey} role="tab" aria-selected={currentSection[0] === sectionKey} className={currentSection[0] === sectionKey ? 'on' : ''} onClick={() => { state.setupTab = sectionKey; render(); }}>{sectionLabel}</button>)}</div></nav>
    <Body />
  </section>;
}

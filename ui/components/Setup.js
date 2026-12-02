import { useEffect, useRef, useState } from 'react';
import { S, api, render, store, toast, clean, Btn, cx, I, providerName, openLink } from '../lib/core';
import { leaveSetup, setTheme, applyTheme, setMuted, rescore } from '../lib/data';

const IS_WIN = typeof api.platform !== 'string' || api.platform === 'win32'; // the sample app in a browser counts as Windows

const val = (id) => document.getElementById(id).value; // setup fields are uncontrolled: read when you click
const A = ({ url, children }) => <a href="#" onClick={openLink(url)}>{children}</a>;
const connect = (fn) => async () => { S.cfg = await fn(); render(); };

const BG_CHOICES = [['aurora', 'Aurora'], ['morandi', 'Morandi'], ['mist', 'Mist'], ['graphite', 'Graphite'],['picture', 'Your picture']];

function Card({ badge, badgeCls, title, sub, status, children }) {
  return <div className="card glass">
    <div className="card-head"><span className={cx('badge', badgeCls)}>{badge}</span><div><h2>{title}</h2><p>{sub}</p></div>{status}</div>
    {children}
  </div>;
}
const Status = ({ on, off = 'Optional', label = 'Connected' }) => (on ? <span className="status ok">{label}</span> : <span className="status">{off}</span>);

function Appearance() {
  const t = S.ui.theme || { bg: 'aurora', mode: 'system', dim: 35 };
  const pickPicture = async () => {
    try {
      const r = await api.pickWallpaper();
      if (!r) return; // cancelled
      S.pic = r.url; S.ui = r.ui; applyTheme(); render();
    } catch (e) { toast(clean(e)); }
  };
  return <Card badge={I.spark} badgeCls="look" title="Appearance" sub="Background and light or dark mode. Changes apply straight away.">
    <div className="swatches">{BG_CHOICES.map(([v, l]) => <button key={v} className={cx('swatch', t.bg === v && 'on')} onClick={v === 'picture' && !S.pic ? pickPicture : () => setTheme({ bg: v })}>
      <span className={`sw-prev sw-${v}`} style={v === 'picture' && S.pic ? { backgroundImage: `url('${S.pic}')` } : undefined}>{v === 'picture' && !S.pic ? '+' : ''}</span><span>{l}</span></button>)}</div>
    {t.bg === 'picture' && S.pic && <div className="row"><label className="lbl inline">Dim the picture<input type="range" id="pic-dim" min="0" max="80" defaultValue={t.dim}
      onInput={(e) => document.documentElement.style.setProperty('--dim', String(e.target.value / 100))} onChange={(e) => setTheme({ dim: +e.target.value })} /></label>
      <button className="btn ghost tiny" onClick={pickPicture}>Choose another picture</button></div>}
    <div className="row"><span className="muted">Mode</span><div className="seg mini">{[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => <button key={v} className={t.mode === v ? 'on' : ''} onClick={() => setTheme({ mode: v })}>{l}</button>)}</div></div>
  </Card>;
}

function Accounts() {
  const g = S.cfg.google, ms = S.cfg.microsoft, list = S.cfg.accounts;
  const remove = async (id) => {
    S.cfg = await api.accountRemove(id);
    S.emails = S.emails.filter((m) => m.acct !== id); delete S.mailNext[id];
    if (S.acctFilter === id) S.acctFilter = '';
    rescore(); render();
  };
  return <Card badge="✉" badgeCls="g" title="Mail accounts" sub="Gmail and Outlook in one inbox, as many accounts as you like. Calendar comes from your first Gmail account."
    status={list.length ? <span className="status ok">{list.length} connected</span> : <span className="status">Required</span>}>
    {list.map((a) => <div key={a.id} className="row acct-row"><span><span className={cx('src', a.provider)}>{providerName(a.provider)}</span> <b>{a.email}</b>
      {a.needsReconnect ? <span className="chip red">Sign-in expired</span> : !a.canModify ? <span className="chip orange">Reconnect to mark mail read</span> : null}</span>
      <span className="acct-btns"><Btn className="btn ghost tiny" busy="Waiting for browser…" onClick={connect(() => api.accountReconnect(a.id))}>Reconnect</Btn><button className="btn ghost tiny" onClick={() => remove(a.id)}>Disconnect</button></span></div>)}

    <div className="sub">Add a Gmail account</div>
    <details className="help" open={!(S.fromSettings || g.hasSecret)}><summary>Step by step: get a Google client ID (about 5 minutes, once per company)</summary>
      <p className="hint">Already have one? If a colleague or your IT admin set Workmate Desk up before, ask them for the client ID and secret and jump to step 6. One pair works for the whole company.</p>
      <ol className="steps">
        <li>Sign in to <A url="https://console.cloud.google.com/projectcreate">Google Cloud Console</A> with your work Google account and create a project. Any name works, for example <i>Workmate Desk</i>.</li>
        <li>Turn on the two APIs Workmate Desk uses. Open <A url="https://console.cloud.google.com/apis/library/gmail.googleapis.com">Gmail API</A> and click <b>Enable</b>, then open <A url="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com">Google Calendar API</A> and click <b>Enable</b>.</li>
        <li>Open <A url="https://console.cloud.google.com/auth/overview">Google Auth Platform</A> and click <b>Get started</b>. Enter <i>Workmate Desk</i> as the app name and your email as the support email. For <b>Audience</b> choose <b>Internal</b>, so only people in your Workspace can use it and Google doesn't need to review it. (Personal Gmail can't pick Internal: choose External, then add your own address under Audience → Test users.)</li>
        <li>Go to <A url="https://console.cloud.google.com/auth/clients/create">Clients → Create client</A>. Set <b>Application type</b> to <b>Desktop app</b>, name it <i>Workmate Desk</i> and click <b>Create</b>.</li>
        <li>A box shows the <b>Client ID</b> (ends in <code>.apps.googleusercontent.com</code>) and the <b>Client secret</b> (starts with <code>GOCSPX-</code>). Copy both.</li>
        <li>Paste them below and click <b>Sign in with Google</b>. Your browser opens: pick your account and click <b>Allow</b>. If Google warns the app isn't verified, that's your own app: click <b>Advanced</b>, then <b>Go to Workmate Desk</b>.</li>
        <li>Come back here. The account appears in the list above. Repeat step 6 for each extra Gmail account.</li>
      </ol>
      <p className="hint">Older Google Cloud screens call steps 3 and 4 <i>OAuth consent screen</i> and <i>Credentials → Create credentials → OAuth client ID</i>.</p></details>
    <label className="lbl">Client ID<input className="field" id="g-id" defaultValue={g.clientId} placeholder="1234-abc.apps.googleusercontent.com" spellCheck="false" /></label>
    <label className="lbl">Client secret<input className="field" id="g-secret" type="password" placeholder={g.hasSecret ? 'Saved (leave blank to keep)' : 'GOCSPX-…'} spellCheck="false" /></label>
    <div className="row end"><Btn className="btn primary" busy="Waiting for browser…" onClick={connect(() => api.googleConnect(val('g-id'), val('g-secret')))}>Sign in with Google</Btn></div>

    <div className="sub">Add an Outlook / Microsoft 365 account</div>
    <details className="help" open={!ms.clientId}><summary>Step by step: register Workmate Desk with Microsoft (about 5 minutes, once per company)</summary>
      <p className="hint">Your IT admin may already have done this: ask for the application (client) ID and directory (tenant) ID and jump to step 5.</p>
      <ol className="steps">
        <li>Open <A url="https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade">Microsoft Entra admin center → App registrations</A> and click <b>New registration</b>. Name it <i>Workmate Desk</i>.</li>
        <li>Under <b>Supported account types</b> pick <b>Accounts in this organizational directory only</b>. Under <b>Redirect URI</b> pick <b>Public client/native (mobile &amp; desktop)</b> and enter <code>http://localhost</code>. Click <b>Register</b>.</li>
        <li>Open <b>API permissions</b> → <b>Add a permission</b> → <b>Microsoft Graph</b> → <b>Delegated permissions</b>, tick <b>Mail.ReadWrite</b>, <b>User.Read</b> and <b>offline_access</b>, and click <b>Add permissions</b>. If your organisation requires it, an admin clicks <b>Grant admin consent</b>.</li>
        <li>On <b>Overview</b>, copy the <b>Application (client) ID</b> and the <b>Directory (tenant) ID</b>.</li>
        <li>Paste them below and click <b>Sign in with Microsoft</b>. Pick your account in the browser and accept.</li>
      </ol>
      <p className="hint">Mail.ReadWrite is only used to mark mail read. Workmate Desk never sends, moves or deletes mail.</p></details>
    <label className="lbl">Application (client) ID<input className="field" id="ms-id" defaultValue={ms.clientId} placeholder="00000000-0000-0000-0000-000000000000" spellCheck="false" /></label>
    <label className="lbl">Directory (tenant) ID<input className="field" id="ms-tenant" defaultValue={ms.tenant} placeholder="Tenant ID, or common for personal Outlook.com" spellCheck="false" /></label>
    <div className="row end"><Btn className="btn primary" busy="Waiting for browser…" onClick={connect(() => api.msConnect(val('ms-id'), val('ms-tenant')))}>Sign in with Microsoft</Btn></div>
  </Card>;
}

function Asana() {
  const a = S.cfg.asana;
  return <Card badge="a" badgeCls="a" title="Asana" sub="Your open tasks, due dates and links" status={<Status on={a.connected} />}>
    {a.connected ? <>
      <div className="row"><span>Signed in as <b>{a.user?.name}</b></span><button className="btn ghost" onClick={async () => { S.cfg = await api.asanaDisconnect(); S.tasks = []; S.boards = []; S.utl = null; render(); }}>Disconnect</button></div>
      <label className="lbl">Workspace<select className="field" value={a.workspaceGid || ''} onChange={async (e) => { S.cfg = await api.asanaWorkspace(e.target.value); S.utl = null; render(); }}>
        {a.workspaces.map((w) => <option key={w.gid} value={w.gid}>{w.name}</option>)}</select></label>
    </> : <>
      <details className="help" open={!S.fromSettings}><summary>Step by step: get an Asana token (1 minute)</summary><ol className="steps">
        <li>Open <A url="https://app.asana.com/0/my-apps">Asana developer console</A>. (In Asana: your profile photo → <b>My settings</b> → <b>Apps</b> → <b>Manage developer apps</b>.)</li>
        <li>Under <b>Personal access tokens</b>, click <b>+ Create new token</b>, name it <i>Workmate Desk</i>, tick the agreement and click <b>Create token</b>.</li>
        <li>Click <b>Copy</b>. Asana shows the token only once; if you lose it, just make another.</li>
        <li>Paste it below, click <b>Connect Asana</b>, then pick your workspace.</li>
      </ol><p className="hint">The token acts as you: comments and changes you make here appear in Asana under your name.</p></details>
      <label className="lbl">Personal access token<input className="field" id="a-pat" type="password" placeholder="2/1234…" spellCheck="false" /></label>
      <div className="row end"><Btn className="btn primary" busy="Checking…" onClick={async () => { S.cfg = await api.asanaConnect(val('a-pat')); S.utl = null; render(); }}>Connect Asana</Btn></div>
    </>}
  </Card>;
}

function Jira() {
  const j = S.cfg.jira;
  return <Card badge="J" badgeCls="jira" title="Jira" sub="Issues assigned to you, alongside your Asana tasks" status={<Status on={j.connected} />}>
    {j.connected ? <div className="row"><span>Signed in to <b>{j.site.replace('https://', '')}</b> as <b>{j.user?.name}</b></span>
      <button className="btn ghost" onClick={async () => { S.cfg = await api.jiraDisconnect(); S.jira = []; S.jiraLoaded = false; if (S.boardSrc === 'jira') S.boardSrc = 'my'; render(); }}>Disconnect</button></div> : <>
      <details className="help" open={!S.fromSettings}><summary>Step by step: connect Jira Cloud (1 minute)</summary><ol className="steps">
        <li>Open <A url="https://id.atlassian.com/manage-profile/security/api-tokens">Atlassian API tokens</A> and click <b>Create API token</b>. Name it <i>Workmate Desk</i> and copy it.</li>
        <li>Enter your Jira site (the address you open Jira at), your Atlassian email and the token below, then click <b>Connect Jira</b>.</li>
      </ol><p className="hint">The token acts as you: comments and status changes you make here appear in Jira under your name.</p></details>
      <label className="lbl">Jira site<input className="field" id="j-site" defaultValue={j.site} placeholder="your-company.atlassian.net" spellCheck="false" /></label>
      <label className="lbl">Atlassian email<input className="field" id="j-email" defaultValue={j.email} spellCheck="false" /></label>
      <label className="lbl">API token<input className="field" id="j-token" type="password" spellCheck="false" /></label>
      <div className="row end"><Btn className="btn primary" busy="Checking…" onClick={connect(() => api.jiraConnect(val('j-site'), val('j-email'), val('j-token')))}>Connect Jira</Btn></div>
    </>}
  </Card>;
}

function Salesforce() {
  const sf = S.cfg.salesforce;
  const disconnect = async () => {
    S.cfg = await api.sfDisconnect();
    Object.assign(S.cases, { list: [], loaded: false, sel: null, detail: null, form: null, meta: null });
    render();
  };
  return <Card badge="☁" badgeCls="sf" title="Salesforce" sub="Search, update and comment on Cases" status={<Status on={sf.connected} />}>
    {sf.connected ? <div className="row"><span>Signed in as <b>{sf.user?.name}</b> on {sf.instanceUrl.replace('https://', '')}</span><button className="btn ghost" onClick={disconnect}>Disconnect</button></div> : <>
      <details className="help" open={!(S.fromSettings || sf.clientId)}><summary>Step by step: set up Salesforce (admin, about 10 minutes, once per company)</summary>
        <p className="hint">Your Salesforce admin does steps 1 to 3 once; then everyone only needs the consumer key.</p>
        <ol className="steps">
          <li>In Salesforce Setup, open <b>App Manager</b> and create a <b>New External Client App</b> (or <b>New Connected App</b> in older orgs) named <i>Workmate Desk</i>.</li>
          <li>Turn on OAuth. Set the callback URL to <code>http://localhost:{sf.port}/callback</code> and add the scopes <b>Manage user data via APIs (api)</b> and <b>Perform requests at any time (refresh_token, offline_access)</b>.</li>
          <li>Tick <b>Require Proof Key for Code Exchange (PKCE)</b>, untick <b>Require secret for Web Server Flow</b> and <b>Require secret for Refresh Token Flow</b>, and save. Copy the <b>Consumer Key</b>. A new app can take up to 10 minutes to start working.</li>
          <li>Paste the consumer key below. Leave the login URL as is, or use <code>test.salesforce.com</code> for a sandbox or your My Domain address. Click <b>Sign in with Salesforce</b>.</li>
        </ol></details>
      <label className="lbl">Consumer key<input className="field" id="sf-id" defaultValue={sf.clientId} spellCheck="false" /></label>
      <label className="lbl">Login URL<input className="field" id="sf-login" defaultValue={sf.loginUrl || 'https://login.salesforce.com'} spellCheck="false" /></label>
      <div className="row end"><Btn className="btn primary" busy="Waiting for browser…" onClick={connect(() => api.sfConnect(val('sf-id'), val('sf-login')))}>Sign in with Salesforce</Btn></div>
    </>}
  </Card>;
}

function Ai() {
  const ai = S.cfg.ai;
  // Claude Code / ant CLI missing comes back as a coded error: show the install help instead of a toast
  const tryConnect = (fn, flag, code) => async () => {
    try { S.cfg = await fn(); S[flag] = false; render(); } catch (e) {
      if (clean(e) === code) { S[flag] = true; render(); } else throw e;
    }
  };
  const c = ai.claude;
  const names = { claude: 'Claude', codex: 'Codex', copilot: 'Copilot' };
  return <Card badge={I.spark} badgeCls="ai" title="AI assistants" sub="Read each email and advise which task or issue it belongs to, how urgent it is and what to do next"
    status={<Status on={ai.connected} />}>
    <p className="hint">Email text goes to the assistant only for emails you open, plus up to 8 new unread ones per refresh. Every assistant gets the same instructions and the same structured context.
      {ai.order.length > 1 && <> <b>Auto route:</b> {ai.order.map((p) => names[p]).join(', then ')}. If one fails (signed out, out of quota, too slow), the next one answers and the failed one rests for 10 minutes.</>}</p>
    {ai.order.length < 3 && <div className="row"><span><b>Connect available assistants</b><br /><span className="muted">Finds Claude Code, Codex and Copilot on this computer and connects every one that's installed and signed in.</span></span>
      <Btn className="btn primary" busy="Looking…" onClick={async () => {
        const before = S.cfg.ai.order.length;
        S.cfg = await api.aiDetect(); render();
        const added = S.cfg.ai.order.length - before;
        toast(added ? `Connected: ${S.cfg.ai.order.map((p) => names[p]).join(', ')}` : 'No other assistant found on this computer. The steps below show how to install one.');
      }}>Connect</Btn></div>}
    <div className="sub">Claude</div>
    {c ? <>
      <div className="row"><span>{{ 'claude-code': `Using your Claude Code on this computer${c.version ? ' (' + c.version + ')' : ''}`, platform: 'Signed in with your Claude Platform account' }[c.mode] || 'Claude API key saved'}</span>
        <button className="btn ghost" onClick={connect(() => api.aiDisconnect('claude'))}>{c.mode === 'key' ? 'Remove' : 'Stop using'}</button></div>
      {c.mode === 'claude-code' && <p className="hint">Uses the account Claude Code is signed in with, and counts toward its usage. Tools are switched off and your Claude Code settings, hooks and plugins are skipped, so an email can only be read, never acted on.</p>}
    </> : <>
      <details className="help" open={!S.fromSettings}><summary>Step by step: use Claude Code (2 minutes)</summary><ol className="steps">
        <li>Already use Claude Code in a terminal? Click <b>Connect</b> below. That's all.</li>
        <li>If not, open a terminal and run the official installer from the <A url="https://code.claude.com/docs">Claude Code docs</A>: {IS_WIN ? <>in <b>PowerShell</b>, <code>irm https://claude.ai/install.ps1 | iex</code></> : <><code>curl -fsSL https://claude.ai/install.sh | bash</code></>}. Then open a new terminal, type <code>claude</code> and sign in once. The Claude desktop app alone isn't enough: Workmate Desk needs this command-line version.</li>
        <li>Come back and click <b>Connect</b>. Workmate Desk finds it automatically, even if you have more than one install.</li>
      </ol></details>
      <div className="row"><span><b>Claude Code on this computer</b><br /><span className="muted">Reuses the Claude Code you already use in the terminal, with the same sign-in. No key needed.</span></span>
        <Btn className="btn primary" busy="Checking…" onClick={tryConnect(api.aiClaudeCode, 'ccMissing', 'CLAUDE_MISSING')}>Connect</Btn></div>
      {S.ccMissing && <div className="ctx glass-inner"><b>Claude Code not found</b><p className="muted">Install Claude Code and sign in once in a terminal (run <code>claude</code>), then click <i>Connect</i> again.</p></div>}
      <details className="help"><summary>Other ways to connect</summary>
        <div className="row"><span className="muted">Claude Platform account (pay-as-you-go API), sign in through the browser.</span>
          <Btn className="btn ghost" busy="Waiting for browser…" onClick={tryConnect(api.aiPlatform, 'antMissing', 'ANT_MISSING')}>Sign in with Claude Platform</Btn></div>
        {S.antMissing && <div className="ctx glass-inner"><b>One-time setup: install the ant CLI</b>
          <ol className="steps"><li>Download the build for your system from <A url="https://github.com/anthropics/anthropic-cli/releases">anthropics/anthropic-cli releases</A>.</li>
            <li>Put <code>{IS_WIN ? 'ant.exe' : 'ant'}</code> in a folder on your PATH.</li><li>Click <i>Sign in with Claude Platform</i> again.</li></ol></div>}
        <label className="lbl">Or an API key from the <A url="https://console.anthropic.com/settings/keys">Claude Console</A><input className="field" id="ai-key" type="password" placeholder="sk-ant-…" spellCheck="false" /></label>
        <div className="row end"><Btn className="btn ghost" busy="Checking…" onClick={connect(() => api.aiConnect(val('ai-key')))}>Save key</Btn></div></details>
    </>}
    <CliAssistant id="codex" name="Codex" account="ChatGPT" flag="codexMissing"
      note="Runs in a read-only sandbox with no network, without your Codex settings or rules, and saves nothing."
      steps={<><li>Install Codex from the <A url="https://developers.openai.com/codex">Codex page</A> (or run <code>npm install -g @openai/codex</code>).</li>
        <li>Open a new terminal, type <code>codex</code> and sign in with your ChatGPT account once.</li></>}
      tryConnect={tryConnect} />
    <CliAssistant id="copilot" name="Copilot" account="GitHub Copilot" flag="copilotMissing"
      note="Gets no tool permissions, so it can only answer in text, never run commands, read files or browse."
      steps={<><li>Open a terminal and run <code>npm install -g @github/copilot</code> (needs <A url="https://nodejs.org">Node.js</A>).</li>
        <li>Run <code>copilot login</code> and sign in with the GitHub account that has Copilot.</li></>}
      tryConnect={tryConnect} />
  </Card>;
}

// Codex and Copilot: both reuse a CLI already signed in on this computer
function CliAssistant({ id, name, account, flag, note, steps, tryConnect }) {
  const on = S.cfg.ai[id];
  return <><div className="sub">{name}</div>
    {on ? <><div className="row"><span>Using your {name} on this computer ({on.version})</span>
      <button className="btn ghost" onClick={connect(() => api.aiDisconnect(id))}>Stop using</button></div>
      <p className="hint">Uses the {account} account {name} is signed in with, and counts toward its usage. {note}</p></>
      : <><div className="row"><span><b>{name} on this computer</b><br /><span className="muted">Reuses your {account} sign-in. No key needed.</span></span>
        <Btn className="btn primary" busy="Checking…" onClick={tryConnect(() => api.aiCli(id), flag, `${id.toUpperCase()}_MISSING`)}>Connect</Btn></div>
        {S[flag] && <div className="ctx glass-inner"><b>{name} not found</b><ol className="steps">{steps}<li>Click <i>Connect</i> again.</li></ol></div>}</>}
  </>;
}

function Mcp() {
  const m = S.cfg.mcp || {};
  return <Card badge={I.spark} badgeCls="ai" title="Claude Code connection" sub="Let Claude Code search and use your mail, tasks, calendar and timers"
    status={m.enabled ? <span className={cx('status', m.running && 'ok')}>{m.running ? 'Connected' : 'Starting…'}</span> : <span className="status">Optional</span>}>
    {m.enabled ? <div className="row"><span>Claude Code can use Workmate Desk{m.port ? ` (local port ${m.port})` : ''}. New Claude Code sessions pick it up; restart open ones.</span>
      <button className="btn ghost" onClick={async () => { S.cfg = await api.mcpDisable(); render(); toast('Claude Code connection removed'); }}>Disconnect</button></div> : <>
      <p className="hint">Adds Workmate Desk as a tool in every Claude Code session on this computer, in the terminal or the desktop app. Then ask things like <i>"what's on my plate today?"</i>, <i>"what's the latest on the Dynalite task?"</i> or <i>"link Priya's email to the budget task"</i>.</p>
      <details className="help" open={!S.fromSettings}><summary>What Claude Code can do</summary><ol className="steps">
        <li><b>Read:</b> your day at a glance, search tasks and email, read a task's full context or an email thread, your calendar.</li>
        <li><b>Act, only with your OK:</b> link an email to a task, comment on a task, start or stop an Everhour timer. Claude Code asks before each one.</li>
        <li>It stays on this computer: Claude Code talks to Workmate Desk locally with a private key, and Workmate Desk must be running.</li>
      </ol></details>
      <div className="row end"><Btn className="btn primary" busy="Connecting…" onClick={async () => { S.cfg = await api.mcpEnable(); render(); toast('Claude Code can now use Workmate Desk. Start a new Claude Code session to try it.'); }}>Connect to Claude Code</Btn></div>
    </>}
  </Card>;
}

function Everhour() {
  const eh = S.cfg.everhour;
  return <Card badge={I.play} badgeCls="eh" title="Everhour" sub="Start and stop timers on your Asana tasks" status={<Status on={eh?.connected} />}>
    {eh?.connected ? <div className="row"><span>Signed in as <b>{eh.user?.name}</b></span><button className="btn ghost" onClick={async () => { S.cfg = await api.everhourDisconnect(); S.timer = null; render(); }}>Disconnect</button></div> : <>
      <details className="help" open={!S.fromSettings}><summary>Step by step: connect Everhour (1 minute)</summary><ol className="steps">
        <li>Open your <A url="https://app.everhour.com/#/account/profile">Everhour profile</A> (in Everhour: your avatar → <b>My profile</b>).</li>
        <li>Scroll to the bottom to <b>API key</b> and copy it.</li>
        <li>Paste it below and click <b>Connect Everhour</b>.</li>
        <li>Timers only work on tasks whose Asana project is connected in Everhour. If a task says it isn't in Everhour yet, add its project under <b>Projects</b> in Everhour.</li>
      </ol></details>
      <label className="lbl">API key<input className="field" id="eh-key" type="password" spellCheck="false" /></label>
      <div className="row end"><Btn className="btn primary" busy="Checking…" onClick={connect(() => api.everhourConnect(val('eh-key')))}>Connect Everhour</Btn></div>
    </>}
  </Card>;
}

function MailSettings() {
  const setRange = (k, storeKey) => (e) => { S[k] = +e.target.value; store.set(storeKey, S[k]); S.emails = []; rescore(); render(); }; // start fresh with the new range on the next load
  const add = () => {
    const v = val('mute-add').trim().toLowerCase().replace(/^@/, '');
    if (!/^[^\s@]+(@[^\s@]+)?\.[^\s@]+$/.test(v) && !/^[^\s@]+@[^\s@]+$/.test(v)) { toast('Enter an email address or a domain like everhour.com'); return; }
    setMuted([...S.muted, v]);
  };
  return <Card badge="✉" badgeCls="g" title="Mail" sub="How much to load, and which senders to keep out of the inbox">
    <div className="row">
      <label className="lbl inline">From the last<select className="field" value={S.mailDays} onChange={setRange('mailDays', 'mailDays')}>{[[7, '7 days'], [14, '14 days'], [30, '30 days'], [90, '90 days'], [365, 'year'], [0, 'all time']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      <label className="lbl inline">Load up to<select className="field" value={S.mailMax} onChange={setRange('mailMax', 'mailMax')}>{[50, 100, 200, 500].map((v) => <option key={v} value={v}>{v} emails</option>)}</select></label>
    </div>
    <p className="hint">"Load more" at the bottom of the inbox always fetches older mail on top of this.</p>
    <div className="sub">Muted senders</div>
    <p className="hint" style={{ marginTop: 0 }}>Mail from these goes into one "Muted" row instead of your inbox. Use a full address or a whole domain.</p>
    <div className="chips mute-list">{S.muted.length ? S.muted.map((p) => <span key={p} className="chip gray">{p}<button className="chip-x" title="Unmute" onClick={() => setMuted(S.muted.filter((x) => x !== p))}>×</button></span>) : <span className="muted">Nothing muted</span>}</div>
    <div className="row"><input className="field" id="mute-add" placeholder="everhour.com or name@company.com" spellCheck="false" /><button className="btn ghost" onClick={add}>Mute</button></div>
  </Card>;
}

function General() {
  return <><Appearance />
    <Card badge={I.gear} badgeCls="look" title="App" sub="Window, start-up and notifications">
      <label className="lbl inline" style={{ marginBottom: 14 }}>When I close the window<select className="field" value={S.ui.closeAction || 'ask'} onChange={async (e) => { S.ui = await api.setCloseAction(e.target.value); render(); }}>
        {[['ask', 'Ask me'], ['widget', 'Turn into widget'], ['quit', 'Quit Workmate Desk']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      <label className="toggle"><input type="checkbox" checked={!!S.ui.openAtLogin} onChange={async (e) => { S.ui = await api.openAtLogin(e.target.checked); render(); }} /><span />Open when I sign in to this computer</label>
      <label className="toggle" style={{ marginTop: 12 }}><input type="checkbox" defaultChecked={store.get('notify') !== false} onChange={(e) => store.set('notify', e.target.checked)} /><span />Notify me about new tasks, Jira issues and urgent email</label>
    </Card></>;
}

const SECTIONS = [
  ['email', 'Email', () => <><Accounts /><MailSettings /></>],
  ['tasks', 'Tasks', () => <><Asana /><Jira /><Salesforce /></>],
  ['ai', 'AI assistants', () => <><Ai /><Mcp /></>],
  ['time', 'Time tracking', () => <Everhour />],
  ['general', 'App general', General],
];

// a bouncing "more below" arrow when the page scrolls on and you haven't scrolled for 5 seconds
function MoreBelow({ box }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const el = box.current;
    let t;
    const arm = () => { setShow(false); clearTimeout(t); t = setTimeout(() => setShow(el.scrollTop + el.clientHeight < el.scrollHeight - 40), 5000); };
    arm();
    el.addEventListener('scroll', arm, { passive: true });
    return () => { clearTimeout(t); el.removeEventListener('scroll', arm); };
  }, [box]);
  return show && <button className="more-below" aria-label="More settings below" onClick={() => box.current.scrollBy({ top: box.current.clientHeight * 0.7, behavior: 'smooth' })}>{I.down}<span>More below</span></button>;
}

export default function Setup() {
  const box = useRef(null);
  if (!S.fromSettings) return <section className="setup" ref={box}> {/* first run: one page, top to bottom */}
    <MoreBelow box={box} />
    <div className="hero">
      <div className="app-icon">{I.spark}</div>
      <h1>Welcome to Workmate Desk</h1>
      <p>Setup takes about 10 minutes and you only do it once. You need one Gmail or Outlook account; Asana, Jira, Salesforce, Everhour and the AI assistant are optional. Every key stays on this computer, encrypted by your operating system.</p>
    </div>
    <Accounts /><Asana /><Jira /><Salesforce /><Ai /><Mcp /><Everhour />
    <div className="row center"><button className="btn primary big" onClick={leaveSetup} disabled={!S.cfg.accounts.length}>Continue</button></div>
  </section>;
  const cur = SECTIONS.find(([k]) => k === S.setupTab) || SECTIONS[0];
  const Body = cur[2];
  return <section className="setup" key={cur[0]} ref={box}>
    <MoreBelow box={box} />
    <div className="hero small"><h1>Settings</h1><p>Keys stay on this computer, encrypted by your operating system.</p></div>
    <nav className="set-nav"><div className="seg small" role="tablist">{SECTIONS.map(([k, l]) =>
      <button key={k} role="tab" aria-selected={cur[0] === k} className={cur[0] === k ? 'on' : ''} onClick={() => { S.setupTab = k; render(); }}>{l}</button>)}</div></nav>
    <Body />
  </section>;
}

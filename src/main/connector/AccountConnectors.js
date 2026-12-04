// Sign-in and API access for mail accounts (Gmail, Outlook via Microsoft Graph), Jira Cloud, Salesforce, GitHub, Bitbucket and Azure DevOps.
// Runs in the main process; the renderer only ever sees paths and results, never tokens.
const http = require('http');
const crypto = require('crypto');

const GOOGLE_SCOPES = [
  'openid', 'email',
  'https://www.googleapis.com/auth/gmail.modify', // read + change labels (mark as read); cannot send or delete
  'https://www.googleapis.com/auth/calendar.readonly',
].join(' ');
const MICROSOFT_SCOPES = 'openid email offline_access User.Read Mail.ReadWrite'; // ReadWrite only to set isRead
const SALESFORCE_API_VERSION = 'v62.0';
const SALESFORCE_PORT = 47890; // Salesforce matches the callback URL exactly, port included
const SALESFORCE_HOST = /^https:\/\/[a-z0-9.-]+\.(salesforce|force)\.com$/i;
const JIRA_SITE = /^https:\/\/[a-z0-9-]+\.atlassian\.net$/i;
const MAIL_HOSTS = { google: /^[a-z0-9-]+\.googleapis\.com$/i, microsoft: /^graph\.microsoft\.com$/i };

const b64url = (bytes) => bytes.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const withQuery = (base, queryParameters) => { const url = new URL(base); Object.entries(queryParameters).forEach(([parameterName, parameterValue]) => parameterValue && url.searchParams.set(parameterName, parameterValue)); return url.toString(); };
const noTrail = (text) => String(text || '').trim().replace(/\/+$/, '');

async function tokenPost(url, formParameters, what) {
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(formParameters) });
  const tokenResponse = await response.json().catch(() => ({}));
  if (!response.ok) { const error = new Error(`${what}: ${tokenResponse.error_description || tokenResponse.error || response.status}`); error.code = tokenResponse.error; throw error; }
  return tokenResponse;
}

// Installed-app sign-in: open the provider's page in the browser, wait for its redirect to this PC, PKCE throughout.
function browserSignIn({ open, name, authorizationUrl: buildAuthorizationUrl, redirectHost = '127.0.0.1', port = 0, path = '/' }) {
  return new Promise((resolve, reject) => {
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));
    let redirectUri;
    const server = http.createServer((request, response) => {
      const url = new URL(request.url, 'http://127.0.0.1');
      if (url.pathname !== path) { response.writeHead(404).end(); return; }
      const ok = url.searchParams.get('state') === state && url.searchParams.get('code');
      response.writeHead(200, { 'Content-Type': 'text/html' }).end(
        `<body style="font:16px system-ui;display:grid;place-items:center;height:90vh">${ok ? 'Signed in. You can close this tab and return to Workmate Desk.' : 'Sign-in failed. Return to Workmate Desk and try again.'}</body>`);
      server.close(); clearTimeout(timer);
      if (!ok) return reject(new Error(url.searchParams.get('error_description') || url.searchParams.get('error') || `${name} sign-in was cancelled`));
      resolve({ code: url.searchParams.get('code'), verifier, redirectUri });
    });
    const timer = setTimeout(() => { server.close(); reject(new Error(`${name} sign-in timed out`)); }, 5 * 60 * 1000);
    server.once('error', (error) => { clearTimeout(timer); reject(error.code === 'EADDRINUSE' ? new Error(`Port ${port} is busy; close whatever uses it and try again`) : error); });
    server.listen(port, '127.0.0.1', () => {
      redirectUri = `http://${redirectHost}:${server.address().port}${path === '/' ? '' : path}`;
      open(buildAuthorizationUrl(redirectUri, state, challenge));
    });
  });
}

// Before multi-account, the one Gmail sign-in lived in config.google, and links, urgency choices and saved
// AI reads were keyed by bare Gmail thread id. Move them under that account. Returns true if anything changed.
function migrate(config, aiCache = {}) {
  if (config.accounts) return false;
  const googleConfig = config.google || {};
  config.accounts = [];
  if (googleConfig.refresh && googleConfig.email) {
    const id = `google:${googleConfig.email.toLowerCase()}`;
    config.accounts.push({ id, provider: 'google', email: googleConfig.email, refresh: googleConfig.refresh, scope: googleConfig.scope });
    const withAccountPrefix = (keyedValues) => Object.fromEntries(Object.entries(keyedValues || {}).map(([key, value]) => [key.includes('|') ? key : `${id}|${key}`, value]));
    config.links = withAccountPrefix(config.links);
    config.urgency = { senders: {}, ...config.urgency, threads: withAccountPrefix(config.urgency?.threads) };
    for (const cacheKey of Object.keys(aiCache)) if (!cacheKey.includes('|')) { aiCache[`${id}|${cacheKey}`] = aiCache[cacheKey]; delete aiCache[cacheKey]; }
  }
  config.google = { clientId: googleConfig.clientId, secret: googleConfig.secret };
  return true;
}

function create({ getConfig, saveConfig, encrypt, decrypt, open }) {
  const config = () => getConfig();
  const access = new Map(); // account id / 'salesforce' -> { token, exp }
  const remember = (key, tokenResponse, seconds = tokenResponse.expires_in || 3600) => access.set(key, { token: tokenResponse.access_token, exp: Date.now() + seconds * 1000 });
  const fresh = (key) => { const cachedToken = access.get(key); return cachedToken && Date.now() < cachedToken.exp - 60_000 ? cachedToken.token : ''; };

  // ---------- mail accounts ----------
  const account = (id) => config().accounts.find((storedAccount) => storedAccount.id === id) || (() => { throw new Error('That mail account is no longer connected'); })();
  const microsoftLoginBaseUrl = () => `https://login.microsoftonline.com/${config().microsoft?.tenant || 'common'}/oauth2/v2.0`;

  async function accountToken(mailAccount, force) {
    if (!force && fresh(mailAccount.id)) return fresh(mailAccount.id);
    let tokenResponse;
    try {
      tokenResponse = mailAccount.provider === 'google'
        ? await tokenPost('https://oauth2.googleapis.com/token', { client_id: config().google.clientId, client_secret: decrypt(config().google.secret), refresh_token: decrypt(mailAccount.refresh), grant_type: 'refresh_token' }, mailAccount.email)
        : await tokenPost(`${microsoftLoginBaseUrl()}/token`, { client_id: config().microsoft.clientId, refresh_token: decrypt(mailAccount.refresh), grant_type: 'refresh_token', scope: MICROSOFT_SCOPES }, mailAccount.email);
    } catch (error) {
      if (error.code === 'invalid_grant' && !mailAccount.needsReconnect) { mailAccount.needsReconnect = true; saveConfig(); }
      throw new Error(`${mailAccount.email}: sign-in expired, reconnect it in Settings`);
    }
    if (tokenResponse.refresh_token) mailAccount.refresh = encrypt(tokenResponse.refresh_token); // Microsoft rotates refresh tokens
    if (mailAccount.needsReconnect || tokenResponse.refresh_token) { delete mailAccount.needsReconnect; saveConfig(); }
    remember(mailAccount.id, tokenResponse);
    return tokenResponse.access_token;
  }

  async function mailFetch(id, url, requestOptions = {}, retried) {
    const mailAccount = account(id);
    const parsedUrl = new URL(url);
    if (parsedUrl.protocol !== 'https:' || !MAIL_HOSTS[mailAccount.provider].test(parsedUrl.hostname)) throw new Error('Blocked URL for this account');
    const response = await fetch(parsedUrl, { ...requestOptions, headers: { ...requestOptions.headers, Authorization: `Bearer ${await accountToken(mailAccount, retried)}` } });
    if (response.status === 401 && !retried) return mailFetch(id, url, requestOptions, true);
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error?.message || `${mailAccount.provider === 'google' ? 'Google' : 'Microsoft'} API ${response.status}`);
    return body;
  }

  // a reconnect of an existing address keeps its place in the list
  function saveAccount(provider, email, tokenResponse, scope) {
    if (!email) throw new Error(`${provider === 'google' ? 'Google' : 'Microsoft'} did not say which mailbox you signed in to`);
    const id = `${provider}:${email.toLowerCase()}`;
    const mailAccount = { id, provider, email, refresh: encrypt(tokenResponse.refresh_token), scope };
    const list = config().accounts, existingIndex = list.findIndex((storedAccount) => storedAccount.id === id);
    if (existingIndex >= 0) list[existingIndex] = mailAccount; else list.push(mailAccount);
    remember(id, tokenResponse);
    saveConfig();
    return mailAccount;
  }

  async function connectGoogle(clientId, clientSecret, hint) {
    clientId = (clientId || config().google.clientId || '').trim();
    clientSecret = (clientSecret || decrypt(config().google.secret) || '').trim();
    if (!clientId.endsWith('.apps.googleusercontent.com')) throw new Error('Client ID should end with .apps.googleusercontent.com');
    if (!clientSecret) throw new Error('Client secret is required');
    const { code, verifier, redirectUri } = await browserSignIn({
      open, name: 'Google',
      authorizationUrl: (redirect, state, challenge) => withQuery('https://accounts.google.com/o/oauth2/v2/auth', {
        client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: GOOGLE_SCOPES, code_challenge: challenge,
        code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent', state, login_hint: hint,
      }),
    });
    const tokenResponse = await tokenPost('https://oauth2.googleapis.com/token', {
      client_id: clientId, client_secret: clientSecret, code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirectUri,
    }, 'Google sign-in');
    if (!tokenResponse.refresh_token) throw new Error('Google did not return a refresh token, try again');
    config().google = { clientId, secret: encrypt(clientSecret) };
    const currentUser = await (await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${tokenResponse.access_token}` } })).json();
    return saveAccount('google', currentUser.email, tokenResponse, tokenResponse.scope);
  }

  async function connectMicrosoft(clientId, tenant, hint) {
    clientId = (clientId || config().microsoft?.clientId || '').trim();
    tenant = (tenant || config().microsoft?.tenant || 'common').trim();
    if (!/^[0-9a-f-]{36}$/i.test(clientId)) throw new Error('Application (client) ID looks like 00000000-0000-0000-0000-000000000000');
    if (!/^[\w.-]+$/.test(tenant)) throw new Error('Directory (tenant) ID is a GUID, a domain, or "common"');
    config().microsoft = { clientId, tenant };
    const { code, verifier, redirectUri } = await browserSignIn({
      open, name: 'Microsoft', redirectHost: 'localhost', // Entra accepts any port on http://localhost for desktop apps
      authorizationUrl: (redirect, state, challenge) => withQuery(`${microsoftLoginBaseUrl()}/authorize`, {
        client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: MICROSOFT_SCOPES, code_challenge: challenge,
        code_challenge_method: 'S256', state, prompt: 'select_account', login_hint: hint,
      }),
    });
    const tokenResponse = await tokenPost(`${microsoftLoginBaseUrl()}/token`, {
      client_id: clientId, code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirectUri, scope: MICROSOFT_SCOPES,
    }, 'Microsoft sign-in');
    if (!tokenResponse.refresh_token) throw new Error('Microsoft did not return a refresh token; add the offline_access permission to the app');
    const currentUser = await (await fetch('https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName', { headers: { Authorization: `Bearer ${tokenResponse.access_token}` } })).json();
    return saveAccount('microsoft', currentUser.mail || currentUser.userPrincipalName, tokenResponse, tokenResponse.scope);
  }

  const reconnect = (id) => {
    const mailAccount = account(id);
    return mailAccount.provider === 'google' ? connectGoogle('', '', mailAccount.email) : connectMicrosoft('', '', mailAccount.email);
  };
  function removeAccount(id) {
    config().accounts = config().accounts.filter((storedAccount) => storedAccount.id !== id);
    access.delete(id);
    saveConfig();
  }

  // ---------- Jira Cloud (email + API token) ----------
  async function jiraFetch(apiPath, requestOptions = {}, jiraConfig = config().jira) {
    if (!jiraConfig?.token) throw new Error('Jira is not connected');
    if (!apiPath.startsWith('/') || apiPath.includes('..')) throw new Error('Bad Jira path');
    const response = await fetch(`${jiraConfig.site}/rest/api/3${apiPath}`, {
      ...requestOptions,
      headers: { ...requestOptions.headers, Authorization: 'Basic ' + Buffer.from(`${jiraConfig.email}:${decrypt(jiraConfig.token)}`).toString('base64'), Accept: 'application/json', 'Content-Type': 'application/json' },
    });
    const body = await response.json().catch(() => ({}));
    // status says the service answered (and refused): an automation knows such a write didn't happen
    if (!response.ok) throw Object.assign(new Error(body.errorMessages?.[0] || Object.values(body.errors || {})[0] || `Jira API ${response.status}`), { status: response.status });
    return body;
  }

  async function connectJira(site, email, token) {
    site = noTrail(site).replace(/^(?!https?:\/\/)/i, 'https://');
    if (/^https:\/\/[a-z0-9-]+$/i.test(site)) site += '.atlassian.net'; // just the site name
    email = String(email || '').trim(); token = String(token || '').trim();
    if (!JIRA_SITE.test(site)) throw new Error('Jira site looks like https://your-company.atlassian.net');
    if (!email || !token) throw new Error('Enter your Atlassian email and API token');
    const jiraConfig = { site, email, token: encrypt(token) };
    const currentUser = await jiraFetch('/myself', {}, jiraConfig);
    config().jira = { ...jiraConfig, user: { accountId: currentUser.accountId, name: currentUser.displayName } };
    saveConfig();
  }

  // ---------- Salesforce (OAuth web-server flow with PKCE, no client secret) ----------
  async function salesforceToken(force) {
    if (!force && fresh('salesforce')) return fresh('salesforce');
    const salesforceConfig = config().salesforce;
    if (!salesforceConfig?.refresh) throw new Error('Salesforce is not connected');
    let tokenResponse;
    try { tokenResponse = await tokenPost(`${salesforceConfig.loginUrl}/services/oauth2/token`, { grant_type: 'refresh_token', refresh_token: decrypt(salesforceConfig.refresh), client_id: salesforceConfig.clientId }, 'Salesforce'); }
    catch { throw new Error('Salesforce sign-in expired, reconnect it in Settings'); }
    if (tokenResponse.instance_url && SALESFORCE_HOST.test(tokenResponse.instance_url)) salesforceConfig.instanceUrl = tokenResponse.instance_url;
    remember('salesforce', tokenResponse, 50 * 60); // Salesforce sends no expiry; a 401 refreshes early anyway
    return tokenResponse.access_token;
  }

  async function salesforceFetch(apiPath, requestOptions = {}, retried) {
    if (!apiPath.startsWith('/') || apiPath.includes('..')) throw new Error('Bad Salesforce path');
    const token = await salesforceToken(retried); // first: a refresh can move the org to another instance
    const response = await fetch(`${config().salesforce.instanceUrl}/services/data/${SALESFORCE_API_VERSION}${apiPath}`, {
      ...requestOptions, headers: { ...requestOptions.headers, Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' },
    });
    if (response.status === 401 && !retried) return salesforceFetch(apiPath, requestOptions, true);
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error((Array.isArray(body) && body[0]?.message) || `Salesforce API ${response.status}`);
    return body;
  }

  async function connectSalesforce(clientId, loginUrl) {
    clientId = String(clientId || config().salesforce?.clientId || '').trim();
    loginUrl = noTrail(loginUrl || 'https://login.salesforce.com').replace(/^(?!https?:\/\/)/i, 'https://');
    if (!clientId) throw new Error('Paste the consumer key of your Salesforce app');
    if (!SALESFORCE_HOST.test(loginUrl)) throw new Error('Login URL is login.salesforce.com, test.salesforce.com or your My Domain (…my.salesforce.com)');
    const { code, verifier, redirectUri } = await browserSignIn({
      open, name: 'Salesforce', port: SALESFORCE_PORT, redirectHost: 'localhost', path: '/callback',
      authorizationUrl: (redirect, state, challenge) => withQuery(`${loginUrl}/services/oauth2/authorize`, {
        response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state, scope: 'api refresh_token',
      }),
    });
    const tokenResponse = await tokenPost(`${loginUrl}/services/oauth2/token`, {
      grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: redirectUri, code_verifier: verifier,
    }, 'Salesforce sign-in');
    if (!tokenResponse.refresh_token) throw new Error('Salesforce returned no refresh token: add the "Perform requests at any time (refresh_token, offline_access)" scope to the app');
    if (!SALESFORCE_HOST.test(tokenResponse.instance_url || '') || !SALESFORCE_HOST.test(new URL(tokenResponse.id).origin)) throw new Error('Salesforce answered from an unexpected address');
    const currentUser = await (await fetch(tokenResponse.id, { headers: { Authorization: `Bearer ${tokenResponse.access_token}` } })).json();
    config().salesforce = { clientId, loginUrl, refresh: encrypt(tokenResponse.refresh_token), instanceUrl: tokenResponse.instance_url, user: { id: currentUser.user_id, name: currentUser.display_name || currentUser.username } };
    remember('salesforce', tokenResponse, 50 * 60);
    saveConfig();
  }
  function disconnectSalesforce() { config().salesforce = { clientId: config().salesforce?.clientId, loginUrl: config().salesforce?.loginUrl }; access.delete('salesforce'); saveConfig(); }

  // ---------- code hosts: GitHub, Bitbucket Cloud and Azure DevOps (personal tokens) ----------
  const basic = (user, secret) => 'Basic ' + Buffer.from(`${user}:${secret}`).toString('base64');
  const CODE_HOSTS = {
    github: { name: 'GitHub', base: () => 'https://api.github.com', auth: (hostConfig) => `Bearer ${decrypt(hostConfig.token)}`, headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } },
    bitbucket: { name: 'Bitbucket', base: () => 'https://api.bitbucket.org/2.0', auth: (hostConfig) => basic(hostConfig.email, decrypt(hostConfig.token)), headers: { Accept: 'application/json' } },
    azure: { name: 'Azure DevOps', base: (hostConfig) => `https://dev.azure.com/${encodeURIComponent(hostConfig.org)}`, auth: (hostConfig) => basic('', decrypt(hostConfig.token)), headers: { Accept: 'application/json' } },
  };
  const codeHost = (host) => (Object.hasOwn(CODE_HOSTS, host) ? CODE_HOSTS[host] : (() => { throw new Error('Unknown code host'); })());

  async function codeFetch(host, apiPath, requestOptions = {}, hostConfig = config()[host]) {
    const hostInfo = codeHost(host);
    if (!hostConfig?.token) throw new Error(`${hostInfo.name} is not connected`);
    if (!apiPath.startsWith('/') || apiPath.includes('..')) throw new Error(`Bad ${hostInfo.name} path`);
    const response = await fetch(hostInfo.base(hostConfig) + apiPath, {
      ...requestOptions, headers: { 'Content-Type': 'application/json', ...hostInfo.headers, ...requestOptions.headers, Authorization: hostInfo.auth(hostConfig) },
    });
    if (response.status === 203) throw new Error(`${hostInfo.name} rejected the token; create a new one in Settings`); // Azure answers a bad token with its sign-in page
    if (response.status === 204) return {};
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.message || body.error?.message || `${hostInfo.name} API ${response.status}`);
    return body;
  }

  async function connectCode(host, fields = {}) {
    const token = String(fields.token || '').trim();
    if (!token) throw new Error(`Paste a ${codeHost(host).name} token`);
    const hostConfig = { token: encrypt(token) };
    if (host === 'bitbucket') {
      hostConfig.email = String(fields.email || '').trim();
      if (!hostConfig.email) throw new Error('Enter your Atlassian account email');
    }
    if (host === 'azure') {
      hostConfig.org = String(fields.org || '').trim().replace(/^https?:\/\/dev\.azure\.com\//i, '').replace(/^https?:\/\/([\w-]+)\.visualstudio\.com.*/i, '$1').split('/')[0];
      if (!/^[\w-]+$/.test(hostConfig.org)) throw new Error('Organization is the name after dev.azure.com/, for example contoso');
    }
    switch (host) {
      case 'github': { const user = await codeFetch(host, '/user', {}, hostConfig); hostConfig.user = { login: user.login, name: user.name || user.login }; break; }
      case 'bitbucket': { const user = await codeFetch(host, '/user', {}, hostConfig); hostConfig.user = { uuid: user.uuid, name: user.display_name }; break; }
      default: { const connection = await codeFetch(host, '/_apis/connectionData', {}, hostConfig); hostConfig.user = { id: connection.authenticatedUser.id, name: connection.authenticatedUser.providerDisplayName }; }
    }
    config()[host] = hostConfig;
    saveConfig();
  }
  function disconnectCode(host) {
    codeHost(host);
    const { email, org } = config()[host] || {};
    config()[host] = { email, org };
    saveConfig();
  }

  return { mailFetch, connectGoogle, connectMicrosoft, reconnect, removeAccount, jiraFetch, connectJira, salesforceFetch, connectSalesforce, disconnectSalesforce, codeFetch, connectCode, disconnectCode };
}

module.exports = { create, migrate, SALESFORCE_PORT, SALESFORCE_API_VERSION };

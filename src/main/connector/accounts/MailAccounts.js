// Mail accounts: as many Gmail and Outlook (Microsoft Graph) mailboxes as you like, each with its own sign-in. The app
// asks Gmail to read and change labels (mark as read) and Graph for Mail.ReadWrite (to set isRead): neither can send or
// delete mail. Calendar access is read-only (Google Calendar, and Outlook calendars through Graph's Calendars.Read).
const ServiceConnector = require('../../interfaces/ServiceConnector');
const OAuth = require('../../util/OAuth');

const GOOGLE_SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/calendar.readonly'].join(' ');
const MICROSOFT_SCOPES = 'openid email offline_access User.Read Mail.ReadWrite Calendars.Read';
// Outlook accounts signed in before calendars were supported granted only these. A refresh may not ask for more than
// was granted, so they keep refreshing with these (mail keeps working) until you reconnect them for the calendar.
const MICROSOFT_MAIL_SCOPES = 'openid email offline_access User.Read Mail.ReadWrite';
// each account may only reach its own provider's API
const MAIL_HOSTS = { google: /^[a-z0-9-]+\.googleapis\.com$/i, microsoft: /^graph\.microsoft\.com$/i };
const PROVIDER_NAME = { google: 'Google', microsoft: 'Microsoft' };

class MailAccounts extends ServiceConnector {
  // may this account's calendar be read? (Google: the first Gmail account's; Outlook: once it granted Calendars.Read)
  static canReadCalendar(account) {
    const scope = String(account?.scope || '');
    return account?.provider === 'google' ? /calendar/i.test(scope) : account?.provider === 'microsoft' && /Calendars\.Read/i.test(scope);
  }
  #account(id) { return this.config.accounts.find((account) => account.id === id) || (() => { throw new Error('That mail account is no longer connected'); })(); }
  #microsoftLogin() { return `https://login.microsoftonline.com/${this.config.microsoft?.tenant || 'common'}/oauth2/v2.0`; }

  #refresh(account) {
    switch (account.provider) {
      case 'google': return OAuth.tokenPost('https://oauth2.googleapis.com/token', { client_id: this.config.google.clientId, client_secret: this.decrypt(this.config.google.secret), refresh_token: this.decrypt(account.refresh), grant_type: 'refresh_token' }, account.email);
      case 'microsoft': return OAuth.tokenPost(`${this.#microsoftLogin()}/token`, { client_id: this.config.microsoft.clientId, refresh_token: this.decrypt(account.refresh), grant_type: 'refresh_token', scope: MailAccounts.canReadCalendar(account) ? MICROSOFT_SCOPES : MICROSOFT_MAIL_SCOPES }, account.email);
      default: throw new Error(`Unknown mail provider ${account.provider}`);
    }
  }

  async #accessToken(account, force) {
    if (!force && this.tokens.fresh(account.id)) return this.tokens.fresh(account.id);
    let tokens;
    try { tokens = await this.#refresh(account); } catch (error) {
      if (error.code === 'invalid_grant' && !account.needsReconnect) { account.needsReconnect = true; this.saveConfig(); }
      throw new Error(`${account.email}: sign-in expired, reconnect it in Settings`);
    }
    if (tokens.refresh_token) account.refresh = this.encrypt(tokens.refresh_token); // Microsoft rotates refresh tokens
    if (account.needsReconnect || tokens.refresh_token) { delete account.needsReconnect; this.saveConfig(); }
    this.tokens.remember(account.id, tokens);
    return tokens.access_token;
  }

  // one request for one account; a 401 refreshes the token once
  async request(id, url, options = {}, retried = false) {
    const account = this.#account(id);
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || !MAIL_HOSTS[account.provider].test(parsed.hostname)) throw new Error('Blocked URL for this account');
    const response = await fetch(parsed, { ...options, headers: { ...options.headers, Authorization: `Bearer ${await this.#accessToken(account, retried)}` } });
    if (response.status === 401 && !retried) return this.request(id, url, options, true);
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error?.message || `${PROVIDER_NAME[account.provider]} API ${response.status}`);
    return body;
  }

  // a reconnect of an existing address keeps its place in the list
  #saveAccount(provider, email, tokens, scope) {
    if (!email) throw new Error(`${PROVIDER_NAME[provider]} did not say which mailbox you signed in to`);
    const id = `${provider}:${email.toLowerCase()}`;
    const account = { id, provider, email, refresh: this.encrypt(tokens.refresh_token), scope };
    const list = this.config.accounts, index = list.findIndex((stored) => stored.id === id);
    if (index >= 0) list[index] = account; else list.push(account);
    this.tokens.remember(id, tokens);
    this.saveConfig();
    return account;
  }

  async connectGoogle(clientId, clientSecret, hint) {
    clientId = (clientId || this.config.google.clientId || '').trim();
    clientSecret = (clientSecret || this.decrypt(this.config.google.secret) || '').trim();
    if (!clientId.endsWith('.apps.googleusercontent.com')) throw new Error('Client ID should end with .apps.googleusercontent.com');
    if (!clientSecret) throw new Error('Client secret is required');
    const { code, verifier, redirectUri } = await OAuth.signIn({
      open: this.open, name: 'Google',
      authorizationUrl: (redirect, state, challenge) => OAuth.withQuery('https://accounts.google.com/o/oauth2/v2/auth', {
        client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: GOOGLE_SCOPES, code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent', state, login_hint: hint,
      }),
    });
    const tokens = await OAuth.tokenPost('https://oauth2.googleapis.com/token', { client_id: clientId, client_secret: clientSecret, code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirectUri }, 'Google sign-in');
    if (!tokens.refresh_token) throw new Error('Google did not return a refresh token, try again');
    this.config.google = { clientId, secret: this.encrypt(clientSecret) };
    const user = await (await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${tokens.access_token}` } })).json();
    return this.#saveAccount('google', user.email, tokens, tokens.scope);
  }

  async connectMicrosoft(clientId, tenant, hint) {
    clientId = (clientId || this.config.microsoft?.clientId || '').trim();
    tenant = (tenant || this.config.microsoft?.tenant || 'common').trim();
    if (!/^[0-9a-f-]{36}$/i.test(clientId)) throw new Error('Application (client) ID looks like 00000000-0000-0000-0000-000000000000');
    if (!/^[\w.-]+$/.test(tenant)) throw new Error('Directory (tenant) ID is a GUID, a domain, or "common"');
    this.config.microsoft = { clientId, tenant };
    const { code, verifier, redirectUri } = await OAuth.signIn({
      open: this.open, name: 'Microsoft', redirectHost: 'localhost', // Entra accepts any port on http://localhost for desktop apps
      authorizationUrl: (redirect, state, challenge) => OAuth.withQuery(`${this.#microsoftLogin()}/authorize`, {
        client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: MICROSOFT_SCOPES, code_challenge: challenge, code_challenge_method: 'S256', state, prompt: 'select_account', login_hint: hint,
      }),
    });
    const tokens = await OAuth.tokenPost(`${this.#microsoftLogin()}/token`, { client_id: clientId, code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirectUri, scope: MICROSOFT_SCOPES }, 'Microsoft sign-in');
    if (!tokens.refresh_token) throw new Error('Microsoft did not return a refresh token; add the offline_access permission to the app');
    const user = await (await fetch('https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName', { headers: { Authorization: `Bearer ${tokens.access_token}` } })).json();
    return this.#saveAccount('microsoft', user.mail || user.userPrincipalName, tokens, tokens.scope);
  }

  reconnect(id) {
    const account = this.#account(id);
    return account.provider === 'google' ? this.connectGoogle('', '', account.email) : this.connectMicrosoft('', '', account.email);
  }
  remove(id) {
    this.config.accounts = this.config.accounts.filter((account) => account.id !== id);
    this.tokens.forget(id);
    this.saveConfig();
  }
}

module.exports = MailAccounts;

// Mail accounts: as many Gmail and Outlook (Microsoft Graph) mailboxes as you like, each with its own sign-in. The app
// asks Gmail to read and change labels (mark as read) and Graph for Mail.ReadWrite (to set isRead): neither can send or
// delete mail. Calendar access is read-only (Google Calendar, and Outlook calendars through Graph's Calendars.Read).
// What differs between Gmail and Outlook lives in MailProviders.js; this keeps the accounts and their tokens.
const ServiceConnector = require('../../interfaces/ServiceConnector');
const Http = require('../../util/Http');
const { PROVIDERS, MICROSOFT_SCOPES, MICROSOFT_MAIL_SCOPES } = require('./MailProviders');

const PROVIDER_CLASS = Object.fromEntries(PROVIDERS.map((Provider) => [new Provider({}).id, Provider]));

class MailAccounts extends ServiceConnector {
  static MICROSOFT_SCOPES = MICROSOFT_SCOPES;
  static MICROSOFT_MAIL_SCOPES = MICROSOFT_MAIL_SCOPES;
  #providers;

  constructor(dependencies) {
    super(dependencies);
    this.#providers = Object.fromEntries(Object.entries(PROVIDER_CLASS).map(([id, Provider]) => [id, new Provider(this)]));
  }

  // may this account's calendar be read? (Google: a Gmail account that granted it; Outlook: once it granted Calendars.Read)
  static canReadCalendar(account) { return !!PROVIDER_CLASS[account?.provider]?.canReadCalendar(account); }
  #account(id) { return this.config.accounts.find((account) => account.id === id) || (() => { throw new Error('That mail account is no longer connected'); })(); }
  #provider(id) { return this.#providers[id] || (() => { throw new Error(`Unknown mail provider ${id}`); })(); }

  async #accessToken(account, force) {
    if (!force && this.tokens.fresh(account.id)) return this.tokens.fresh(account.id);
    let tokens;
    try { tokens = await this.#provider(account.provider).refresh(account); } catch (error) {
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
    const account = this.#account(id), provider = this.#provider(account.provider);
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || !provider.apiHost.test(parsed.hostname)) throw new Error('Blocked URL for this account');
    const response = await Http.send(parsed, { ...options, headers: { ...options.headers, Authorization: `Bearer ${await this.#accessToken(account, retried)}` } }, { name: provider.name });
    if (response.status === 401 && !retried) return this.request(id, url, options, true);
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(MailAccounts.problem(provider, response, body, account)), { status: response.status });
    return body;
  }

  // what went wrong, in words: the service's own message, or for a 401 the reason it gives in the WWW-Authenticate
  // header (Microsoft's and Google's 401s often have no body) and what to do about it
  static problem(provider, response, body, account = null) {
    const said = body?.error?.message || (typeof body?.error === 'string' ? body.error : '');
    if (response.status !== 401) return said || `${provider.name} API ${response.status}`;
    if (provider.id === 'microsoft' && provider.constructor.isGuestWithoutMailbox(account?.email)) return provider.constructor.GUEST_HELP;
    const header = response.headers?.get?.('www-authenticate') || '';
    const reason = said || (header.match(/error_description="([^"]+)"/i) || header.match(/error="([^"]+)"/i) || [])[1] || 'it refused the sign-in';
    return `${provider.name} said 401 (${reason}). Click Reconnect on this account in Settings. If it keeps happening, ${provider.setupHint}`;
  }

  // a reconnect of an existing address keeps its place in the list
  #saveAccount(providerId, { email, tokens, scope }) {
    if (!email) throw new Error(`${this.#provider(providerId).name} did not say which mailbox you signed in to`);
    const id = `${providerId}:${email.toLowerCase()}`;
    const account = { id, provider: providerId, email, refresh: this.encrypt(tokens.refresh_token), scope };
    const list = this.config.accounts, index = list.findIndex((stored) => stored.id === id);
    if (index >= 0) list[index] = account; else list.push(account);
    this.tokens.remember(id, tokens);
    this.saveConfig();
    return account;
  }

  async connectGoogle(clientId, clientSecret, hint) { return this.#saveAccount('google', await this.#provider('google').signIn({ clientId, clientSecret, hint })); }
  async connectMicrosoft(clientId, tenant, hint) { return this.#saveAccount('microsoft', await this.#provider('microsoft').signIn({ clientId, tenant, hint })); }
  async reconnect(id) {
    const account = this.#account(id);
    return this.#saveAccount(account.provider, await this.#provider(account.provider).reconnect(account));
  }
  remove(id) {
    this.config.accounts = this.config.accounts.filter((account) => account.id !== id);
    this.tokens.forget(id);
    this.saveConfig();
  }
}

module.exports = MailAccounts;

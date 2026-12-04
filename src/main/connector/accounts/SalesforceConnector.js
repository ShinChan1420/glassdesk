// Salesforce: an External Client App's consumer key, signed in through the browser (web-server flow with PKCE, no
// secret). A refresh can move the org to another instance, so the instance URL comes from each token answer.
const ServiceConnector = require('../../interfaces/ServiceConnector');
const OAuth = require('../../util/OAuth');

const API_VERSION = 'v62.0';
const PORT = 47890; // Salesforce matches the callback URL exactly, port included
const HOST = /^https:\/\/[a-z0-9.-]+\.(salesforce|force)\.com$/i;

class SalesforceConnector extends ServiceConnector {
  static API_VERSION = API_VERSION;
  static PORT = PORT;

  async #accessToken(force) {
    if (!force && this.tokens.fresh('salesforce')) return this.tokens.fresh('salesforce');
    const salesforce = this.config.salesforce;
    if (!salesforce?.refresh) throw new Error('Salesforce is not connected');
    let tokens;
    try { tokens = await OAuth.tokenPost(`${salesforce.loginUrl}/services/oauth2/token`, { grant_type: 'refresh_token', refresh_token: this.decrypt(salesforce.refresh), client_id: salesforce.clientId }, 'Salesforce'); }
    catch { throw new Error('Salesforce sign-in expired, reconnect it in Settings'); }
    if (tokens.instance_url && HOST.test(tokens.instance_url)) salesforce.instanceUrl = tokens.instance_url;
    this.tokens.remember('salesforce', tokens, 50 * 60); // Salesforce sends no expiry; a 401 refreshes early anyway
    return tokens.access_token;
  }

  async request(apiPath, options = {}, retried = false) {
    ServiceConnector.checkPath(apiPath, 'Salesforce');
    const token = await this.#accessToken(retried); // first: a refresh can move the org to another instance
    const response = await fetch(`${this.config.salesforce.instanceUrl}/services/data/${API_VERSION}${apiPath}`, {
      ...options, headers: { ...options.headers, Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' },
    });
    if (response.status === 401 && !retried) return this.request(apiPath, options, true);
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error((Array.isArray(body) && body[0]?.message) || `Salesforce API ${response.status}`);
    return body;
  }

  async connect(clientIdInput, loginUrlInput) {
    const clientId = String(clientIdInput || this.config.salesforce?.clientId || '').trim();
    const loginUrl = ServiceConnector.trimmed(loginUrlInput || 'https://login.salesforce.com').replace(/^(?!https?:\/\/)/i, 'https://');
    if (!clientId) throw new Error('Paste the consumer key of your Salesforce app');
    if (!HOST.test(loginUrl)) throw new Error('Login URL is login.salesforce.com, test.salesforce.com or your My Domain (…my.salesforce.com)');
    const { code, verifier, redirectUri } = await OAuth.signIn({
      open: this.open, name: 'Salesforce', port: PORT, redirectHost: 'localhost', path: '/callback',
      authorizationUrl: (redirect, state, challenge) => OAuth.withQuery(`${loginUrl}/services/oauth2/authorize`, { response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state, scope: 'api refresh_token' }),
    });
    const tokens = await OAuth.tokenPost(`${loginUrl}/services/oauth2/token`, { grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: redirectUri, code_verifier: verifier }, 'Salesforce sign-in');
    if (!tokens.refresh_token) throw new Error('Salesforce returned no refresh token: add the "Perform requests at any time (refresh_token, offline_access)" scope to the app');
    if (!HOST.test(tokens.instance_url || '') || !HOST.test(new URL(tokens.id).origin)) throw new Error('Salesforce answered from an unexpected address');
    const user = await (await fetch(tokens.id, { headers: { Authorization: `Bearer ${tokens.access_token}` } })).json();
    this.config.salesforce = { clientId, loginUrl, refresh: this.encrypt(tokens.refresh_token), instanceUrl: tokens.instance_url, user: { id: user.user_id, name: user.display_name || user.username } };
    this.tokens.remember('salesforce', tokens, 50 * 60);
    this.saveConfig();
  }
  disconnect() { this.config.salesforce = { clientId: this.config.salesforce?.clientId, loginUrl: this.config.salesforce?.loginUrl }; this.tokens.forget('salesforce'); this.saveConfig(); }
}

module.exports = SalesforceConnector;

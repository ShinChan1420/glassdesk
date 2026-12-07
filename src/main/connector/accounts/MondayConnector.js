// monday.com: a personal API token; GraphQL over one endpoint. Status changes show up under your name.
const HttpConnector = require('../../interfaces/HttpConnector');

const API_VERSION = '2026-10';

class MondayConnector extends HttpConnector {
  get name() { return 'monday.com'; }
  settings() { return this.config.monday; }
  baseUrl() { return 'https://api.monday.com'; }
  authHeaders(monday) { return { Authorization: this.decrypt(monday.token), 'API-Version': API_VERSION }; }
  errorMessage(body) { return body.errors?.[0]?.message || body.error_message; }

  // GraphQL answers errors with 200, so they're checked here
  async query(graphql, variables = {}, settings = this.settings()) {
    const body = await this.request('/v2', { method: 'POST', body: JSON.stringify({ query: String(graphql), variables }) }, settings);
    if (body.errors?.length || body.error_message) throw new Error(this.errorMessage(body));
    return body.data;
  }

  async connect(tokenInput) {
    const token = String(tokenInput || '').trim();
    if (!token) throw new Error('Enter your monday.com API token');
    const monday = { token: this.encrypt(token) };
    const { me } = await this.query('{ me { id name email account { slug } } }', {}, monday);
    this.config.monday = { ...monday, user: { id: String(me.id), name: me.name, email: me.email }, slug: me.account?.slug || '' };
    this.saveConfig();
  }
  disconnect() { this.config.monday = {}; this.saveConfig(); }
}

module.exports = MondayConnector;

// Jira Cloud: your Atlassian email and an API token. Comments and status changes show up under your name.
const ServiceConnector = require('../../interfaces/ServiceConnector');
const HttpConnector = require('../../interfaces/HttpConnector');

const JIRA_SITE = /^https:\/\/[a-z0-9-]+\.atlassian\.net$/i;

class JiraConnector extends HttpConnector {
  get name() { return 'Jira'; }
  settings() { return this.config.jira; }
  baseUrl(jira) { return `${jira.site}/rest/api/3`; }
  authHeaders(jira) { return { Authorization: 'Basic ' + Buffer.from(`${jira.email}:${this.decrypt(jira.token)}`).toString('base64') }; }
  errorMessage(body) { return body.errorMessages?.[0] || Object.values(body.errors || {})[0]; }

  async connect(siteInput, emailInput, tokenInput) {
    let site = ServiceConnector.trimmed(siteInput).replace(/^(?!https?:\/\/)/i, 'https://');
    if (/^https:\/\/[a-z0-9-]+$/i.test(site)) site += '.atlassian.net'; // just the site name
    const email = String(emailInput || '').trim(), token = String(tokenInput || '').trim();
    if (!JIRA_SITE.test(site)) throw new Error('Jira site looks like https://your-company.atlassian.net');
    if (!email || !token) throw new Error('Enter your Atlassian email and API token');
    const jira = { site, email, token: this.encrypt(token) };
    const user = await this.request('/myself', {}, jira);
    this.config.jira = { ...jira, user: { accountId: user.accountId, name: user.displayName } };
    this.saveConfig();
  }
  // the site and email stay, so reconnecting only needs a new token
  disconnect() { this.config.jira = { site: this.config.jira?.site, email: this.config.jira?.email }; this.saveConfig(); }
}

module.exports = JiraConnector;

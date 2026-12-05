// Jira Cloud: your Atlassian email and an API token. Comments and status changes show up under your name.
const ServiceConnector = require('../../interfaces/ServiceConnector');

const JIRA_SITE = /^https:\/\/[a-z0-9-]+\.atlassian\.net$/i;

class JiraConnector extends ServiceConnector {
  // a 4xx/5xx is thrown with its status, so an automation knows the service answered (and refused)
  async request(apiPath, options = {}, jira = this.config.jira) {
    if (!jira?.token) throw new Error('Jira is not connected');
    ServiceConnector.checkPath(apiPath, 'Jira');
    const response = await fetch(`${jira.site}/rest/api/3${apiPath}`, {
      ...options,
      headers: { ...options.headers, Authorization: 'Basic ' + Buffer.from(`${jira.email}:${this.decrypt(jira.token)}`).toString('base64'), Accept: 'application/json', 'Content-Type': 'application/json' },
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(body.errorMessages?.[0] || Object.values(body.errors || {})[0] || `Jira API ${response.status}`), { status: response.status });
    return body;
  }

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

// Code hosts with personal tokens: GitHub, Bitbucket Cloud and Azure DevOps. Comments and status changes show up
// under your name.
const ServiceConnector = require('../../interfaces/ServiceConnector');

const basic = (user, secret) => 'Basic ' + Buffer.from(`${user}:${secret}`).toString('base64');

class CodeHostConnector extends ServiceConnector {
  // what differs per host: its name, API base, how the token is sent, and its headers
  #host(host) {
    switch (host) {
      case 'github': return { name: 'GitHub', base: () => 'https://api.github.com', auth: (settings) => `Bearer ${this.decrypt(settings.token)}`, headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } };
      case 'bitbucket': return { name: 'Bitbucket', base: () => 'https://api.bitbucket.org/2.0', auth: (settings) => basic(settings.email, this.decrypt(settings.token)), headers: { Accept: 'application/json' } };
      case 'azure': return { name: 'Azure DevOps', base: (settings) => `https://dev.azure.com/${encodeURIComponent(settings.org)}`, auth: (settings) => basic('', this.decrypt(settings.token)), headers: { Accept: 'application/json' } };
      default: throw new Error('Unknown code host');
    }
  }

  async request(host, apiPath, options = {}, settings = this.config[host]) {
    const info = this.#host(host);
    if (!settings?.token) throw new Error(`${info.name} is not connected`);
    ServiceConnector.checkPath(apiPath, info.name);
    const response = await fetch(info.base(settings) + apiPath, { ...options, headers: { 'Content-Type': 'application/json', ...info.headers, ...options.headers, Authorization: info.auth(settings) } });
    if (response.status === 203) throw new Error(`${info.name} rejected the token; create a new one in Settings`); // Azure answers a bad token with its sign-in page
    if (response.status === 204) return {};
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.message || body.error?.message || `${info.name} API ${response.status}`);
    return body;
  }

  // who you are on that host, checked with the new token before it's kept
  async #whoAmI(host, settings) {
    switch (host) {
      case 'github': { const user = await this.request(host, '/user', {}, settings); return { login: user.login, name: user.name || user.login }; }
      case 'bitbucket': { const user = await this.request(host, '/user', {}, settings); return { uuid: user.uuid, name: user.display_name }; }
      default: { const connection = await this.request(host, '/_apis/connectionData', {}, settings); return { id: connection.authenticatedUser.id, name: connection.authenticatedUser.providerDisplayName }; }
    }
  }

  async connect(host, fields = {}) {
    const token = String(fields.token || '').trim();
    if (!token) throw new Error(`Paste a ${this.#host(host).name} token`);
    const settings = { token: this.encrypt(token) };
    if (host === 'bitbucket') {
      settings.email = String(fields.email || '').trim();
      if (!settings.email) throw new Error('Enter your Atlassian account email');
    }
    if (host === 'azure') {
      settings.org = String(fields.org || '').trim().replace(/^https?:\/\/dev\.azure\.com\//i, '').replace(/^https?:\/\/([\w-]+)\.visualstudio\.com.*/i, '$1').split('/')[0];
      if (!/^[\w-]+$/.test(settings.org)) throw new Error('Organization is the name after dev.azure.com/, for example contoso');
    }
    settings.user = await this.#whoAmI(host, settings);
    this.config[host] = settings;
    this.saveConfig();
  }
  // the email and organisation stay, so reconnecting only needs a new token
  disconnect(host) {
    this.#host(host);
    const { email, org } = this.config[host] || {};
    this.config[host] = { email, org };
    this.saveConfig();
  }
}

module.exports = CodeHostConnector;

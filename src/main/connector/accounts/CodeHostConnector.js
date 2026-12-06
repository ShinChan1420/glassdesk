// Code hosts with personal tokens: GitHub, Bitbucket Cloud and Azure DevOps. Comments and status changes show up
// under your name.
//
//   CodeHost (HttpConnector)       a host you sign in to with a token: connect / disconnect / request, the same for all
//     GitHubHost, BitbucketHost, AzureDevOpsHost   what differs: address, how the token is sent, extra fields, who you are
//   CodeHostConnector              the hosts by id, with the names the controllers already use
const HttpConnector = require('../../interfaces/HttpConnector');

const basic = (user, secret) => 'Basic ' + Buffer.from(`${user}:${secret}`).toString('base64');

class CodeHost extends HttpConnector {
  constructor(dependencies) {
    super(dependencies);
    if (new.target === CodeHost) throw new TypeError('CodeHost is abstract: extend it');
  }
  get id() { throw new Error(`${this.constructor.name}: id isn't set`); }
  settings() { return this.config[this.id]; }
  // fields this host needs beyond the token, read from what you typed; throws when one is missing or wrong
  extraFields() { return {}; }
  // who you are on this host, checked with the new token before it's kept
  async whoAmI() { throw new Error(`${this.constructor.name}: whoAmI() isn't implemented`); }
  // what stays when you disconnect, so reconnecting only needs a new token
  kept() { return {}; }

  async connect(fields = {}) {
    const token = String(fields.token || '').trim();
    if (!token) throw new Error(`Paste a ${this.name} token`);
    const settings = { token: this.encrypt(token), ...this.extraFields(fields) };
    settings.user = await this.whoAmI(settings);
    this.config[this.id] = settings;
    this.saveConfig();
  }
  disconnect() { this.config[this.id] = this.kept(this.config[this.id] || {}); this.saveConfig(); }
}

class GitHubHost extends CodeHost {
  get id() { return 'github'; }
  get name() { return 'GitHub'; }
  baseUrl() { return 'https://api.github.com'; }
  headers() { return { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }; }
  authHeaders(settings) { return { Authorization: `Bearer ${this.decrypt(settings.token)}` }; }
  async whoAmI(settings) { const user = await this.request('/user', {}, settings); return { login: user.login, name: user.name || user.login }; }
}

class BitbucketHost extends CodeHost {
  get id() { return 'bitbucket'; }
  get name() { return 'Bitbucket'; }
  baseUrl() { return 'https://api.bitbucket.org/2.0'; }
  authHeaders(settings) { return { Authorization: basic(settings.email, this.decrypt(settings.token)) }; }
  extraFields(fields) {
    const email = String(fields.email || '').trim();
    if (!email) throw new Error('Enter your Atlassian account email');
    return { email };
  }
  kept({ email }) { return { email }; }
  async whoAmI(settings) { const user = await this.request('/user', {}, settings); return { uuid: user.uuid, name: user.display_name }; }
}

class AzureDevOpsHost extends CodeHost {
  get id() { return 'azure'; }
  get name() { return 'Azure DevOps'; }
  baseUrl(settings) { return `https://dev.azure.com/${encodeURIComponent(settings.org)}`; }
  authHeaders(settings) { return { Authorization: basic('', this.decrypt(settings.token)) }; }
  extraFields(fields) {
    const org = String(fields.org || '').trim().replace(/^https?:\/\/dev\.azure\.com\//i, '').replace(/^https?:\/\/([\w-]+)\.visualstudio\.com.*/i, '$1').split('/')[0];
    if (!/^[\w-]+$/.test(org)) throw new Error('Organization is the name after dev.azure.com/, for example contoso');
    return { org };
  }
  kept({ org }) { return { org }; }
  // Azure answers a bad token with its sign-in page (203), not a 401
  read(response) {
    if (response.status === 203) throw Object.assign(new Error(`${this.name} rejected the token; create a new one in Settings`), { status: 401 });
    return super.read(response);
  }
  async whoAmI(settings) {
    const connection = await this.request('/_apis/connectionData', {}, settings);
    return { id: connection.authenticatedUser.id, name: connection.authenticatedUser.providerDisplayName };
  }
}

class CodeHostConnector {
  static HOSTS = [GitHubHost, BitbucketHost, AzureDevOpsHost];
  #hosts;

  constructor(dependencies) {
    this.#hosts = Object.fromEntries(CodeHostConnector.HOSTS.map((Host) => { const host = new Host(dependencies); return [host.id, host]; }));
  }

  #host(id) { return this.#hosts[id] || (() => { throw new Error('Unknown code host'); })(); }
  request(host, apiPath, options = {}, settings) { return this.#host(host).request(apiPath, options, settings ?? this.#host(host).settings()); }
  connect(host, fields = {}) { return this.#host(host).connect(fields); }
  disconnect(host) { return this.#host(host).disconnect(); }
}

module.exports = CodeHostConnector;
module.exports.CodeHost = CodeHost;

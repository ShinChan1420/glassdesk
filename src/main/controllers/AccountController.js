// Signing in to mail, Jira, Salesforce, code hosts, Asana and Everhour, and the window's requests to them (tokens
// never leave the main process: the window only sends paths and gets results).
const IpcController = require('../interfaces/IpcController');

class AccountController extends IpcController {
  #accounts; #asana; #everhour; #attachments; #config; #publicConfig; #onTimerChanged;

  constructor({ accounts, asana, everhour, attachments, config, publicConfig, onTimerChanged }) {
    super();
    this.#accounts = accounts; this.#asana = asana; this.#everhour = everhour; this.#attachments = attachments;
    this.#config = config; this.#publicConfig = publicConfig; this.#onTimerChanged = onTimerChanged;
  }

  // does something, then returns the settings as the window may see them
  #then(action) { return async (...args) => { await action(...args); return this.#publicConfig.build(); }; }

  async #everhourRequest(apiPath, options) {
    const response = await this.#everhour.request(apiPath, options);
    if (apiPath.startsWith('/timers') && options?.method && options.method !== 'GET') this.#onTimerChanged();
    return response;
  }

  routes() {
    const accounts = this.#accounts, config = this.#config;
    return {
      'google:connect': this.#then((id, secret) => accounts.connectGoogle(id, secret)),
      'ms:connect': this.#then((id, tenant) => accounts.connectMicrosoft(id, tenant)),
      'account:reconnect': this.#then((id) => accounts.reconnect(id)),
      'account:remove': this.#then((id) => accounts.removeAccount(id)),
      'mail:fetch': (id, url, options) => accounts.mailFetch(id, url, options),
      'jira:connect': this.#then((site, email, token) => accounts.connectJira(site, email, token)),
      'jira:disconnect': this.#then(() => { config.data.jira = { site: config.data.jira?.site, email: config.data.jira?.email }; config.save(); }),
      'jira:fetch': (apiPath, options) => accounts.jiraFetch(apiPath, options),
      'sf:connect': this.#then((id, loginUrl) => accounts.connectSalesforce(id, loginUrl)),
      'sf:disconnect': this.#then(() => accounts.disconnectSalesforce()),
      'sf:fetch': (apiPath, options) => accounts.salesforceFetch(apiPath, options),
      'code:connect': this.#then((host, fields) => accounts.connectCode(host, fields)),
      'code:disconnect': this.#then((host) => accounts.disconnectCode(host)),
      'code:fetch': (host, apiPath, options) => accounts.codeFetch(host, apiPath, options),
      'asana:connect': this.#then((token) => this.#asana.connect(token)),
      'asana:workspace': this.#then((gid) => this.#asana.setWorkspace(gid)),
      'asana:disconnect': this.#then(() => this.#asana.disconnect()),
      'asana:fetch': (apiPath, options) => this.#asana.request(apiPath, options),
      'asana:attachments': (gid) => this.#attachments.taskAttachments(gid),
      'asana:upload': (gid, file) => this.#attachments.uploadAttachment(gid, file),
      'everhour:connect': this.#then((key) => this.#everhour.connect(key)),
      'everhour:disconnect': this.#then(() => this.#everhour.disconnect()),
      'everhour:fetch': (apiPath, options) => this.#everhourRequest(apiPath, options),
    };
  }
}

module.exports = AccountController;

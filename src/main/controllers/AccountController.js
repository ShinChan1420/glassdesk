// Signing in to mail, Jira, Salesforce, code hosts, Asana and Everhour, and the window's requests to them (tokens
// never leave the main process: the window only sends paths and gets results).
const IpcController = require('../interfaces/IpcController');
const OAuth = require('../util/OAuth');

class AccountController extends IpcController {
  #accounts; #asana; #everhour; #attachments; #publicConfig; #onTimerChanged;

  constructor({ accounts, asana, everhour, attachments, publicConfig, onTimerChanged }) {
    super();
    this.#accounts = accounts; this.#asana = asana; this.#everhour = everhour; this.#attachments = attachments;
    this.#publicConfig = publicConfig; this.#onTimerChanged = onTimerChanged;
  }

  #then(action) { return this.withConfig(action, this.#publicConfig); }

  async #everhourRequest(apiPath, options) {
    const response = await this.#everhour.request(apiPath, options);
    if (apiPath.startsWith('/timers') && options?.method && options.method !== 'GET') this.#onTimerChanged();
    return response;
  }

  routes() {
    const accounts = this.#accounts;
    return {
      'google:connect': this.#then((id, secret) => accounts.connectGoogle(id, secret)),
      'ms:connect': this.#then((id, tenant) => accounts.connectMicrosoft(id, tenant)),
      'account:reconnect': this.#then((id) => accounts.reconnect(id)),
      'signin:cancel': () => OAuth.cancelAll(), // the window's Cancel / Try again on a sign-in waiting for the browser
      'account:remove': this.#then((id) => accounts.removeAccount(id)),
      'mail:fetch': (id, url, options) => accounts.mailFetch(id, url, options),
      'jira:connect': this.#then((site, email, token) => accounts.connectJira(site, email, token)),
      'jira:disconnect': this.#then(() => accounts.disconnectJira()),
      'jira:fetch': (apiPath, options) => accounts.jiraFetch(apiPath, options),
      'monday:connect': this.#then((token) => accounts.connectMonday(token)),
      'monday:disconnect': this.#then(() => accounts.disconnectMonday()),
      'monday:query': (graphql, variables) => accounts.mondayQuery(graphql, variables),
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
      'asana:attachments': (gid) => this.#attachments.forTask(gid),
      'asana:upload': (gid, file) => this.#attachments.upload(gid, file),
      'everhour:connect': this.#then((key) => this.#everhour.connect(key)),
      'everhour:disconnect': this.#then(() => this.#everhour.disconnect()),
      'everhour:fetch': (apiPath, options) => this.#everhourRequest(apiPath, options),
    };
  }
}

module.exports = AccountController;

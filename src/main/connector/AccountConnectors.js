// Every signed-in service the window reaches through the main process: mail accounts (Gmail, Outlook), Jira Cloud,
// Salesforce and code hosts. The window only ever sends paths and gets results, never tokens.
// One connector per service (connector/accounts/); this keeps the names the controllers use.
const MailAccounts = require('./accounts/MailAccounts');
const JiraConnector = require('./accounts/JiraConnector');
const MondayConnector = require('./accounts/MondayConnector');
const SalesforceConnector = require('./accounts/SalesforceConnector');
const CodeHostConnector = require('./accounts/CodeHostConnector');
const TokenCache = require('./accounts/TokenCache');
const AccountMigration = require('../models/AccountMigration');

class AccountConnectors {
  static SALESFORCE_PORT = SalesforceConnector.PORT;
  static SALESFORCE_API_VERSION = SalesforceConnector.API_VERSION;

  // settings: { getConfig, saveConfig, encrypt, decrypt, open }
  constructor(settings) {
    const shared = { ...settings, tokens: new TokenCache() };
    this.mail = new MailAccounts(shared);
    this.jira = new JiraConnector(shared);
    this.monday = new MondayConnector(shared);
    this.salesforce = new SalesforceConnector(shared);
    this.code = new CodeHostConnector(shared);
  }

  static create(settings) { return new AccountConnectors(settings); }
  static migrate(config, aiCache) { return AccountMigration.run(config, aiCache); }

  mailFetch(id, url, options, retried) { return this.mail.request(id, url, options, retried); }
  connectGoogle(clientId, secret, hint) { return this.mail.connectGoogle(clientId, secret, hint); }
  connectMicrosoft(clientId, tenant, hint) { return this.mail.connectMicrosoft(clientId, tenant, hint); }
  reconnect(id) { return this.mail.reconnect(id); }
  removeAccount(id) { return this.mail.remove(id); }
  jiraFetch(apiPath, options) { return this.jira.request(apiPath, options); }
  connectJira(site, email, token) { return this.jira.connect(site, email, token); }
  disconnectJira() { return this.jira.disconnect(); }
  mondayQuery(graphql, variables) { return this.monday.query(graphql, variables); }
  connectMonday(token) { return this.monday.connect(token); }
  disconnectMonday() { return this.monday.disconnect(); }
  salesforceFetch(apiPath, options) { return this.salesforce.request(apiPath, options); }
  connectSalesforce(clientId, loginUrl) { return this.salesforce.connect(clientId, loginUrl); }
  disconnectSalesforce() { return this.salesforce.disconnect(); }
  codeFetch(host, apiPath, options) { return this.code.request(host, apiPath, options); }
  connectCode(host, fields) { return this.code.connect(host, fields); }
  disconnectCode(host) { return this.code.disconnect(host); }
}

module.exports = AccountConnectors;

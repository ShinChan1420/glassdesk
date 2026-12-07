// What the window may know about the settings: which services are connected and as whom, never a token or key.
const AccountConnectors = require('../connector/AccountConnectors');
const MailAccounts = require('../connector/accounts/MailAccounts');

class PublicConfig {
  #config;
  #claudeCode;
  #ai;
  #appearance;

  constructor({ config, claudeCode, ai, appearance }) { this.#config = config; this.#claudeCode = claudeCode; this.#ai = ai; this.#appearance = appearance; }

  ui() {
    const ui = this.#config.data.ui;
    return { theme: this.#appearance.theme(), closeAction: ui.closeAction || 'ask', pinned: !!ui.pinned, widget: !!ui.widget, openAtLogin: !!ui.openAtLogin };
  }

  build() {
    const config = this.#config.data;
    return {
      accounts: (config.accounts || []).map((account) => ({
        id: account.id, provider: account.provider, email: account.email, needsReconnect: !!account.needsReconnect,
        canModify: account.provider !== 'google' || (account.scope || '').includes('gmail.modify'),
        canReadCalendar: MailAccounts.canReadCalendar(account),
      })),
      google: { clientId: config.google.clientId || '', hasSecret: !!config.google.secret },
      microsoft: { clientId: config.microsoft?.clientId || '', tenant: config.microsoft?.tenant || '' },
      jira: { connected: !!config.jira?.token, site: config.jira?.site || '', email: config.jira?.email || '', user: config.jira?.user || null },
      monday: { connected: !!config.monday?.token, user: config.monday?.user || null, slug: config.monday?.slug || '' },
      salesforce: {
        connected: !!config.salesforce?.refresh, clientId: config.salesforce?.clientId || '', loginUrl: config.salesforce?.loginUrl || '',
        instanceUrl: config.salesforce?.instanceUrl || '', user: config.salesforce?.user || null, port: AccountConnectors.SALESFORCE_PORT,
      },
      asana: { connected: !!config.asana.pat, user: config.asana.user || null, workspaces: config.asana.workspaces || [], workspaceGid: config.asana.workspaceGid || '' },
      everhour: { connected: !!config.everhour?.key, user: config.everhour?.user || null },
      github: { connected: !!config.github?.token, user: config.github?.user || null },
      bitbucket: { connected: !!config.bitbucket?.token, email: config.bitbucket?.email || '', user: config.bitbucket?.user || null },
      azure: { connected: !!config.azure?.token, org: config.azure?.org || '', user: config.azure?.user || null },
      mcp: { enabled: !!config.mcp?.enabled, running: this.#claudeCode.running, port: config.mcp?.port || null, share: { email: true, tasks: true, calendar: true, ...(config.mcp?.share || {}) }, audit: (config.mcp?.audit || []).slice(-20).reverse() },
      ai: this.#ai.publicState(),
      ui: this.ui(),
    };
  }
}

module.exports = PublicConfig;

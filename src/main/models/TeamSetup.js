// Team setup file: the once-per-company part of setup (the Google and Microsoft app registrations, the Salesforce
// consumer key, the Jira site) in one file that IT or the first colleague exports and everyone else imports.
// It never holds anyone's sign-in, token or key: each person still signs in with their own accounts.
// The Google client secret of a Desktop app is not a password (Google treats installed-app secrets as public),
// but the file still only goes to colleagues.
const FORMAT = 1;

const CHECKS = {
  google: { clientId: (value) => /^[\w.-]+\.apps\.googleusercontent\.com$/.test(value) || 'Google client ID should end with .apps.googleusercontent.com', clientSecret: (value) => /^[\w-]{10,100}$/.test(value) || 'Google client secret looks wrong' },
  microsoft: { clientId: (value) => /^[0-9a-f-]{36}$/i.test(value) || 'Microsoft application ID should look like 00000000-0000-0000-0000-000000000000', tenant: (value) => /^[\w.-]{1,100}$/.test(value) || 'Microsoft directory ID should be a GUID, a domain or "common"' },
  salesforce: { clientId: (value) => /^[\w.]{10,300}$/.test(value) || 'Salesforce consumer key looks wrong', loginUrl: (value) => /^https:\/\/[\w.-]+\.(salesforce|force)\.com$/i.test(value) || 'Salesforce login URL should be https://login.salesforce.com, test.salesforce.com or a My Domain address' },
  jira: { site: (value) => /^https:\/\/[a-z0-9-]+\.atlassian\.net$/i.test(value) || 'Jira site should look like https://your-company.atlassian.net' },
};

class TeamSetup {
  // from the app's config: only what a colleague needs; decrypt() opens the stored Google secret
  static exportSetup(config, decrypt) {
    const setup = { workmateDeskTeamSetup: FORMAT, exportedAt: new Date().toISOString() };
    if (config.google?.clientId) setup.google = { clientId: config.google.clientId, clientSecret: decrypt(config.google.secret) || undefined };
    if (config.microsoft?.clientId) setup.microsoft = { clientId: config.microsoft.clientId, tenant: config.microsoft.tenant || 'common' };
    if (config.salesforce?.clientId) setup.salesforce = { clientId: config.salesforce.clientId, loginUrl: config.salesforce.loginUrl || 'https://login.salesforce.com' };
    if (config.jira?.site) setup.jira = { site: config.jira.site };
    if (Object.keys(setup).length === 2) throw new Error('Nothing to share yet: set up Gmail, Outlook, Salesforce or Jira first');
    return setup;
  }

  // checks a file someone sent you; returns only the known, valid fields (anything else in the file is ignored)
  static parseSetup(text) {
    let data;
    try { data = JSON.parse(text); } catch { throw new Error('This isn\'t a Workmate Desk team setup file'); }
    if (data?.workmateDeskTeamSetup !== FORMAT) throw new Error('This isn\'t a Workmate Desk team setup file, or it\'s from a newer version');
    const setup = {};
    for (const [service, fields] of Object.entries(CHECKS)) {
      if (!data[service]) continue;
      setup[service] = {};
      for (const [field, check] of Object.entries(fields)) {
        const value = String(data[service][field] ?? '').trim();
        if (!value) continue;
        const verdict = check(value);
        if (verdict !== true) throw new Error(verdict);
        setup[service][field] = value;
      }
    }
    if (!Object.keys(setup).length) throw new Error('The file has nothing Workmate Desk can use');
    return setup;
  }

  // into the app's config; sign-ins already made are kept. Returns which services were filled in.
  static applySetup(config, setup, encrypt) {
    if (setup.google?.clientId) config.google = { ...config.google, clientId: setup.google.clientId, ...(setup.google.clientSecret ? { secret: encrypt(setup.google.clientSecret) } : {}) };
    if (setup.microsoft?.clientId) config.microsoft = { ...config.microsoft, clientId: setup.microsoft.clientId, tenant: setup.microsoft.tenant || 'common' };
    if (setup.salesforce?.clientId) config.salesforce = { ...config.salesforce, clientId: setup.salesforce.clientId, loginUrl: setup.salesforce.loginUrl || config.salesforce?.loginUrl };
    if (setup.jira?.site) config.jira = { ...config.jira, site: setup.jira.site };
    return Object.keys(setup);
  }
}

module.exports = TeamSetup;

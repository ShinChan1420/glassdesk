// Mocked-API checks for services.js: account migration, per-account tokens, URL guards, Jira and Salesforce clients.
const assert = require('assert');
const AccountConnectors = require('../src/main/connector/AccountConnectors');
const create = (settings) => AccountConnectors.create(settings);
const migrate = (config, aiCache) => AccountConnectors.migrate(config, aiCache);

const encrypt = (plainText) => `E(${plainText})`;
const decrypt = (encryptedText) => (encryptedText ? encryptedText.replace(/^E\((.*)\)$/, '$1') : '');
// like fetch: an empty body (204) makes .json() reject
const mockResponse = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => { if (body === undefined) throw new SyntaxError('Unexpected end of JSON input'); return body; } });

let calls = [];
let route = () => mockResponse(404, {});
global.fetch = async (url, requestOptions = {}) => {
  const requestUrl = String(url);
  const body = requestOptions.body instanceof URLSearchParams ? Object.fromEntries(requestOptions.body) : requestOptions.body;
  calls.push({ url: requestUrl, method: requestOptions.method || 'GET', authorization: requestOptions.headers?.Authorization, body });
  return route(requestUrl, body);
};

(async () => {
  // ---------- migration from the single-Gmail config ----------
  const legacy = {
    google: { clientId: 'cid.apps.googleusercontent.com', secret: 'E(s)', refresh: 'E(r1)', email: 'Ann@Acme.com', scope: 'gmail.modify' },
    links: { t1: ['111'], 'google:x@y.z|t2': ['222'] }, urgency: { threads: { t1: 'urgent' }, senders: { 'a@b.c': 'high' } },
  };
  const aiCache = { 't1:m1': { at: 1, result: {} } };
  assert.strictEqual(migrate(legacy, aiCache), true);
  assert.deepStrictEqual(legacy.accounts, [{ id: 'google:ann@acme.com', provider: 'google', email: 'Ann@Acme.com', refresh: 'E(r1)', scope: 'gmail.modify' }]);
  assert.deepStrictEqual(legacy.google, { clientId: 'cid.apps.googleusercontent.com', secret: 'E(s)' });
  assert.deepStrictEqual(Object.keys(legacy.links), ['google:ann@acme.com|t1', 'google:x@y.z|t2']);
  assert.deepStrictEqual(legacy.urgency, { threads: { 'google:ann@acme.com|t1': 'urgent' }, senders: { 'a@b.c': 'high' } });
  assert.deepStrictEqual(Object.keys(aiCache), ['google:ann@acme.com|t1:m1']);
  assert.strictEqual(migrate(legacy, aiCache), false); // runs once
  const blank = { google: {} };
  assert.strictEqual(migrate(blank), true);
  assert.deepStrictEqual(blank.accounts, []);

  // ---------- mail accounts: each request uses its own account's token ----------
  let saved = 0;
  const config = {
    google: { clientId: 'cid', secret: 'E(gs)' }, microsoft: { clientId: 'mid', tenant: 'acme.com' },
    accounts: [
      { id: 'google:a@acme.com', provider: 'google', email: 'a@acme.com', refresh: 'E(ga)' },
      { id: 'google:a@home.org', provider: 'google', email: 'a@home.org', refresh: 'E(gb)' },
      { id: 'microsoft:a@acme.com', provider: 'microsoft', email: 'a@acme.com', refresh: 'E(m1)' },
    ],
  };
  const services = create({ getConfig: () => config, saveConfig: () => { saved++; }, encrypt: encrypt, decrypt: decrypt, open: () => {} });
  route = (requestUrl, body) => {
    if (requestUrl === 'https://oauth2.googleapis.com/token') return mockResponse(200, { access_token: `tok-${body.refresh_token}`, expires_in: 3600 });
    if (requestUrl === 'https://login.microsoftonline.com/acme.com/oauth2/v2.0/token') return mockResponse(200, { access_token: `tok-${body.refresh_token}`, refresh_token: 'm2', expires_in: 3600 });
    return mockResponse(200, { ok: true });
  };
  await services.mailFetch('google:a@acme.com', 'https://gmail.googleapis.com/gmail/v1/users/me/threads/t1');
  await services.mailFetch('google:a@home.org', 'https://gmail.googleapis.com/gmail/v1/users/me/threads/t1');
  await services.mailFetch('microsoft:a@acme.com', 'https://graph.microsoft.com/v1.0/me/messages');
  const api = calls.filter((call) => !call.url.includes('token'));
  assert.deepStrictEqual(api.map((call) => call.authorization), ['Bearer tok-ga', 'Bearer tok-gb', 'Bearer tok-m1']);
  assert.strictEqual(calls.find((call) => call.url.includes('microsoftonline')).body.client_id, 'mid');
  assert.strictEqual(config.accounts[2].refresh, 'E(m2)', 'Microsoft rotates refresh tokens: keep the new one');
  // an Outlook account signed in before calendars were supported refreshes with the scopes it granted, so its mail keeps working
  const microsoftRefresh = calls.find((call) => call.url.includes('microsoftonline')).body;
  assert.ok(/Mail\.ReadWrite/.test(microsoftRefresh.scope) && !/Calendars/.test(microsoftRefresh.scope), microsoftRefresh.scope);
  config.accounts.push({ id: 'microsoft:b@acme.com', provider: 'microsoft', email: 'b@acme.com', refresh: 'E(m3)', scope: 'openid email https://graph.microsoft.com/Mail.ReadWrite https://graph.microsoft.com/Calendars.Read' });
  calls = [];
  await services.mailFetch('microsoft:b@acme.com', 'https://graph.microsoft.com/v1.0/me/calendarView');
  assert.match(calls.find((call) => call.url.includes('microsoftonline')).body.scope, /Calendars\.Read/, 'one that granted the calendar keeps it');
  config.accounts.pop();
  assert.ok(saved > 0);

  // the cached token is reused; a 401 refreshes once and retries
  calls = [];
  await services.mailFetch('google:a@acme.com', 'https://gmail.googleapis.com/gmail/v1/users/me/labels');
  assert.strictEqual(calls.length, 1);
  calls = [];
  let first = true;
  route = (requestUrl, body) => {
    if (requestUrl.includes('oauth2.googleapis.com')) return mockResponse(200, { access_token: 'fresh', expires_in: 3600 });
    if (first) { first = false; return mockResponse(401, {}); }
    return mockResponse(200, { ok: true });
  };
  assert.deepStrictEqual(await services.mailFetch('google:a@acme.com', 'https://gmail.googleapis.com/gmail/v1/users/me/labels'), { ok: true });
  assert.deepStrictEqual(calls.map((call) => call.authorization || 'token'), ['Bearer tok-ga', 'token', 'Bearer fresh']);

  // an account can only reach its own provider's API
  await assert.rejects(services.mailFetch('google:a@acme.com', 'https://graph.microsoft.com/v1.0/me/messages'), /Blocked/);
  await assert.rejects(services.mailFetch('microsoft:a@acme.com', 'https://gmail.googleapis.com/gmail/v1/users/me/threads'), /Blocked/);
  await assert.rejects(services.mailFetch('google:a@acme.com', 'http://gmail.googleapis.com/x'), /Blocked/);
  await assert.rejects(services.mailFetch('google:a@acme.com', 'https://gmail.googleapis.com.evil.io/x'), /Blocked/);
  await assert.rejects(services.mailFetch('google:gone@x.io', 'https://gmail.googleapis.com/x'), /no longer connected/);

  // a revoked sign-in marks the account for reconnecting
  route = () => mockResponse(400, { error: 'invalid_grant' });
  await assert.rejects(services.mailFetch('google:a@home.org', 'https://gmail.googleapis.com/gmail/v1/users/me/labels', {}, true), /reconnect/);
  assert.strictEqual(config.accounts[1].needsReconnect, true);
  services.removeAccount('google:a@home.org');
  assert.deepStrictEqual(config.accounts.map((account) => account.id), ['google:a@acme.com', 'microsoft:a@acme.com']);

  // ---------- Jira ----------
  config.jira = { site: 'https://acme.atlassian.net', email: 'a@acme.com', token: 'E(jt)' };
  calls = [];
  route = () => mockResponse(200, { issues: [] });
  await services.jiraFetch('/search/jql', { method: 'POST', body: '{}' });
  assert.strictEqual(calls[0].url, 'https://acme.atlassian.net/rest/api/3/search/jql');
  assert.strictEqual(calls[0].authorization, 'Basic ' + Buffer.from('a@acme.com:jt').toString('base64'));
  await assert.rejects(services.jiraFetch('/../../admin'), /Bad Jira path/);
  await assert.rejects(services.jiraFetch('https://evil.io/x'), /Bad Jira path/);
  route = () => mockResponse(400, { errorMessages: [], errors: { summary: 'Summary is required' } });
  await assert.rejects(services.jiraFetch('/issue'), /Summary is required/);
  await assert.rejects(services.connectJira('https://evil.io', 'a@b.c', 't'), /atlassian\.net/);
  route = () => mockResponse(200, { accountId: 'acc1', displayName: 'Ann' });
  await services.connectJira('acme', 'a@acme.com', 'tok2'); // bare site name
  assert.deepStrictEqual(config.jira, { site: 'https://acme.atlassian.net', email: 'a@acme.com', token: 'E(tok2)', user: { accountId: 'acc1', name: 'Ann' } });

  // ---------- Salesforce ----------
  config.salesforce = { clientId: 'ck', loginUrl: 'https://login.salesforce.com', refresh: 'E(sr)', instanceUrl: 'https://acme.my.salesforce.com' };
  calls = [];
  route = (requestUrl, body) => {
    if (requestUrl.endsWith('/services/oauth2/token')) return mockResponse(200, { access_token: 'sf1', instance_url: 'https://acme2.my.salesforce.com' });
    return mockResponse(200, { records: [{ Id: '500000000000001' }] });
  };
  const queryResult = await services.salesforceFetch('/query?q=SELECT+Id+FROM+Case');
  assert.strictEqual(queryResult.records.length, 1);
  assert.deepStrictEqual(calls[0].body, { grant_type: 'refresh_token', refresh_token: 'sr', client_id: 'ck' });
  assert.strictEqual(calls[1].url, 'https://acme2.my.salesforce.com/services/data/v62.0/query?q=SELECT+Id+FROM+Case');
  assert.strictEqual(calls[1].authorization, 'Bearer sf1');
  // a token reply naming a non-Salesforce host doesn't move where requests go
  calls = [];
  route = (requestUrl) => (requestUrl.endsWith('/services/oauth2/token') ? mockResponse(200, { access_token: 'sf2', instance_url: 'https://evil.io' }) : calls.length < 3 ? mockResponse(401, [{ message: 'Session expired' }]) : mockResponse(204));
  assert.deepStrictEqual(await services.salesforceFetch('/sobjects/Case/500000000000001', { method: 'PATCH', body: '{}' }), {});
  assert.ok(calls.every((call) => !call.url.startsWith('https://evil.io')));
  assert.strictEqual(config.salesforce.instanceUrl, 'https://acme2.my.salesforce.com');
  route = () => mockResponse(400, [{ message: 'Status: bad value for restricted picklist field', errorCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST' }]);
  await assert.rejects(services.salesforceFetch('/sobjects/Case/500000000000001', { method: 'PATCH', body: '{}' }), /restricted picklist/);
  await assert.rejects(services.salesforceFetch('/../../services/oauth2/revoke'), /Bad Salesforce path/);
  await assert.rejects(services.connectSalesforce('ck', 'https://login.evil.io'), /Login URL/);
  services.disconnectSalesforce();
  assert.deepStrictEqual(config.salesforce, { clientId: 'ck', loginUrl: 'https://login.salesforce.com' });
  await assert.rejects(services.salesforceFetch('/query?q=x'), /not connected/);

  // ---------- Claude Code's get_calendar: Google and Outlook merged by start time ----------
  {
    const WorkspaceReader = require('../src/main/services/WorkspaceReader');
    const soon = (hours) => new Date(Date.now() + hours * 3600000).toISOString();
    const asked = [];
    const reader = new WorkspaceReader({ getConfig: () => ({ accounts: [
      { id: 'google:a@acme.com', provider: 'google', email: 'a@acme.com', scope: 'https://www.googleapis.com/auth/calendar.readonly' },
      { id: 'microsoft:a@acme.com', provider: 'microsoft', email: 'a@acme.com', scope: 'Mail.ReadWrite Calendars.Read' },
      { id: 'microsoft:old@acme.com', provider: 'microsoft', email: 'old@acme.com', scope: 'Mail.ReadWrite' } ] }),
    mail: async (id, url, options) => {
      asked.push([id, options?.headers?.Prefer || '']);
      if (id.startsWith('google')) return { items: [{ id: 'g1', summary: 'Standup', start: { dateTime: soon(5) }, end: { dateTime: soon(6) }, recurringEventId: 's' }] };
      return { value: [{ id: 'o1', subject: 'Budget review', isAllDay: false, start: { dateTime: soon(2).replace('Z', '0000') }, end: { dateTime: soon(3).replace('Z', '0000') }, organizer: { emailAddress: { name: 'Priya', address: 'p@acme.com' } }, responseStatus: { response: 'accepted' } }] };
    } });
    const text = await reader.getCalendar({ days: 2 });
    const lines = text.split('\n');
    assert.match(lines[0], /Budget review — with Priya \[Outlook a@acme\.com\]$/, 'the earlier Outlook meeting comes first, with whose calendar it is');
    assert.match(lines[1], /Standup \(recurring\) \[Google\]$/);
    assert.deepStrictEqual(asked.map(([id]) => id).sort(), ['google:a@acme.com', 'microsoft:a@acme.com'], 'an Outlook account without calendar access is not asked');
    assert.strictEqual(asked.find(([id]) => id.startsWith('microsoft'))[1], 'outlook.timezone="UTC"');
  }

  console.log('services tests passed');
})().catch((error) => { console.error(error); process.exit(1); });

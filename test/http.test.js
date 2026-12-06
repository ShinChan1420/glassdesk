// The shared request path: time limits, retries only where sending again is harmless, and the connector template.
const test = require('node:test');
const assert = require('assert');
const Http = require('../src/main/util/Http');
const HttpConnector = require('../src/main/interfaces/HttpConnector');
const CodeHostConnector = require('../src/main/connector/accounts/CodeHostConnector');

const answer = (status, body = {}, headers = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => body, headers: { get: (name) => headers[name.toLowerCase()] ?? null } });
function fakeFetch(answers) {
  const calls = [];
  global.fetch = async (url, init) => { calls.push({ url: String(url), init }); const next = answers.shift(); return typeof next === 'function' ? next(init) : next; };
  return calls;
}
const noWait = { wait: async () => {} };

test('a service that never answers fails after the time limit, with a clear message', async () => {
  fakeFetch([(init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)))]);
  const keepAlive = setTimeout(() => {}, 5000); // AbortSignal.timeout doesn't keep a process alive; the app always is
  await assert.rejects(Http.send('https://example.test/x', {}, { name: 'Jira', timeoutMilliseconds: 30 }), (error) => error.code === 'TIMEOUT' && /Jira didn't answer/.test(error.message));
  clearTimeout(keepAlive);
});

test('429 is retried for any request; 503 only for reads', async () => {
  let calls = fakeFetch([answer(429, {}, { 'retry-after': '1' }), answer(200, { ok: 1 })]);
  assert.strictEqual((await Http.send('https://example.test', { method: 'POST' }, noWait)).status, 200);
  assert.strictEqual(calls.length, 2);
  calls = fakeFetch([answer(503), answer(200)]);
  assert.strictEqual((await Http.send('https://example.test', { method: 'POST' }, noWait)).status, 503); // a write may have happened: not sent again
  assert.strictEqual(calls.length, 1);
  calls = fakeFetch([answer(503), answer(503), answer(503)]);
  assert.strictEqual((await Http.send('https://example.test', {}, noWait)).status, 503); // gives up after two retries
  assert.strictEqual(calls.length, 3);
});

test('Retry-After is honoured, within reason', () => {
  assert.strictEqual(Http.retryDelay(answer(429, {}, { 'retry-after': '3' }), 0), 3000);
  assert.strictEqual(Http.retryDelay(answer(429, {}, { 'retry-after': '600' }), 0), 10000);
  assert.strictEqual(Http.retryDelay(answer(429), 2), 4000);
  assert.strictEqual(Http.retryDelay(answer(429, {}, { 'retry-after': new Date(20000).toUTCString() }), 0, 15000), 5000);
});

test('the template: subclasses only describe their service', async () => {
  class Example extends HttpConnector {
    get name() { return 'Example'; }
    settings() { return { token: 'secret' }; }
    baseUrl() { return 'https://api.example.test'; }
    authHeaders(settings) { return { Authorization: `Bearer ${settings.token}` }; }
  }
  const example = new Example({ getConfig: () => ({}), saveConfig: () => {}, encrypt: (text) => text, decrypt: (text) => text });
  const calls = fakeFetch([answer(200, { hello: 'there' }), answer(404, { message: 'No such thing' })]);
  assert.deepStrictEqual(await example.request('/things'), { hello: 'there' });
  assert.strictEqual(calls[0].url, 'https://api.example.test/things');
  assert.strictEqual(calls[0].init.headers.Authorization, 'Bearer secret');
  await assert.rejects(example.request('/missing'), (error) => error.status === 404 && error.message === 'No such thing');
  await assert.rejects(example.request('https://elsewhere.test/'), /Bad Example path/);
  assert.throws(() => new HttpConnector({}), /abstract/);
});

test('code hosts are subclasses: each knows its address, sign-in and extra fields', async () => {
  const config = {};
  const hosts = new CodeHostConnector({ getConfig: () => config, saveConfig: () => {}, encrypt: (text) => `E(${text})`, decrypt: (text) => text.slice(2, -1) });
  const calls = fakeFetch([answer(200, { authenticatedUser: { id: 'u1', providerDisplayName: 'Sam' } })]);
  await hosts.connect('azure', { token: 'pat', org: 'https://dev.azure.com/contoso/project' });
  assert.strictEqual(calls[0].url, 'https://dev.azure.com/contoso/_apis/connectionData');
  assert.deepStrictEqual(config.azure, { token: 'E(pat)', org: 'contoso', user: { id: 'u1', name: 'Sam' } });
  await assert.rejects(hosts.connect('bitbucket', { token: 'pat' }), /Atlassian account email/);
  fakeFetch([answer(203)]);
  await assert.rejects(hosts.request('azure', '/_apis/projects'), /rejected the token/);
  hosts.disconnect('azure');
  assert.deepStrictEqual(config.azure, { org: 'contoso' });
  assert.throws(() => hosts.request('gitlab', '/x'), /Unknown code host/);
});

test('a Microsoft guest account without a mailbox gets a message that says how to fix it', () => {
  const MailAccounts = require('../src/main/connector/accounts/MailAccounts');
  const { OutlookProvider } = require('../src/main/connector/accounts/MailProviders');
  const provider = new OutlookProvider({});
  const unauthorized = { status: 401, headers: { get: () => 'Bearer realm=""' } };
  assert.match(MailAccounts.problem(provider, unauthorized, {}, { email: 'me_outlook.com#EXT#@me.onmicrosoft.com' }), /guest of your work directory.*Accounts in any organizational directory and personal Microsoft accounts.*common/);
  assert.match(MailAccounts.problem(provider, unauthorized, {}, { email: 'me@company.com' }), /said 401 \(it refused the sign-in\)/);
  assert.strictEqual(OutlookProvider.isGuestWithoutMailbox('me@company.com'), false);
});

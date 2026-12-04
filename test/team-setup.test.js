// Team setup file: shares the once-per-company app registrations, never anyone's sign-in.
const test = require('node:test');
const assert = require('node:assert');
const { exportSetup, parseSetup, applySetup } = require('../src/main/models/TeamSetup');

const config = {
  google: { clientId: '123-abc.apps.googleusercontent.com', secret: 'enc:GOCSPX-secretvalue12' },
  microsoft: { clientId: '00000000-1111-2222-3333-444444444444', tenant: 'acme.com' },
  jira: { site: 'https://acme.atlassian.net', email: 'ann@acme.com', token: 'enc:jira-token' },
  asana: { pat: 'enc:asana-token' }, accounts: [{ id: 'google:ann@acme.com', refresh: 'enc:refresh' }],
};
const decrypt = (text) => String(text || '').replace(/^enc:/, '');

test('export holds the app registrations and none of your sign-ins', () => {
  const text = JSON.stringify(exportSetup(config, decrypt));
  assert.match(text, /123-abc\.apps\.googleusercontent\.com/);
  assert.match(text, /GOCSPX-secretvalue12/);
  for (const secret of ['jira-token', 'asana-token', 'refresh', 'ann@acme.com']) assert.ok(!text.includes(secret), `${secret} is not exported`);
  assert.throws(() => exportSetup({}, decrypt), /Nothing to share yet/);
});

test('import fills in the IDs, keeps existing sign-ins, and ignores anything unknown', () => {
  const setup = parseSetup(JSON.stringify({ ...exportSetup(config, decrypt), asana: { pat: 'sneaky' }, google: { clientId: '123-abc.apps.googleusercontent.com', clientSecret: 'GOCSPX-secretvalue12', refresh: 'x' } }));
  assert.deepStrictEqual(Object.keys(setup).sort(), ['google', 'jira', 'microsoft']);
  const mine = { google: {}, microsoft: {}, salesforce: {}, jira: { email: 'bo@acme.com', token: 'enc:mine' }, asana: {} };
  assert.deepStrictEqual(applySetup(mine, setup, (text) => `enc:${text}`).sort(), ['google', 'jira', 'microsoft']);
  assert.deepStrictEqual(mine.google, { clientId: '123-abc.apps.googleusercontent.com', secret: 'enc:GOCSPX-secretvalue12' });
  assert.deepStrictEqual(mine.jira, { email: 'bo@acme.com', token: 'enc:mine', site: 'https://acme.atlassian.net' });
  assert.deepStrictEqual(mine.asana, {}, 'nothing outside the known fields is taken');
});

test('a wrong or tampered file is refused with a clear reason', () => {
  assert.throws(() => parseSetup('not json'), /isn't a Workmate Desk team setup file/);
  assert.throws(() => parseSetup(JSON.stringify({ workmateDeskTeamSetup: 2 })), /newer version/);
  assert.throws(() => parseSetup(JSON.stringify({ workmateDeskTeamSetup: 1, jira: { site: 'https://evil.example.com' } })), /Jira site should look like/);
  assert.throws(() => parseSetup(JSON.stringify({ workmateDeskTeamSetup: 1, google: { clientId: 'x' } })), /should end with \.apps\.googleusercontent\.com/);
});

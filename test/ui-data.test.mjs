// The UI's data layer (ui/lib) run in Node against a fake window.api: account switching, an expired sign-in on
// one account, remote updates that fail, overlapping requests, and the state safety nets in core.js.
import test from 'node:test';
import assert from 'node:assert';
import { register } from 'node:module';

register('./helpers/resolve-js.mjs', import.meta.url);

// the few browser pieces the data layer touches
globalThis.document = { createElement: () => { const box = { value: '' }; Object.defineProperty(box, 'innerHTML', { set(html) { box.value = String(html).replace(/&amp;/g, '&'); } }); return box; } };
globalThis.localStorage = { length: 0, clear() {} };
const calls = [];
const handlers = {};
globalThis.window = { api: new Proxy({}, { get: (_target, method) => (...callArguments) => { calls.push([method, ...callArguments]); return (handlers[method] || (() => Promise.resolve({})))(...callArguments); } }) };

const core = await import('../ui/models/core.js');
const data = await import('../ui/controllers/data.js');
const { state } = core;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const work = { id: 'google:ann@acme.com', provider: 'google', email: 'ann@acme.com' };
const home = { id: 'google:ann@home.net', provider: 'google', email: 'ann@home.net' };
const gmailMessage = (id, subject, at) => ({ id, threadId: `t-${id}`, internalDate: String(at), snippet: 'hi', labelIds: ['INBOX', 'UNREAD'], payload: { headers: [{ name: 'From', value: 'Bo <bo@x.io>' }, { name: 'Subject', value: subject }] } });
const inbox = {
  [work.id]: [gmailMessage('w1', 'Work one', 3000), gmailMessage('w2', 'Work two', 1000)],
  [home.id]: [gmailMessage('h1', 'Home one', 2000)],
};
const expired = new Set();
handlers.mail = async (accountId, url) => {
  if (expired.has(accountId)) throw new Error(`Error invoking remote method 'mail:fetch': Error: ${accountId.split(':')[1]} needs to sign in again`);
  if (url.includes('/messages?')) return { messages: inbox[accountId].map(({ id, threadId }) => ({ id, threadId })) };
  return inbox[accountId].find((message) => url.includes(`/messages/${message.id}?`));
};
handlers.aiCached = async () => ({});

function freshState() {
  Object.assign(state, {
    config: { accounts: [work, home], ai: { connected: false }, asana: { user: { gid: 'me' } } },
    emails: [], mailNext: {}, accountFilter: '', mailMax: 100, mailDays: 14, links: {}, urgencyOverrides: { threads: {}, senders: {} },
    events: [], tasks: [], jira: [], ai: {}, toast: '', completing: new Set(), board: null, boardSource: 'my', taskSelection: null, taskDetail: null,
  });
}

test('mail from every account merges newest first, and the account picker shows one account at a time', async () => {
  freshState();
  await data.loadEmails();
  assert.deepStrictEqual(state.emails.map((email) => email.subject), ['Work one', 'Home one', 'Work two']);
  state.accountFilter = work.id;
  assert.deepStrictEqual(data.inScope().map((email) => email.subject), ['Work one', 'Work two']);
  state.accountFilter = home.id;
  assert.deepStrictEqual(data.inScope().map((email) => email.subject), ['Home one']);
  state.accountFilter = '';
  assert.strictEqual(data.inScope().length, 3);
});

test('an account whose sign-in expired keeps the others working, says so, and comes back after reconnecting', async () => {
  freshState();
  expired.add(home.id);
  await data.loadEmails();
  assert.deepStrictEqual(state.emails.map((email) => email.accountId), [work.id, work.id], 'work mail still loads');
  assert.match(state.toast, /ann@home.net: .*needs to sign in again/);
  assert.strictEqual(state.mailNext[home.id], '', 'the failed account is retried from the start next time');
  expired.delete(home.id);
  await data.loadEmails();
  assert.strictEqual(state.emails.length, 3);
});

test('a task move the server refuses goes back to its column, with a message', async () => {
  freshState();
  Object.assign(state, { boardSource: '123', board: { source: '123', columns: [{ gid: 's1', name: 'To do', tasks: [{ gid: '9', name: 'Fix login' }] }, { gid: 's2', name: 'Doing', tasks: [] }] } });
  handlers.asana = async () => { throw new Error("Error invoking remote method 'asana:fetch': Error: Forbidden"); };
  await data.moveTask('9', 's2');
  assert.deepStrictEqual(state.board.columns.map((column) => column.tasks.map((task) => task.gid)), [['9'], []]);
  assert.match(state.toast, /Couldn't move it: Forbidden/);
  handlers.asana = async () => ({ data: {} });
  await data.moveTask('9', 's2');
  assert.deepStrictEqual(state.board.columns.map((column) => column.tasks.map((task) => task.gid)), [[], ['9']]);
});

test('completing a task that fails to save keeps it on the board', async () => {
  freshState();
  state.tasks = [{ gid: '9', name: 'Fix login' }];
  handlers.asana = async () => { throw new Error('Network down'); };
  await data.completeTask('9');
  assert.deepStrictEqual(state.tasks.map((task) => task.gid), ['9']);
  assert.strictEqual(state.completing.has('9'), false);
  assert.match(state.toast, /Couldn't complete it: Network down/);
});

test('when the same task is opened twice, the slower first answer never replaces the newer one', async () => {
  freshState();
  let round = 0;
  handlers.asana = (apiPath) => {
    if (apiPath.includes('/stories')) return Promise.resolve({ data: [], next_page: null });
    if (apiPath.startsWith('/attachments') || apiPath.startsWith('/tasks/9?')) {
      const mine = ++round;
      return new Promise((resolve) => setTimeout(() => resolve({ data: { gid: '9', name: mine === 1 ? 'old copy' : 'new copy' } }), mine === 1 ? 60 : 5));
    }
    return Promise.resolve({ data: [] });
  };
  handlers.everhour = async () => ({});
  const first = data.openTask('9');
  const second = data.openTask('9');
  await Promise.all([first, second]);
  assert.strictEqual(state.taskDetail.task.name, 'new copy');
});

test('state: a top-level change redraws by itself, and many changes in one tick draw once', async () => {
  let draws = 0;
  const stop = core.onRender(() => { draws++; });
  state.view = 'calendar'; state.filter = 'unread'; state.query = 'budget';
  assert.strictEqual(draws, 0, 'not synchronously');
  await tick();
  assert.strictEqual(draws, 1);
  state.view = 'calendar'; // unchanged value: no redraw
  core.render(); // an explicit render still draws at once
  await tick();
  assert.strictEqual(draws, 2);
  stop();
});

test('latest(): only the newest request for a slot may write', () => {
  const first = core.latest('panel');
  const second = core.latest('panel');
  const other = core.latest('another');
  assert.deepStrictEqual([first(), second(), other()], [false, true, true]);
});

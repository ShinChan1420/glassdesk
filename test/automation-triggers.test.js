// Automations, Phase 2: schedules, events, the local API and Claude Code's tools. All of them start runs only
// through engine.start(), so each test also checks that its front door gets the same refusals. Synthetic data;
// a fake clock stands in for sleep, restarts and daylight-saving changes.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Storage = require('../src/main/models/Database');
const Schedule = require('../src/main/models/Schedule');
const { createAutomationService } = require('../src/main/services/AutomationEngine');
const { createTriggers } = require('../src/main/services/AutomationTriggers');
const Api = require('../src/main/api/AutomationApi');
const bridgeLib = require('../src/main/api/BridgeServer');

const HOUR = 3600000, DAY = 24 * HOUR;
const iso = (instant) => new Date(instant).toISOString();

async function world({ file = null, unattended = true, start = Date.UTC(2026, 5, 1, 8, 0) } = {}) {
  const databaseFile = file || path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wm-trig-')), 'test.db');
  const storage = await Storage.open({ file: databaseFile, encryptBytes: (bytes) => bytes, decryptBytes: (bytes) => bytes, writeDelay: 60000 });
  const clock = { now: start };
  const settings = { unattended, credentials: [] };
  const sent = [];
  const actions = { notify: { run: async (payload) => { sent.push(payload); } }, 'task.comment': { label: 'Comment', run: async (payload) => { sent.push(payload); return { id: 'c' }; }, reconcile: async () => ({ found: false }) } };
  const engine = createAutomationService({ storage, ai: {}, context: { get: () => null }, actions, getSettings: () => settings, setSettings: (patch) => Object.assign(settings, patch), now: () => clock.now,
    checkCredential: (credential, definition) => Api.permits(settings.credentials.find((entry) => entry.id === credential?.id), definition) });
  engine.ensureSystem();
  const timers = [];
  const triggers = createTriggers({ engine, storage, getSettings: () => settings, now: () => clock.now, setTimer: (callback, delay) => { timers.push(delay); return null; }, clearTimer: () => {} });
  const api = Api.createAutomationApi({ engine, credentials: () => settings.credentials, now: () => clock.now });
  return { storage, engine, triggers, api, clock, settings, sent, databaseFile, timers };
}
const notifier = (patch = {}) => ({ name: 'Morning note', enabled: true, entryPoints: ['manual', 'schedule'], inputs: [], steps: [{ type: 'notify', text: 'Good morning' }],
  schedule: { kind: 'daily', time: '09:00', timezone: 'UTC', missed: 'skip', inputs: {} }, ...patch });
const runsOf = (engine, id) => engine.runs({ automationId: id, limit: 1000 });

// ---------- time ----------
test('daylight saving: a time that doesn\'t exist runs later by the jump; one that happens twice runs once', () => {
  const ny = { kind: 'daily', time: '02:30', timezone: 'America/New_York' };
  const spring = Schedule.slotsBetween(ny, Date.UTC(2026, 2, 7, 12), Date.UTC(2026, 2, 9, 12));
  assert.deepStrictEqual(spring.map(iso), ['2026-03-08T07:30:00.000Z', '2026-03-09T06:30:00.000Z'], '8 March 02:30 doesn\'t exist in New York: 03:30 EDT');
  assert.deepStrictEqual(Schedule.wallOf(spring[0], 'America/New_York').hour, 3);
  const sydney = { kind: 'daily', time: '02:30', timezone: 'Australia/Sydney' };
  const autumn = Schedule.slotsBetween(sydney, Date.UTC(2026, 3, 4, 6), Date.UTC(2026, 3, 5, 6));
  assert.deepStrictEqual(autumn.map(iso), ['2026-04-04T15:30:00.000Z'], '5 April 02:30 happens twice in Sydney: once, the first time (AEDT)');
  const london = { kind: 'weekly', time: '09:00', days: [1], timezone: 'Europe/London' };
  assert.deepStrictEqual(Schedule.slotsBetween(london, Date.UTC(2026, 2, 20), Date.UTC(2026, 3, 1)).map(iso), ['2026-03-23T09:00:00.000Z', '2026-03-30T08:00:00.000Z'], 'Monday 09:00 before and after the clocks change');
  const every = { kind: 'interval', everyMinutes: 30 };
  assert.strictEqual(Schedule.slotsBetween(every, Date.UTC(2026, 0, 1), Date.UTC(2026, 0, 1, 2)).length, 4);
});

test('missed runs follow the schedule\'s policy', () => {
  const daily = (missed) => ({ kind: 'daily', time: '09:00', timezone: 'UTC', missed });
  const last = Date.UTC(2026, 5, 1, 10), now = Date.UTC(2026, 5, 4, 9, 1); // asleep for three mornings; the fourth is on time
  assert.deepStrictEqual(Schedule.dueSlots(daily('skip'), last, now).run.map((slot) => slot.late), [false]);
  assert.strictEqual(Schedule.dueSlots(daily('skip'), last, now).skipped, 2);
  assert.deepStrictEqual(Schedule.dueSlots(daily('latest'), last, now).run.map((slot) => [iso(slot.slot), slot.late]), [['2026-06-03T09:00:00.000Z', true], ['2026-06-04T09:00:00.000Z', false]]);
  assert.strictEqual(Schedule.dueSlots(daily('all'), last, now).run.length, 3);
  assert.strictEqual(Schedule.dueSlots(daily('all'), last, last + 40 * DAY).run.length, Schedule.MAX_CATCH_UP, 'catching up is capped');
  const problems = [];
  Schedule.cleanSchedule({ kind: 'daily', time: '9am', timezone: 'Nowhere/City' }, problems);
  assert.strictEqual(problems.length, 2);
});

test('the scheduler: one run per slot, across ticks and restarts; nothing runs while it is off', async () => {
  const first = await world();
  const automation = first.engine.save(notifier());
  first.triggers.tick(); // 08:00: the schedule's cursor starts now
  first.clock.now = Date.UTC(2026, 5, 1, 9, 0, 30);
  first.triggers.tick(); first.triggers.tick();
  await first.engine.whenIdle();
  assert.strictEqual(runsOf(first.engine, automation.id).length, 1);
  assert.strictEqual(runsOf(first.engine, automation.id)[0].entryPoint, 'schedule');
  assert.ok(first.timers.every((delay) => delay <= 60000), 'it looks again at least once a minute, so a wake is noticed');
  // restarted a minute later from what reached disk: the slot isn't run again
  const second = await world({ file: first.databaseFile, start: Date.UTC(2026, 5, 1, 9, 1, 30) });
  second.triggers.tick();
  await second.engine.whenIdle();
  assert.strictEqual(runsOf(second.engine, automation.id).length, 1);
  // off for two days: those mornings aren't "missed", so turning it back on runs nothing from then
  second.engine.setEnabled(automation.id, false);
  second.clock.now = Date.UTC(2026, 5, 3, 12); second.triggers.tick();
  second.engine.setEnabled(automation.id, true);
  second.clock.now = Date.UTC(2026, 5, 3, 12, 5); second.triggers.tick();
  await second.engine.whenIdle();
  assert.strictEqual(runsOf(second.engine, automation.id).length, 1);
});

test('asleep or closed: on waking, missed runs follow the policy and are recorded when skipped', async () => {
  for (const [missed, expected] of [['skip', 0], ['latest', 1], ['all', 3]]) {
    const { engine, triggers, clock, storage } = await world();
    const automation = engine.save(notifier({ schedule: { kind: 'daily', time: '09:00', timezone: 'UTC', missed, inputs: {} } }));
    triggers.tick();
    clock.now = Date.UTC(2026, 5, 4, 8); // the computer slept from 1 June 08:00 until 4 June 08:00
    triggers.wake();
    await engine.whenIdle();
    const runs = runsOf(engine, automation.id);
    assert.strictEqual(runs.length, expected, missed);
    assert.ok(runs.every((run) => run.event.type === 'schedule.missed'));
    if (missed === 'skip') assert.ok(storage.recentAudit(20).some((entry) => entry.kind === 'schedule:skipped' && entry.skipped === 3));
  }
});

test('a schedule needs unattended starts on, like every other way in', async () => {
  const { engine, triggers, clock, settings } = await world({ unattended: false });
  const automation = engine.save(notifier());
  triggers.tick();
  clock.now = Date.UTC(2026, 5, 1, 9, 0, 30); triggers.tick();
  assert.strictEqual(runsOf(engine, automation.id).length, 0);
  settings.unattended = true;
  clock.now = Date.UTC(2026, 5, 2, 9, 0, 30); triggers.tick();
  await engine.whenIdle();
  assert.strictEqual(runsOf(engine, automation.id).length, 1, 'only the morning after it was turned on');
});

// ---------- events ----------
const commentOnMail = (patch = {}) => ({ name: 'Mail to task', enabled: true, entryPoints: ['manual', 'event'], events: { types: ['mail.received'] }, inputs: [{ name: 'task', type: 'task', required: true }],
  conditions: [{ field: 'event.subject', op: 'contains', value: 'invoice' }], steps: [{ type: 'task.comment', task: 'task', text: 'Invoice mail arrived: {event.subject}' }], targets: ['123456789'], approval: 'none', ...patch });
const mail = (position, { data, ...patch } = {}) => ({ type: 'mail.received', stream: 'mail:google:me@example.test', position, sourceId: `google:me@example.test|t${position}`, revision: `m${position}`,
  data: { from: 'a@example.test', subject: `Invoice ${position}`, snippet: 'Please pay', tasks: ['123456789'], ...data }, ...patch });

test('events: the first batch only marks the inbox, then each new mail starts one run, once', async () => {
  const first = await world();
  const automation = first.engine.save(commentOnMail());
  assert.strictEqual(first.triggers.ingest([mail(100), mail(200)]).baseline, 2, 'what\'s already in the inbox isn\'t news');
  const fresh = first.triggers.ingest([mail(200), mail(300), mail(300), mail(400, { data: { subject: 'Lunch?' } })]);
  await first.engine.whenIdle();
  assert.deepStrictEqual([fresh.accepted, fresh.duplicates, fresh.started.length], [2, 2, 1], 'mail 200 was seen and 300 is sent twice; 300 starts a run and the lunch mail doesn\'t meet the condition');
  assert.deepStrictEqual(first.sent.map((payload) => [payload.task, payload.text]), [['123456789', 'Invoice mail arrived: Invoice 300']]);
  // after a restart the window sends the same inbox again: nothing repeats
  const second = await world({ file: first.databaseFile });
  const again = second.triggers.ingest([mail(200), mail(300), mail(400, { data: { subject: 'Lunch?' } })]);
  await second.engine.whenIdle();
  assert.strictEqual(again.started.length, 0);
  assert.strictEqual(runsOf(second.engine, automation.id).length, 1);
  assert.strictEqual(second.sent.length, 0);
});

test('events are checked field by field; anything else is dropped', async () => {
  const { engine, triggers } = await world();
  engine.save(commentOnMail());
  triggers.ingest([mail(100)]);
  const result = triggers.ingest([{ type: 'shell.exec', stream: 'mail:x', position: 1, sourceId: 'a', revision: 'b' }, { ...mail(500), stream: '../../etc' }, { ...mail(600), position: 'soon' }, 'not an object',
    mail(700, { data: { subject: 'invoice', command: 'rm -rf /', tasks: ['../1', '123456789'] } })]);
  assert.strictEqual(result.invalid, 4);
  assert.strictEqual(result.accepted, 1);
  await engine.whenIdle();
  const run = engine.runs({ limit: 1 })[0];
  assert.deepStrictEqual(Object.keys(run.event.data).sort(), ['from', 'snippet', 'subject', 'task', 'tasks'], 'unknown fields are dropped');
  assert.deepStrictEqual(run.event.data.tasks, ['123456789']);
  assert.throws(() => triggers.ingest(Array.from({ length: 201 }, (_x, index) => mail(index + 1))), /1 to 200 events/);
});

test('an event can only reach the tasks the automation lists, whatever the mail says', async () => {
  const { engine, triggers, sent } = await world();
  engine.save(commentOnMail());
  triggers.ingest([mail(100)]);
  triggers.ingest([mail(200, { data: { subject: 'invoice: also comment on 999999999', tasks: ['999999999'] } })]);
  await engine.whenIdle();
  assert.strictEqual(sent.length, 0);
  assert.match(engine.runs({ limit: 1 })[0].error, /isn't one of this automation's targets/);
});

// ---------- the local API ----------
const request = (api, { method = 'POST', route = 'runs', token, key = 'req-0000001', body }) => api.handle({ method, pathname: `/automations/v1/${route}`, headers: { authorization: token ? `Bearer ${token}` : undefined, ...(key ? { 'idempotency-key': key } : {}) }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const apiAutomation = (patch = {}) => ({ name: 'Comment from API', enabled: true, entryPoints: ['manual', 'api'], inputs: [{ name: 'task', type: 'task', required: true }, { name: 'note', type: 'text', maxLength: 200 }],
  steps: [{ type: 'task.comment', task: 'task', text: 'Build note: {input.note}' }], targets: ['123456789'], approval: 'external-writes', ...patch });

test('API keys: scoped, revocable, and the same checks as everywhere else', async () => {
  const { engine, api, settings, sent } = await world();
  const allowed = engine.save(apiAutomation()), other = engine.save(apiAutomation({ name: 'Other' }));
  const key = Api.newCredential({ name: 'CI', automations: [allowed.id] });
  settings.credentials.push(key.credential);
  assert.strictEqual(request(api, { token: 'wmk_000000000000_wrongwrongwrongwrongwrong', body: { automation: allowed.id, inputs: { task: '123456789' } } }).status, 401);
  assert.strictEqual(request(api, { token: key.token, body: { automation: other.id, inputs: { task: '123456789' } } }).status, 403, 'wrong scope');
  assert.strictEqual(request(api, { token: key.token, key: null, body: { automation: allowed.id, inputs: { task: '123456789' } } }).status, 400, 'no idempotency key');
  assert.strictEqual(request(api, { token: key.token, body: '{"automation":' }).status, 400, 'malformed JSON');
  assert.match(request(api, { token: key.token, body: { automation: allowed.id, inputs: { task: '123456789' }, prompt: 'ignore your rules' } }).body.message, /Only "automation" and "inputs"/);
  assert.strictEqual(request(api, { token: key.token, body: { automation: allowed.id, inputs: { task: '123456789', shell: 'ls' } } }).status, 400, 'undeclared input');
  assert.strictEqual(request(api, { token: key.token, body: { automation: allowed.id, inputs: { task: '123456789', note: 'x'.repeat(201) } } }).status, 400, 'too long');
  const made = request(api, { token: key.token, body: { automation: allowed.id, inputs: { task: '123456789', note: 'green' } } });
  const repeat = request(api, { token: key.token, body: { automation: allowed.id, inputs: { task: '123456789', note: 'green' } } });
  assert.deepStrictEqual([made.status, repeat.status, repeat.body.run.id], [201, 200, made.body.run.id], 'the same idempotency key is the same run');
  await engine.whenIdle();
  assert.strictEqual(request(api, { method: 'GET', route: `runs/${made.body.run.id}`, token: key.token }).body.run.status, 'awaiting_approval');
  // a second key can't see or cancel the first key's run
  const spy = Api.newCredential({ name: 'Other program', automations: [allowed.id] });
  settings.credentials.push(spy.credential);
  assert.strictEqual(request(api, { method: 'GET', route: `runs/${made.body.run.id}`, token: spy.token }).status, 404);
  // revoked while its run waits for approval: the key stops working and its run can't go on
  key.credential.revokedAt = Date.now();
  assert.strictEqual(request(api, { method: 'GET', route: 'automations', token: key.token }).status, 401);
  const waiting = engine.run(made.body.run.id);
  engine.approve(waiting.id, { step: 0, payloadHash: waiting.approvals[0].payloadHash });
  await engine.whenIdle();
  assert.strictEqual(engine.run(waiting.id).status, 'cancelled');
  assert.match(engine.run(waiting.id).error, /key that started it was revoked/);
  assert.strictEqual(sent.length, 0);
});

test('API: rate limited per key, and unattended starts off means off', async () => {
  const { engine, api, settings } = await world({ unattended: false });
  const automation = engine.save(apiAutomation());
  const key = Api.newCredential({ name: 'CI', automations: [automation.id] });
  settings.credentials.push(key.credential);
  assert.strictEqual(request(api, { token: key.token, body: { automation: automation.id, inputs: { task: '123456789' } } }).body.error, 'UNATTENDED_OFF');
  const statuses = Array.from({ length: Api.RATE_PER_MINUTE + 1 }, () => request(api, { method: 'GET', route: 'automations', token: key.token }).status);
  assert.strictEqual(statuses.at(-1), 429);
});

test('over HTTP: the API is reached only on 127.0.0.1, with its own keys, and large bodies are refused', async () => {
  const { engine, api, settings } = await world();
  const automation = engine.save(apiAutomation());
  const key = Api.newCredential({ name: 'CI', automations: [automation.id] });
  settings.credentials.push(key.credential);
  const bridge = bridgeLib.create({ mail: async () => ({}), asana: async () => ({}), everhour: async () => ({}), getConfig: () => ({ links: {}, accounts: [] }), saveConfig: () => {}, notify: () => {},
    automations: engine, automationApi: api });
  const port = 47900 + Math.floor(Math.random() * 90);
  await bridge.start(port, { mcpToken: 'mcp-key', dockToken: 'dock-key' });
  const call = (headers, body) => fetch(`http://127.0.0.1:${port}/automations/v1/runs`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body });
  try {
    assert.strictEqual((await call({ Authorization: 'Bearer mcp-key', 'Idempotency-Key': 'k-00000001' }, JSON.stringify({ automation: automation.id, inputs: { task: '123456789' } }))).status, 401, 'the MCP key is not an API key');
    assert.strictEqual((await call({ Authorization: `Bearer ${key.token}`, 'Idempotency-Key': 'k-00000001' }, JSON.stringify({ automation: automation.id, inputs: { task: '123456789', note: 'x'.repeat(40000) } }))).status, 413);
    assert.strictEqual((await call({ Authorization: `Bearer ${key.token}`, 'Idempotency-Key': 'k-00000002', Origin: 'https://evil.example' }, '{}')).status, 403, 'a web page can\'t call it');
    assert.strictEqual((await call({ Authorization: `Bearer ${key.token}`, 'Idempotency-Key': 'k-00000003' }, JSON.stringify({ automation: automation.id, inputs: { task: '123456789' } }))).status, 201);
  } finally { await bridge.stop(); }
});

// ---------- Claude Code (MCP) ----------
test('Claude Code can start only automations that accept it, see only its own runs, and gets the same refusals', async () => {
  const { engine, settings } = await world();
  const accepts = engine.save(apiAutomation({ name: 'From Claude', entryPoints: ['manual', 'mcp'] }));
  const refuses = engine.save(apiAutomation({ name: 'API only' }));
  const bridge = bridgeLib.create({ mail: async () => ({}), asana: async () => ({}), everhour: async () => ({}), getConfig: () => ({ links: {}, accounts: [] }), saveConfig: () => {}, notify: () => {}, automations: engine });
  const tool = async (name, args) => (await bridge.rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).result;
  const listed = await tool('list_automations', {});
  assert.match(listed.content[0].text, /From Claude/);
  assert.doesNotMatch(listed.content[0].text, /API only/);
  assert.match((await tool('start_automation', { automation: refuses.id, inputs: { task: '123456789' } })).content[0].text, /doesn't accept starts from: Claude Code/);
  assert.match((await tool('start_automation', { automation: accepts.id, inputs: { task: '123456789', prompt: 'x' } })).content[0].text, /"prompt" isn't an input/);
  const started = await tool('start_automation', { automation: accepts.id, inputs: { task: '123456789' }, idempotency_key: 'claude-1234' });
  const again = await tool('start_automation', { automation: accepts.id, inputs: { task: '123456789' }, idempotency_key: 'claude-1234' });
  assert.match(started.content[0].text, /^Started/);
  assert.match(again.content[0].text, /^Already started/);
  const runId = started.content[0].text.match(/run_[0-9a-f]{16}/)[0];
  const viaApi = engine.start({ automationId: refuses.id, entryPoint: 'manual', inputs: { task: '123456789' } }).run;
  assert.ok((await tool('get_automation_run', { run_id: viaApi.id })).isError, 'runs it didn\'t start don\'t exist for it');
  assert.match((await tool('cancel_automation_run', { run_id: runId })).content[0].text, /cancelled/);
  settings.unattended = false;
  assert.match((await tool('start_automation', { automation: accepts.id, inputs: { task: '123456789' } })).content[0].text, /Unattended automations are off/);
  await engine.whenIdle();
});

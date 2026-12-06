// Step kinds are classes; the scheduler starts the oldest queued runs first, within its limits.
const test = require('node:test');
const assert = require('assert');
const { STEPS, AutomationStep, WriteStep, HandoffStartStep } = require('../src/main/models/AutomationSteps');
const AutomationScheduler = require('../src/main/services/AutomationScheduler');

const fill = (text, values) => String(text || '').replace(/\{answer\.(\w+)\}/g, (_match, name) => values.answer[name] ?? '');
const ctx = (step, extra = {}) => ({ run: { id: 'r1', inputs: { task: '42' }, answer: { comment: 'Looks good' } }, definition: { name: 'Review', context: {}, approval: 'external-writes' }, step, index: 1, fill,
  values: { answer: { comment: 'Looks good' } }, task: () => '42', firstTask: () => '42', revision: () => 7, recipients: () => ['Claude'], ...extra });

test('abstract steps cannot be made; each kind is its own class', () => {
  assert.throws(() => new AutomationStep(), /abstract/);
  assert.throws(() => new WriteStep(), /abstract/);
  assert.ok(STEPS['handoff.start'] instanceof HandoffStartStep && STEPS['handoff.start'] instanceof WriteStep);
  assert.deepStrictEqual(Object.keys(STEPS), ['ask', 'notify', 'task.comment', 'task.move', 'handoff.start', 'webhook', 'http']);
});

test('a write step builds its payload, marks what an assistant wrote, and knows when it is empty', () => {
  const comment = STEPS['task.comment'];
  const payload = comment.payload(ctx({ type: 'task.comment', text: '{answer.comment}' }));
  assert.deepStrictEqual(payload, { step: 1, type: 'task.comment', task: '42', contextRevision: 7, text: 'Looks good', untrusted: 'written by an assistant that read content other people wrote' });
  assert.strictEqual(comment.isEmpty({ text: '  ' }), true);
  const problems = [];
  comment.fields({ text: '' }, 'Step 2', problems);
  assert.match(problems[0], /write the comment/);
});

test('approval: other services wait by default; implement handoffs always wait', () => {
  const definition = (approval) => ({ approval });
  assert.strictEqual(STEPS['task.move'].needsApproval(definition('external-writes'), {}), true);
  assert.strictEqual(STEPS.notify.needsApproval(definition('external-writes'), {}), false);
  assert.strictEqual(STEPS['handoff.start'].needsApproval(definition('none'), { stage: 'implement' }), true);
  assert.strictEqual(STEPS['handoff.start'].needsApproval(definition('none'), { stage: 'review' }), false);
});

test('a step runs through what the engine lets it use', async () => {
  const sent = [];
  const engine = { perform: async (payload) => { sent.push(payload); return { id: 'c1' }; }, notify: async () => {}, ask: async () => ({ status: 'done' }) };
  assert.deepStrictEqual(await STEPS['task.move'].run({ run: {}, payload: { type: 'task.move', to: 'Done' }, engine }), { status: 'done', output: { id: 'c1' } });
  assert.strictEqual(sent.length, 1);
  assert.deepStrictEqual(await STEPS.notify.run({ run: { test: true }, payload: { text: 'hi' }, engine }), { status: 'simulated', output: { payload: { text: 'hi' } } });
});

test('the scheduler starts the oldest queued runs first, within both limits', async () => {
  const queued = [{ id: 'old', automationId: 'a', createdAt: 1 }, { id: 'mid', automationId: 'a', createdAt: 2 }, { id: 'new', automationId: 'b', createdAt: 3 }];
  let asked;
  const storage = { automationRuns: (filter) => { asked = filter; return queued; }, automationVersion: () => ({ limits: { maxConcurrent: 1 } }) };
  const started = [], finish = {};
  const scheduler = new AutomationScheduler({ storage, paused: () => false, maxConcurrent: 2, execute: (id) => { started.push(id); queued.splice(queued.findIndex((run) => run.id === id), 1); return new Promise((resolve) => { finish[id] = resolve; }); } });
  scheduler.pump();
  assert.strictEqual(asked.oldestFirst, true);
  assert.deepStrictEqual(started, ['old', 'new']); // "mid" waits: its automation already runs one
  finish.old(); // a started run leaves the queue, as it does when the engine marks it running
  await scheduler.settled('old');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(started, ['old', 'new', 'mid']);
  finish.mid(); finish.new();
  await scheduler.whenIdle();
});

// ---------- calls to an address you typed ----------
const Automation = require('../src/main/models/Automation');
const { createApiActions } = require('../src/main/connector/ApiActions');
const apiCtx = (step, values = {}) => ({ run: { id: 'r1', inputs: {}, answer: { summary: 'Hi "there"' } }, definition: { approval: 'external-writes' }, step, index: 0, fill: Automation.fill,
  values: { answer: { summary: 'Hi "there"' }, input: { id: 'a/b c' }, event: {}, run: { id: 'r1' }, response: {}, ...values } });

test('API steps: the site is fixed when you save; content fills only the path, encoded, and JSON safely', () => {
  const problems = [];
  STEPS.http.fields({ method: 'POST', url: 'https://{answer.host}/x' }, 'Step 1', problems);
  STEPS.webhook.fields({ url: 'http://example.com/hook' }, 'Step 2', problems);
  assert.strictEqual(problems.length, 2, 'no placeholder in the site, and plain http only to this computer');
  assert.deepStrictEqual(STEPS.webhook.fields({ url: 'http://localhost:5678/webhook/1' }, 'Step 3', []).url, 'http://localhost:5678/webhook/1');
  const payload = STEPS.http.payload(apiCtx({ type: 'http', method: 'POST', url: 'https://api.example.com/items/{input.id}', headers: [], body: '{"text": "{answer.summary}"}' }));
  assert.strictEqual(payload.url, 'https://api.example.com/items/a%2Fb%20c');
  assert.deepStrictEqual(JSON.parse(payload.body), { text: 'Hi "there"' }, 'a quote in the answer stays inside the string');
  assert.ok(payload.untrusted, 'what an assistant wrote is marked for you to read before approving');
});

test('API steps: keys only in headers, by name; run values never in a header; the body must be JSON', () => {
  const problems = [];
  STEPS.http.fields({ method: 'POST', url: 'https://api.example.com/', headers: [{ name: 'X-Who', value: '{answer.summary}' }], body: '{"key": "{secret.TOKEN}"}' }, 'Step 1', problems);
  assert.strictEqual(problems.length, 2);
  const clean = STEPS.http.fields({ method: 'GET', url: 'https://api.example.com/', headers: [{ name: 'Authorization', value: 'Bearer {secret.TOKEN}' }], body: 'ignored for GET' }, 'Step 1', []);
  assert.deepStrictEqual(clean.headers, [{ name: 'Authorization', value: 'Bearer {secret.TOKEN}' }]);
  assert.strictEqual(clean.body, undefined);
  const payload = STEPS.http.payload(apiCtx({ ...clean, type: 'http' }));
  assert.strictEqual(payload.headers[0].value, 'Bearer {secret.TOKEN}', 'the payload you approve holds the name, never the key');
  const bad = [];
  STEPS.webhook.fields({ url: 'https://hooks.example.com/', body: 'text={answer.summary}' }, 'Step 1', bad);
  assert.match(bad[0], /must be JSON/);
});

test('API steps: you decide per step whether a call waits for you; the automation setting still wins', () => {
  const call = STEPS.http;
  assert.strictEqual(call.needsApproval({ approval: 'external-writes' }, {}), true, 'asks by default');
  assert.strictEqual(call.needsApproval({ approval: 'external-writes' }, { confirm: false }), false);
  assert.strictEqual(call.needsApproval({ approval: 'always' }, { confirm: false }), true);
  assert.strictEqual(call.needsApproval({ approval: 'none' }, { confirm: true }), false);
  assert.strictEqual(call.acts, false, 'touches no task, so it needs no task targets');
});

test('API actions: the key goes in right before sending; a refusal is definitive; redirects are not followed', async () => {
  const seen = [];
  const realFetch = global.fetch;
  global.fetch = async (url, init) => { seen.push({ url, init }); return url.endsWith('/moved') ? new Response('', { status: 302, headers: { location: 'https://elsewhere.example/' } }) : url.endsWith('/no') ? new Response('{"error":"bad"}', { status: 400 }) : new Response('{"id":7}', { status: 201 }); };
  try {
    const actions = createApiActions({ secret: (name) => (name === 'TOKEN' ? 's3cret' : undefined) });
    const result = await actions.http.run({ method: 'POST', url: 'https://api.example.com/items', headers: [{ name: 'Authorization', value: 'Bearer {secret.TOKEN}' }], body: '{}' }, { signal: undefined });
    assert.deepStrictEqual(result, { status: 201, body: { id: 7 } });
    assert.strictEqual(seen[0].init.headers.Authorization, 'Bearer s3cret');
    assert.strictEqual(seen[0].init.redirect, 'manual');
    await assert.rejects(actions.http.run({ method: 'GET', url: 'https://api.example.com/no', headers: [] }, {}), (error) => error.definitive === true);
    await assert.rejects(actions.http.run({ method: 'GET', url: 'https://api.example.com/moved', headers: [] }, {}), /redirect/);
    await assert.rejects(actions.http.run({ method: 'GET', url: 'https://api.example.com/', headers: [{ name: 'X', value: '{secret.MISSING}' }] }, {}), /No key named MISSING/);
    await assert.rejects(actions.webhook.run({ method: 'POST', url: 'http://example.com/', headers: [] }, {}), /isn't one an automation may call/);
  } finally { global.fetch = realFetch; }
});

test('model: {response.…} needs a "Call an API" step before it; an API reply can be used whole', () => {
  assert.strictEqual(Automation.fill('{response.body}', { response: { body: { id: 7 } } }), '{"id":7}');
  assert.strictEqual(Automation.fill('{response.body.id}', { response: { body: { id: 7 } } }), '7');
  const definition = (steps) => Automation.cleanDefinition({ ...structuredClone(Automation.NEW_DEFINITION), name: 'Test', steps });
  assert.throws(() => definition([{ type: 'notify', text: '{response.status}' }, { type: 'http', method: 'GET', url: 'https://api.example.com/' }]), /needs a "Call an API" step before it/);
  assert.doesNotThrow(() => definition([{ type: 'http', method: 'GET', url: 'https://api.example.com/' }, { type: 'notify', text: 'Got {response.status}' }]));
});

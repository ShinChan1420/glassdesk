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
  assert.deepStrictEqual(Object.keys(STEPS), ['ask', 'notify', 'task.comment', 'task.move', 'handoff.start']);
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

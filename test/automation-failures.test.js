// Failures are said out loud, and retrying never repeats what already happened.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Storage = require('../src/main/models/Database');
const { createAutomationService } = require('../src/main/services/AutomationEngine');
const { createTriggers } = require('../src/main/services/AutomationTriggers');

async function world({ unattended = true } = {}) {
  const storage = await Storage.open({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wm-fail-')), 'test.db'), encryptBytes: (bytes) => bytes, decryptBytes: (bytes) => bytes, writeDelay: 60000 });
  const settings = { unattended };
  const sent = [], notices = [];
  const behaviour = { move: 'refused', comment: 'ok', slowCheck: false };
  const actions = {
    'task.comment': { label: 'Comment', run: async (payload) => { sent.push(['comment', payload.text]); if (behaviour.comment === 'timeout') throw new Error('socket hang up'); return { id: 'c' }; },
      reconcile: async () => { if (behaviour.slowCheck) await new Promise((resolve) => setTimeout(resolve, 50)); return { found: false }; } },
    'task.move': { label: 'Move', idempotent: true, run: async (payload) => { sent.push(['move', payload.to]); if (behaviour.move === 'refused') throw Object.assign(new Error('No "Done" column'), { status: 400, definitive: true }); return { moved: 1 }; }, reconcile: async () => ({ found: false }) },
  };
  const engine = createAutomationService({ storage, ai: {}, context: { get: () => null }, actions, getSettings: () => settings, setSettings: (patch) => Object.assign(settings, patch), notify: (change) => notices.push(change) });
  engine.ensureSystem();
  return { storage, engine, settings, sent, notices, behaviour };
}
const commentThenMove = (patch = {}) => ({ name: 'Post and move', enabled: true, entryPoints: ['manual'], inputs: [{ name: 'task', type: 'task', required: true }],
  steps: [{ type: 'task.comment', task: 'task', text: 'Shipped' }, { type: 'task.move', task: 'task', to: 'Done' }], approval: 'none', ...patch });

test('a failure is announced and stays listed until you dismiss it', async () => {
  const { engine, notices } = await world();
  const automation = engine.save(commentThenMove());
  const { run } = engine.start({ automationId: automation.id, entryPoint: 'manual', inputs: { task: '123456789' } });
  await engine.whenIdle();
  const failed = notices.find((notice) => notice.kind === 'run' && notice.id === run.id && notice.status === 'failed');
  assert.ok(failed, 'the window and a desktop notification are told');
  assert.deepStrictEqual([failed.name, failed.error], ['Post and move', 'No "Done" column']);
  assert.deepStrictEqual(engine.attention().runs.map((entry) => entry.id), [run.id]);
  engine.acknowledge(run.id);
  assert.deepStrictEqual(engine.attention().runs, []);
});

test('retry goes on from the failed step: a confirmed comment is never posted again, and a second click does nothing', async () => {
  const { engine, sent, behaviour } = await world();
  const automation = engine.save(commentThenMove());
  const { run } = engine.start({ automationId: automation.id, entryPoint: 'manual', inputs: { task: '123456789' } });
  await engine.whenIdle();
  assert.deepStrictEqual(sent, [['comment', 'Shipped'], ['move', 'Done']]);
  behaviour.move = 'ok'; // you added the column
  engine.retry(run.id);
  assert.throws(() => engine.retry(run.id), /Only a failed run can be retried/, 'a double click is refused');
  await engine.whenIdle();
  assert.strictEqual(engine.run(run.id).status, 'succeeded');
  assert.deepStrictEqual(sent, [['comment', 'Shipped'], ['move', 'Done'], ['move', 'Done']], 'the comment once; only the refused move again');
  assert.strictEqual(engine.runs({ automationId: automation.id }).length, 1, 'the same run, not a new one');
  assert.throws(() => engine.retry(run.id), /Only a failed run/);
});

test('a run whose automation changed since can\'t be retried: what you approved then isn\'t what runs now', async () => {
  const { engine } = await world();
  const automation = engine.save(commentThenMove());
  const { run } = engine.start({ automationId: automation.id, entryPoint: 'manual', inputs: { task: '123456789' } });
  await engine.whenIdle();
  engine.save({ ...engine.get(automation.id), name: 'Renamed' });
  assert.throws(() => engine.retry(run.id), /changed since: start a new run/);
});

test('two checks of an uncertain write can\'t run at once', async () => {
  const { engine, behaviour, sent } = await world();
  behaviour.comment = 'timeout'; behaviour.slowCheck = true;
  const automation = engine.save(commentThenMove({ steps: [{ type: 'task.comment', task: 'task', text: 'Shipped' }] }));
  const { run } = engine.start({ automationId: automation.id, entryPoint: 'manual', inputs: { task: '123456789' } });
  await engine.whenIdle();
  assert.strictEqual(engine.run(run.id).status, 'needs_reconciliation');
  const first = engine.reconcile(run.id, 'check');
  await assert.rejects(engine.reconcile(run.id, 'retry'), /already being checked/);
  await first;
  assert.strictEqual(sent.length, 1, 'nothing was sent again behind the check\'s back');
});

test('a schedule that can\'t start is announced, not only logged', async () => {
  const w = await world({ unattended: false });
  const automation = w.engine.save({ ...commentThenMove(), entryPoints: ['manual', 'schedule'], targets: ['123456789'], schedule: { kind: 'interval', everyMinutes: 15, inputs: { task: '123456789' } } });
  const clock = { now: Date.UTC(2026, 5, 1, 8, 0) };
  const triggers = createTriggers({ engine: w.engine, storage: w.storage, getSettings: () => ({ ...w.settings, unattended: true }), now: () => clock.now, setTimer: () => null, clearTimer: () => {} });
  triggers.tick();
  clock.now += 16 * 60000;
  triggers.tick(); // the scheduler thinks it's on, but the engine says unattended starts are off
  const notice = w.notices.find((entry) => entry.kind === 'problem');
  assert.ok(notice, 'announced');
  assert.match(notice.why, /"Post and move" didn't run at .*Unattended automations are off/);
  assert.strictEqual(w.engine.attention().problems.length, 1);
  w.engine.dismissProblems();
  assert.strictEqual(w.engine.attention().problems.length, 0);
  void automation;
});

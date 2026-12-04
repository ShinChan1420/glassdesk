const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Storage = require('../src/main/models/Database');
const Model = require('../src/main/models/Automation');
const { createAutomationBuilder } = require('../src/main/services/AutomationBuilder');

async function fixture(answer) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wm-builder-')), 'test.db');
  const options = { file, encryptBytes: (bytes) => bytes, decryptBytes: (bytes) => bytes };
  const storage = await Storage.open(options);
  const requests = [];
  const ai = { ask: async (_activity, options) => {
    const request = options.request({ provider: 'codex', model: 'test-model' });
    requests.push(request);
    if (answer instanceof Error) throw answer;
    return { result: answer, provider: 'codex', model: 'test-model' };
  } };
  return { storage, options, requests, builder: createAutomationBuilder({ storage, ai }) };
}

test('chat proposes a disabled approval-required draft without creating an automation; conversation survives restart', async () => {
  const world = await fixture({ message: 'Review this draft.', definition: JSON.stringify({ ...Model.NEW_DEFINITION, id: 'au_existing', name: 'Status update', enabled: true, approval: 'none' }) });
  const chat = await world.builder.send({ message: 'Summarise my task.' });
  assert.equal(chat.draft.enabled, false);
  assert.equal(chat.draft.approval, 'always');
  assert.equal(chat.draft.id, undefined);
  assert.equal(world.storage.automations().length, 0);
  assert.equal(world.requests[0].access, 'none');
  assert.equal(chat.attempts[0].prompt, world.requests[0].prompt);
  const reopened = await Storage.open(world.options);
  assert.equal(reopened.automationChat(chat.id).messages[0].content, 'Summarise my task.');
  assert.equal(reopened.automationChats()[0].id, chat.id);
  world.storage.flush(); reopened.flush();
});

test('unsupported actions cannot become a draft and invalid proposal remains inspectable', async () => {
  const world = await fixture({ message: 'Proposed.', definition: JSON.stringify({ ...Model.NEW_DEFINITION, name: 'Unsafe', steps: [{ type: 'shell', command: 'anything' }] }) });
  const chat = await world.builder.send({ message: 'Run commands.' });
  assert.equal(chat.draft, null);
  assert.match(chat.messages.at(-1).validationError, /isn't a step/);
  assert.ok(chat.messages.at(-1).proposal);
  world.storage.flush();
});

test('failed AI requests retain the conversation and exact request content', async () => {
  const world = await fixture(new Error('provider unavailable'));
  const chat = await world.builder.send({ message: 'Help me plan.' });
  assert.equal(chat.attempts[0].status, 'failed');
  assert.match(chat.attempts[0].prompt, /Help me plan/);
  assert.equal(chat.messages.at(-1).role, 'error');
  await assert.rejects(world.builder.send({ id: 'unknown', message: 'hello' }), /not found/);
  world.storage.flush();
});

const assert = require('assert');
const fileSystem = require('fs');
const path = require('path');
const operatingSystem = require('os');
const Storage = require('../src/main/models/Database');

// stand-in for safeStorage: reversible, and leaves no plain text in the file
const encryptBytes = (bytes) => Buffer.from(bytes.toString('base64').split('').reverse().join(''));
const decryptBytes = (encrypted) => Buffer.from(encrypted.toString().split('').reverse().join(''), 'base64');

(async () => {
  const folder = fileSystem.mkdtempSync(path.join(operatingSystem.tmpdir(), 'workmate-storage-'));
  const file = path.join(folder, 'workmate-desk.db'), legacy = { config: path.join(folder, 'config.json'), aiCache: path.join(folder, 'ai-cache.json') };
  fileSystem.writeFileSync(legacy.config, JSON.stringify({ jira: { site: 'https://acme.atlassian.net', token: 'secret-token' }, ui: { pinned: true } }));
  fileSystem.writeFileSync(legacy.aiCache, JSON.stringify({ 'thread|1': { at: 5, result: { summary: 'Budget' } } }));

  const storage = await Storage.open({ file, legacy, encryptBytes, decryptBytes, writeDelay: 0 });
  assert.ok(!fileSystem.existsSync(legacy.config) && !fileSystem.existsSync(legacy.aiCache));
  assert.strictEqual(storage.readSettings().jira.site, 'https://acme.atlassian.net');
  assert.deepStrictEqual(storage.readAiReads(), { 'thread|1': { at: 5, result: { summary: 'Budget' } } });

  storage.writeSettings({ jira: { site: 'https://acme.atlassian.net' }, ui: { pinned: false } });
  storage.setUiState({ mailDays: '30', teamView: 'true' });
  storage.setUiState({ teamView: null });
  storage.flush();

  const onDisk = fileSystem.readFileSync(file);
  assert.ok(!onDisk.includes('SQLite format') && !onDisk.includes('acme'));

  const reopened = await Storage.open({ file, legacy, encryptBytes, decryptBytes });
  assert.deepStrictEqual(reopened.readSettings().ui, { pinned: false });
  assert.deepStrictEqual(reopened.readUiState(), { mailDays: '30' });
  assert.strictEqual(reopened.readAiReads()['thread|1'].result.summary, 'Budget');

  await assert.rejects(Storage.open({ file, encryptBytes, decryptBytes: () => Buffer.from('not a database') }));

  const brokenFolder = fileSystem.mkdtempSync(path.join(operatingSystem.tmpdir(), 'workmate-storage-'));
  const brokenConfig = path.join(brokenFolder, 'config.json');
  fileSystem.writeFileSync(brokenConfig, '{ half written');
  const fresh = await Storage.open({ file: path.join(brokenFolder, 'workmate-desk.db'), legacy: { config: brokenConfig }, encryptBytes, decryptBytes });
  assert.deepStrictEqual(fresh.readSettings(), {});
  assert.ok(!fileSystem.existsSync(brokenConfig) && fresh.setAside.includes('config.json.unreadable-') && fileSystem.existsSync(fresh.setAside));
  fileSystem.rmSync(brokenFolder, { recursive: true, force: true });

  fileSystem.rmSync(folder, { recursive: true, force: true });
  console.log('storage tests passed');
})().catch((error) => { console.error(error); process.exit(1); });

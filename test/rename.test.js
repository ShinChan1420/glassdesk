// The rename from glassdesk: data a Mac encrypted under the old Keychain key is read once and encrypted again.
const test = require('node:test');
const assert = require('assert');
const crypto = require('crypto');
const LegacyKeychain = require('../src/main/util/LegacyKeychain');
const ConfigStore = require('../src/main/models/ConfigStore');

// what Electron's safeStorage writes on a Mac for a Keychain password (checked against Electron itself)
function electronEncrypt(password, text) {
  const key = crypto.pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
  const cipher = crypto.createCipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '));
  return Buffer.concat([Buffer.from('v10'), cipher.update(text, 'utf8'), cipher.final()]);
}

// a safeStorage with its own Keychain password, like Workmate Desk's after the rename
function safeStorageWith(password) {
  const decrypt = LegacyKeychain.decrypter(password);
  return { encryptString: (text) => electronEncrypt(password, text), decryptString: (buffer) => decrypt(buffer) };
}

test('the old key reads what Electron encrypted with it, and nothing else', () => {
  const encrypted = electronEncrypt('old-password', 'my token');
  assert.strictEqual(LegacyKeychain.decrypter('old-password')(encrypted), 'my token');
  assert.throws(() => LegacyKeychain.decrypter('another-password')(encrypted));
  assert.throws(() => LegacyKeychain.decrypter('old-password')(Buffer.from('not encrypted')), /old key/);
});

test('the old key comes from the "glassdesk Safe Storage" Keychain item, or is null', async () => {
  let asked;
  const found = await LegacyKeychain.password({ run: (command, args, options, done) => { asked = [command, ...args]; done(null, 'secret\n'); } });
  assert.strictEqual(found, 'secret');
  assert.deepStrictEqual(asked, ['security', 'find-generic-password', '-s', 'glassdesk Safe Storage', '-a', 'glassdesk Key', '-w']);
  assert.strictEqual(await LegacyKeychain.password({ run: (command, args, options, done) => done(new Error('User canceled')) }), null);
});

test('every token under the old key is encrypted again with the new one; the rest is left alone', () => {
  const old = (text) => electronEncrypt('old-password', text).toString('base64');
  const config = new ConfigStore({ safeStorage: safeStorageWith('new-password') });
  const alreadyNew = config.encrypt('already moved');
  config.data = {
    ...config.data,
    asana: { pat: old('asana token'), user: { name: 'Shin' } },
    accounts: [{ id: 'google:a', refresh: old('refresh one') }, { id: 'microsoft:b', refresh: alreadyNew }],
    ai: { claude: { mode: 'key', key: old('sk-ant-key') } },
    ui: { note: 'djEw looks encrypted but is just text' },
  };
  assert.strictEqual(config.reencrypt(LegacyKeychain.decrypter('old-password')), 3);
  assert.strictEqual(config.decrypt(config.data.asana.pat), 'asana token');
  assert.strictEqual(config.decrypt(config.data.accounts[0].refresh), 'refresh one');
  assert.strictEqual(config.decrypt(config.data.ai.claude.key), 'sk-ant-key');
  assert.strictEqual(config.data.accounts[1].refresh, alreadyNew);
  assert.strictEqual(config.data.asana.user.name, 'Shin');
  assert.strictEqual(config.data.ui.note, 'djEw looks encrypted but is just text');
  assert.strictEqual(config.reencrypt(LegacyKeychain.decrypter('old-password')), 0); // twice is harmless
});

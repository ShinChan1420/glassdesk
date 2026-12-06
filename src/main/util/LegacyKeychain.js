// Before the rename the app was called "glassdesk" inside, and on a Mac Electron kept the key that encrypts your data in
// the Keychain item "glassdesk Safe Storage". Workmate Desk now has its own item ("Workmate Desk Safe Storage"), so data
// from before is read once with the old key here and saved again with the new one.
const { execFile } = require('child_process');
const crypto = require('crypto');

const SERVICE = 'glassdesk Safe Storage';
const ACCOUNT = 'glassdesk Key';
const ASKING = 5 * 60 * 1000; // macOS asks you to allow it; give that time

class LegacyKeychain {
  static SERVICE = SERVICE;
  static ACCOUNT = ACCOUNT;

  // the old key's password, or null (no such item, or you chose Deny)
  static password({ run = execFile } = {}) {
    return new Promise((resolve) => {
      run('security', ['find-generic-password', '-s', SERVICE, '-a', ACCOUNT, '-w'], { timeout: ASKING }, (error, stdout) => resolve(error ? null : String(stdout).replace(/\n$/, '') || null));
    });
  }

  // reads what Electron's safeStorage encrypted on a Mac with that password ("v10", then AES-128-CBC), like
  // safeStorage.decryptString: a Buffer in, text out, and an error when it isn't the old key's
  static decrypter(password) {
    const key = crypto.pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1'), iv = Buffer.alloc(16, ' ');
    return (encrypted) => {
      if (encrypted.subarray(0, 3).toString() !== 'v10') throw new Error('Not encrypted with the old key');
      const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
      return Buffer.concat([decipher.update(encrypted.subarray(3)), decipher.final()]).toString('utf8');
    };
  }
}

module.exports = LegacyKeychain;

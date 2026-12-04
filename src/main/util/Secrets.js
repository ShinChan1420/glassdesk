// Comparing keys without leaking anything through timing, and hashing a secret so only the hash is kept.
const crypto = require('crypto');

class Secrets {
  // constant-time: how long it takes says nothing about how much of the key was right
  static same(given, expected) {
    const left = Buffer.from(String(given ?? '')), right = Buffer.from(String(expected ?? ''));
    return left.length === right.length && crypto.timingSafeEqual(left, right);
  }
  static hash(secret) { return crypto.createHash('sha256').update(String(secret)).digest('hex'); }
  static random(bytes = 24, encoding = 'hex') { return crypto.randomBytes(bytes).toString(encoding); }
}

module.exports = Secrets;

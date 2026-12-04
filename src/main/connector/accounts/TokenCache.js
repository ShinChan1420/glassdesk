// Short-lived access tokens in memory, per account (refresh tokens stay encrypted in the settings).
class TokenCache {
  #tokens = new Map(); // key -> { token, expires }
  remember(key, tokens, seconds = tokens.expires_in || 3600) { this.#tokens.set(key, { token: tokens.access_token, expires: Date.now() + seconds * 1000 }); }
  // the token if it has more than a minute left, else ''
  fresh(key) { const cached = this.#tokens.get(key); return cached && Date.now() < cached.expires - 60_000 ? cached.token : ''; }
  forget(key) { this.#tokens.delete(key); }
}

module.exports = TokenCache;

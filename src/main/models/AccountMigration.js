// Before multi-account, the one Gmail sign-in lived in config.google, and links, urgency choices and saved AI reads were
// keyed by bare Gmail thread id. They move under that account, once.
class AccountMigration {
  // returns true when anything changed
  static run(config, aiCache = {}) {
    if (config.accounts) return false;
    const google = config.google || {};
    config.accounts = [];
    if (google.refresh && google.email) {
      const id = `google:${google.email.toLowerCase()}`;
      config.accounts.push({ id, provider: 'google', email: google.email, refresh: google.refresh, scope: google.scope });
      const underAccount = (keyed) => Object.fromEntries(Object.entries(keyed || {}).map(([key, value]) => [key.includes('|') ? key : `${id}|${key}`, value]));
      config.links = underAccount(config.links);
      config.urgency = { senders: {}, ...config.urgency, threads: underAccount(config.urgency?.threads) };
      for (const cacheKey of Object.keys(aiCache)) if (!cacheKey.includes('|')) { aiCache[`${id}|${cacheKey}`] = aiCache[cacheKey]; delete aiCache[cacheKey]; }
    }
    config.google = { clientId: google.clientId, secret: google.secret };
    return true;
  }
}

module.exports = AccountMigration;

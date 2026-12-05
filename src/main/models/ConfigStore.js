// The app's settings: kept in the encrypted database (models/Database.js); tokens and keys inside are encrypted again
// on their own with the operating system's key store.
const DEFAULTS = { google: {}, microsoft: {}, jira: {}, salesforce: {}, asana: {}, ai: {}, ui: {}, links: {}, urgency: { threads: {}, senders: {} }, muted: ['asana.com', 'everhour.com'] };
const PROVIDERS = ['claude', 'codex', 'copilot'];

class ConfigStore {
  #safeStorage;
  #storage = null;
  data = structuredClone(DEFAULTS);

  constructor({ safeStorage }) { this.#safeStorage = safeStorage; }

  // the database is ready: read the settings, moving older shapes forward
  attach(storage) {
    this.#storage = storage;
    this.data = { ...this.data, ...storage.readSettings() };
    const config = this.data;
    config.codeLinks ||= {}; // code links first lived in the email links under a code: prefix
    for (const linkKey of Object.keys(config.links || {}).filter((candidate) => candidate.startsWith('code:'))) { config.codeLinks[linkKey.slice(5)] = config.links[linkKey]; delete config.links[linkKey]; }
    if (config.ai.mode || config.ai.key) config.ai = { claude: { mode: config.ai.mode || 'key', key: config.ai.key, version: config.ai.version } }; // before Codex and Copilot, ai was Claude only
    config.mcp ||= {};
  }
  save() { this.#storage.writeSettings(this.data); }

  encrypt(plainText) { return this.#safeStorage.encryptString(plainText).toString('base64'); }
  decrypt(encryptedText) { return encryptedText ? this.#safeStorage.decryptString(Buffer.from(encryptedText, 'base64')) : ''; }

  // the assistants that are connected, by provider
  providers() { return Object.fromEntries(PROVIDERS.filter((provider) => this.data.ai?.[provider]).map((provider) => [provider, this.data.ai[provider]])); }

  // automations: { paused, unattended, credentials } (both switches off at first)
  automationSettings() { return (this.data.automations ||= { paused: false, unattended: false }); }
  // local API keys: { id, name, hash, automations, createdAt, revokedAt, lastUsedAt } (the secret itself is never kept)
  apiCredentials() { return (this.automationSettings().credentials ||= []); }
  credential(id) { return this.apiCredentials().find((credential) => credential.id === id); }
}

module.exports = ConfigStore;

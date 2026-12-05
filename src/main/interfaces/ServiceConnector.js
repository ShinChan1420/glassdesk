// What every account connector shares: the settings it keeps its sign-in in (encrypted), and a way to save them.
// Subclasses add their own connect / request / disconnect.
class ServiceConnector {
  constructor({ getConfig, saveConfig, encrypt, decrypt, open = () => {}, tokens = null }) {
    if (new.target === ServiceConnector) throw new TypeError('ServiceConnector is an interface: extend it');
    Object.assign(this, { getConfig, saveConfig, encrypt, decrypt, open, tokens });
  }
  get config() { return this.getConfig(); }
  // a path relative to the service's API, never an absolute URL or one that climbs out of it
  static checkPath(apiPath, name) { if (!String(apiPath).startsWith('/') || String(apiPath).includes('..')) throw new Error(`Bad ${name} path`); }
  static trimmed(text) { return String(text || '').trim().replace(/\/+$/, ''); }
}

module.exports = ServiceConnector;

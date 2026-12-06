// Everhour (time tracking): the personal API key from the bottom of the Everhour profile page.
const HttpConnector = require('../interfaces/HttpConnector');
const Dates = require('../util/Dates');

class EverhourConnector extends HttpConnector {
  get name() { return 'Everhour'; }
  settings() { return this.config.everhour; }
  isConnected(settings) { return !!settings?.key; }
  baseUrl() { return 'https://api.everhour.com'; }
  authHeaders(settings) { return { 'X-Api-Key': this.decrypt(settings.key) }; }

  request(apiPath, options = {}, settings = this.settings()) {
    // Every timer start (app, dock, Claude Code) goes through here: file it under today's local date. Without userDate
    // Everhour uses its own (UTC) date, which east of Greenwich is still yesterday in the morning.
    if (apiPath === '/timers' && options.method === 'POST') {
      const body = JSON.parse(options.body || '{}');
      options = { ...options, body: JSON.stringify({ ...body, userDate: body.userDate || Dates.localDay() }) };
    }
    return super.request(apiPath, options, settings);
  }
  // a task Everhour doesn't know answers 404; the window shows that as "not in Everhour"
  read(response) {
    if (response.status === 404) throw Object.assign(new Error('NOT_IN_EVERHOUR'), { status: 404 });
    return super.read(response);
  }

  async connect(apiKey) {
    const key = String(apiKey || '').trim();
    if (!key) throw new Error('Paste your Everhour API key');
    const encrypted = this.encrypt(key);
    const user = await this.request('/users/me', {}, { key: encrypted });
    this.config.everhour = { key: encrypted, user: { id: user.id, name: user.name } };
    this.saveConfig();
  }
  disconnect() { this.config.everhour = {}; this.saveConfig(); }
}

module.exports = EverhourConnector;

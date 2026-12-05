// Everhour (time tracking): the personal API key from the bottom of the Everhour profile page.
const Dates = require('../util/Dates');

class EverhourConnector {
  #config;

  constructor({ config }) { this.#config = config; }

  async request(apiPath, options = {}, key = this.#config.decrypt(this.#config.data.everhour?.key)) {
    if (!apiPath.startsWith('/')) throw new Error('Bad Everhour path');
    // Every timer start (app, dock, Claude Code) goes through here: file it under today's local date. Without userDate
    // Everhour uses its own (UTC) date, which east of Greenwich is still yesterday in the morning.
    if (apiPath === '/timers' && options.method === 'POST') {
      const body = JSON.parse(options.body || '{}');
      options = { ...options, body: JSON.stringify({ ...body, userDate: body.userDate || Dates.localDay() }) };
    }
    const response = await fetch('https://api.everhour.com' + apiPath, { ...options, headers: { ...options.headers, 'X-Api-Key': key, 'Content-Type': 'application/json' } });
    const body = await response.json().catch(() => ({}));
    if (response.status === 404) throw new Error('NOT_IN_EVERHOUR');
    if (!response.ok) throw new Error(body.message || `Everhour API ${response.status}`);
    return body;
  }

  async connect(apiKey) {
    const key = String(apiKey || '').trim();
    if (!key) throw new Error('Paste your Everhour API key');
    const user = await this.request('/users/me', {}, key);
    this.#config.data.everhour = { key: this.#config.encrypt(key), user: { id: user.id, name: user.name } };
    this.#config.save();
  }
  disconnect() { this.#config.data.everhour = {}; this.#config.save(); }
}

module.exports = EverhourConnector;

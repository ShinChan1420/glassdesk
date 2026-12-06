// Calls an automation makes to an address you typed: a webhook (POST, nothing comes back) and an API call (its
// reply goes to the steps after it). They go through the engine's write path like any other change to another
// service: recorded before they're sent, sent once, and never sent again when it's unclear whether they landed
// (there's no way to ask an arbitrary service, so you check and decide).
//
//   run(payload, { signal })  payload: { method, url, headers: [{ name, value }], body } from models/AutomationSteps.js
//
// deps: secret(name) -> the key saved under that name (Settings → Automations → Keys for API steps), or undefined.
// A key is put into a header only here, right before sending, so it never sits in a payload, an approval or a run.
const Http = require('../util/Http');
const { SECRET, siteOf } = require('../models/AutomationSteps');

const MAX_REPLY = 64 * 1024; // what's kept of a reply; the rest is cut
const definitive = (status) => status >= 400 && status < 500 && status !== 408;
const refused = (message, status) => Object.assign(new Error(message), { status, definitive: true });

function createApiActions({ secret }) {
  async function send(payload, { signal }) {
    // the address must still be what the definition allows (https, or http to this computer)
    if (!siteOf(payload.url)) throw refused('The address isn\'t one an automation may call');
    const headers = {};
    for (const { name, value } of payload.headers || []) {
      headers[name] = String(value).replace(SECRET, (_whole, keyName) => {
        const key = secret(keyName);
        if (key === undefined) throw refused(`No key named ${keyName}: add it under Settings → Automations → Keys for API steps`);
        return key;
      });
    }
    if (payload.body !== undefined && !Object.keys(headers).some((name) => name.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';
    const host = new URL(payload.url).host;
    // redirects aren't followed: one could take a key in a header to another site
    const response = await Http.send(payload.url, { method: payload.method, headers, body: payload.body, signal, redirect: 'manual' }, { name: host });
    const text = (await response.text()).slice(0, MAX_REPLY);
    let body = text;
    try { body = text ? JSON.parse(text) : ''; } catch {}
    if (response.status >= 300 && response.status < 400) throw refused(`${host} answered with a redirect (${response.status}) to ${response.headers.get('location') || 'another address'}, which an automation doesn't follow`, response.status);
    if (!response.ok) {
      const error = new Error(`${host} answered ${response.status}${typeof body === 'string' && body ? `: ${body.slice(0, 200)}` : ''}`);
      error.status = response.status;
      if (definitive(response.status)) error.definitive = true; // it answered and refused: nothing happened
      throw error;
    }
    return { status: response.status, body };
  }
  return {
    webhook: { label: 'Send to a webhook', withoutTask: true, idempotent: false, run: send },
    http: { label: 'Call an API', withoutTask: true, idempotent: false, run: send },
  };
}

module.exports = { createApiActions };

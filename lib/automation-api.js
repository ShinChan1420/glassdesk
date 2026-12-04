// The local automation API: a program on this computer starts a named automation with typed inputs.
// Served by the bridge on 127.0.0.1 only. There is no endpoint that takes a prompt or a command: a caller can only
// start an automation you set up to accept the API, with the inputs it declares, and only with a key whose scope
// names that automation. Public webhooks and hosting elsewhere are separate work and not part of this.
//
//   GET  /automations/v1/automations           automations this key may start
//   POST /automations/v1/runs                  { automation, inputs }  + Idempotency-Key header (required)
//   GET  /automations/v1/runs/<id>             status of a run this key started
//   POST /automations/v1/runs/<id>/cancel      cancel a run this key started
//
// Keys: "wmk_<id>_<secret>". Only a hash of the secret is kept; it's compared in constant time. Each key has a scope
// (the automations it may start), can be revoked at any time, and is limited to RATE_PER_MINUTE requests.
const crypto = require('crypto');

const PREFIX = '/automations/v1/';
const MAX_BODY = 32 * 1024;
const RATE_PER_MINUTE = 30;
const STATUS = { BAD_INPUT: 400, CONDITIONS: 422, BAD_STATE: 409, NOT_FOUND: 404, FORBIDDEN: 403, DISABLED: 403, UNATTENDED_OFF: 403, PAUSED: 503, RATE_LIMITED: 429, INVALID: 400 };

const hashSecret = (secret) => crypto.createHash('sha256').update(String(secret)).digest('hex');
const sameHash = (given, expected) => { const left = Buffer.from(String(given)), right = Buffer.from(String(expected)); return left.length === right.length && crypto.timingSafeEqual(left, right); };

// a new key: the token is shown once; the credential (no secret) is what's stored
function newCredential({ name, automations, now = Date.now() }) {
  const id = crypto.randomBytes(6).toString('hex'), secret = crypto.randomBytes(24).toString('base64url');
  const scope = [...new Set((Array.isArray(automations) ? automations : []).map(String))].filter((automation) => /^(au|sys)_[\w-]{4,40}$/.test(automation));
  if (!scope.length) throw Object.assign(new Error('A key must name at least one automation it may start'), { code: 'BAD_INPUT' });
  const clean = String(name || '').trim().slice(0, 60);
  if (!clean) throw Object.assign(new Error('Name the key after the program that will use it'), { code: 'BAD_INPUT' });
  return { token: `wmk_${id}_${secret}`, credential: { id, name: clean, hash: hashSecret(secret), automations: scope, createdAt: now, revokedAt: null, lastUsedAt: null } };
}
// may this credential start this automation? (also asked by the engine before each step, so a revoked key stops its runs)
const permits = (credential, definition) => !!credential && !credential.revokedAt && credential.automations.includes(definition.id);

// deps: engine (lib/automation-service.js), credentials() -> the stored list, touch(id) records last use
function createAutomationApi({ engine, credentials, touch = () => {}, now = () => Date.now() }) {
  const buckets = new Map(); // credential id -> request times in the last minute

  function authenticate(header) {
    const match = /^Bearer wmk_([0-9a-f]{12})_([\w-]{20,64})$/.exec(String(header || ''));
    if (!match) return null;
    const credential = credentials().find((entry) => entry.id === match[1]);
    // the hash is compared even for an unknown id, so timing doesn't tell which ids exist
    const ok = sameHash(hashSecret(match[2]), credential?.hash || '0'.repeat(64));
    return ok && credential && !credential.revokedAt ? credential : null;
  }
  function limited(id) {
    const recent = (buckets.get(id) || []).filter((time) => now() - time < 60000);
    recent.push(now());
    buckets.set(id, recent);
    return recent.length > RATE_PER_MINUTE;
  }
  const summary = (run) => ({ id: run.id, automation: run.automationId, version: run.version, status: run.status, createdAt: run.createdAt, updatedAt: run.updatedAt,
    steps: run.steps.map((step) => ({ type: step.type, status: step.status })), error: run.error || null });
  const fail = (error) => ({ status: STATUS[error.code] || 500, body: { error: error.code || 'FAILED', message: STATUS[error.code] ? error.message : 'Workmate Desk couldn\'t do that' } });

  // { method, pathname, headers, body (text) } -> { status, body }
  function handle({ method, pathname, headers, body }) {
    const credential = authenticate(headers.authorization);
    if (!credential) return { status: 401, body: { error: 'UNAUTHORIZED', message: 'A valid, unrevoked automation API key is required' } };
    if (limited(credential.id)) return { status: 429, body: { error: 'RATE_LIMITED', message: `At most ${RATE_PER_MINUTE} requests a minute per key` } };
    touch(credential.id);
    const route = pathname.slice(PREFIX.length);
    try {
      if (method === 'GET' && route === 'automations') {
        return { status: 200, body: { automations: engine.list().filter((definition) => permits(credential, definition) && definition.entryPoints.includes('api'))
          .map((definition) => ({ id: definition.id, name: definition.name, version: definition.version, enabled: definition.enabled, inputs: definition.inputs })) } };
      }
      if (method === 'POST' && route === 'runs') {
        const key = headers['idempotency-key'];
        if (!key) return { status: 400, body: { error: 'BAD_INPUT', message: 'Send an Idempotency-Key header: the same key returns the same run' } };
        let request;
        try { request = JSON.parse(body || ''); } catch { return { status: 400, body: { error: 'BAD_INPUT', message: 'The body must be JSON' } }; }
        if (!request || typeof request !== 'object' || Array.isArray(request)) return { status: 400, body: { error: 'BAD_INPUT', message: 'The body must be a JSON object' } };
        const extra = Object.keys(request).filter((field) => !['automation', 'inputs'].includes(field));
        if (extra.length) return { status: 400, body: { error: 'BAD_INPUT', message: `Only "automation" and "inputs" are accepted, not ${extra.map((field) => `"${field.slice(0, 30)}"`).join(', ')}` } };
        if (typeof request.automation !== 'string') return { status: 400, body: { error: 'BAD_INPUT', message: '"automation" is the automation\'s id' } };
        const { run, created } = engine.start({ automationId: request.automation, entryPoint: 'api', inputs: request.inputs, idempotencyKey: `api:${credential.id}:${String(key).slice(0, 200)}`, credential, by: `API key "${credential.name}"` });
        return { status: created ? 201 : 200, body: { run: summary(run), created } };
      }
      const runMatch = /^runs\/(run_[0-9a-f]{16})(\/cancel)?$/.exec(route);
      if (runMatch) {
        let run;
        try { run = engine.run(runMatch[1]); } catch { run = null; }
        if (!run || run.credentialId !== credential.id) return { status: 404, body: { error: 'NOT_FOUND', message: 'No such run for this key' } }; // other keys' runs don't exist for you
        if (method === 'GET' && !runMatch[2]) return { status: 200, body: { run: summary(run) } };
        if (method === 'POST' && runMatch[2]) return { status: 200, body: { run: summary(engine.cancel(run.id)) } };
      }
      return { status: 404, body: { error: 'NOT_FOUND', message: 'No such endpoint' } };
    } catch (error) { return fail(error); }
  }
  return { handle, authenticate };
}

module.exports = { createAutomationApi, newCredential, permits, hashSecret, PREFIX, MAX_BODY, RATE_PER_MINUTE };

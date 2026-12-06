// Automations: definitions, preview and test, runs (history, approvals, cancel, reconcile, retry), the switches over
// all of them, schedules and events from the window, local API keys, chains, and the chat that drafts them.
const IpcController = require('../interfaces/IpcController');
const Automation = require('../models/Automation');
const AutomationEvent = require('../models/AutomationEvent');
const Schedule = require('../models/Schedule');
const AutomationApi = require('../api/AutomationApi');

const DECISIONS = ['check', 'confirmed', 'retry', 'cancel'];

class AutomationController extends IpcController {
  #automations; #triggers; #builder; #config; #storage;

  constructor({ automations, triggers, builder, config, storage }) {
    super();
    this.#automations = automations; this.#triggers = triggers; this.#builder = builder; this.#config = config; this.#storage = storage;
  }

  static #publicKey({ hash, ...credential }) { return credential; }
  static #publicSettings({ apiSecrets, ...settings }) { return settings; } // keys for API steps stay in this process
  static #SECRET_NAME = /^[A-Za-z0-9_]{1,40}$/;
  #secrets() { return Object.entries(this.#config.apiSecrets()).map(([name, saved]) => ({ name, savedAt: saved.savedAt })).sort((first, second) => first.name.localeCompare(second.name)); }
  #setSecret(name, value) {
    name = String(name || '').trim(); value = String(value || '');
    if (!AutomationController.#SECRET_NAME.test(name)) throw new Error('Name the key with letters, digits and _ (up to 40), e.g. SLACK_TOKEN');
    if (!value.trim() || value.length > 4000) throw new Error('Paste the key (up to 4000 characters)');
    this.#config.apiSecrets()[name] = { value: this.#config.encrypt(value.trim()), savedAt: Date.now() };
    this.#config.save();
    this.#audit({ kind: 'secret:set', name });
    return this.#secrets();
  }
  #removeSecret(name) {
    delete this.#config.apiSecrets()[String(name)];
    this.#config.save();
    this.#audit({ kind: 'secret:remove', name: String(name) });
    return this.#secrets();
  }
  #audit(entry) { this.#storage.addAudit({ at: Date.now(), ...entry }); this.#storage.checkpoint(); }

  #overview() {
    return { automations: this.#automations.list(), settings: AutomationController.#publicSettings(this.#config.automationSettings()), entryPoints: Automation.ENTRY_POINTS, steps: Automation.STEP_TYPES, approvals: Automation.APPROVALS, blank: Automation.NEW_DEFINITION };
  }
  #runs(filter) {
    return this.#automations.runs({ automationId: filter?.automationId ? String(filter.automationId) : null, statuses: Array.isArray(filter?.statuses) ? filter.statuses.map(String) : null, limit: Math.min(200, Number(filter?.limit) || 50) });
  }
  #triggerInfo() {
    const port = this.#config.data.mcp?.port;
    return { eventTypes: AutomationEvent.EVENT_TYPES, missed: Schedule.MISSED, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      api: { url: port ? `http://127.0.0.1:${port}${AutomationApi.PREFIX}` : null, ratePerMinute: AutomationApi.RATE_PER_MINUTE, maxBody: AutomationApi.MAX_BODY } };
  }
  // the token is returned once, when made; afterwards only its name, scope and dates are shown
  #createKey(name, automationIds) {
    const known = new Set(this.#automations.list().map((definition) => definition.id));
    const { token, credential } = AutomationApi.newCredential({ name, automations: (automationIds || []).filter((id) => known.has(id)) });
    this.#config.apiCredentials().push(credential); this.#config.save();
    this.#audit({ kind: 'apikey:created', keyId: credential.id, name: credential.name, automations: credential.automations });
    return { token, credential: AutomationController.#publicKey(credential) };
  }
  #revokeKey(id) {
    const credential = this.#config.credential(String(id));
    if (!credential) throw new Error('No such key');
    credential.revokedAt = Date.now(); this.#config.save();
    this.#audit({ kind: 'apikey:revoked', keyId: credential.id });
    return this.#config.apiCredentials().map(AutomationController.#publicKey);
  }
  #setUnattended(enabled) {
    this.#config.automationSettings().unattended = !!enabled; this.#config.save();
    this.#audit({ kind: enabled ? 'unattended:on' : 'unattended:off' });
    return { ...this.#config.automationSettings() };
  }
  // built-in: the window's pull request updates (Settings → Code). The key makes each (pull request, task, change) one run.
  async #pullRequestUpdate(inputs, key) {
    const { run, created } = this.#automations.start({ automationId: 'sys_pr_task_updates', entryPoint: 'event', inputs, idempotencyKey: String(key), by: 'Settings → Code' });
    return { created, run: created ? await this.#automations.waitFor(run.id) : run };
  }

  routes() {
    const engine = this.#automations, id = (value) => String(value);
    return {
      'automation:list': () => this.#overview(),
      'automation:versions': (automationId) => engine.versions(id(automationId)),
      'automation:save': (definition) => engine.save(definition),
      'automation:enable': (automationId, enabled) => engine.setEnabled(id(automationId), !!enabled),
      'automation:remove': (automationId) => engine.remove(id(automationId)),
      'automation:preview': (automationId, inputs) => engine.preview(id(automationId), inputs),
      'automation:test': (automationId, inputs, options) => engine.test(id(automationId), inputs, { runAi: !!options?.runAi }),
      'automation:start': (automationId, inputs) => engine.start({ automationId: id(automationId), entryPoint: 'manual', inputs, by: 'you' }).run,
      'automation:runs': (filter) => this.#runs(filter),
      'automation:run': (runId) => engine.run(id(runId)),
      'automation:approve': (runId, step, payloadHash) => engine.approve(id(runId), { step: Number(step), payloadHash: String(payloadHash) }),
      'automation:decline': (runId, step) => engine.decline(id(runId), { step: Number(step) }),
      'automation:cancel': (runId) => engine.cancel(id(runId)),
      'automation:reconcile': (runId, decision) => engine.reconcile(id(runId), DECISIONS.includes(decision) ? decision : 'check'),
      'automation:retry': (runId) => engine.retry(id(runId)),
      'automation:acknowledge': (runId) => engine.acknowledge(id(runId)),
      'automation:attention': () => engine.attention(),
      'automation:dismissProblems': () => engine.dismissProblems(),
      'automation:stopAll': () => engine.stopAll(),
      'automation:resumeAll': () => engine.resumeAll(),
      'automation:unattended': (enabled) => this.#setUnattended(enabled),
      'automation:followers': (runId) => engine.followers(id(runId)),
      'automation:startAfter': (runId, automationId) => engine.startAfter(id(runId), id(automationId), { automatic: false }).run,
      'automation:events': (events) => this.#triggers.ingest(events),
      'automation:listening': () => this.#triggers.listening(),
      'automation:upcoming': () => this.#triggers.upcoming(),
      'automation:triggerInfo': () => this.#triggerInfo(),
      'automation:keys': () => this.#config.apiCredentials().map(AutomationController.#publicKey),
      'automation:keyCreate': (name, automationIds) => this.#createKey(name, automationIds),
      'automation:keyRevoke': (keyId) => this.#revokeKey(keyId),
      'automation:secrets': () => this.#secrets(),
      'automation:secretSet': (name, value) => this.#setSecret(name, value),
      'automation:secretRemove': (name) => this.#removeSecret(name),
      'automation:prUpdate': (inputs, key) => this.#pullRequestUpdate(inputs, key),
      'automation:chatSend': (request) => this.#builder.send(request),
      'automation:chatGet': (chatId) => this.#builder.get(chatId),
      'automation:chats': () => this.#builder.list(),
    };
  }
}

module.exports = AutomationController;

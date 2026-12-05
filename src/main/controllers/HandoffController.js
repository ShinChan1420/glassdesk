// Handoffs between assistants (plan, implement, review), "Work on this", your handoff rules, and "Review with AI".
const { dialog, shell } = require('electron');
const IpcController = require('../interfaces/IpcController');
const CodeItem = require('../models/CodeItem');
const Handoff = require('../models/Handoff');

class HandoffController extends IpcController {
  #handoffs; #review; #config; #window;

  constructor({ handoffs, review, config, window }) { super(); this.#handoffs = handoffs; this.#review = review; this.#config = config; this.#window = window; }

  static #view(record) { return record && { ...record, result: record.result || null }; }
  #rules() { return this.#config.data.handoffRules || Handoff.DEFAULT_RULES; }
  async #pickFolder(title) { return (await dialog.showOpenDialog(this.#window.browserWindow, { title, properties: ['openDirectory'] })).filePaths[0] || ''; }

  // "Work on this": a tracked implement handoff (the manual path; rules never remove it)
  async #workOn(gid, { codeItems } = {}) {
    const record = await this.#handoffs.start(String(gid), 'implement', { codeItems: CodeItem.cleanList(codeItems) });
    return { folder: record.folder, id: record.id, by: record.recipient.by, model: record.recipient.model, reason: record.recipient.reason, revision: record.context.revision };
  }
  #setRules(rules) {
    this.#config.data.handoffRules = rules === null ? undefined : Handoff.cleanRules(rules);
    this.#config.save();
    return { rules: this.#rules() };
  }
  #checks() { return this.#config.data.handoffChecks || []; }
  #setChecks(checks) {
    this.#config.data.handoffChecks = Handoff.cleanChecks(checks);
    this.#config.save();
    return { checks: this.#checks() };
  }
  #testRule(facts) {
    return Handoff.matchRule(this.#rules(), { stage: String(facts?.stage), outcome: String(facts?.outcome), checksPassed: !!facts?.checksPassed, projects: [String(facts?.project || '')] }).explanation;
  }

  routes() {
    const handoffs = this.#handoffs, view = HandoffController.#view;
    const options = (given = {}) => ({ codeItems: CodeItem.cleanList(given.codeItems), reviewFolder: given.reviewFolder || null });
    return {
      'handoff:task': (gid, given) => this.#workOn(gid, given),
      'handoff:preview': (gid, stage) => handoffs.preview(String(gid), stage),
      'handoff:start': async (gid, stage, given) => view(await handoffs.start(String(gid), stage, options(given))),
      'handoff:list': (gid) => handoffs.list(String(gid)).map(view),
      'handoff:check': (id) => view(handoffs.checkResult(String(id))),
      'handoff:approve': async (id, given) => view(await handoffs.approveNext(String(id), options(given))),
      'handoff:decline': (id) => view(handoffs.declineNext(String(id))),
      'handoff:resolve': (id, decision) => view(handoffs.resolveConflict(String(id), decision === 'apply' ? 'apply' : 'reject')),
      'handoff:inspect': (id, decision, note) => view(handoffs.inspect(String(id), decision, note)),
      'handoff:cancel': (id) => view(handoffs.cancel(String(id))),
      'handoff:open': (id) => { const record = handoffs.get(String(id)); if (record) shell.openPath(record.folder); },
      'handoff:pickFolder': () => this.#pickFolder('Which folder may the reviewer read?'),
      'handoff:rules': () => ({ rules: this.#rules(), defaults: Handoff.DEFAULT_RULES, maxAutomatic: Handoff.MAX_AUTOMATIC, checks: this.#checks(), maxChecks: Handoff.MAX_CHECKS }),
      'handoff:setChecks': (checks) => this.#setChecks(checks),
      'handoff:setRules': (rules) => this.#setRules(rules),
      'handoff:testRule': (facts) => this.#testRule(facts),
      'review:options': () => this.#review.reviewOptions(),
      'review:start': (request) => this.#review.reviewPullRequest(request),
      'review:pickFolder': () => this.#pickFolder('Where is this repository on your computer?'),
    };
  }
}

module.exports = HandoffController;

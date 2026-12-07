// AI assistants: connecting and checking them, routing and permissions, email triage and its saved reads.
const { spawn } = require('child_process');
const IpcController = require('../interfaces/IpcController');
const OAuth = require('../util/OAuth');
const CategoryPrompt = require('../connector/ai/CategoryPrompt');
const FocusPrompt = require('../connector/ai/FocusPrompt');
const Routing = require('../models/AiRouting');
const Categories = require('../../../ui/models/categories');

class AiController extends IpcController {
  #ai; #aiReads; #publicConfig;

  constructor({ ai, aiReads, publicConfig }) { super(); this.#ai = ai; this.#aiReads = aiReads; this.#publicConfig = publicConfig; }

  #then(action) { return this.withConfig(action, this.#publicConfig); }

  // Claude Platform sign-in: reuse an existing `ant` profile, or run `ant auth login` (opens the browser) first
  async #platformSignIn() {
    try { await this.#ai.connect('claude', { mode: 'platform' }); } catch (error) {
      if (error.code === 'MISSING') throw error;
      OAuth.cancelAll(); // starting again replaces a login still waiting
      await new Promise((resolve, reject) => {
        const login = spawn('ant', ['auth', 'login'], { stdio: 'ignore', windowsHide: true });
        let settled = false;
        const finish = (error) => { if (settled) return; settled = true; clearTimeout(timer); stopWaiting(); if (error) reject(error); else resolve(); };
        const stopWaiting = OAuth.waiting(() => { login.kill(); finish(OAuth.cancelled()); });
        const timer = setTimeout(() => { login.kill(); finish(new Error('Claude Platform sign-in timed out')); }, 5 * 60 * 1000);
        login.on('error', () => finish(new Error('ANT_MISSING')));
        login.on('exit', (code) => finish(code === 0 ? null : new Error('Claude Platform sign-in was cancelled')));
      });
      await this.#ai.connect('claude', { mode: 'platform' });
    }
    return this.#publicConfig.build();
  }

  // Categories proposed by an assistant from your words and a sample of your mail (headers and previews only). Only an
  // assistant allowed to see email is asked. The answer is a proposal: the window shows it, with the assistant's
  // questions about overlaps, and nothing changes until you apply it.
  async #suggestCategories({ words, current, sample } = {}) {
    const mail = (Array.isArray(sample) ? sample : []).slice(0, 80).map((email) => ({
      from: String(email.from || '').slice(0, 200), subject: String(email.subject || '').slice(0, 200), preview: String(email.preview || '').slice(0, 160),
      labels: (Array.isArray(email.labels) ? email.labels : []).filter((label) => /^[A-Z_]+$/.test(label)).slice(0, 8),
    }));
    const answered = await this.#ai.queue.request('categories:suggest', (signal) => this.#ai.ask('triage', { signal, trigger: 'manual', data: ['email'], timeoutMilliseconds: 3 * 60 * 1000,
      request: () => CategoryPrompt.request({ words, current: Categories.clean(current || Categories.DEFAULTS).setup, sample: mail }) }));
    return { ...CategoryPrompt.tidy(answered.result), by: answered.provider, model: answered.model || 'default' };
  }

  async #planFocus({ today, items } = {}) {
    const list = Array.isArray(items) ? items : [];
    const data = [...new Set(list.map((item) => (item.kind === 'mail' ? 'email' : 'tasks')))];
    const answered = await this.#ai.queue.request('focus:plan', (signal) => this.#ai.ask('planning', { signal, trigger: 'manual', data, timeoutMilliseconds: 3 * 60 * 1000, request: () => FocusPrompt.request({ today, items: list }) }));
    return { ...FocusPrompt.tidy(answered.result || {}, list), by: Routing.providerName(answered.provider), model: answered.model || 'default' };
  }

  routes() {
    const ai = this.#ai;
    return {
      'ai:platform': () => this.#platformSignIn(),
      'categories:suggest': (input) => this.#suggestCategories(input),
      'focus:plan': (input) => this.#planFocus(input),
      'ai:connect': this.#then((provider, options) => ai.connect(provider, options)),
      'ai:detect': async () => { const { skipped } = await ai.detectAll(); return { ...this.#publicConfig.build(), aiSkipped: skipped }; },
      'ai:recheck': this.#then((provider) => ai.recheck(provider)),
      'ai:disconnect': this.#then((provider) => ai.disconnect(provider)),
      'ai:routing': this.#then((routing) => ai.setRouting(routing)),
      'ai:override': this.#then((taskId, activity, choice) => ai.setOverride(taskId, activity, choice)),
      'ai:permissions': this.#then((provider, permission) => ai.setPermissions(provider, permission)),
      'ai:save': (key, result) => { if (key && result) this.#aiReads.save(key, result); },
      'ai:cached': (keys) => this.#aiReads.results(keys),
      'ai:analyze': (input) => ai.analyze(input),
      'ai:cancel': (key) => ai.cancel(key),
    };
  }
}

module.exports = AiController;

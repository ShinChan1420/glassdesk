// AI assistants: connecting and checking them, routing and permissions, email triage and its saved reads.
const { spawn } = require('child_process');
const IpcController = require('../interfaces/IpcController');

class AiController extends IpcController {
  #ai; #aiReads; #publicConfig;

  constructor({ ai, aiReads, publicConfig }) { super(); this.#ai = ai; this.#aiReads = aiReads; this.#publicConfig = publicConfig; }

  #then(action) { return async (...args) => { await action(...args); return this.#publicConfig.build(); }; }

  // Claude Platform sign-in: reuse an existing `ant` profile, or run `ant auth login` (opens the browser) first
  async #platformSignIn() {
    try { await this.#ai.connect('claude', { mode: 'platform' }); } catch (error) {
      if (error.code === 'MISSING') throw error;
      await new Promise((resolve, reject) => {
        const login = spawn('ant', ['auth', 'login'], { stdio: 'ignore', windowsHide: true });
        const timer = setTimeout(() => { login.kill(); reject(new Error('Claude Platform sign-in timed out')); }, 5 * 60 * 1000);
        login.on('error', () => { clearTimeout(timer); reject(new Error('ANT_MISSING')); });
        login.on('exit', (code) => { clearTimeout(timer); if (code === 0) resolve(); else reject(new Error('Claude Platform sign-in was cancelled')); });
      });
      await this.#ai.connect('claude', { mode: 'platform' });
    }
    return this.#publicConfig.build();
  }

  routes() {
    const ai = this.#ai;
    return {
      'ai:platform': () => this.#platformSignIn(),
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

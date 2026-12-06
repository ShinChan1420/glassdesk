// Every AI request goes through one queue:
//   - the same request asked twice while it runs gets the same answer (no second CLI process)
//   - each provider runs a limited number of requests at once (local CLIs: one), the rest wait their turn
//   - each attempt has a time limit, and any request can be cancelled, waiting or running
//   - a provider that failed rests for a while; routing skips it until then
const { AiError } = require('../models/AiError');

class AiQueue {
  #requests = new Map(); // key -> { promise, controller }
  #running = new Map(); // provider -> count
  #waiting = new Map(); // provider -> [{ start }]
  #restingUntil = {};
  #restingWhy = {};
  #concurrency;
  #defaultConcurrency;
  #now;

  constructor({ concurrency = {}, defaultConcurrency = 1, now = () => Date.now() } = {}) {
    this.#concurrency = concurrency;
    this.#defaultConcurrency = defaultConcurrency;
    this.#now = now;
  }

  #limit(provider) { return this.#concurrency[provider] ?? this.#defaultConcurrency; }
  #count(provider) { return this.#running.get(provider) || 0; }

  #release(provider) {
    this.#running.set(provider, (this.#running.get(provider) || 1) - 1);
    this.#waiting.get(provider)?.shift()?.start();
  }

  // a slot for this provider; resolves when one frees up, rejects if the request is cancelled while waiting
  #slot(provider, signal) {
    if (signal.aborted) return Promise.reject(signal.reason);
    if (this.#count(provider) < this.#limit(provider)) { this.#running.set(provider, this.#count(provider) + 1); return Promise.resolve(); }
    return new Promise((resolve, reject) => {
      const entry = { start: () => { signal.removeEventListener('abort', onAbort); this.#running.set(provider, this.#count(provider) + 1); resolve(); } };
      const onAbort = () => { const list = this.#waiting.get(provider) || []; list.splice(list.indexOf(entry), 1); reject(signal.reason); };
      signal.addEventListener('abort', onAbort, { once: true });
      this.#waiting.set(provider, [...(this.#waiting.get(provider) || []), entry]);
    });
  }

  // One try with one provider: waits for a slot, then runs work(signal) with a time limit.
  // The signal passed to work fires on cancel or timeout; work must stop (kill its process) when it does.
  async attempt(provider, signal, timeoutMilliseconds, work) {
    await this.#slot(provider, signal);
    const controller = new AbortController();
    const forward = () => controller.abort(signal.reason);
    signal.addEventListener('abort', forward, { once: true });
    const timer = setTimeout(() => controller.abort(new AiError('TIMEOUT', `took longer than ${Math.round(timeoutMilliseconds / 1000)} seconds`, { provider })), timeoutMilliseconds);
    try {
      const result = await Promise.race([
        work(controller.signal),
        new Promise((_resolve, reject) => controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })),
      ]);
      if (controller.signal.aborted) throw controller.signal.reason; // work that ends during a cancel or timeout doesn't count
      return result;
    } catch (error) {
      throw controller.signal.aborted ? controller.signal.reason : error; // a killed process's own error hides the real cause
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', forward);
      this.#release(provider);
    }
  }

  // One request (possibly several attempts). A second call with the same key while it runs shares its promise.
  request(key, run) {
    const existing = this.#requests.get(key);
    if (existing) return existing.promise;
    const controller = new AbortController();
    const promise = Promise.resolve().then(() => run(controller.signal)).finally(() => this.#requests.delete(key));
    this.#requests.set(key, { promise, controller });
    return promise;
  }

  cancel(key) {
    const entry = this.#requests.get(key);
    if (!entry) return false;
    entry.controller.abort(new AiError('CANCELLED', 'Cancelled'));
    return true;
  }

  // every request, waiting or running; used when permissions or routing change under them
  cancelAll(reason) {
    for (const entry of this.#requests.values()) entry.controller.abort(reason);
    return this.#requests.size;
  }

  pending() { return [...this.#requests.keys()]; }
  // why: 'quota' when it ran out of usage (it rests until the limit resets), else 'failed'
  rest(provider, milliseconds, why = 'failed') { this.#restingUntil[provider] = this.#now() + milliseconds; this.#restingWhy[provider] = why; }
  wake(provider) { delete this.#restingUntil[provider]; delete this.#restingWhy[provider]; }
  restingUntil() { return { ...this.#restingUntil }; }
  restingWhy() { return { ...this.#restingWhy }; }
}

module.exports = AiQueue;

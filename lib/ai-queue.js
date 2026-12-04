// Every AI request goes through one queue:
//   - the same request asked twice while it runs gets the same answer (no second CLI process)
//   - each provider runs a limited number of requests at once (local CLIs: one), the rest wait their turn
//   - each attempt has a time limit, and any request can be cancelled, waiting or running
//   - a provider that failed rests for a while; routing skips it until then
const { AiError } = require('./ai-errors');

function createQueue({ concurrency = {}, defaultConcurrency = 1, now = () => Date.now() } = {}) {
  const requests = new Map(); // key -> { promise, controller }
  const running = new Map(); // provider -> count
  const waiting = new Map(); // provider -> [{ start, fail }]
  const restingUntil = {};

  const limit = (provider) => concurrency[provider] ?? defaultConcurrency;

  function release(provider) {
    running.set(provider, (running.get(provider) || 1) - 1);
    const next = waiting.get(provider)?.shift();
    if (next) next.start();
  }

  // a slot for this provider; resolves when one frees up, rejects if the request is cancelled while waiting
  function slot(provider, signal) {
    if (signal.aborted) return Promise.reject(signal.reason);
    if ((running.get(provider) || 0) < limit(provider)) { running.set(provider, (running.get(provider) || 0) + 1); return Promise.resolve(); }
    return new Promise((resolve, reject) => {
      const entry = {
        start: () => { signal.removeEventListener('abort', onAbort); running.set(provider, (running.get(provider) || 0) + 1); resolve(); },
        fail: reject,
      };
      const onAbort = () => { const list = waiting.get(provider) || []; list.splice(list.indexOf(entry), 1); reject(signal.reason); };
      signal.addEventListener('abort', onAbort, { once: true });
      waiting.set(provider, [...(waiting.get(provider) || []), entry]);
    });
  }

  // One try with one provider: waits for a slot, then runs work(signal) with a time limit.
  // The signal passed to work fires on cancel or timeout; work must stop (kill its process) when it does.
  async function attempt(provider, signal, timeoutMilliseconds, work) {
    await slot(provider, signal);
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
      release(provider);
    }
  }

  // One request (possibly several attempts). A second call with the same key while it runs shares its promise.
  function request(key, run) {
    const existing = requests.get(key);
    if (existing) return existing.promise;
    const controller = new AbortController();
    const promise = Promise.resolve().then(() => run(controller.signal)).finally(() => requests.delete(key));
    requests.set(key, { promise, controller });
    return promise;
  }

  function cancel(key) {
    const entry = requests.get(key);
    if (!entry) return false;
    entry.controller.abort(new AiError('CANCELLED', 'Cancelled'));
    return true;
  }

  // every request, waiting or running; used when permissions or routing change under them
  function cancelAll(reason) {
    for (const entry of requests.values()) entry.controller.abort(reason);
    return requests.size;
  }

  return {
    request, attempt, cancel, cancelAll,
    pending: () => [...requests.keys()],
    rest: (provider, milliseconds) => { restingUntil[provider] = now() + milliseconds; },
    wake: (provider) => { delete restingUntil[provider]; },
    restingUntil: () => ({ ...restingUntil }),
  };
}

module.exports = { createQueue };

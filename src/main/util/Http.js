// Every request Workmate Desk makes to a service goes through here. Each attempt has a time limit, so a stalled network
// never leaves a button waiting forever, and a busy service gets a few patient retries. A retry happens only where
// sending again can't do anything twice: a 429 (the service turned it away without doing it) for any request, and
// 502/503/504 only for reads.
const TIMEOUT = 20 * 1000;
const RETRIES = 2;
const LONGEST_WAIT = 10 * 1000;
const READS = new Set(['GET', 'HEAD']);
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

class Http {
  static TIMEOUT = TIMEOUT;

  // fetch(url, init) with a time limit and retries; resolves the last response (which may be a refusal)
  static async send(url, init = {}, { name = 'The service', timeoutMilliseconds = TIMEOUT, retries = RETRIES, wait = sleep } = {}) {
    const method = String(init.method || 'GET').toUpperCase();
    for (let attempt = 0; ; attempt++) {
      const timeout = AbortSignal.timeout(timeoutMilliseconds);
      const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
      let response;
      try { response = await fetch(url, { ...init, signal }); } catch (error) {
        if (timeout.aborted && !init.signal?.aborted) throw Object.assign(new Error(`${name} didn't answer within ${Math.round(timeoutMilliseconds / 1000)} seconds`), { code: 'TIMEOUT' });
        throw error;
      }
      const busy = response.status === 429 || ([502, 503, 504].includes(response.status) && READS.has(method));
      if (!busy || attempt >= retries) return response;
      await wait(Http.retryDelay(response, attempt));
    }
  }

  // how long to wait before trying again: what the service asked for (Retry-After, in seconds or as a date), else 1s,
  // 2s, 4s…; never more than 10 seconds
  static retryDelay(response, attempt, now = Date.now()) {
    const asked = response.headers?.get?.('retry-after');
    let milliseconds = 1000 * 2 ** attempt;
    if (asked && /^\d+$/.test(asked.trim())) milliseconds = Number(asked) * 1000;
    else if (asked && !Number.isNaN(Date.parse(asked))) milliseconds = Date.parse(asked) - now;
    return Math.min(Math.max(milliseconds, 0), LONGEST_WAIT);
  }
}

module.exports = Http;

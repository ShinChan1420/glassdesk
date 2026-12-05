// Saved AI reads of emails, keyed by thread + newest message ("<thread key>:<message id>"). The window asks again
// (force) when a read is stale. Entries older than 90 days are dropped when the cache is first loaded.
const KEEP_DAYS = 90;

class AiReadCache {
  #storage;
  #entries = null;

  constructor({ storage }) { this.#storage = storage; }

  all() {
    if (!this.#entries) { this.#storage.pruneAiReads(Date.now() - KEEP_DAYS * 86400000); this.#entries = this.#storage.readAiReads(); }
    return this.#entries;
  }
  get(key) { return this.all()[key]; }
  save(key, result) { const entry = { at: Date.now(), result }; this.all()[key] = entry; this.#storage.saveAiRead(key, entry); }
  results(keys) { const cache = this.all(); return Object.fromEntries((keys || []).filter((key) => cache[key]).map((key) => [key, cache[key].result])); }
  // the newest read of a linked thread, for the task's context
  latestFor(threadKey) {
    const [cacheKey, entry] = Object.entries(this.all()).filter(([key]) => key.startsWith(`${threadKey}:`)).sort((first, second) => (second[1].at || 0) - (first[1].at || 0))[0] || [];
    return entry ? { cacheKey, result: entry.result } : null;
  }
  writeAll() { this.#storage.writeAiReads(this.all()); }
}

module.exports = AiReadCache;

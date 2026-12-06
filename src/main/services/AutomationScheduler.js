// Which queued automation runs start, and when. The queue itself is the database (runs with status "queued", oldest
// first), so waiting runs survive a crash or quit. What is running right now is kept here, by run id: a run's
// AbortController (Stop and time limits use it) and the promise that settles when it ends.
//   - at most maxConcurrent runs at once overall (2 unless set), and each automation at most its own limit (1 unless
//     you raised it); the rest wait their turn
//   - nothing starts while automations are paused
//   - when a run ends, the next one in the queue is looked at straight away
const { RunStatus } = require('../../../ui/models/statuses');

const MAX_CONCURRENT = 2;
const LOOK_AT = 200; // queued runs considered per pass, oldest first

class AutomationScheduler {
  static MAX_CONCURRENT = MAX_CONCURRENT;
  #active = new Map(); // runId -> { controller, promise, automationId }
  #storage; #paused; #execute; #maxConcurrent;

  // execute(runId, controller) -> a promise that settles when the run stops (for any reason)
  constructor({ storage, paused, execute, maxConcurrent = MAX_CONCURRENT }) {
    this.#storage = storage; this.#paused = paused; this.#execute = execute; this.#maxConcurrent = maxConcurrent;
  }

  // start whatever may start now
  pump() {
    if (this.#paused()) return;
    for (const run of this.#storage.automationRuns({ statuses: [RunStatus.QUEUED], limit: LOOK_AT, oldestFirst: true })) {
      if (this.#active.size >= this.#maxConcurrent) break;
      if (this.#active.has(run.id) || this.#runningFor(run.automationId) >= this.#limitFor(run)) continue;
      const entry = { controller: new AbortController(), promise: null, automationId: run.automationId };
      this.#active.set(run.id, entry);
      entry.promise = this.#execute(run.id, entry.controller).finally(() => { this.#active.delete(run.id); this.pump(); });
    }
  }

  // stop a running run; its steps see the reason (a run that isn't running isn't affected)
  abort(runId, reason) { this.#active.get(runId)?.controller.abort(reason); }
  // settles when that run stops, or straight away when it isn't running
  async settled(runId) { await this.#active.get(runId)?.promise; }
  isRunning(runId) { return this.#active.has(runId); }
  // settles once nothing is running (runs that start meanwhile are waited for too)
  async whenIdle() { while (this.#active.size) await Promise.allSettled([...this.#active.values()].map((entry) => entry.promise)); }

  #runningFor(automationId) { return [...this.#active.values()].filter((entry) => entry.automationId === automationId).length; }
  #limitFor(run) { return this.#storage.automationVersion(run.automationId, run.version)?.limits.maxConcurrent || 1; }
}

module.exports = AutomationScheduler;

// Every status a run, a write, a step or a handoff can have, named once. The main process and the window both compare
// against these, so a typo is an undefined property (and a failing test), never a comparison that silently never
// matches. Shared like sources.js: require() in the main process, import in the window.
(function (root) {
  const freeze = (values) => Object.freeze(Object.fromEntries(values.map((value) => [value.toUpperCase().replace(/-/g, '_'), value])));

  // an automation run (Automation.js has the transitions between them)
  const RunStatus = freeze(['queued', 'awaiting_approval', 'running', 'succeeded', 'failed', 'cancelled', 'needs_reconciliation']);
  // one external write of a run: recorded before it's sent, settled from the answer
  const IntentState = freeze(['pending', 'attempted', 'confirmed', 'failed', 'uncertain', 'simulated']);
  // one step of a run
  const StepStatus = freeze(['pending', 'running', 'done', 'skipped', 'simulated', 'failed']);
  // a handoff to an assistant
  const HandoffStatus = freeze(['waiting', 'running', 'returned', 'accepted', 'rejected', 'conflict', 'invalid', 'failed', 'cancelled']);
  // what happens after a handoff returns (its next stage)
  const NextStatus = freeze(['checking', 'starting', 'started', 'blocked', 'declined', 'waiting-approval']);
  // the checks Workmate Desk runs itself after an implement stage
  const ChecksStatus = freeze(['running', 'done']);
  // what an assistant says it did, in its result
  const ResultStatus = freeze(['done', 'partial', 'blocked', 'failed']);

  const api = { RunStatus, IntentState, StepStatus, HandoffStatus, NextStatus, ChecksStatus, ResultStatus };
  if (typeof module !== 'undefined') module.exports = api; else root.Statuses = api;
})(this);

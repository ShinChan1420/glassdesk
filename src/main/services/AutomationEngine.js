// Automations in the main process: one engine for every way an automation can start (you, a schedule, an event,
// the local API, Claude Code, another automation's verified result). The rules are in lib/automation-model.js.
//
// What the engine guarantees:
//   - one way in: start() checks the same things for every entry point, in the same order
//   - permissions are checked again right before each step, before each fallback assistant, and right before each
//     external write leaves; turning an automation off, editing it, pausing everything or narrowing what an
//     assistant may see stops work that was waiting
//   - the same idempotency key is the same run, so a repeated request never repeats its actions
//   - every external write is recorded (and checkpointed to disk) before it is sent and settled after; a write whose
//     outcome is unknown (timeout, crash) is checked with the service before anything is retried
//   - approval is bound to the exact payload: if what would be sent differs from what you approved, it asks again
const crypto = require('crypto');
const Model = require('../models/Automation');
const Completion = require('../models/CompletionRecord');
const Json = require('../util/Json');
const PromptData = require('../util/PromptData');

const MAX_CONCURRENT = 2;
const WRITE_TIMEOUT = 60 * 1000;

const SYSTEM_AUTOMATIONS = [{
  // "Settings → Code → Pull requests and tasks": the window decides when (a pull request got reviewers or merged)
  // and the text; the engine posts it once, with the same write records and history as any automation.
  id: 'sys_pr_task_updates', system: true, revision: 1, name: 'Pull request updates on tasks', description: 'Comments on a task (and moves it) when a linked pull request gets reviewers or merges. Turned on under Settings → Code.',
  enabled: true, entryPoints: ['manual', 'event'], conditions: [], ai: { activity: 'planning', provider: '', model: '', fallbacks: [] }, context: { email: false, tasks: false, code: false },
  inputs: [{ name: 'task', type: 'task', required: true, label: 'Task' }, { name: 'text', type: 'text', required: true, maxLength: 4000, label: 'Comment' }, { name: 'moveTo', type: 'text', required: false, maxLength: 80, label: 'Move to' }],
  steps: [{ type: 'task.comment', task: 'task', text: '{input.text}' }, { type: 'task.move', task: 'task', to: '{input.moveTo}', optional: true }],
  approval: 'none', limits: { maxRunsPerHour: 60, timeoutMinutes: 5 },
}];

// deps:
//   storage        the automation part of storage.js (and checkpoint)
//   ai             lib/ai-service.js: ask, explain, shareOf
//   context        lib/context-service.js: get, exportFor
//   contextIdOf    a task reference ("123" or "jira:OPS-1") -> its context id
//   actions        { 'task.comment', 'task.move', 'handoff.start', notify }: run(payload, { signal }) and, for writes, reconcile(intent)
//   getSettings / setSettings   { paused }
//   providers      () -> the connected assistants (to check a definition's choice when it is saved)
//   notify(change) the window redraws runs and approvals from it
function createAutomationService({ storage, ai, context, contextIdOf = (task) => (String(task).startsWith('jira:') ? String(task) : `asana:${task}`), actions = {},
  getSettings = () => ({}), setSettings = () => {}, providers = () => null, notify = () => {}, now = () => Date.now(),
  newId = (prefix) => `${prefix}_${crypto.randomBytes(8).toString('hex')}`, maxConcurrent = MAX_CONCURRENT, checkCredential = () => true, checks = Completion.defaultChecks }) {
  const active = new Map(); // runId -> { controller, promise }

  const audit = (runId, kind, detail = {}) => storage.addAudit({ at: now(), runId, kind, ...detail });
  const saveRun = (run, patch = {}) => { const next = { ...run, ...patch, updatedAt: now() }; storage.saveRun(next); notify({ kind: 'run', id: next.id, automationId: next.automationId, status: next.status, name: next.name, error: next.error || null, test: !!next.test, byYou: /^You /.test(next.error || '') }); return next; };
  // something that couldn't start or go on, with no run to show it (a schedule, an event, a follow-up): recorded and
  // announced, never only logged
  const problem = (runId, kind, detail) => { audit(runId, kind, detail); notify({ kind: 'problem', runId, problemKind: kind, automationId: detail.automationId || null, why: detail.why }); };
  const reconciling = new Set(); // one reconciliation per run at a time: a second click can't race the first
  const move = (run, to, patch = {}, why = '') => { const next = saveRun(Model.transition(run, to, patch)); audit(run.id, `run:${to}`, why ? { why } : {}); return next; };
  const fresh = (runId) => storage.automationRun(runId);
  const paused = () => !!getSettings().paused;

  // ---------- definitions ----------
  // built-in automations are saved like any other (so runs name their version); a new revision in code is a new version
  function ensureSystem() {
    for (const { system, revision, ...raw } of SYSTEM_AUTOMATIONS) {
      const saved = storage.automation(raw.id);
      if (saved?.revision === revision) continue;
      storage.saveAutomation({ ...Model.cleanDefinition(raw, { previous: saved, now: now(), system: true }), system: true, revision });
    }
  }
  const visible = (definition) => definition && !definition.deleted;
  const list = () => storage.automations().filter(visible);
  function get(id) { const definition = storage.automation(id); if (!visible(definition)) throw new Model.AutomationError('NOT_FOUND', 'No such automation'); return definition; }

  // Every save is a new version. Runs that were waiting under the old version were authorised under it: they stop.
  function save(raw) {
    const previous = raw?.id ? storage.automation(raw.id) : null;
    if (raw?.id && !visible(previous)) throw new Model.AutomationError('NOT_FOUND', 'No such automation');
    if (previous?.system) throw new Model.AutomationError('FORBIDDEN', 'Built-in automations are changed through their own settings');
    const definition = Model.cleanDefinition(raw, { previous, now: now(), newId: () => newId('au'), providers: providers() });
    storage.saveAutomation(definition);
    audit(null, 'definition:saved', { automationId: definition.id, version: definition.version, enabled: definition.enabled });
    if (previous) stopOpenRuns(definition.id, `it was changed (now version ${definition.version})`);
    storage.checkpoint();
    notify({ kind: 'definition', id: definition.id });
    return definition;
  }
  function setEnabled(id, enabled) { const { version, savedAt, createdAt, ...current } = get(id); return save({ ...current, enabled: !!enabled }); }
  function remove(id) {
    const current = get(id);
    if (current.system) throw new Model.AutomationError('FORBIDDEN', 'Built-in automations are turned off through their own settings');
    storage.saveAutomation({ ...current, version: current.version + 1, enabled: false, deleted: true, savedAt: now() });
    audit(null, 'definition:deleted', { automationId: id });
    stopOpenRuns(id, 'it was deleted');
    storage.checkpoint();
    notify({ kind: 'definition', id });
    return true;
  }
  function stopOpenRuns(automationId, why) {
    for (const run of storage.automationRuns({ automationId, statuses: ['queued', 'awaiting_approval', 'running'], limit: 1000 })) cancelRun(run, `Stopped because the automation ${why}`);
  }

  // ---------- starting ----------
  // The one way in. Checks, in order: paused, exists and enabled, entry point allowed, the caller's credential,
  // inputs, conditions, then the rate limit. Returns { run, created }; created is false for a repeated key.
  // parentRunId: the run whose result this one follows. The chain comes from that stored run, never from the caller.
  function start({ automationId, entryPoint, inputs, idempotencyKey = null, event = null, test = false, runAi = false, parentRunId = null, credential = null, by = 'you' }) {
    if (!Model.ENTRY_POINT_IDS.includes(entryPoint)) throw new Model.AutomationError('FORBIDDEN', 'Unknown way to start an automation');
    const parent = parentRunId ? fresh(parentRunId) : null;
    if (parentRunId && !parent) throw new Model.AutomationError('UNKNOWN_PARENT', 'The run it would follow doesn\'t exist');
    const definition = storage.automation(automationId);
    if (!visible(definition)) throw new Model.AutomationError('NOT_FOUND', 'No such automation');
    if (test && entryPoint !== 'manual') throw new Model.AutomationError('FORBIDDEN', 'Only you can test an automation');
    if (!test && paused()) throw new Model.AutomationError('PAUSED', 'Automations are stopped. Resume them under Settings → Automations first');
    if (!test && !definition.enabled) throw new Model.AutomationError('DISABLED', `"${definition.name}" is turned off`);
    if (!definition.entryPoints.includes(entryPoint)) throw new Model.AutomationError('FORBIDDEN', `"${definition.name}" doesn't accept starts from: ${Model.ENTRY_POINTS[entryPoint]}`);
    // Anything other than you starting it is unattended. That stays off until you turn it on (Settings → Automations).
    // Built-in automations have their own switch (pull request updates: Settings → Code), which is their consent.
    if (!test && entryPoint !== 'manual' && !definition.system && !getSettings().unattended) throw new Model.AutomationError('UNATTENDED_OFF', 'Unattended automations are off. Turn them on under Settings → Automations');
    if (credential && !checkCredential(credential, definition)) throw new Model.AutomationError('FORBIDDEN', 'This key may not start that automation');
    const clean = Model.cleanInputs(definition, inputs);
    const verdict = Model.checkConditions(definition.conditions, { input: clean, event: event?.data || {} });
    if (!verdict.ok) throw new Model.AutomationError('CONDITIONS', `Its conditions weren't met: ${verdict.failed.join('; ')}`, { failed: verdict.failed });

    const key = `${definition.id}|${idempotencyKey ? Model.checkIdempotencyKey(idempotencyKey) : `${test ? 'test' : entryPoint}:${newId('k')}`}`;
    const existing = storage.automationRunByKey(key);
    if (existing) { audit(existing.id, 'run:duplicate', { entryPoint, by }); return { run: existing, created: false }; }
    // chains: no cycles, limited depth, and a run and time budget for the whole chain
    let chain = [definition.id], rootRunId = null;
    if (parent) {
      if (parent.chain.includes(definition.id)) throw new Model.AutomationError('CYCLE', `"${definition.name}" is already in this chain (${parent.chain.length} step${parent.chain.length > 1 ? 's' : ''}): it can't follow itself`);
      chain = [...parent.chain, definition.id];
      if (chain.length - 1 > Model.CHAIN.maxDepth) throw new Model.AutomationError('CHAIN_LIMIT', `A chain can be at most ${Model.CHAIN.maxDepth} hand-offs deep`);
      rootRunId = parent.rootRunId || parent.id;
      const root = fresh(rootRunId) || parent;
      const inChain = storage.automationRuns({ since: root.createdAt, limit: 1000 }).filter((other) => (other.rootRunId || other.id) === rootRunId).length;
      if (inChain >= Model.CHAIN.maxRuns) throw new Model.AutomationError('CHAIN_LIMIT', `This chain already has ${inChain} runs (at most ${Model.CHAIN.maxRuns})`);
      if (now() - root.createdAt > Model.CHAIN.maxMinutes * 60000) throw new Model.AutomationError('CHAIN_LIMIT', `This chain started over ${Model.CHAIN.maxMinutes} minutes ago: start a new one`);
    }
    if (!test) {
      const lastHour = storage.automationRuns({ automationId: definition.id, since: now() - 3600000, limit: 1000 }).filter((run) => !run.test).length;
      if (lastHour >= definition.limits.maxRunsPerHour) throw new Model.AutomationError('RATE_LIMITED', `"${definition.name}" already ran ${lastHour} times in the last hour (its limit)`);
    }
    const run = {
      id: newId('run'), automationId: definition.id, version: definition.version, name: definition.name, entryPoint, by, test: !!test, runAi: !!runAi, idempotencyKey: key,
      status: 'queued', createdAt: now(), updatedAt: now(), inputs: clean, event: event ? { id: event.id, source: event.source, type: event.type, data: event.data || {} } : null,
      parentRunId, rootRunId, chain, depth: chain.length - 1, credentialId: credential?.id || null,
      cursor: 0, steps: definition.steps.map((step) => ({ type: step.type, status: 'pending', attempts: [] })), approvals: {}, answer: null, error: null,
    };
    const inserted = storage.insertRun(run);
    if (!inserted.created) return inserted;
    audit(run.id, 'run:created', { automationId: definition.id, version: definition.version, entryPoint, by, test: !!test, ...(event ? { eventId: event.id } : {}) });
    storage.checkpoint();
    pump();
    return inserted;
  }

  // ---------- checks at the moment of use ----------
  // Throws FORBIDDEN or PAUSED when the run may no longer go on. Called before each step, before each fallback
  // assistant is given anything, and right before an external write leaves.
  function authorize(runId) {
    const run = fresh(runId);
    if (!run || run.status !== 'running') throw new Model.AutomationError('CANCELLED', 'The run was stopped');
    if (run.test) return run;
    if (paused()) throw new Model.AutomationError('PAUSED', 'All automations were stopped');
    const current = storage.automation(run.automationId);
    if (!visible(current)) throw new Model.AutomationError('FORBIDDEN', 'The automation was deleted');
    if (!current.enabled) throw new Model.AutomationError('FORBIDDEN', 'The automation was turned off');
    if (current.version !== run.version) throw new Model.AutomationError('FORBIDDEN', `The automation changed (version ${run.version} → ${current.version})`);
    if (!current.entryPoints.includes(run.entryPoint)) throw new Model.AutomationError('FORBIDDEN', `The automation no longer accepts starts from: ${Model.ENTRY_POINTS[run.entryPoint]}`);
    if (run.entryPoint !== 'manual' && !current.system && !getSettings().unattended) throw new Model.AutomationError('FORBIDDEN', 'Unattended automations were turned off');
    if (run.credentialId && !checkCredential({ id: run.credentialId }, current)) throw new Model.AutomationError('FORBIDDEN', 'The key that started it was revoked');
    return run;
  }

  // ---------- what each step would see and send ----------
  // what this automation shows an assistant: routing skips an assistant that may not see all of it
  const dataOf = (definition) => Model.CONTEXT_KINDS.filter((kind) => definition.context[kind]);
  const choiceOf = (definition) => (definition.ai.provider ? { provider: definition.ai.provider, model: definition.ai.model, fallbacks: definition.ai.fallbacks } : null);
  const taskOf = (run, step) => (step.task === 'event.task' ? run.event?.data?.task : run.inputs[step.task || 'task']) || null;
  const firstTask = (run, definition) => { const input = definition.inputs.find((entry) => entry.type === 'task'); return (input && run.inputs[input.name]) || run.event?.data?.task || null; };
  // what this automation lets the assistant see, narrowed by what that assistant may see at all
  const shareFor = (definition, provider) => { const allowed = ai.shareOf(provider); return Object.fromEntries(Model.CONTEXT_KINDS.map((kind) => [kind, !!definition.context[kind] && !!allowed[kind]])); };
  const EVENT_KIND = { mail: 'email', code: 'code' };
  const eventFor = (event, share) => {
    if (!event) return null;
    const kind = EVENT_KIND[event.source];
    return kind && !share[kind] ? { source: event.source, type: event.type, withheld: `${kind} content: this assistant may not see it` } : { source: event.source, type: event.type, ...event.data };
  };
  function contextFor(run, definition, share) {
    const task = firstTask(run, definition);
    if (!task) return { text: 'No task was given.', revision: null };
    if (!Model.CONTEXT_KINDS.some((kind) => share[kind])) return { text: 'Withheld: this automation may not show this assistant any task context.', revision: null };
    try { const exported = context.exportFor(contextIdOf(task), { share }); return { text: exported.markdown, revision: exported.json.revision, exportId: exported.exportId }; } catch (error) { return { text: `No context: ${error.message}`, revision: null }; }
  }
  function askRequest(run, definition, step, provider) {
    const share = shareFor(definition, provider);
    const shown = contextFor(run, definition, share);
    const prompt = [`<instructions>\n${step.instructions}\n</instructions>`, PromptData.block('inputs', JSON.stringify(run.inputs, null, 2)),
      PromptData.block('event', JSON.stringify(eventFor(run.event, share))), PromptData.block('context', shown.text)].join('\n\n');
    return { share, contextRevision: shown.revision, request: { system: Model.ASK_SYSTEM, prompt, schema: Model.Answer, jsonSchema: Model.ANSWER_JSON_SCHEMA, access: 'none', unattended: true } };
  }
  // The exact payload of a step: what an approval is bound to, and what is sent
  function payloadOf(run, definition, step, index) {
    const values = { answer: run.answer || {}, input: run.inputs, event: run.event?.data || {}, run: { id: run.id } };
    if (step.type === 'ask') {
      let recipients = [];
      try { const who = ai.explain(definition.ai.activity, { taskId: firstTask(run, definition), choice: choiceOf(definition), data: dataOf(definition) }); recipients = [who.by, ...who.fallbacks]; } catch (error) { recipients = [`nobody: ${error.message}`]; }
      const task = firstTask(run, definition);
      return { step: index, type: 'ask', instructions: step.instructions, inputs: run.inputs, recipients, context: { task, revision: task ? context.get(contextIdOf(task))?.revision || null : null, kinds: definition.context } };
    }
    if (step.type === 'notify') return { step: index, type: 'notify', title: definition.name, text: Model.fill(step.text, values).slice(0, 500) };
    // writes name their resource and the revision of its context you saw: approval is bound to both
    const task = taskOf(run, step), revision = task ? context.get(contextIdOf(task))?.revision || null : null;
    const fromAssistant = run.answer && /\{answer\./.test(`${step.text || ''}${step.to || ''}`) ? { untrusted: 'written by an assistant that read content other people wrote' } : {};
    if (step.type === 'task.comment') return { step: index, type: 'task.comment', task, contextRevision: revision, text: Model.fill(step.text, values).slice(0, 4000), ...fromAssistant };
    if (step.type === 'task.move') return { step: index, type: 'task.move', task, contextRevision: revision, to: Model.fill(step.to, values).slice(0, 80), ...fromAssistant };
    if (step.type === 'handoff.start') return { step: index, type: 'handoff.start', task, contextRevision: revision, stage: step.stage, runId: run.id };
    throw new Model.AutomationError('INVALID', `Unknown step ${step.type}`);
  }
  const emptyPayload = (payload) => (payload.type === 'task.comment' && !payload.text.trim()) || (payload.type === 'task.move' && !payload.to.trim()) || (payload.type === 'notify' && !payload.text.trim());

  // ---------- running ----------
  function pump() {
    if (paused()) return;
    const queued = storage.automationRuns({ statuses: ['queued'], limit: 200 }).reverse(); // oldest first
    for (const run of queued) {
      if (active.size >= maxConcurrent) break;
      if (active.has(run.id)) continue;
      // each automation runs at most its own limit at once (1 unless you raised it); the rest wait their turn
      const limit = storage.automationVersion(run.automationId, run.version)?.limits.maxConcurrent || 1;
      if ([...active.values()].filter((entry) => entry.automationId === run.automationId).length >= limit) continue;
      const controller = new AbortController();
      const entry = { controller, promise: null, automationId: run.automationId };
      active.set(run.id, entry);
      entry.promise = execute(run.id, controller).finally(() => { active.delete(run.id); pump(); });
    }
  }

  async function execute(runId, controller) {
    let run = fresh(runId);
    if (!run || run.status !== 'queued') return;
    const definition = storage.automationVersion(run.automationId, run.version);
    const timer = setTimeout(() => controller.abort(new Model.AutomationError('TIMEOUT', `took longer than its ${definition.limits.timeoutMinutes}-minute limit`)), definition.limits.timeoutMinutes * 60000);
    timer.unref?.(); // never what keeps the app (or a test) alive
    try {
      run = move(run, 'running', { startedAt: run.startedAt || now() });
      for (let index = run.cursor; index < definition.steps.length; index++) {
        run = authorize(runId);
        const step = definition.steps[index];
        const payload = payloadOf(run, definition, step, index);
        if (step.optional && emptyPayload(payload)) { run = saveRun(run, { cursor: index + 1, steps: stepPatch(run, index, { status: 'skipped', note: 'Nothing to do' }) }); continue; }
        // approval: bound to the version and the exact payload; anything different asks again
        const hash = Json.hash(payload);
        if (Model.needsApproval(definition, step) && !run.test) {
          const approval = run.approvals[index];
          if (!(approval?.decision === 'approved' && approval.payloadHash === hash && approval.version === run.version)) {
            if (approval?.decision === 'approved') audit(run.id, 'approval:stale', { step: index, why: 'what it would send changed since you approved it' });
            run = move(run, 'awaiting_approval', { cursor: index, approvals: { ...run.approvals, [index]: { step: index, type: step.type, payload, payloadHash: hash, version: run.version, requestedAt: now(), decision: null } } }, `step ${index + 1} waits for your approval`);
            storage.checkpoint();
            return;
          }
        }
        run = saveRun(run, { cursor: index, steps: stepPatch(run, index, { status: 'running', startedAt: now(), payload }) });
        const outcome = await runStep(run, definition, step, index, payload, controller);
        run = fresh(runId);
        if (run.status !== 'running') return; // stopped while the step ran; its write (if any) is settled in its record
        run = saveRun(run, { cursor: index + 1, ...(outcome.answer ? { answer: outcome.answer } : {}), steps: stepPatch(run, index, { status: outcome.status, finishedAt: now(), output: outcome.output, attempts: outcome.attempts || [], ...(run.test && Model.needsApproval(definition, step) ? { note: 'Would wait for your approval' } : {}) }) });
      }
      run = move(run, 'succeeded', { finishedAt: now() });
      // its completion record: now, or when the handoff it started comes back
      if (!run.test) {
        const handoffStep = definition.steps.findIndex((step) => step.type === 'handoff.start');
        if (handoffStep < 0) { complete(run, Completion.fromRun(run)); followUp(fresh(runId)); }
        else saveRun(run, { completion: { schema: Completion.SCHEMA, runId: run.id, status: 'waiting', reason: 'waiting for the handoff it started', handoffId: storage.actionIntent(`${run.id}:${handoffStep}`)?.result?.handoffId || null } });
      }
    } catch (error) {
      run = fresh(runId);
      if (!run || Model.isFinished(run) || run.status !== 'running') return;
      const reason = controller.signal.aborted ? controller.signal.reason : error;
      const patch = { finishedAt: now(), error: reason.message, steps: stepPatch(run, run.cursor, { status: 'failed', finishedAt: now(), error: reason.message, ...(reason.attempts ? { attempts: reason.attempts } : {}) }) };
      if (reason.code === 'UNCERTAIN') move(run, 'needs_reconciliation', { error: reason.message }, reason.message);
      else if (['CANCELLED', 'FORBIDDEN', 'PAUSED'].includes(reason.code)) move(run, 'cancelled', patch, reason.message);
      else move(run, 'failed', patch, reason.message);
    } finally {
      clearTimeout(timer);
      storage.checkpoint();
    }
  }
  const stepPatch = (run, index, patch) => run.steps.map((step, position) => (position === index ? { ...step, ...patch } : step));

  async function runStep(run, definition, step, index, payload, controller) {
    const { signal } = controller;
    if (step.type === 'ask') {
      if (run.test && !run.runAi) return { status: 'simulated', output: { note: 'Test without asking the assistant' }, answer: { schema: Model.ANSWER_SCHEMA_ID, summary: '(test: the assistant was not asked)', points: [], comment: '' } };
      const shown = [];
      try {
        const answered = await ai.ask(definition.ai.activity, {
          signal, taskId: firstTask(run, definition), choice: choiceOf(definition), data: dataOf(definition), timeoutMilliseconds: Math.min(definition.limits.timeoutMinutes * 60000, 10 * 60000),
          // built for the assistant actually tried, right before it gets anything: the run must still be allowed
          // a run that may no longer go on stops here (it isn't the assistant's failure, so no fallback and no rest)
          request: (candidate) => { try { authorize(run.id); } catch (error) { controller.abort(error); throw error; } const built = askRequest(run, definition, step, candidate.provider); const snapshot = { at: now(), provider: candidate.provider, model: candidate.model || 'default', share: built.share, contextRevision: built.contextRevision, system: built.request.system, prompt: built.request.prompt, jsonSchema: built.request.jsonSchema };
            shown.push(snapshot);
            const current = fresh(run.id);
            saveRun(current, { steps: stepPatch(current, index, { requests: [...(current.steps[index].requests || []), snapshot] }) });
            storage.checkpoint();
            return built.request; },
        });
        const attempts = [...answered.attempts, { provider: answered.provider, outcome: 'answered', model: answered.model || 'default' }];
        return { status: 'done', answer: answered.result, attempts, output: { by: answered.provider, model: answered.model || 'default', reason: answered.reason, answer: answered.result, shown: shown.at(-1) } };
      } catch (error) { error.attempts = shown.map((entry) => ({ provider: entry.provider, outcome: 'failed' })); throw error; }
    }
    if (step.type === 'notify') {
      if (run.test) return { status: 'simulated', output: { payload } };
      await actions.notify?.run(payload);
      return { status: 'done', output: { shown: payload.text } };
    }
    const result = await perform(run, definition, index, payload);
    return { status: result.simulated ? 'simulated' : 'done', output: result };
  }

  // ---------- external writes ----------
  // pending (recorded, checkpointed) → attempted (checkpointed, then sent) → confirmed | failed | uncertain.
  // A write that is already attempted, uncertain or confirmed is never sent again from here.
  async function perform(run, definition, index, payload) {
    const key = `${run.id}:${index}`, hash = Json.hash(payload), action = actions[payload.type];
    if (!action) throw new Model.AutomationError('UNSUPPORTED', `${Model.STEP_TYPES[payload.type]?.label || payload.type} isn't available`);
    let intent = storage.actionIntent(key);
    if (intent && ['confirmed', 'simulated'].includes(intent.state)) return { ...intent.result, intent: intent.state };
    if (intent && ['attempted', 'uncertain'].includes(intent.state)) throw new Model.AutomationError('UNCERTAIN', `${action.label}: it may already have happened. Check it before trying again`);
    const record = (patch) => { intent = { ...intent, ...patch, updatedAt: now() }; storage.saveActionIntent(intent); return intent; };
    // the definition (never the content) says which tasks it may touch
    if (!payload.task) throw new Model.AutomationError('NO_TARGET', 'No task to act on');
    if (!Model.targetAllowed(definition.targets, payload.task)) throw new Model.AutomationError('NOT_A_TARGET', `Task ${payload.task} isn't one of this automation's targets`);
    intent = { key, runId: run.id, step: index, type: payload.type, payload, payloadHash: hash, createdAt: intent?.createdAt || now(), retries: intent?.retries || 0 };
    if (run.test) { record({ state: 'simulated', result: { simulated: true, payload } }); return { simulated: true, payload }; }
    record({ state: 'pending' });
    audit(run.id, 'write:pending', { step: index, type: payload.type, payloadHash: hash });
    storage.checkpoint();
    authorize(run.id); // the last check, right before it leaves this computer
    record({ state: 'attempted', attemptedAt: now() });
    storage.checkpoint();
    try {
      const result = await action.run(payload, { signal: AbortSignal.timeout(WRITE_TIMEOUT), intent });
      record({ state: 'confirmed', result: result || {}, settledAt: now(), how: 'answer' });
      audit(run.id, 'write:confirmed', { step: index, type: payload.type });
      return result || {};
    } catch (error) {
      if (error.definitive) {
        record({ state: 'failed', error: error.message, settledAt: now() });
        audit(run.id, 'write:failed', { step: index, type: payload.type, why: error.message });
        throw error;
      }
      record({ state: 'uncertain', error: error.message || 'no answer' });
      audit(run.id, 'write:uncertain', { step: index, type: payload.type, why: error.message });
      storage.checkpoint();
      const checked = await check(intent);
      if (checked.state === 'confirmed') return checked.result || {};
      throw new Model.AutomationError('UNCERTAIN', `${action.label}: no clear answer (${error.message || 'no answer'}). ${checked.note}`);
    }
  }

  // Asks the service whether an uncertain write landed. Never sends anything.
  async function check(intent) {
    const action = actions[intent.type];
    const save = (patch) => { const next = { ...intent, ...patch, updatedAt: now() }; storage.saveActionIntent(next); storage.checkpoint(); return next; };
    if (!action?.reconcile) return { ...save({ checks: [...(intent.checks || []), { at: now(), found: null }] }), note: 'It can\'t be checked automatically: look at the task, then mark it done or send it again' };
    try {
      const found = await action.reconcile(intent);
      if (found.found) { audit(intent.runId, 'write:confirmed', { step: intent.step, type: intent.type, how: 'checked with the service' }); return save({ state: 'confirmed', result: found.result || {}, settledAt: now(), how: 'reconciled' }); }
      return { ...save({ checks: [...(intent.checks || []), { at: now(), found: false }] }), note: 'It isn\'t there. Send it again if you still want it' };
    } catch (error) {
      return { ...save({ checks: [...(intent.checks || []), { at: now(), found: null, error: error.message }] }), note: `Checking failed (${error.message})` };
    }
  }

  // A run whose write is uncertain. decision:
  //   'check'     ask the service (never sends anything); if it landed, the run carries on
  //   'confirmed' you looked and it happened
  //   'retry'     you looked and it didn't: send it again
  //   'cancel'    stop the run
  async function reconcile(runId, decision = 'check') {
    if (reconciling.has(runId)) throw new Model.AutomationError('BAD_STATE', 'This run is already being checked: wait for that to finish');
    reconciling.add(runId);
    try { return await reconcileNow(runId, decision); } finally { reconciling.delete(runId); }
  }
  async function reconcileNow(runId, decision) {
    let run = fresh(runId);
    if (run?.status !== 'needs_reconciliation') throw new Model.AutomationError('BAD_STATE', 'This run has nothing to reconcile');
    if (decision === 'cancel') return cancelRun(run, 'You cancelled it while a write was uncertain');
    if (decision === 'retry' && (paused() || !authorizeQueued(run))) return cancelRun(run, 'Not sent again: the automation was turned off, changed or paused');
    const open = storage.actionIntentsFor(runId).filter((intent) => ['attempted', 'uncertain'].includes(intent.state));
    for (let intent of open) {
      if (decision === 'confirmed') { intent = { ...intent, state: 'confirmed', settledAt: now(), how: 'you confirmed it', updatedAt: now() }; storage.saveActionIntent(intent); audit(runId, 'write:confirmed', { step: intent.step, how: 'you' }); continue; }
      if (decision === 'retry') { storage.saveActionIntent({ ...intent, state: 'pending', retries: (intent.retries || 0) + 1, updatedAt: now() }); audit(runId, 'write:retry', { step: intent.step, by: 'you' }); continue; }
      const checked = await check(intent);
      if (checked.state !== 'confirmed' && actions[intent.type]?.idempotent && checked.checks?.at(-1)?.found === false) {
        storage.saveActionIntent({ ...checked, state: 'pending', retries: (intent.retries || 0) + 1, updatedAt: now() }); // harmless to send again
        audit(runId, 'write:retry', { step: intent.step, by: 'engine', why: 'not there, and sending it again does no harm' });
      }
    }
    storage.checkpoint();
    run = fresh(runId);
    const stillOpen = storage.actionIntentsFor(runId).filter((intent) => ['attempted', 'uncertain'].includes(intent.state));
    if (stillOpen.length) return saveRun(run, { note: 'Still uncertain: check the task, then mark it done or send it again' });
    return requeue(run, 'reconciled');
  }
  // a run may only be picked up again if it could still be started now
  function authorizeQueued(run) {
    if (run.test) return true;
    const current = storage.automation(run.automationId);
    return visible(current) && current.enabled && current.version === run.version;
  }
  function requeue(run, why) {
    if (!authorizeQueued(run)) return cancelRun(run, 'The automation was turned off or changed meanwhile');
    const next = move(run, 'queued', { error: null }, why);
    storage.checkpoint();
    pump();
    return next;
  }

  // ---------- you ----------
  // payloadHash: the hash of the payload you were shown. It must match what is waiting, or nothing is approved.
  function approve(runId, { step, payloadHash }) {
    const run = fresh(runId);
    if (run?.status !== 'awaiting_approval') throw new Model.AutomationError('BAD_STATE', 'Nothing in this run is waiting for your approval');
    const waiting = run.approvals[step];
    if (!waiting || waiting.decision) throw new Model.AutomationError('BAD_STATE', 'That step isn\'t waiting for your approval');
    if (waiting.payloadHash !== payloadHash) throw new Model.AutomationError('STALE', 'What it would send changed since you looked. Look again');
    if (!authorizeQueued(run) || paused()) return cancelRun(run, 'The automation was turned off, changed or paused while it waited');
    const next = saveRun(run, { approvals: { ...run.approvals, [step]: { ...waiting, decision: 'approved', decidedAt: now(), by: 'you' } } });
    audit(runId, 'approval:approved', { step, payloadHash });
    return requeue(next, `you approved step ${step + 1}`);
  }
  // A failed run, tried again in place from the step that failed. Steps that finished stay finished and writes that
  // were confirmed are never sent again; a write the service refused (so it didn't happen) is sent once more. A run
  // whose automation was changed, turned off or paused since can't be retried: start a new one instead.
  function retry(runId) {
    const run = fresh(runId);
    if (run?.status !== 'failed') throw new Model.AutomationError('BAD_STATE', run ? `Only a failed run can be retried (this one is ${run.status.replace('_', ' ')})` : 'No such run');
    if (run.test) throw new Model.AutomationError('BAD_STATE', 'Run the test again instead');
    if (paused()) throw new Model.AutomationError('PAUSED', 'Automations are stopped. Resume them first');
    if (!authorizeQueued(run)) throw new Model.AutomationError('FORBIDDEN', 'The automation was turned off or changed since: start a new run');
    for (const intent of storage.actionIntentsFor(runId).filter((entry) => entry.step === run.cursor && entry.state === 'failed')) storage.saveActionIntent({ ...intent, state: 'pending', retries: (intent.retries || 0) + 1, updatedAt: now() });
    const next = move(run, 'queued', { error: null, finishedAt: null, retries: (run.retries || 0) + 1, acknowledged: false, steps: stepPatch(run, run.cursor, { status: 'pending', error: null, note: `Retried (${(run.retries || 0) + 1})` }) }, `you retried it from step ${run.cursor + 1}`);
    storage.checkpoint();
    pump();
    return next;
  }
  // you've seen a failure: it leaves "Needs your attention"
  function acknowledge(runId) { const run = fresh(runId); if (!run) throw new Model.AutomationError('NOT_FOUND', 'No such run'); audit(runId, 'run:acknowledged'); return saveRun(run, { acknowledged: true }); }
  // what needs you: approvals, uncertain writes, failures you haven't dismissed, and recent refusals with no run
  function attention() {
    const runs = storage.automationRuns({ statuses: ['awaiting_approval', 'needs_reconciliation', 'failed', 'cancelled'], limit: 300 })
      .filter((run) => !run.test && !run.acknowledged && (['awaiting_approval', 'needs_reconciliation', 'failed'].includes(run.status) || !/^You /.test(run.error || '')));
    const seenAt = getSettings().problemsSeenAt || 0;
    const problems = storage.recentAudit(300).filter((entry) => /:refused$/.test(entry.kind) && entry.at > seenAt && entry.code !== 'CONDITIONS').slice(0, 50);
    return { runs, problems };
  }
  function dismissProblems() { setSettings({ problemsSeenAt: now() }); notify({ kind: 'settings' }); return attention(); }

  function decline(runId, { step }) {
    const run = fresh(runId);
    if (run?.status !== 'awaiting_approval') throw new Model.AutomationError('BAD_STATE', 'Nothing in this run is waiting for your approval');
    const next = saveRun(run, { approvals: { ...run.approvals, [step]: { ...run.approvals[step], decision: 'declined', decidedAt: now(), by: 'you' } } });
    audit(runId, 'approval:declined', { step });
    return move(next, 'cancelled', { finishedAt: now(), error: `You declined step ${step + 1}` });
  }
  function cancelRun(run, why) {
    if (Model.isFinished(run)) return run;
    active.get(run.id)?.controller.abort(new Model.AutomationError('CANCELLED', why));
    const next = move(run, 'cancelled', { finishedAt: now(), error: why }, why);
    storage.checkpoint();
    return next;
  }
  function cancel(runId) {
    const run = fresh(runId);
    if (!run) throw new Model.AutomationError('NOT_FOUND', 'No such run');
    if (Model.isFinished(run)) throw new Model.AutomationError('BAD_STATE', 'This run has already finished');
    return cancelRun(run, 'You cancelled it');
  }
  // Stop everything: no new runs start, and every queued, waiting or running one is cancelled. Runs with an
  // uncertain write are kept: they need you to say what happened.
  function stopAll() {
    setSettings({ paused: true });
    let stopped = 0;
    for (const run of storage.automationRuns({ statuses: ['queued', 'awaiting_approval', 'running'], limit: 10000 })) { cancelRun(run, 'You stopped all automations'); stopped++; }
    audit(null, 'automations:stopped', { stopped });
    storage.checkpoint();
    notify({ kind: 'settings' });
    return { stopped };
  }
  function resumeAll() { setSettings({ paused: false }); audit(null, 'automations:resumed'); storage.checkpoint(); notify({ kind: 'settings' }); pump(); return { paused: false }; }

  // ---------- context preview and tests ----------
  // Exactly what each step would be given and would send, for the primary assistant, without running anything.
  function preview(automationId, inputs, { event = null } = {}) {
    const definition = get(automationId);
    const clean = Model.cleanInputs(definition, inputs);
    const run = { id: '(preview)', inputs: clean, event, answer: { summary: '(the assistant\'s summary)', comment: '(the assistant\'s suggested comment)', points: [] } };
    const conditions = Model.checkConditions(definition.conditions, { input: clean, event: event?.data || {} });
    let recipient = null, blockedBy = null;
    try { recipient = ai.explain(definition.ai.activity, { taskId: firstTask(run, definition), choice: choiceOf(definition), data: dataOf(definition) }); } catch (error) { blockedBy = error.message; }
    const steps = definition.steps.map((step, index) => {
      const shown = { index, type: step.type, label: Model.STEP_TYPES[step.type].label, approval: Model.needsApproval(definition, step), external: Model.STEP_TYPES[step.type].external };
      if (step.type === 'ask') {
        if (!recipient) return { ...shown, blockedBy };
        const built = askRequest(run, definition, step, recipient.provider);
        const withheld = Model.CONTEXT_KINDS.filter((kind) => definition.context[kind] && !built.share[kind]);
        return { ...shown, recipient: recipient.by, model: recipient.model, reason: recipient.reason, fallbacks: recipient.fallbacks, share: built.share, withheld, system: built.request.system, prompt: built.request.prompt };
      }
      return { ...shown, payload: payloadOf({ ...run, id: '(preview)' }, definition, step, index) };
    });
    return { automation: { id: definition.id, version: definition.version, name: definition.name, enabled: definition.enabled }, inputs: clean, conditions, recipient, blockedBy, steps };
  }
  // Runs it end to end with every change to another service simulated (recorded, never sent). runAi: also ask the
  // assistant for real (it only answers; nothing it says is acted on in a test).
  function test(automationId, inputs, { runAi = false, event = null } = {}) {
    const definition = get(automationId);
    const clean = Model.cleanInputs(definition, inputs);
    const conditions = Model.checkConditions(definition.conditions, { input: clean, event: event?.data || {} });
    if (!conditions.ok) return { matched: false, failed: conditions.failed };
    return { matched: true, ...start({ automationId, entryPoint: 'manual', inputs: clean, test: true, runAi, event, by: 'you (test)' }) };
  }

  // ---------- after a restart ----------
  // A write that was attempted when Workmate Desk stopped is uncertain; its run needs reconciling. Runs that were
  // working on a step with no external effect start that step again; queued runs simply continue.
  function resume() {
    ensureSystem();
    for (const intent of storage.actionIntentsWithState(['attempted'])) {
      storage.saveActionIntent({ ...intent, state: 'uncertain', error: 'Workmate Desk stopped while it was being sent', updatedAt: now() });
      audit(intent.runId, 'write:uncertain', { step: intent.step, type: intent.type, why: 'interrupted' });
    }
    for (const run of storage.automationRuns({ statuses: ['running'], limit: 10000 })) {
      const uncertain = storage.actionIntentsFor(run.id).some((intent) => intent.state === 'uncertain');
      if (uncertain) move(run, 'needs_reconciliation', { error: 'Workmate Desk stopped while a change was being sent: it may or may not have happened' }, 'interrupted during a write');
      else move(run, 'queued', { steps: stepPatch(run, run.cursor, { status: 'pending', note: 'Interrupted: started again' }) }, 'interrupted: its current step had no external effect, so it starts again');
    }
    storage.checkpoint();
    const reconciling = storage.automationRuns({ statuses: ['needs_reconciliation'], limit: 100 }).map((run) => reconcile(run.id, 'check').catch(() => null));
    pump();
    return Promise.all(reconciling);
  }

  // ---------- completion records and chains ----------
  function complete(run, record) {
    const verdict = Completion.assess(record);
    const next = saveRun(fresh(run.id), { completion: { ...record, verdict } });
    audit(run.id, 'completion:recorded', { status: record.status, verified: verdict.verified, why: verdict.why, ...(record.handoffId ? { handoffId: record.handoffId } : {}) });
    storage.checkpoint();
    return next;
  }

  // A handoff changed. Only one that this run started (Workmate Desk's own confirmed record of starting it) counts:
  // a result naming another run, or a run that doesn't exist, is refused.
  async function onHandoff(handoff) {
    if (!handoff?.automationRunId) return null;
    const run = fresh(handoff.automationRunId);
    if (!run) { problem(null, 'completion:refused', { handoffId: handoff.id, why: `A handoff result named a run that doesn't exist (${handoff.id}); nothing was started` }); return null; }
    const ours = storage.actionIntentsFor(run.id).some((intent) => intent.type === 'handoff.start' && intent.state === 'confirmed' && intent.result?.handoffId === handoff.id);
    if (!ours) { problem(run.id, 'completion:refused', { handoffId: handoff.id, automationId: run.automationId, why: `A handoff result claimed to belong to "${run.name}", which didn't start it; nothing was started` }); return null; }
    if (!['returned', 'accepted', 'rejected', 'conflict', 'invalid', 'failed', 'cancelled'].includes(handoff.status)) return null;
    const record = await Completion.fromHandoff(run, handoff, { checks, now: now() });
    const saved = complete(run, record);
    // you rejected its result after a follow-up started without you: that follow-up stops
    if (record.status === 'rejected') for (const child of storage.automationRuns({ parentRunId: run.id, statuses: ['queued', 'awaiting_approval', 'running'], limit: 50 })) cancelRun(child, 'You rejected the result it followed');
    if (saved.completion.verdict.verified) followUp(saved);
    return saved.completion;
  }

  // automations set to follow this one without you, on verified evidence
  function followUp(run) {
    if (!run || run.test || !run.completion?.verdict?.verified) return;
    for (const definition of list().filter((entry) => entry.enabled && entry.agent?.automatic && entry.agent.from.includes(run.automationId) && entry.entryPoints.includes('agent'))) {
      try { startAfter(run.id, definition.id, { automatic: true }); } catch (error) { problem(run.id, 'chain:refused', { automationId: definition.id, code: error.code, why: `"${definition.name}" didn't start after "${run.name}": ${error.message}` }); }
    }
  }

  // Start an automation after a finished run. automatic: without you, which needs the follower's own opt-in and
  // verified evidence; otherwise you chose it, having seen the record (unverified claims are shown as such).
  // The follower gets the parent's task from Workmate Desk's records, and nothing an agent wrote.
  function startAfter(parentRunId, automationId, { automatic = false } = {}) {
    const parent = fresh(parentRunId);
    if (!parent) throw new Model.AutomationError('UNKNOWN_PARENT', 'The run it would follow doesn\'t exist');
    if (parent.test) throw new Model.AutomationError('FORBIDDEN', 'A test run doesn\'t hand off');
    const record = parent.completion;
    if (!record || record.status === 'waiting') throw new Model.AutomationError('BAD_STATE', 'That run hasn\'t finished its work yet');
    if (!['returned'].includes(record.status)) throw new Model.AutomationError('BAD_STATE', `Its result can't be followed: ${record.reason || record.status}`);
    const verdict = record.verdict || Completion.assess(record);
    const definition = get(automationId);
    if (automatic) {
      if (!definition.agent?.automatic || !definition.agent.from.includes(parent.automationId)) throw new Model.AutomationError('FORBIDDEN', `"${definition.name}" isn't set to follow "${parent.name}" on its own`);
      if (!verdict.verified) throw new Model.AutomationError('UNVERIFIED', `Not started on its own: ${verdict.why}`);
    }
    const parentDefinition = storage.automationVersion(parent.automationId, parent.version);
    const task = firstTask(parent, parentDefinition), taskInput = definition.inputs.find((input) => input.type === 'task');
    return start({ automationId, entryPoint: automatic ? 'agent' : 'manual', inputs: taskInput && task ? { [taskInput.name]: task } : {}, idempotencyKey: `after:${parent.id}`, parentRunId: parent.id,
      event: { id: `completion:${parent.id}`, source: 'agent', type: 'run.completed', data: { outcome: record.claims.status, verified: verdict.verified, parentAutomation: parent.automationId } },
      by: automatic ? `after "${parent.name}" (evidence verified)` : `you, after "${parent.name}"${verdict.verified ? '' : ' (evidence not verified)'}` });
  }
  // what could follow a run: automations set to follow it, then any other one with a task input (by you)
  const followers = (runId) => {
    const run = fresh(runId);
    if (!run?.completion || run.test) return [];
    return list().filter((definition) => !definition.system && definition.id !== run.automationId && !run.chain.includes(definition.id))
      .map((definition) => ({ id: definition.id, name: definition.name, follows: !!definition.agent?.from.includes(run.automationId), automatic: !!definition.agent?.automatic && !!definition.agent.from.includes(run.automationId) }));
  };

  const detail = (runId) => { const run = fresh(runId); if (!run) throw new Model.AutomationError('NOT_FOUND', 'No such run'); return { ...run, writes: storage.actionIntentsFor(runId), audit: storage.auditFor(runId) }; };

  return {
    ensureSystem, list, get, versions: (id) => storage.automationVersions(id), save, setEnabled, remove,
    start, preview, test, approve, decline, cancel, reconcile, retry, acknowledge, attention, dismissProblems, problem, stopAll, resumeAll, resume, onHandoff, startAfter, followers,
    runs: (filter = {}) => storage.automationRuns({ limit: 100, ...filter }), run: detail, paused,
    waiting: () => storage.automationRuns({ statuses: ['awaiting_approval', 'needs_reconciliation'], limit: 200 }),
    settled: async (runId) => { await active.get(runId)?.promise; return fresh(runId); },
    // until the run finishes or stops for you (approval, reconciliation), or the time is up
    async waitFor(runId, timeoutMilliseconds = 120000) {
      const end = now() + timeoutMilliseconds;
      for (;;) {
        const run = fresh(runId);
        if (!run || ['succeeded', 'failed', 'cancelled', 'awaiting_approval', 'needs_reconciliation'].includes(run.status) || now() > end) return run;
        await (active.get(runId)?.promise || new Promise((resolve) => setTimeout(resolve, 100)));
      }
    },
    async whenIdle() { while (active.size) await Promise.allSettled([...active.values()].map((entry) => entry.promise)); },
  };
}

module.exports = { createAutomationService, SYSTEM_AUTOMATIONS };

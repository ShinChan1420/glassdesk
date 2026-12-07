// The main process's AI service: connects assistants, keeps routing and permissions, checks sign-in, and runs
// every request through one queue with routing, fallback and cooldown. main.js wires its methods to IPC.
const Routing = require('../models/AiRouting');
const { AiError, toAiError, rests, fallsBack, resetAt } = require('../models/AiError');
const AiQueue = require('./AiQueue');

const REST_MILLISECONDS = 10 * 60 * 1000;
const OUT_OF_USAGE_MILLISECONDS = 60 * 60 * 1000; // when an out-of-usage message doesn't say when it resets
const ANSWER_TIMEOUT = { claude: 3 * 60 * 1000, codex: 3 * 60 * 1000, copilot: 3 * 60 * 1000 };
const STATUS_TIMEOUT = 60 * 1000;

// "Codex took too long", "Codex: Error: unexpected EOF"
const describe = (error) => {
  const name = Routing.providerName(error.provider || '') || 'The assistant';
  return /^[a-z]/.test(error.message) ? `${name} ${error.message}` : `${name}: ${error.message}`;
};

function createAiService({ getConfig, saveConfig, encrypt, decrypt, connectors, aiCache, openTerminal, now = () => Date.now(), queue = new AiQueue({ now }) }) {
  const aiConfig = () => getConfig().ai;
  const providers = () => Object.fromEntries(Routing.PROVIDER_IDS.filter((provider) => aiConfig()[provider]).map((provider) => [provider, aiConfig()[provider]]));
  const keyFor = (provider) => (provider === 'claude' && aiConfig().claude?.key ? decrypt(aiConfig().claude.key) : undefined);

  // routing and permissions exist for every config, including ones saved before routing did
  function ensure() {
    const ai = aiConfig();
    ai.routing ||= Routing.migrate(ai);
    ai.routing.overrides ||= {};
    ai.permissions ||= {};
    for (const provider of Routing.PROVIDER_IDS) {
      if (ai[provider]) ai.permissions[provider] = ai.permissions[provider] ? Routing.normalizePermission(ai.permissions[provider]) : Routing.defaultPermissions(provider, ai[provider]);
      else delete ai.permissions[provider];
    }
  }

  const status = () => Object.fromEntries(Object.entries(providers()).map(([provider, providerConfig]) => [provider, { installed: providerConfig.installed, ready: providerConfig.auth?.ready, detail: providerConfig.auth?.detail }]));

  function publicState() {
    ensure();
    const ai = aiConfig();
    return {
      connected: Object.keys(providers()).length > 0,
      providers: Object.fromEntries(Routing.PROVIDER_IDS.map((provider) => [provider, ai[provider] ? {
        connected: true, mode: ai[provider].mode || 'cli', version: ai[provider].version || '',
        ready: ai[provider].auth?.ready ?? null, detail: ai[provider].auth?.detail || '', checkedAt: ai[provider].auth?.checkedAt || null,
        capabilities: Routing.capabilities(provider, ai[provider]),
      } : { connected: false }])),
      routing: ai.routing, permissions: ai.permissions, restingUntil: queue.restingUntil(), restingWhy: queue.restingWhy(),
      problems: Routing.validateRouting(ai.routing, providers()),
      activities: Routing.ACTIVITIES,
      providerInfo: Object.fromEntries(Object.entries(Routing.PROVIDERS).map(([provider, info]) => [provider, { ...info, ...connectors?.[provider]?.catalogue?.() }])),
      // what the email list uses: may the app pre-read new mail, and is the first triage assistant a local CLI (one at a time)
      autoTriage: ai.routing.activities.triage?.mode === 'auto' && !!ai.routing.activities.triage?.provider,
      cli: ai.routing.activities.triage?.provider !== 'claude' || ai.claude?.mode === 'claude-code',
    };
  }

  async function checkAuth(provider, providerConfig) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new AiError('TIMEOUT', 'took too long to report its sign-in', { provider })), STATUS_TIMEOUT);
    try {
      const detected = await connectors[provider].detect(providerConfig);
      if (!detected.installed) return { installed: false, version: '', auth: { ready: false, detail: 'not installed', checkedAt: now() } };
      const auth = await connectors[provider].authStatus(providerConfig, { key: providerConfig.keyForCheck ?? keyFor(provider), signal: controller.signal });
      return { installed: true, version: detected.version, auth: { ...auth, checkedAt: now() } };
    } catch (error) {
      const aiError = toAiError(error, provider);
      return { installed: aiError.code !== 'MISSING', version: '', auth: { ready: aiError.code === 'SIGNED_OUT' ? false : null, detail: aiError.message, checkedAt: now() } };
    } finally { clearTimeout(timer); }
  }

  // Connected means installed AND signed in: anything else is refused with what to do about it
  async function connect(provider, { mode, key } = {}) {
    if (!Routing.PROVIDER_IDS.includes(provider)) throw new Error('Unknown assistant');
    const providerConfig = provider === 'claude' ? { mode: mode || 'claude-code' } : { mode: 'cli' };
    if (provider === 'claude' && !['claude-code', 'key', 'platform'].includes(providerConfig.mode)) throw new Error('Unknown Claude connection');
    if (providerConfig.mode === 'key' && !key) throw new Error('Paste an Anthropic API key');
    const checked = await checkAuth(provider, { ...providerConfig, keyForCheck: key });
    const name = Routing.providerName(provider);
    if (!checked.installed) throw new AiError('MISSING', `${name} is not installed on this computer`, { provider });
    if (checked.auth.ready === false) throw new AiError('SIGNED_OUT', `${name} is installed but not signed in${checked.auth.detail ? `: ${checked.auth.detail}` : ''}`, { provider });
    if (checked.auth.ready !== true) throw new AiError('FAILED', `Couldn't confirm ${name} is signed in${checked.auth.detail ? `: ${checked.auth.detail}` : ''}. Try again`, { provider });
    ensure();
    const ai = aiConfig();
    ai[provider] = { ...providerConfig, ...(key ? { key: encrypt(key) } : {}), version: checked.version, installed: true, auth: checked.auth };
    ai.permissions[provider] ||= Routing.defaultPermissions(provider, ai[provider]);
    Routing.adoptProvider(ai.routing, provider, ai[provider], ai.permissions[provider]);
    queue.wake(provider);
    saveConfig();
    return publicState();
  }

  // one click: every assistant found on this computer that is signed in; says why the others weren't added
  async function detectAll() {
    const skipped = [];
    for (const provider of Routing.PROVIDER_IDS) {
      if (aiConfig()[provider]) continue;
      try { await connect(provider); } catch (error) { skipped.push({ provider, why: describe(toAiError(error, provider)) }); }
    }
    return { ...publicState(), skipped };
  }

  async function recheck(provider) {
    const providerConfig = aiConfig()[provider];
    if (!providerConfig) throw new Error(`${Routing.providerName(provider)} isn't connected`);
    Object.assign(providerConfig, await checkAuth(provider, providerConfig));
    if (providerConfig.auth.ready) queue.wake(provider);
    saveConfig();
    return publicState();
  }

  // Requests already queued or running were authorised under the old rules: stop them. They are asked again
  // (and checked again) the next time they're needed.
  const cancelPending = (why) => queue.cancelAll(new AiError('CANCELLED', `Cancelled: ${why}`));

  function disconnect(provider) {
    ensure();
    cancelPending(`${Routing.providerName(provider)} was disconnected`);
    delete aiConfig()[provider];
    delete aiConfig().permissions[provider];
    Routing.forgetProvider(aiConfig().routing, provider);
    saveConfig();
    return publicState();
  }

  function setRouting(routing) {
    ensure();
    const clean = {
      version: 1,
      activities: Object.fromEntries(Routing.ACTIVITY_IDS.map((activity) => {
        const given = routing?.activities?.[activity] || {};
        const setting = given.provider === Routing.AUTO ? { ...given, model: '', effort: '', fallbacks: [] } : given;
        return [activity, {
          provider: String(setting.provider || ''), model: String(setting.model || '').trim(), effort: String(setting.effort || ''), mode: String(setting.mode || Routing.ACTIVITIES[activity].modes[0]),
          fallbacks: (setting.fallbacks || []).map((fallback) => ({ provider: String(fallback.provider || ''), model: String(fallback.model || '').trim(), effort: String(fallback.effort || '') })),
          whenOut: setting.whenOut === 'any' ? 'any' : 'stop', // when every listed assistant is out of usage
        }];
      })),
      overrides: aiConfig().routing.overrides,
    };
    const problems = Routing.validateRouting(clean, providers());
    if (problems.length) throw new Routing.RoutingError('INVALID', problems.join('. '));
    cancelPending('routing changed');
    aiConfig().routing = clean;
    saveConfig();
    return publicState();
  }

  // choice null = back to the default for that activity
  function setOverride(taskId, activity, choice) {
    ensure();
    if (!/^[\w:.-]{1,80}$/.test(String(taskId))) throw new Error('Bad task id');
    if (!Routing.ACTIVITIES[activity]) throw new Routing.RoutingError('UNSUPPORTED', `"${activity}" isn't an activity Workmate Desk knows`);
    const overrides = aiConfig().routing.overrides;
    const next = { ...overrides, [taskId]: { ...(overrides[taskId] || {}) } };
    if (choice?.provider) next[taskId][activity] = { provider: String(choice.provider), model: String(choice.model || '').trim() };
    else delete next[taskId][activity];
    if (!Object.keys(next[taskId]).length) delete next[taskId];
    const problems = Routing.validateRouting({ activities: {}, overrides: next }, providers());
    if (problems.length) throw new Routing.RoutingError('INVALID', problems.join('. '));
    aiConfig().routing.overrides = next;
    saveConfig();
    return publicState();
  }

  function setPermissions(provider, permission) {
    ensure();
    if (!aiConfig()[provider]) throw new Error(`${Routing.providerName(provider)} isn't connected`);
    const next = Routing.normalizePermission(permission);
    if (!Routing.capabilities(provider, aiConfig()[provider]).terminal) next.terminal = Routing.terminalPermission(false);
    cancelPending(`${Routing.providerName(provider)}'s permissions changed`);
    aiConfig().permissions[provider] = next;
    saveConfig();
    return publicState();
  }

  // Runs one activity: the routed provider first, then only the fallbacks you listed (and, if you allowed it, stand-ins
  // when every one of those is out of usage), each through the queue.
  // Returns { result, provider, model, reason, attempts }.
  const routingContext = () => ({ routing: aiConfig().routing, providers: providers(), permissions: aiConfig().permissions, status: status(), restingUntil: queue.restingUntil(), restingWhy: queue.restingWhy(), now: now() });
  // Asked again at the moment of use: a request can wait in the queue while you change permissions or disconnect.
  function stillAllowed(provider, activity, data = null) {
    const why = Routing.blocker(provider, activity, { ...routingContext(), data });
    if (why) throw new AiError('FORBIDDEN', why, { provider });
  }

  // data: the kinds of data this request actually shows (narrower than the activity's), checked instead of the activity's
  async function run(activity, { signal, taskId, trigger, work, timeoutMilliseconds, choice = null, data = null }) {
    ensure();
    const plan = Routing.resolve(activity, { ...routingContext(), taskId, trigger, choice, data });
    const attempts = plan.skipped.map((entry) => ({ provider: entry.provider, outcome: 'skipped', why: entry.why, outOfUsage: !!entry.outOfUsage }));
    // a stand-in is tried only when every assistant you listed is out of usage (skipped as such, or it just ran out)
    const listedAllOut = () => attempts.every((attempt) => attempt.outOfUsage || attempt.code === 'QUOTA');
    for (const candidate of plan.candidates) {
      if (candidate.standby && !listedAllOut()) break;
      try {
        const result = await queue.attempt(candidate.provider, signal, timeoutMilliseconds || ANSWER_TIMEOUT[candidate.provider], (attemptSignal) => { stillAllowed(candidate.provider, activity, data); return work(candidate, attemptSignal); });
        queue.wake(candidate.provider);
        const auth = aiConfig()[candidate.provider]?.auth;
        if (auth && auth.ready !== true) { auth.ready = true; auth.detail = ''; saveConfig(); }
        const failedBefore = attempts.filter((attempt) => attempt.outcome === 'failed');
        const reason = failedBefore.length ? `${candidate.reason.split(':')[0]}: ${failedBefore[failedBefore.length - 1].why}` : candidate.reason;
        return { result, provider: candidate.provider, model: candidate.model, reason, attempts };
      } catch (error) {
        const aiError = toAiError(error, candidate.provider);
        if (aiError.code === 'CANCELLED' || signal.aborted) throw signal.aborted ? signal.reason : aiError;
        if (aiError.code === 'QUOTA') { // out of usage: rest until the limit resets, as its message says, else an hour
          const resets = resetAt(aiError.message, now());
          queue.rest(candidate.provider, resets && resets > now() ? Math.min(resets - now(), 24 * 3600000) : OUT_OF_USAGE_MILLISECONDS, 'quota');
        } else if (rests(aiError.code)) queue.rest(candidate.provider, REST_MILLISECONDS);
        if (aiError.code === 'SIGNED_OUT' && aiConfig()[candidate.provider]) { aiConfig()[candidate.provider].auth = { ready: false, detail: aiError.message, checkedAt: now() }; saveConfig(); }
        attempts.push({ provider: candidate.provider, outcome: 'failed', code: aiError.code, why: describe(aiError) });
        if (!fallsBack(aiError.code)) break;
      }
    }
    throw new AiError('FAILED', attempts.filter((attempt) => attempt.outcome === 'failed').map((attempt) => attempt.why).join(' · ') || 'No assistant answered');
  }

  // Any structured request through routing, the queue and the permission re-check. request(candidate) builds the
  // request for the assistant actually being tried, so a fallback gets only what it may see.
  // Returns { result, provider, model, reason, attempts }.
  // choice: an automation's own provider, model and fallbacks (checked like routing; see Routing.resolve)
  function ask(activity, { signal, taskId, trigger, request, timeoutMilliseconds, choice = null, data = null }) {
    return run(activity, { signal, taskId, trigger, timeoutMilliseconds, choice, data,
      work: (candidate, attemptSignal) => connectors[candidate.provider].ask(aiConfig()[candidate.provider], request(candidate), { model: candidate.model, effort: candidate.effort, key: keyFor(candidate.provider), signal: attemptSignal }) });
  }

  // Email triage. A saved read is reused unless the renderer says it's stale (force) or you asked again.
  async function analyze(input) {
    const key = input.cacheKey;
    const cached = key && aiCache.get(key);
    if (cached && !input.force) return cached.result;
    return queue.request(key || `triage:${now()}`, async (signal) => {
      const routed = await run('triage', { signal, trigger: input.trigger || 'manual', work: (candidate, attemptSignal) => connectors[candidate.provider].answer(aiConfig()[candidate.provider], input, { model: candidate.model, effort: candidate.effort, key: keyFor(candidate.provider), signal: attemptSignal }) });
      const result = { ...routed.result, by: Routing.providerName(routed.provider), provider: routed.provider, model: routed.model || 'default', reason: routed.reason, readOn: input.today, fingerprint: input.fingerprint || '' };
      if (key) aiCache.save(key, result);
      return result;
    });
  }

  // Implementation and review open an assistant in a terminal, in two steps so nothing is written to disk for a
  // handoff that isn't allowed: prepare() authorises and returns launch(), which checks again and opens it.
  // The execution profile comes from the activity and your permissions, never from the prompt:
  //   review          read-only, whatever the CLI's own settings say
  //   implementation  may change files in the work folder; publishing (push, PR, comments) only if you allowed it
  // Terminal work has no silent fallback because you watch it start; an unusable assistant is skipped with its reason.
  function prepareActivity(activity, { taskId } = {}) {
    ensure();
    if (Routing.ACTIVITIES[activity]?.needs !== 'terminal') throw new Routing.RoutingError('UNSUPPORTED', `${activity} doesn't open in a terminal`);
    const plan = Routing.resolve(activity, { ...routingContext(), taskId });
    const candidate = plan.candidates[0];
    const launch = async ({ prompt, title, scriptFolder, workFolder }) => {
      stillAllowed(candidate.provider, activity);
      const terminal = Routing.terminalPermission(aiConfig().permissions[candidate.provider]?.terminal);
      const profile = { modify: !!Routing.ACTIVITIES[activity].modifies && terminal.modify, publish: !!Routing.ACTIVITIES[activity].modifies && terminal.publish };
      const text = typeof prompt === 'function' ? prompt(candidate.provider) : prompt;
      if (typeof text !== 'string' || !text) throw new Error('No prompt for the assistant');
      const command = await connectors[candidate.provider].terminal(aiConfig()[candidate.provider], { model: candidate.model, effort: candidate.effort, prompt: text, profile, cwd: workFolder });
      openTerminal({ ...command, scriptFolder, workFolder, title });
      return { provider: candidate.provider, by: Routing.providerName(candidate.provider), model: candidate.model || 'default', reason: candidate.reason, profile, skipped: plan.skipped };
    };
    return { provider: candidate.provider, launch };
  }
  const openActivity = async (activity, { taskId, ...request }) => prepareActivity(activity, { taskId }).launch(request);

  // Who would take an activity right now, and why, without running anything (handoff previews and rules).
  // Throws, with the reasons, when no permitted assistant can.
  function explain(activity, { taskId, choice = null, data = null } = {}) {
    ensure();
    const plan = Routing.resolve(activity, { ...routingContext(), taskId, choice, data });
    const [first, ...rest] = plan.candidates;
    const permission = aiConfig().permissions[first.provider];
    return { provider: first.provider, by: Routing.providerName(first.provider), model: first.model || 'default', reason: first.reason, skipped: plan.skipped,
      fallbacks: rest.map((candidate) => Routing.providerName(candidate.provider)), share: { ...permission.share }, terminal: Routing.terminalPermission(permission.terminal) };
  }
  const shareOf = (provider) => ({ ...(aiConfig().permissions?.[provider]?.share || {}) });

  return { ensure, publicState, connect, detectAll, recheck, disconnect, setRouting, setOverride, setPermissions, run, analyze, prepareActivity, openActivity, explain, shareOf, ask, cancel: (key) => queue.cancel(key), queue };
}

module.exports = { createAiService, describe };

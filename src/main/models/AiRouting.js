// Which AI assistant handles which activity. Pure functions only: no I/O, so every rule is unit-tested.
//
// Three things are kept apart on purpose:
//   routing      - which provider and model you'd like for each activity, with fallbacks you listed yourself
//   permissions  - what each provider may be shown (email, task, code) and whether it may work in a terminal
//   status       - what is actually true right now: installed, signed in, resting after a failure
// A provider is only used when all three agree, so a routing choice can never widen what an assistant sees.

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const PROVIDERS = {
  claude: { label: 'Claude', modelSuggestions: ['opus', 'sonnet', 'haiku'], efforts: EFFORTS },
  codex: { label: 'Codex', modelSuggestions: [], efforts: EFFORTS },
  copilot: { label: 'Copilot', modelSuggestions: ['auto'], efforts: EFFORTS },
};
// an effort goes to a command line too, so only a known level passes; empty means the model's own default
const EFFORT_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const PROVIDER_IDS = Object.keys(PROVIDERS);
// in place of a provider: every connected assistant in PROVIDER_IDS order, the first one allowed doing the work
const AUTO = 'auto';

// data: what the activity shows the assistant; needs: 'answer' (returns structured text) or 'terminal' (works in a terminal)
// modifies: a terminal activity that edits files. Review never does: it always runs in a read-only profile.
const ACTIVITIES = {
  triage: { label: 'Email triage', data: ['email', 'tasks'], needs: 'answer', modes: ['auto', 'on-demand'] },
  planning: { label: 'Planning', data: ['tasks', 'email'], needs: 'answer', modes: ['on-demand'] },
  implementation: { label: 'Implementation', data: ['tasks', 'email'], needs: 'terminal', modifies: true, modes: ['on-demand'] },
  review: { label: 'Code review', data: ['code'], needs: 'terminal', modifies: false, modes: ['on-demand'] },
};
const ACTIVITY_IDS = Object.keys(ACTIVITIES);
const DATA_LABEL = { email: 'email content', tasks: 'task details', code: 'pull request text' };

class RoutingError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// A model name goes to a command line as one argument: letters, digits and . _ : / - only, nothing that could
// be read as a flag. Empty means "the provider's own default".
const MODEL_NAME = /^[A-Za-z0-9][\w.:/-]{0,79}$/;

// Terminal permission has three levels, each needing the one before:
//   launch  open it in a terminal at all (code review runs read-only)
//   modify  change files in the work folder (implementation)
//   publish push, open or merge pull requests, post comments; without it those commands are denied outright
const terminalPermission = (value) => {
  if (typeof value === 'boolean') return { launch: value, modify: value, publish: false }; // saved before the three levels
  const launch = !!value?.launch, modify = launch && !!value?.modify;
  return { launch, modify, publish: modify && !!value?.publish };
};

// One assistant choice ({ provider, model }) checked against what that provider can take
function choiceProblem(choice, providers, where) {
  if (choice?.provider === AUTO) return null; // Auto: each connected assistant's own default model and effort
  if (!choice || !PROVIDER_IDS.includes(choice.provider)) return `${where}: pick Claude, Codex or Copilot`;
  if (!providers[choice.provider]) return `${where}: ${AiRouting.providerName(choice.provider)} isn't connected. Connect it under AI assistants first`;
  const model = choice.model || '';
  if (model && !MODEL_NAME.test(model)) return `${where}: "${model}" isn't a model name. Use letters, digits, dots and dashes, or leave it empty for the default`;
  if (choice.effort && !EFFORT_LEVELS.includes(choice.effort)) return `${where}: "${choice.effort}" isn't an effort level. Pick one from the list, or Default`;
  if (model && choice.provider === 'claude' && providers.claude.mode !== 'claude-code' && !/^claude-/.test(model)) {
    return `${where}: Claude with an API key or Platform sign-in needs a full model ID such as claude-sonnet-5-5, not "${model}"`;
  }
  return null;
}

class AiRouting {
  static PROVIDERS = PROVIDERS;
  static PROVIDER_IDS = PROVIDER_IDS;
  static AUTO = AUTO;
  static ACTIVITIES = ACTIVITIES;
  static ACTIVITY_IDS = ACTIVITY_IDS;
  static RoutingError = RoutingError;
  static MODEL_NAME = MODEL_NAME;
  static terminalPermission = terminalPermission;

  // What a connected provider can do. Claude through an API key or a Platform sign-in only answers;
  // Claude Code, Codex and Copilot can also be opened in a terminal.
  static capabilities(provider, providerConfig) {
    if (!providerConfig) return { answer: false, terminal: false };
    if (provider === 'claude') return { answer: true, terminal: providerConfig.mode === 'claude-code' };
    return { answer: true, terminal: true };
  }

  // Connecting an assistant lets it read what email triage and planning need (as before routing existed).
  // Working in a terminal stays opt-in for Codex and Copilot: before routing only Claude Code was ever opened there.
  // Publishing is never on by default.
  static defaultPermissions(provider, providerConfig) {
    const terminal = provider === 'claude' && AiRouting.capabilities(provider, providerConfig).terminal;
    return { share: { email: true, tasks: true, code: true }, terminal: { launch: terminal, modify: terminal, publish: false } };
  }

  // Why a provider can't take this activity right now, or null when it can. data: the kinds of data it would actually
  // be shown, when narrower than the activity's (an automation that shares only task details)
  static blocker(provider, activity, { providers, permissions, status, restingUntil, restingWhy = {}, now, data = null }) {
    const meta = ACTIVITIES[activity];
    const providerConfig = providers[provider];
    if (!providerConfig) return `${AiRouting.providerName(provider)} isn't connected`;
    const allowed = permissions?.[provider];
    const missing = (data || meta.data).filter((kind) => !allowed?.share?.[kind]);
    if (missing.length) return `${AiRouting.providerName(provider)} isn't allowed to see ${missing.map((kind) => DATA_LABEL[kind]).join(' or ')}`;
    if (meta.needs === 'terminal') {
      if (!AiRouting.capabilities(provider, providerConfig).terminal) return `${AiRouting.providerName(provider)} can't work in a terminal in this connection mode`;
      const terminal = terminalPermission(allowed?.terminal);
      if (!terminal.launch) return `${AiRouting.providerName(provider)} isn't allowed to work in a terminal`;
      if (meta.modifies && !terminal.modify) return `${AiRouting.providerName(provider)} isn't allowed to change files`;
    }
    const auth = status?.[provider];
    if (auth?.installed === false) return `${AiRouting.providerName(provider)} isn't installed on this computer`;
    if (auth?.ready === false) return `${AiRouting.providerName(provider)} is signed out${auth.detail ? ` (${auth.detail})` : ''}`;
    const until = () => new Date(restingUntil[provider]).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (restingUntil?.[provider] > now && restingWhy[provider] === 'quota') return `${AiRouting.providerName(provider)} is out of usage until ${until()}`;
    if (restingUntil?.[provider] > now) return `${AiRouting.providerName(provider)} failed recently and is resting until ${until()}`;
    return null;
  }

  // Every problem with a routing setup, in words a person can act on. Empty means it's usable.
  static validateRouting(routing, providers) {
    const problems = [];
    for (const [activity, setting] of Object.entries(routing?.activities || {})) {
      const meta = ACTIVITIES[activity];
      if (!meta) { problems.push(`"${activity}" isn't an activity Workmate Desk knows`); continue; }
      if (!meta.modes.includes(setting.mode || meta.modes[0])) problems.push(`${meta.label}: "${setting.mode}" isn't available. Choose ${meta.modes.join(' or ')}`);
      if (!setting.provider) continue; // not set up: the activity is simply off
      if (setting.provider === AUTO) continue;
      const problem = choiceProblem(setting, providers, meta.label);
      if (problem) problems.push(problem);
      else if (meta.needs === 'terminal' && !AiRouting.capabilities(setting.provider, providers[setting.provider]).terminal) {
        problems.push(`${meta.label}: ${AiRouting.providerName(setting.provider)} can't work in a terminal when it's connected with an API key or Platform sign-in. Connect Claude Code, or pick Codex or Copilot`);
      }
      const seen = new Set([setting.provider]);
      for (const fallback of setting.fallbacks || []) {
        const fallbackProblem = choiceProblem(fallback, providers, `${meta.label} fallback`);
        if (fallbackProblem) problems.push(fallbackProblem);
        else if (seen.has(fallback.provider)) problems.push(`${meta.label}: ${AiRouting.providerName(fallback.provider)} is listed twice`);
        seen.add(fallback?.provider);
      }
    }
    for (const [taskId, perTask] of Object.entries(routing?.overrides || {})) {
      for (const [activity, choice] of Object.entries(perTask || {})) {
        if (!ACTIVITIES[activity]) { problems.push(`Task ${taskId}: "${activity}" isn't an activity Workmate Desk knows`); continue; }
        const problem = choiceProblem(choice, providers, `${ACTIVITIES[activity].label} for task ${taskId}`);
        if (problem) problems.push(problem);
      }
    }
    return problems;
  }

  // The ordered list of assistants to try for one activity, each with the reason it was picked.
  // Only the configured provider and the fallbacks you listed are considered; nothing else is ever added.
  // choice: an automation's own { provider, model, fallbacks } in place of routing. It goes through the same checks
  // (AiRouting.blocker) as routing does, so it can pick among permitted assistants but never widen what one may see or do.
  // whenOut 'any' (an activity's setting): when every assistant you listed is out of usage, any other connected
  // assistant allowed to see this activity's data stands in. Stand-ins come last, marked standby, and are used only
  // for running out of usage, never for other failures (run() checks that).
  static resolve(activity, { routing, providers = {}, permissions = {}, status = {}, restingUntil = {}, restingWhy = {}, taskId = null, now = Date.now(), trigger = 'manual', choice = null, data = null }) {
    const meta = ACTIVITIES[activity];
    if (!meta) throw new RoutingError('UNSUPPORTED', `"${activity}" isn't an activity Workmate Desk knows`);
    const setting = routing?.activities?.[activity];
    if (choice?.provider) {
      const problem = [choice, ...(choice.fallbacks || [])].map((entry) => choiceProblem(entry, providers, `${meta.label} for this automation`)).find(Boolean);
      if (problem) throw new RoutingError('INVALID', problem);
    } else {
      if (!setting?.provider) throw new RoutingError('NOT_CONFIGURED', `No assistant is set for ${meta.label.toLowerCase()}. Choose one under Settings → AI assistants → Routing`);
      if (trigger === 'auto' && (setting.mode || meta.modes[0]) !== 'auto') throw new RoutingError('ON_DEMAND', `${meta.label} runs only when you ask`);
    }

    const override = taskId ? routing.overrides?.[taskId]?.[activity] : null;
    const primary = choice?.provider ? { provider: choice.provider, model: choice.model || '', effort: choice.effort || '', reason: 'Chosen by this automation' }
      : override?.provider ? { provider: override.provider, model: override.model || '', effort: override.effort || '', reason: 'Chosen for this task' }
        : { provider: setting.provider, model: setting.model || '', effort: setting.effort || '', reason: `Default for ${meta.label.toLowerCase()}` };
    const auto = primary.provider === AUTO;
    const fallbacks = ((choice?.provider ? choice.fallbacks : setting.fallbacks) || []).filter((fallback) => fallback.provider !== primary.provider);
    const listed = auto ? PROVIDER_IDS.filter((provider) => providers[provider]).map((provider) => ({ provider, model: '', effort: '' })) : [primary, ...fallbacks];

    const context = { providers, permissions, status, restingUntil, restingWhy, now, data };
    const candidates = [], skipped = [];
    const outOfUsage = (provider) => restingUntil[provider] > now && restingWhy[provider] === 'quota';
    for (const [index, entry] of listed.entries()) {
      const why = AiRouting.blocker(entry.provider, activity, context);
      if (why) { skipped.push({ provider: entry.provider, why, outOfUsage: outOfUsage(entry.provider) }); continue; }
      const reason = auto ? `Auto for ${meta.label.toLowerCase()}: the ${candidates.length ? 'next' : 'first'} connected assistant allowed to do it${skipped.length ? ` (${skipped[skipped.length - 1].why})` : ''}`
        : index === 0 ? entry.reason
          : `Fallback you listed for ${meta.label.toLowerCase()}${skipped.length ? `: ${skipped[skipped.length - 1].why}` : ''}`;
      candidates.push({ provider: entry.provider, model: entry.model || '', effort: EFFORT_LEVELS.includes(entry.effort) ? entry.effort : '', reason });
    }
    if (!auto && !choice?.provider && setting?.whenOut === 'any') {
      const named = new Set(listed.map((entry) => entry.provider));
      for (const provider of PROVIDER_IDS.filter((id) => !named.has(id) && providers[id])) {
        if (AiRouting.blocker(provider, activity, context)) continue;
        candidates.push({ provider, model: '', standby: true, reason: `Stands in for ${meta.label.toLowerCase()}: the assistants you listed are out of usage` });
      }
    }
    // stand-ins only when everything you listed is out of usage
    if (candidates.length && candidates.every((candidate) => candidate.standby) && !skipped.every((entry) => entry.outOfUsage)) candidates.length = 0;
    if (!candidates.length) throw new RoutingError('NO_PROVIDER', `No permitted assistant can take ${meta.label.toLowerCase()} right now: ${skipped.map((entry) => entry.why).join('; ')}`);
    return { candidates, skipped };
  }

  // Routing built from the old fixed order (Claude, then Codex, then Copilot), so an upgrade behaves as before:
  // email triage and planning try every connected assistant in that order; terminal work stays with Claude Code.
  static migrate(aiConfig) {
    const connected = PROVIDER_IDS.filter((provider) => aiConfig?.[provider]);
    const [first, ...rest] = connected;
    const answer = first ? { provider: first, model: '', fallbacks: rest.map((provider) => ({ provider, model: '' })) } : { provider: '', model: '', fallbacks: [] };
    const terminalProvider = connected.find((provider) => AiRouting.defaultPermissions(provider, aiConfig[provider]).terminal.modify) || '';
    return {
      version: 1,
      activities: {
        triage: { ...answer, mode: 'auto' },
        planning: { ...answer, mode: 'on-demand' },
        implementation: { provider: terminalProvider, model: '', fallbacks: [], mode: 'on-demand' },
        review: { provider: terminalProvider, model: '', fallbacks: [], mode: 'on-demand' },
      },
      overrides: {},
    };
  }

  // A newly connected provider fills any activity that has no assistant yet and that it may do; existing choices stay
  static adoptProvider(routing, provider, providerConfig, permission) {
    for (const [activity, meta] of Object.entries(ACTIVITIES)) {
      const setting = routing.activities[activity] ||= { provider: '', model: '', fallbacks: [], mode: meta.modes[0] };
      const terminal = terminalPermission(permission?.terminal);
      const may = meta.needs !== 'terminal' || (AiRouting.capabilities(provider, providerConfig).terminal && terminal.launch && (!meta.modifies || terminal.modify));
      if (!setting.provider && may) setting.provider = provider;
    }
    return routing;
  }

  // Removes a disconnected provider everywhere it was chosen
  static forgetProvider(routing, provider) {
    for (const setting of Object.values(routing.activities)) {
      setting.fallbacks = (setting.fallbacks || []).filter((fallback) => fallback.provider !== provider);
      if (setting.provider === provider) { const next = setting.fallbacks.shift(); setting.provider = next?.provider || ''; setting.model = next?.model || ''; setting.effort = next?.effort || ''; }
    }
    for (const [taskId, perTask] of Object.entries(routing.overrides || {})) {
      for (const activity of Object.keys(perTask)) if (perTask[activity]?.provider === provider) delete perTask[activity];
      if (!Object.keys(perTask).length) delete routing.overrides[taskId];
    }
    return routing;
  }

  static normalizePermission(permission) { return ({ share: { email: !!permission?.share?.email, tasks: !!permission?.share?.tasks, code: !!permission?.share?.code }, terminal: terminalPermission(permission?.terminal) }); }
  static providerName(provider) { return PROVIDERS[provider]?.label || provider; }
}

module.exports = AiRouting;

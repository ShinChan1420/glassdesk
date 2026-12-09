// Phase 1: AI routing, connectors and the request queue. Fake CLIs (test/fixtures/fake-cli.js) stand in for claude,
// codex and copilot, so real processes are spawned, timed out and killed exactly as in the app.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Routing = require('../src/main/models/AiRouting');
const { AiError, classify } = require('../src/main/models/AiError');
const AiQueue = require('../src/main/services/AiQueue');
const { createAiService } = require('../src/main/services/AiService');
const AiConnectors = require('../src/main/connector/ai/AiConnectors');

const FAKE = path.join(__dirname, 'fixtures', 'fake-cli.js');
const fakeWhich = (name) => ({ command: process.execPath, prefixArguments: [FAKE, name] });
const fakeClaude = async () => ({ executablePath: process.execPath, prefixArguments: [FAKE, 'claude'], version: '9.9.9 (Claude Code)' });
const realConnectors = () => AiConnectors.create({ which: fakeWhich, findClaudeInstall: fakeClaude });
const input = { email: { from: 'Priya <p@x.io>', date: 'Mon', subject: 'Budget', body: 'Send the budget please' }, tasks: [{ gid: '1', name: 'Budget' }], today: 'Mon Dec 07 2026' };
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function withLog() {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wm-test-')), 'calls.jsonl');
  process.env.FAKE_LOG = log;
  return () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
}
const setMode = (modes) => { for (const provider of Routing.PROVIDER_IDS) process.env[`FAKE_MODE_${provider}`] = modes[provider] || 'ok'; };

// a config as main.js keeps it, plus a service over it; `connectors` defaults to the fake CLIs
function makeService({ ai = {}, connectors = realConnectors(), cache = new Map(), queue } = {}) {
  const config = { ai };
  let saves = 0;
  const service = createAiService({
    getConfig: () => config, saveConfig: () => { saves++; }, encrypt: (text) => `enc:${text}`, decrypt: (text) => text.replace(/^enc:/, ''),
    connectors, aiCache: { get: (key) => cache.get(key), save: (key, result) => cache.set(key, { at: Date.now(), result }) },
    openTerminal: (command) => { service.lastTerminal = command; }, ...(queue ? { queue } : {}),
  });
  return { service, config, cache, saves: () => saves };
}
const connected = { claude: { mode: 'claude-code', installed: true, auth: { ready: true } }, codex: { mode: 'cli', installed: true, auth: { ready: true } }, copilot: { mode: 'cli', installed: true, auth: { ready: true } } };
const clone = (value) => JSON.parse(JSON.stringify(value));

// ---------- routing rules (pure) ----------
test('upgrading keeps the old order: Claude, then Codex, then Copilot for triage; Claude Code for terminal work', () => {
  const routing = Routing.migrate({ claude: { mode: 'claude-code' }, codex: {}, copilot: {} });
  assert.deepStrictEqual(routing.activities.triage, { provider: 'claude', model: '', mode: 'auto', fallbacks: [{ provider: 'codex', model: '' }, { provider: 'copilot', model: '' }] });
  assert.strictEqual(routing.activities.implementation.provider, 'claude');
  assert.strictEqual(routing.activities.review.provider, 'claude');
  // without Claude Code nobody may work in a terminal until you allow it
  assert.strictEqual(Routing.migrate({ codex: {} }).activities.implementation.provider, '');
});

test('a task override beats the default, and the reason says so', () => {
  const routing = Routing.migrate(connected);
  routing.overrides = { 'jira:OPS-1': { planning: { provider: 'copilot', model: 'auto' } } };
  const permissions = Object.fromEntries(Object.keys(connected).map((provider) => [provider, Routing.defaultPermissions(provider, connected[provider])]));
  const plan = Routing.resolve('planning', { routing, providers: connected, permissions, taskId: 'jira:OPS-1' });
  assert.deepStrictEqual(plan.candidates[0], { provider: 'copilot', model: 'auto', effort: '', reason: 'Chosen for this task' });
  assert.strictEqual(Routing.resolve('planning', { routing, providers: connected, permissions }).candidates[0].reason, 'Default for planning');
});

test('fallback uses only providers you listed and allowed, and says why it fell back', () => {
  const routing = Routing.migrate(connected);
  routing.activities.triage.fallbacks = [{ provider: 'codex', model: '' }]; // Copilot is connected but not listed
  const permissions = { claude: { share: { email: false, tasks: true, code: true }, terminal: true }, codex: Routing.defaultPermissions('codex', {}), copilot: Routing.defaultPermissions('copilot', {}) };
  const plan = Routing.resolve('triage', { routing, providers: connected, permissions });
  assert.deepStrictEqual(plan.candidates.map((candidate) => candidate.provider), ['codex']);
  assert.match(plan.candidates[0].reason, /Fallback you listed .*Claude isn't allowed to see email content/);
  permissions.codex.share.tasks = false;
  assert.throws(() => Routing.resolve('triage', { routing, providers: connected, permissions }), (error) => error.code === 'NO_PROVIDER' && /Codex isn't allowed to see task details/.test(error.message));
});

test('signed-out, resting and terminal-forbidden providers are skipped with a reason', () => {
  const routing = Routing.migrate(connected);
  const permissions = Object.fromEntries(Object.keys(connected).map((provider) => [provider, Routing.defaultPermissions(provider, connected[provider])]));
  const plan = Routing.resolve('triage', { routing, providers: connected, permissions, status: { claude: { ready: false, detail: 'run claude auth login' } }, restingUntil: { codex: Date.now() + 60000 } });
  assert.deepStrictEqual(plan.candidates.map((candidate) => candidate.provider), ['copilot']);
  assert.match(plan.skipped[0].why, /signed out/);
  assert.match(plan.skipped[1].why, /resting/);
  routing.activities.review.provider = 'codex';
  assert.throws(() => Routing.resolve('review', { routing, providers: connected, permissions }), /Codex isn't allowed to work in a terminal/);
});

test('auto runs only for activities set to automatic; unknown activities and empty routing are clear errors', () => {
  const routing = Routing.migrate(connected);
  routing.activities.triage.mode = 'on-demand';
  assert.throws(() => Routing.resolve('triage', { routing, providers: connected, permissions: {}, trigger: 'auto' }), (error) => error.code === 'ON_DEMAND');
  assert.throws(() => Routing.resolve('deploy', { routing, providers: connected }), (error) => error.code === 'UNSUPPORTED');
  assert.throws(() => Routing.resolve('triage', { routing: Routing.migrate({}), providers: {} }), (error) => error.code === 'NOT_CONFIGURED' && /Settings → AI assistants/.test(error.message));
});

test('unsupported setups are refused with words a person can act on', () => {
  const providers = { claude: { mode: 'key' }, codex: { mode: 'cli' } };
  const problems = Routing.validateRouting({ activities: {
    triage: { provider: 'claude', model: 'sonnet', mode: 'auto', fallbacks: [{ provider: 'codex' }, { provider: 'codex' }] },
    planning: { provider: 'copilot', model: '', mode: 'on-demand', fallbacks: [] },
    review: { provider: 'claude', model: '', mode: 'on-demand', fallbacks: [] },
    implementation: { provider: 'codex', model: '--yolo', mode: 'auto', fallbacks: [] },
  } }, providers);
  assert.ok(problems.some((problem) => /needs a full model ID such as claude-sonnet-5-5/.test(problem)), problems);
  assert.ok(problems.some((problem) => /Codex is listed twice/.test(problem)), problems);
  assert.ok(problems.some((problem) => /Copilot isn't connected/.test(problem)), problems);
  assert.ok(problems.some((problem) => /can't work in a terminal when it's connected with an API key/.test(problem)), problems);
  assert.ok(problems.some((problem) => /"--yolo" isn't a model name/.test(problem)), problems);
  assert.ok(problems.some((problem) => /Implementation: "auto" isn't available/.test(problem)), problems);
});

test('error text becomes a code: sign-in, quota or other', () => {
  assert.strictEqual(classify('Error: Not logged in. Please run /login'), 'SIGNED_OUT');
  assert.strictEqual(classify('401 Unauthorized'), 'SIGNED_OUT');
  assert.strictEqual(classify('usage limit reached'), 'QUOTA');
  assert.strictEqual(classify('HTTP 429 Too Many Requests'), 'QUOTA');
  assert.strictEqual(classify('segfault'), 'FAILED');
});

// ---------- the queue ----------
test('queue: one process per provider at a time, the same request shares one run, cancel works while waiting', async () => {
  const queue = new AiQueue();
  let active = 0, most = 0, runs = 0;
  const work = async () => { runs++; active++; most = Math.max(most, active); await sleep(30); active--; return 'done'; };
  const signal = new AbortController().signal;
  const [first, second] = await Promise.all([queue.attempt('codex', signal, 1000, work), queue.attempt('codex', signal, 1000, work)]);
  assert.deepStrictEqual([first, second, most], ['done', 'done', 1]);

  runs = 0;
  const shared = await Promise.all([queue.request('email-1', () => work()), queue.request('email-1', () => work())]);
  assert.deepStrictEqual([shared, runs], [['done', 'done'], 1]);

  // a waiting request is cancelled before it ever starts
  const blocker = queue.request('a', (requestSignal) => queue.attempt('claude', requestSignal, 1000, () => sleep(80)));
  let started = false;
  const waiting = queue.request('b', (requestSignal) => queue.attempt('claude', requestSignal, 1000, async () => { started = true; }));
  assert.ok(queue.cancel('b'));
  await assert.rejects(waiting, (error) => error.code === 'CANCELLED');
  await blocker;
  assert.strictEqual(started, false);
});

test('queue: an attempt past its time limit is stopped with TIMEOUT', async () => {
  const queue = new AiQueue();
  let sawAbort = false;
  await assert.rejects(queue.attempt('copilot', new AbortController().signal, 40, (signal) => new Promise((resolve) => signal.addEventListener('abort', () => { sawAbort = true; resolve(); }))), (error) => error.code === 'TIMEOUT');
  assert.ok(sawAbort, 'the work was told to stop');
  // the slot was released: the next attempt runs
  assert.strictEqual(await queue.attempt('copilot', new AbortController().signal, 1000, async () => 'next'), 'next');
});

// ---------- connectors against fake CLIs ----------
test('connectors pass the chosen model to each CLI and keep tools off', async () => {
  const calls = withLog();
  setMode({});
  const connectors = realConnectors();
  for (const [provider, model, flag] of [['claude', 'sonnet', '--model'], ['codex', 'gpt-test', '-m'], ['copilot', 'auto', '--model']]) {
    const result = await connectors[provider].answer(connected[provider], input, { model });
    assert.deepStrictEqual(result.suggestions.map((suggestion) => suggestion.task_gid), ['1'], `${provider}: made-up task ids are dropped`);
    const call = calls().filter((entry) => entry.provider === provider).pop();
    assert.strictEqual(call.args[call.args.indexOf(flag) + 1], model, `${provider} got ${flag} ${model}`);
  }
  const all = calls();
  assert.ok(all.find((entry) => entry.provider === 'claude').args.includes('--safe-mode'));
  assert.ok(all.find((entry) => entry.provider === 'codex').args.includes('--sandbox'));
  assert.ok(all.find((entry) => entry.provider === 'copilot').args.includes('--deny-tool'));
  // no model chosen: no flag at all, so the CLI uses its own default
  await connectors.codex.answer(connected.codex, input, {});
  assert.ok(!calls().pop().args.includes('-m'));
});

test('connectors report sign-in readiness, not just installation', async () => {
  setMode({ claude: 'signedout', codex: 'signedout', copilot: 'signedout' });
  const connectors = realConnectors();
  for (const provider of Routing.PROVIDER_IDS) {
    assert.strictEqual((await connectors[provider].detect(connected[provider])).installed, true, `${provider} is installed`);
    assert.strictEqual((await connectors[provider].authStatus(connected[provider])).ready, false, `${provider} is signed out`);
    await assert.rejects(connectors[provider].answer(connected[provider], input, {}), (error) => error.code === 'SIGNED_OUT', `${provider} run fails as SIGNED_OUT`);
  }
  setMode({});
  for (const provider of Routing.PROVIDER_IDS) assert.strictEqual((await connectors[provider].authStatus(connected[provider])).ready, true, `${provider} is signed in`);
  const missing = AiConnectors.create({ which: () => null, findClaudeInstall: async () => { throw new Error('none'); } });
  assert.strictEqual((await missing.codex.detect()).installed, false);
  await assert.rejects(missing.copilot.answer({}, input, {}), (error) => error.code === 'MISSING');
});

test('a cancelled or timed-out CLI is killed straight away', async () => {
  setMode({ codex: 'slow' });
  const connectors = realConnectors();
  const controller = new AbortController();
  const started = Date.now();
  const running = connectors.codex.answer(connected.codex, input, { signal: controller.signal });
  setTimeout(() => controller.abort(new AiError('CANCELLED', 'Cancelled')), 200);
  await assert.rejects(running, (error) => error.code === 'CANCELLED');
  assert.ok(Date.now() - started < 5000, 'did not wait for the 30 s fake');
  const queue = new AiQueue();
  await assert.rejects(queue.attempt('codex', new AbortController().signal, 300, (signal) => connectors.codex.answer(connected.codex, input, { signal })), (error) => error.code === 'TIMEOUT');
  setMode({});
});

test('an answer in the wrong shape is BAD_OUTPUT, not a crash', async () => {
  setMode({ claude: 'garbage', codex: 'garbage', copilot: 'garbage' });
  const connectors = realConnectors();
  for (const provider of Routing.PROVIDER_IDS) await assert.rejects(connectors[provider].answer(connected[provider], input, {}), (error) => ['BAD_OUTPUT', 'FAILED'].includes(error.code), provider);
  setMode({});
});

test('terminal commands carry the model, and Claude via API key refuses terminal work', async () => {
  const connectors = realConnectors();
  assert.deepStrictEqual((await connectors.codex.terminal({}, { model: 'm1', prompt: 'Read TASK.md' })).args.slice(-3), ['-m', 'm1', 'Read TASK.md']);
  assert.deepStrictEqual((await connectors.copilot.terminal({}, { model: '', prompt: 'Go' })).args.slice(-2), ['-i', 'Go']);
  assert.deepStrictEqual((await connectors.claude.terminal({ mode: 'claude-code' }, { model: 'opus', prompt: 'Go' })).args.slice(-3), ['--model', 'opus', 'Go']);
  await assert.rejects(connectors.claude.terminal({ mode: 'key' }, { prompt: 'Go' }), (error) => error.code === 'UNSUPPORTED');
});

// ---------- the service: connect, route, fall back, cancel, persist ----------
test('Connect only succeeds when the assistant is signed in, and says why not', async () => {
  setMode({ codex: 'signedout' });
  const { service, config } = makeService();
  await assert.rejects(service.connect('codex'), (error) => error.code === 'SIGNED_OUT' && /installed but not signed in/.test(error.message));
  assert.strictEqual(config.ai.codex, undefined);
  const state = await service.connect('claude');
  assert.strictEqual(state.providers.claude.ready, true);
  assert.strictEqual(state.routing.activities.triage.provider, 'claude');
  const detected = await service.detectAll();
  assert.deepStrictEqual(Object.keys(config.ai).filter((key) => Routing.PROVIDER_IDS.includes(key)).sort(), ['claude', 'copilot']);
  assert.match(detected.skipped.find((entry) => entry.provider === 'codex').why, /Codex is installed but not signed in/);
  assert.deepStrictEqual(config.ai.permissions.copilot.terminal, { launch: false, modify: false, publish: false }, 'terminal work stays opt-in for Copilot');
  assert.deepStrictEqual(config.ai.permissions.claude.terminal, { launch: true, modify: true, publish: false }, 'publishing is never on by default');
  setMode({});
});

test('triage falls back in your order, rests the failed provider and records what was used and why', async () => {
  setMode({ claude: 'quota' });
  const { service, config, cache } = makeService({ ai: clone(connected) });
  const result = await service.analyze({ ...input, cacheKey: 'acct|t1:m1', fingerprint: '1:2026-12-08' });
  assert.strictEqual(result.provider, 'codex');
  assert.strictEqual(result.model, 'default');
  assert.match(result.reason, /Claude: Error: usage limit reached/);
  assert.ok(service.queue.restingUntil().claude > Date.now(), 'Claude rests');
  assert.strictEqual(cache.get('acct|t1:m1').result.readOn, input.today);
  // while Claude rests, the next email skips it without trying
  const next = await service.analyze({ ...input, cacheKey: 'acct|t2:m1' });
  assert.strictEqual(next.provider, 'codex');
  assert.match(next.reason, /Claude is out of usage until/, 'out of usage, not just "resting"');
  assert.strictEqual(service.queue.restingWhy().claude, 'quota');
  assert.ok(service.queue.restingUntil().claude - Date.now() > 50 * 60 * 1000, 'out of usage rests about an hour when the message gives no reset time, not 10 minutes');
  // the saved read is reused; force (stale or "Analyse again") reads again
  setMode({ codex: 'signedout' });
  assert.strictEqual((await service.analyze({ ...input, cacheKey: 'acct|t1:m1' })).provider, 'codex');
  const forced = await service.analyze({ ...input, cacheKey: 'acct|t1:m1', force: true });
  assert.strictEqual(forced.provider, 'copilot');
  assert.strictEqual(config.ai.codex.auth.ready, false, 'a sign-in failure marks Codex signed out');
  setMode({});
});

test('fallback never reaches a provider you did not list', async () => {
  setMode({ claude: 'quota' });
  const ai = clone(connected);
  ai.routing = Routing.migrate(ai);
  ai.routing.activities.triage.fallbacks = [];
  const { service } = makeService({ ai });
  await assert.rejects(service.analyze({ ...input, cacheKey: 'x' }), (error) => /Claude: Error: usage limit reached/.test(error.message));
  setMode({});
});

test('cancelling a triage stops it without trying a fallback, and two asks for one email share one run', async () => {
  setMode({ claude: 'slow' });
  const calls = withLog();
  const { service } = makeService({ ai: clone(connected) });
  const first = service.analyze({ ...input, cacheKey: 'k1' });
  const second = service.analyze({ ...input, cacheKey: 'k1' });
  await sleep(300);
  assert.ok(service.cancel('k1'));
  await assert.rejects(first, (error) => error.code === 'CANCELLED');
  await assert.rejects(second, (error) => error.code === 'CANCELLED');
  assert.strictEqual(calls().filter((entry) => entry.args.includes('-p')).length, 1, 'one Claude run for two asks');
  assert.strictEqual(calls().filter((entry) => entry.provider !== 'claude').length, 0, 'no fallback after a cancel');
  assert.strictEqual(service.queue.restingUntil().claude, undefined, 'a cancel is not a failure');
  setMode({});
});

test('routing and permissions persist across a restart and bad settings are refused', async () => {
  const { service, config } = makeService({ ai: clone(connected) });
  service.ensure();
  const routing = clone(config.ai.routing);
  routing.activities.planning = { provider: 'codex', model: 'gpt-test', mode: 'on-demand', fallbacks: [{ provider: 'claude', model: 'sonnet' }] };
  service.setRouting(routing);
  service.setPermissions('copilot', { share: { email: false, tasks: true, code: true }, terminal: true });
  service.setOverride('1234', 'implementation', { provider: 'claude', model: 'opus' });
  assert.throws(() => service.setRouting({ activities: { ...routing.activities, review: { provider: 'nobody' } } }), (error) => error.code === 'INVALID' && /Code review: pick Claude, Codex or Copilot/.test(error.message));

  // "restart": the config goes through JSON (as the database stores it) into a new service
  const restarted = makeService({ ai: JSON.parse(JSON.stringify(config.ai)) });
  const state = restarted.service.publicState();
  assert.deepStrictEqual(state.routing.activities.planning, { provider: 'codex', model: 'gpt-test', effort: '', mode: 'on-demand', fallbacks: [{ provider: 'claude', model: 'sonnet', effort: '' }], whenOut: 'stop' });
  assert.deepStrictEqual(state.permissions.copilot, { share: { email: false, tasks: true, code: true }, terminal: { launch: true, modify: true, publish: false } });
  assert.deepStrictEqual(state.routing.overrides['1234'].implementation, { provider: 'claude', model: 'opus' });
  assert.deepStrictEqual(state.problems, []);
});

test('terminal work opens the routed assistant with its model; disconnecting removes it from routing', async () => {
  const { service, config } = makeService({ ai: clone(connected) });
  service.setOverride('77', 'implementation', { provider: 'claude', model: 'opus' });
  const opened = await service.openActivity('implementation', { taskId: '77', prompt: 'Read TASK.md', title: 'T', scriptFolder: os.tmpdir(), workFolder: os.tmpdir() });
  assert.deepStrictEqual([opened.provider, opened.model, opened.reason], ['claude', 'opus', 'Chosen for this task']);
  assert.deepStrictEqual(service.lastTerminal.args.slice(-3), ['--model', 'opus', 'Read TASK.md']);
  service.disconnect('claude');
  assert.strictEqual(config.ai.routing.activities.triage.provider, 'codex', 'the first fallback takes over');
  assert.strictEqual(config.ai.routing.overrides['77'], undefined);
  await assert.rejects(service.openActivity('implementation', { prompt: 'x', title: 'T', scriptFolder: os.tmpdir(), workFolder: os.tmpdir() }), (error) => error.code === 'NOT_CONFIGURED');
});

test('out of usage: stand-ins only when you allowed them, and only when everything you listed is out', async () => {
  setMode({ claude: 'quota' });
  const { service } = makeService({ ai: clone(connected) });
  const routing = service.publicState().routing;
  routing.activities.triage = { provider: 'claude', model: '', mode: 'auto', fallbacks: [], whenOut: 'stop' };
  service.setRouting(routing);
  await assert.rejects(service.analyze({ ...input, cacheKey: 'q|1' }), /usage limit/, 'no stand-in unless you allow it');
  routing.activities.triage.whenOut = 'any';
  service.setRouting(routing);
  const read = await service.analyze({ ...input, cacheKey: 'q|2' });
  assert.notStrictEqual(read.provider, 'claude');
  assert.match(read.reason, /out of usage/);
  setMode({ claude: 'signedout' });
  service.queue.wake('claude');
  await assert.rejects(service.analyze({ ...input, cacheKey: 'q|3' }), 'signed out is not out of usage: no stand-in');
  setMode({});
});

test('reset times in out-of-usage messages', () => {
  const { resetAt } = require('../src/main/models/AiError');
  const now = new Date('2026-12-05T10:00:00').getTime();
  const at = (message) => { const time = resetAt(message, now); return time && new Date(time).toTimeString().slice(0, 5); };
  assert.strictEqual(at('Usage limit reached. Your limit resets 3pm'), '15:00');
  assert.strictEqual(at('rate limited, try again in 2h 13m'), '12:13');
  assert.strictEqual(at('try again in 45 minutes'), '10:45');
  assert.strictEqual(at('429 Too Many Requests'), null);
});

test('Codex models and their effort levels come from the catalogue Codex caches, without hidden models', () => {
  const CodexConnector = require('../src/main/connector/ai/CodexConnector');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-codex-'));
  fs.writeFileSync(path.join(home, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'gpt-a', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'ultra' }] }, { slug: 'gpt-hidden', visibility: 'hide' }] }));
  const saved = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  try {
    assert.deepStrictEqual(new CodexConnector().catalogue(), { modelSuggestions: ['gpt-a'], modelEfforts: { 'gpt-a': ['low', 'ultra'] } });
    process.env.CODEX_HOME = path.join(home, 'missing');
    assert.strictEqual(new CodexConnector().catalogue(), null);
  } finally { if (saved === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = saved; }
});

test('effort travels with the chosen model, and an unknown level is refused before it reaches a command line', () => {
  const providers = { claude: { mode: 'claude-code' }, codex: {} };
  const permissions = { claude: Routing.defaultPermissions('claude', providers.claude), codex: Routing.defaultPermissions('codex', providers.codex) };
  const routing = { activities: { planning: { provider: 'codex', model: 'gpt-a', effort: 'high', mode: 'on-demand', fallbacks: [{ provider: 'claude', model: '', effort: 'max' }] } }, overrides: {} };
  const { candidates } = Routing.resolve('planning', { routing, providers, permissions });
  assert.deepStrictEqual(candidates.map((candidate) => [candidate.provider, candidate.effort]), [['codex', 'high'], ['claude', 'max']]);
  routing.activities.planning.effort = 'high" --yolo';
  assert.match(Routing.validateRouting(routing, providers).join(' '), /isn't an effort level/);
  assert.strictEqual(Routing.resolve('planning', { routing, providers, permissions }).candidates[0].effort, '');
});

test('Auto routing uses the first connected assistant allowed to do the activity and says why', () => {
  const providers = { claude: { mode: 'claude-code' }, codex: {}, copilot: {} };
  const permissions = {
    claude: { share: { email: false, tasks: false, code: true } },
    codex: { share: { email: false, tasks: true, code: true } },
    copilot: { share: { email: true, tasks: true, code: false } },
  };
  const routing = { activities: { triage: { provider: 'auto', model: '', mode: 'auto', fallbacks: [] } }, overrides: {} };
  assert.deepStrictEqual(Routing.validateRouting(routing, providers), []);
  const { candidates, skipped } = Routing.resolve('triage', { routing, providers, permissions, trigger: 'auto' });
  assert.deepStrictEqual(candidates.map((candidate) => candidate.provider), ['copilot']);
  assert.match(candidates[0].reason, /^Auto for email triage/);
  assert.deepStrictEqual(skipped.map((entry) => entry.provider), ['claude', 'codex']);
});

test('a CLI reply with prose, an echoed schema or braces inside strings still yields its JSON answer', () => {
  const CliRunner = require('../src/main/connector/ai/CliRunner');
  const reply = 'Here is the schema you gave me: {"type":"object","properties":{}}\n```json\n{"summary":"Uses {braces} and \\"quotes\\"","urgency":"high"}\n```\nDone {not json}.';
  assert.deepStrictEqual(CliRunner.jsonObjects(reply), [{ type: 'object', properties: {} }, { summary: 'Uses {braces} and "quotes"', urgency: 'high' }]);
  assert.deepStrictEqual(CliRunner.jsonObjects('no answer at all'), []);
  assert.strictEqual(CliRunner.snippet(`  a\n\n${'x'.repeat(200)}`).length, 161);
});

test('FocusPrompt keeps only known keys, each once, at most 5 in focus', () => {
  const FocusPrompt = require('../src/main/connector/ai/FocusPrompt');
  const items = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((key) => ({ key, kind: 'task', title: key }));
  const plan = FocusPrompt.tidy({ focus: ['a', 'x', 'a', 'b', 'c', 'd', 'e', 'f'].map((key) => ({ key, why: 'w' })), upcoming: [{ key: 'b', why: 'dup' }, { key: 'g', why: 'next' }], notes: 'n' }, items);
  assert.deepStrictEqual(plan.focus.map((pick) => pick.key), ['a', 'b', 'c', 'd', 'e']);
  assert.deepStrictEqual(plan.upcoming, [{ key: 'g', why: 'next' }]);
  assert.match(FocusPrompt.userContent({ today: 'Mon', items }), /<items>/);
  assert.strictEqual(FocusPrompt.request({ today: 'Mon', items }).access, 'none');
});

test('focus:plan runs through the queue with a cancel signal', async () => {
  const AiController = require('../src/main/controllers/AiController');
  const asked = [];
  const ai = { queue: new AiQueue({}), ask: async (activity, options) => { asked.push({ activity, options }); return { provider: 'claude', model: '', result: { focus: [{ key: 'task:1', why: 'due' }], upcoming: [], notes: '' } }; } };
  const routes = new AiController({ ai, aiReads: {}, publicConfig: {} }).routes();
  const plan = await routes['focus:plan']({ today: 'Mon', items: [{ key: 'task:1', kind: 'task', title: 't' }, { key: 'mail:a', kind: 'mail', title: 'm' }] });
  assert.ok(asked[0].options.signal instanceof AbortSignal);
  assert.deepStrictEqual(asked[0].options.data, ['tasks', 'email']);
  assert.deepStrictEqual(plan.focus, [{ key: 'task:1', why: 'due' }]);
  assert.strictEqual(plan.by, 'Claude');
});

test('MondayConnector signs in with the token and turns GraphQL errors into errors', async () => {
  const MondayConnector = require('../src/main/connector/accounts/MondayConnector');
  const config = {};
  const connector = new MondayConnector({ getConfig: () => config, saveConfig: () => {}, encrypt: (text) => `enc:${text}`, decrypt: (text) => text.slice(4) });
  const sent = [];
  connector.request = async (apiPath, options, settings) => { sent.push({ apiPath, body: JSON.parse(options.body), headers: connector.authHeaders(settings) }); return sent.length === 1 ? { data: { me: { id: 7, name: 'Sam', email: 's@x', account: { slug: 'acme' } } } } : { errors: [{ message: 'Column not found' }] }; };
  Object.defineProperty(connector, 'config', { get: () => config });
  await connector.connect(' tok ');
  assert.deepStrictEqual(config.monday.user, { id: '7', name: 'Sam', email: 's@x' });
  assert.strictEqual(config.monday.slug, 'acme');
  assert.strictEqual(sent[0].headers.Authorization, 'tok');
  assert.ok(sent[0].headers['API-Version']);
  await assert.rejects(connector.query('{ boards { id } }'), /Column not found/);
});

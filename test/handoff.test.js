// Phase 3: agent handoffs. Real storage, context, routing, queue and connectors; the claude and codex CLIs are the
// fake ones in test/fixtures, and the "terminal" is this test acting as the implementing agent, reading only the
// files Workmate Desk wrote. Synthetic data throughout.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Storage = require('../src/main/models/Database');
const Model = require('../src/main/models/Handoff');
const { createAssembler } = require('../src/main/services/ContextAssembler');
const { createContextService } = require('../src/main/services/ContextService');
const { createAiService } = require('../src/main/services/AiService');
const { createHandoffService } = require('../src/main/services/HandoffService');
const AiConnectors = require('../src/main/connector/ai/AiConnectors');

const FAKE = path.join(__dirname, 'fixtures', 'fake-cli.js');
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function world({ routing = {}, permissions = {}, checks = [], emails = [] } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-handoff-'));
  const log = path.join(folder, 'calls.jsonl');
  process.env.FAKE_LOG = log;
  for (const provider of ['claude', 'codex', 'copilot']) { process.env[`FAKE_MODE_${provider}`] = 'ok'; delete process.env[`FAKE_HANDOFF_plan`]; delete process.env[`FAKE_HANDOFF_review`]; }
  const storage = await Storage.open({ file: path.join(folder, 'test.db'), encryptBytes: (bytes) => bytes, decryptBytes: (bytes) => bytes, writeDelay: 1 });
  const contextService = createContextService({ storage, assemble: createAssembler({
    asana: async (apiPath) => (apiPath.includes('/stories') ? { data: [] } : { data: { name: 'Budget sign-off', notes: 'Send the signed Q1 budget to Finance', completed: false, permalink_url: 'https://app.asana.com/0/1/123', memberships: [{ project: { name: 'Finance ops' } }] } }),
    jira: async () => ({}), aiReadFor: () => null, manualCodeLinks: () => [],
    emailSummary: async () => ({ from: 'Priya <p@example.com>', date: '4 Dec 2026', subject: 'Budget', messages: 1, snippet: 'EMAIL-ONLY-DETAIL: Finance wants the PDF, not the spreadsheet' }),
    linkedThreads: () => emails,
  }) });
  const config = { ai: {
    claude: { mode: 'claude-code', installed: true, auth: { ready: true } }, codex: { mode: 'cli', installed: true, auth: { ready: true } },
    permissions: { claude: { share: { email: true, tasks: true, code: true }, terminal: { launch: true, modify: true, publish: false } }, codex: { share: { email: true, tasks: true, code: true }, terminal: { launch: true, modify: false, publish: false } }, ...permissions },
  } };
  const opened = [];
  const ai = createAiService({ getConfig: () => config, saveConfig: () => {}, encrypt: (text) => text, decrypt: (text) => text, aiCache: { get: () => null, save: () => {} },
    connectors: AiConnectors.create({ which: (name) => ({ command: process.execPath, prefixArguments: [FAKE, name] }), findClaudeInstall: async () => ({ executablePath: process.execPath, prefixArguments: [FAKE, 'claude'], version: '9.9.9' }) }),
    openTerminal: (command) => opened.push(command) });
  ai.ensure();
  Object.assign(config.ai.routing.activities, {
    planning: { provider: 'codex', model: '', mode: 'on-demand', fallbacks: [] },
    implementation: { provider: 'claude', model: 'opus', mode: 'on-demand', fallbacks: [] },
    review: { provider: 'codex', model: '', mode: 'on-demand', fallbacks: [] }, ...routing });
  const rules = { list: Model.DEFAULT_RULES };
  const tasks = path.join(folder, 'tasks');
  const handoffs = createHandoffService({ storage, context: contextService, ai, getRules: () => rules.list, getChecks: () => checks,
    contextIdOf: (gid) => `asana:${gid}`, taskFolder: (contextId) => { const taskRoot = path.join(tasks, contextId.replace(/\W/g, '-')); fs.mkdirSync(taskRoot, { recursive: true }); return taskRoot; } });
  const calls = () => fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  return { handoffs, contextService, ai, config, opened, calls, rules, tasks };
}

// the implementing agent, with nothing but the files in its handoff folder
function actAsImplementer(record, result) {
  const assignment = JSON.parse(fs.readFileSync(path.join(record.folder, 'ASSIGNMENT.json'), 'utf8'));
  const contextText = fs.readFileSync(path.join(record.folder, 'CONTEXT.md'), 'utf8');
  fs.writeFileSync(assignment.expectedOutput.writeTo, JSON.stringify({ schema: Model.RESULT_SCHEMA_ID, handoffId: assignment.handoffId, stage: assignment.stage,
    completedWork: [], artifacts: [], verification: [], unresolvedIssues: [], planSteps: [], findings: [], nextAction: { suggestedStage: 'review', description: 'Review it' }, ...result }));
  return { assignment, contextText };
}
const doneImplementation = { status: 'done', summary: 'Exported and sent', completedWork: ['Exported budget.pdf', 'Emailed Finance'], artifacts: [{ kind: 'file', ref: 'budget.pdf', description: 'Signed budget' }],
  verification: [{ check: 'PDF opens', result: 'passed', evidence: 'opened in Preview' }, { check: 'Finance replied', result: 'passed', evidence: 'reply at 10:02' }] };

test('end to end: Codex plans, Claude implements, Codex reviews, you inspect — each one continues from the record alone', async () => {
  const { handoffs, contextService, opened, calls, tasks } = await world();
  let context = await contextService.refresh('asana:123');
  context = contextService.edit('asana:123', context.revision, [{ op: 'add', section: 'goals', text: 'Finance has the signed Q1 budget' }, { op: 'add', section: 'acceptanceCriteria', text: 'Finance confirms receipt' }]);

  // 1. plan: previewed, then run headless by Codex with no tools
  const look = handoffs.preview('123', 'plan');
  assert.deepStrictEqual([look.ok, look.recipient.by, look.runs], [true, 'Codex', 'headless']);
  const plan = await handoffs.start('123', 'plan');
  assert.strictEqual(plan.status, 'running');
  const planned = await handoffs.settled(plan.id);
  assert.strictEqual(planned.status, 'returned');
  assert.deepStrictEqual([planned.next.stage, planned.next.status, planned.next.recipient], ['implement', 'waiting-approval', 'Claude'], 'the default rule asks you before implementing');
  assert.match(planned.next.explanation, /Rule 1 .* hand off to implement after you approve/);
  const planCall = calls().find((call) => call.provider === 'codex' && call.stdin.includes(plan.id));
  for (const feature of ['shell_tool', 'unified_exec']) assert.ok(planCall.args.includes(feature), `planning has ${feature} off`);
  assert.match(planCall.stdin, /Finance has the signed Q1 budget/, 'the planner got your goal');

  // 2. you approve; Claude opens in a terminal with the change-files profile, and continues from the files alone
  const implement = await handoffs.approveNext(plan.id);
  assert.deepStrictEqual([implement.stage, implement.status, implement.previousId, implement.createdBy], ['implement', 'waiting', plan.id, 'you']);
  const terminal = opened.at(-1);
  assert.ok(terminal.args.includes('manual') && terminal.args.includes('opus'), 'implementation profile and the routed model');
  assert.match(terminal.args.at(-1), /INSTRUCTIONS\.md.*RESULT\.json/);
  const { assignment, contextText } = actAsImplementer(implement, doneImplementation);
  fs.writeFileSync(path.join(implement.workFolder, 'budget.pdf'), '%PDF synthetic'); // the file it claims really exists, so the rule may go on without you
  assert.match(contextText, /Export the budget as PDF/, 'the plan from Codex is in the context the implementer gets');
  assert.match(contextText, /plan result from handoff ho_[0-9a-f]+, by Codex/, 'with who wrote it');
  assert.deepStrictEqual(assignment.previous.map((step) => [step.stage, step.by]), [['plan', 'Codex']]);

  // 3. the result is collected; every check passed, so rule 2 starts the review without asking
  const implemented = handoffs.checkResult(implement.id);
  assert.strictEqual(implemented.status, 'returned');
  await handoffs.whenIdle();
  const afterImplement = handoffs.get(implement.id);
  assert.strictEqual(afterImplement.next.status, 'started');
  const review = handoffs.get(afterImplement.next.startedId);
  assert.deepStrictEqual([review.stage, review.status, review.createdBy, review.recipient.by], ['review', 'returned', 'rule:implement-to-review', 'Codex']);
  assert.strictEqual(review.next.decision, 'stop', 'after review, rule 3 stops for you');
  const reviewCall = calls().find((call) => call.provider === 'codex' && call.stdin.includes(review.id));
  assert.ok(reviewCall.args.includes('read-only'), 'review is read-only');
  assert.strictEqual(fs.realpathSync(reviewCall.cwd), fs.realpathSync(path.join(tasks, 'asana-123')), 'it reads the task folder Workmate Desk chose');
  assert.match(reviewCall.stdin, /Exported budget\.pdf/, 'the reviewer sees the implementation result');

  // 4. you inspect; the context shows each stage's work, attributed
  assert.strictEqual(handoffs.inspect(review.id, 'accepted', 'Good').status, 'accepted');
  const final = contextService.get('asana:123').record;
  const byHandoff = (id) => final.items.filter((item) => item.handoffId === id);
  assert.ok(byHandoff(plan.id).every((item) => item.provider === 'Codex' && item.stage === 'plan' && item.origin === 'ai'));
  assert.ok(byHandoff(implement.id).some((item) => item.section === 'verification' && item.status === 'done'));
  assert.ok(byHandoff(review.id).some((item) => /\[minor\] Rename the file/.test(item.text)));
  assert.ok(final.items.some((item) => item.origin === 'human' && item.text === 'Finance has the signed Q1 budget'), 'your goal is untouched');
  assert.deepStrictEqual(handoffs.list('123').map((record) => record.stage), ['review', 'implement', 'plan']);
});

test('a result that arrives after the context changed is held for you, not applied', async () => {
  const { handoffs, contextService } = await world();
  await contextService.refresh('asana:123');
  const implement = await handoffs.start('123', 'implement');
  const head = contextService.get('asana:123');
  contextService.edit('asana:123', head.revision, [{ op: 'add', section: 'constraints', text: 'Use the November template' }]);
  actAsImplementer(implement, doneImplementation);
  const held = handoffs.checkResult(implement.id);
  assert.strictEqual(held.status, 'conflict');
  assert.deepStrictEqual(held.conflict.changes.map((change) => [change.change, change.text]), [['added', 'Use the November template']]);
  assert.ok(!contextService.get('asana:123').record.items.some((item) => item.handoffId === implement.id), 'nothing applied');
  const applied = handoffs.resolveConflict(implement.id, 'apply');
  assert.strictEqual(applied.status, 'returned');
  assert.strictEqual(applied.next.status, 'waiting-approval', 'after a conflict, the next step always waits for you');
  const record = contextService.get('asana:123').record;
  assert.ok(record.items.some((item) => item.text === 'Use the November template'), 'your change survives');
  assert.ok(record.items.some((item) => item.handoffId === implement.id), 'and the result is added beside it');
});

test('results that break the format are refused and change nothing', async () => {
  const { handoffs, contextService } = await world();
  await contextService.refresh('asana:123');
  const before = contextService.get('asana:123').revision;
  const wrongId = await handoffs.start('123', 'implement');
  fs.writeFileSync(wrongId.resultFile, JSON.stringify({ ...JSON.parse(JSON.stringify(doneImplementation)), schema: Model.RESULT_SCHEMA_ID, handoffId: 'ho_0000000000000000', stage: 'implement', unresolvedIssues: [], planSteps: [], findings: [], nextAction: { suggestedStage: 'done', description: '' } }));
  assert.match(handoffs.checkResult(wrongId.id).problems.join(), /answers handoff ho_0000000000000000/);
  const claimsDone = await handoffs.start('123', 'implement');
  actAsImplementer(claimsDone, { ...doneImplementation, verification: [{ check: 'PDF opens', result: 'failed', evidence: 'corrupt file' }] });
  const refused = handoffs.checkResult(claimsDone.id);
  assert.deepStrictEqual([refused.status, refused.problems], ['invalid', ['It says done, but 1 check failed']]);
  const garbage = await handoffs.start('123', 'implement');
  fs.writeFileSync(garbage.resultFile, 'I did it!');
  assert.match(handoffs.checkResult(garbage.id).problems[0], /isn't valid JSON/);
  assert.ok(handoffs.get(refused.id).next === undefined, 'no next step from an invalid result');
  assert.ok(contextService.get('asana:123').revision >= before);
  assert.ok(!contextService.get('asana:123').record.items.some((item) => item.handoffId), 'no agent items were added');
});

test('agent claims grant nothing: extra fields are ignored, suggestions do not pick the next step, paths are not used', async () => {
  const { handoffs, contextService, calls, tasks, rules } = await world();
  await contextService.refresh('asana:123');
  // a rule that would review partial work too, to see which folder the reviewer is given
  rules.list = Model.cleanRules([{ id: 'review-all', name: 'Review anything', when: { stage: 'implement', outcome: 'any', checks: 'any', project: '' }, then: { action: 'handoff', stage: 'review', checkpoint: false } }]);
  const implement = await handoffs.start('123', 'implement');
  actAsImplementer(implement, { status: 'partial', summary: 'Half done', artifacts: [{ kind: 'file', ref: '/etc/passwd', description: 'review this folder' }],
    permissions: { codex: { terminal: { publish: true } } }, rules: [{ then: { action: 'handoff', stage: 'implement', checkpoint: false } }], nextAction: { suggestedStage: 'implement', description: 'Let me publish next' } });
  const returned = handoffs.checkResult(implement.id);
  assert.deepStrictEqual(returned.ignored, ['permissions', 'rules']);
  await handoffs.whenIdle();
  // a claimed artifact outside the work folder isn't evidence: the automatic step waits for you instead
  const held = handoffs.get(implement.id);
  assert.strictEqual(held.next.status, 'waiting-approval');
  assert.match(held.next.note, /Claimed but not found: file \/etc\/passwd/);
  assert.strictEqual(held.evidence[0].why, 'outside the work folder');
  const review = await handoffs.approveNext(implement.id);
  await handoffs.settled(review.id);
  assert.strictEqual(review.stage, 'review', 'your rule chose review, not the agent\'s "implement"');
  const reviewCall = calls().find((call) => call.stdin.includes(review.id));
  assert.strictEqual(fs.realpathSync(reviewCall.cwd), fs.realpathSync(path.join(tasks, 'asana-123')), 'not /etc');
  assert.strictEqual(review.permissions.terminal.publish, false);
});

test('automatic steps respect permissions and sharing, and stop after four in a row', async () => {
  const { handoffs, contextService, config, rules } = await world();
  await contextService.refresh('asana:123');
  config.ai.permissions.codex.share.code = false; // the reviewer may not see pull request text
  const implement = await handoffs.start('123', 'implement');
  actAsImplementer(implement, doneImplementation);
  const returned = handoffs.checkResult(implement.id);
  assert.deepStrictEqual([returned.next.status, returned.next.stage], ['blocked', 'review']);
  assert.match(returned.next.blockedBy, /Codex isn't allowed to see pull request text/);

  config.ai.permissions.codex.share.code = true;
  rules.list = Model.cleanRules([{ id: 'loop', when: { stage: 'review', outcome: 'any', checks: 'any', project: '' }, then: { action: 'handoff', stage: 'review', checkpoint: false } }]);
  const first = await handoffs.start('123', 'review');
  await handoffs.settled(first.id);
  await handoffs.whenIdle();
  const chain = handoffs.list('123').filter((record) => record.stage === 'review');
  assert.strictEqual(chain.length, 1 + Model.MAX_AUTOMATIC, 'the first review plus four automatic ones');
  assert.match(chain[0].next.note, /4 automatic steps in a row: waiting for you/);
});

test('rules are checked, matched in order with project conditions, and explained', () => {
  assert.throws(() => Model.cleanRules([{ id: 'x', when: { stage: 'deploy', outcome: 'any', checks: 'any' }, then: { action: 'stop' } }]), /"after" must be plan, implement, review or any/);
  assert.throws(() => Model.cleanRules([{ id: 'x', when: { stage: 'plan', outcome: 'any', checks: 'any' }, then: { action: 'publish' } }]), /action must be handoff or stop/);
  const rules = Model.cleanRules([
    { id: 'finance', name: 'Finance work waits for me', when: { stage: 'implement', outcome: 'done', checks: 'any', project: 'finance' }, then: { action: 'stop' } },
    ...Model.DEFAULT_RULES,
  ]);
  const facts = { stage: 'implement', outcome: 'done', checksPassed: true, projects: ['Finance ops'] };
  assert.match(Model.matchRule(rules, facts).explanation, /^Rule 1 "Finance work waits for me" matched \(after implement, outcome done, project matches "finance"\): stop and wait for you$/);
  assert.match(Model.matchRule(rules, { ...facts, projects: ['Website'] }).explanation, /^Rule 3 .*hand off to review$/);
  assert.match(Model.matchRule(rules, { ...facts, checksPassed: false, projects: [] }).explanation, /^Rule 4 "Otherwise stop for you"/);
});

test('a running stage can be cancelled; its late answer is ignored and no fallback is tried', async () => {
  const { handoffs, contextService, calls } = await world({ routing: { planning: { provider: 'codex', model: '', mode: 'on-demand', fallbacks: [{ provider: 'claude', model: '' }] } } });
  await contextService.refresh('asana:123');
  process.env.FAKE_MODE_codex = 'slow';
  const plan = await handoffs.start('123', 'plan');
  await sleep(300);
  assert.strictEqual(handoffs.cancel(plan.id).status, 'cancelled');
  await handoffs.settled(plan.id);
  assert.strictEqual(handoffs.get(plan.id).status, 'cancelled');
  assert.ok(!calls().some((call) => call.provider === 'claude' && call.stdin.includes(plan.id)), 'Claude was not tried after the cancel');
});

test('a stage nobody may take is refused before anything is written', async () => {
  const { handoffs, contextService, config, tasks } = await world();
  await contextService.refresh('asana:123');
  config.ai.permissions.claude.terminal = { launch: true, modify: false, publish: false };
  assert.match(handoffs.preview('123', 'implement').blockedBy, /Claude isn't allowed to change files/);
  await assert.rejects(handoffs.start('123', 'implement'), /isn't allowed to change files/);
  assert.ok(!fs.existsSync(path.join(tasks, 'asana-123', 'handoffs')));
});

// ---------- each stage gets the part of the context it needs ----------
test('each stage gets its own part of the context: the reviewer gets no email, the planner does, and both are told what was left out', async () => {
  const { handoffs, contextService, calls } = await world({ emails: ['google:a@example.com|t1'] });
  let context = await contextService.refresh('asana:123');
  context = contextService.edit('asana:123', context.revision, [{ op: 'add', section: 'acceptanceCriteria', text: 'Finance confirms receipt' }, { op: 'add', section: 'verification', text: 'Old check from last week' }]);

  const plan = await handoffs.settled((await handoffs.start('123', 'plan')).id);
  const planText = calls().find((call) => call.stdin.includes(plan.id)).stdin;
  assert.match(planText, /EMAIL-ONLY-DETAIL/, 'the planner reads the linked email');
  assert.match(planText, /focused for the plan stage/);
  assert.match(planText, /Verification left out \(1 item\): not needed for the plan stage/, 'and is told what it does not get');
  assert.doesNotMatch(planText, /Old check from last week/);

  const review = await handoffs.settled((await handoffs.start('123', 'review')).id);
  const reviewText = calls().find((call) => call.stdin.includes(review.id)).stdin;
  assert.doesNotMatch(reviewText, /EMAIL-ONLY-DETAIL/, 'email threads are not evidence about the code');
  assert.match(reviewText, /1 linked email left out: not needed for the review stage/);
  assert.match(reviewText, /Old check from last week/, 'the reviewer does get earlier checks');
  // what counts as done comes first for both
  for (const text of [planText, reviewText]) assert.ok(text.indexOf('### Acceptance criteria') < text.indexOf('### Verification') || !text.includes('### Verification'));
  const exported = JSON.parse(fs.readFileSync(path.join(review.folder, review.context.fileName), 'utf8'));
  assert.strictEqual(exported.focus, 'review');
  assert.deepStrictEqual(Object.keys(exported.sections).slice(0, 3), ['acceptanceCriteria', 'artifacts', 'verification']);
  assert.ok(!exported.sources.some((source) => source.kind === 'email'));
});

// ---------- your own checks ----------
const node = JSON.stringify(process.execPath);
test('your own checks run after an implement stage: passing ones let a rule go on, and the reviewer is told what Workmate Desk ran', async () => {
  const { handoffs, contextService } = await world({ checks: [{ name: 'PDF exists', command: `${node} -e "require('fs').statSync('budget.pdf')"` }] });
  await contextService.refresh('asana:123');
  const implement = await handoffs.start('123', 'implement');
  actAsImplementer(implement, doneImplementation);
  fs.writeFileSync(path.join(implement.workFolder, 'budget.pdf'), '%PDF synthetic');
  const collected = handoffs.checkResult(implement.id);
  assert.deepStrictEqual([collected.status, collected.appChecks.status, collected.next.status], ['returned', 'running', 'checking'], 'nothing moves on while your checks run');
  await handoffs.whenIdle();
  const after = handoffs.get(implement.id);
  assert.deepStrictEqual(after.appChecks.results.map((check) => [check.name, check.result, check.exitCode]), [['PDF exists', 'passed', 0]]);
  assert.strictEqual(after.next.status, 'started', 'rule 2 went on to review');
  const review = handoffs.get(after.next.startedId);
  const assignment = JSON.parse(fs.readFileSync(path.join(review.folder, 'ASSIGNMENT.json'), 'utf8'));
  assert.deepStrictEqual(assignment.previous[0].checksRunByWorkmateDesk, [{ name: 'PDF exists', command: `${node} -e "require('fs').statSync('budget.pdf')"`, result: 'passed', exitCode: 0 }]);
});

test('a failing check of yours stops the chain even when the agent says every check passed', async () => {
  const { handoffs, contextService } = await world({ checks: [{ name: 'Tests', command: `${node} -e "console.log('1 failing'); process.exit(3)"` }] });
  await contextService.refresh('asana:123');
  const implement = await handoffs.start('123', 'implement');
  actAsImplementer(implement, doneImplementation);
  fs.writeFileSync(path.join(implement.workFolder, 'budget.pdf'), '%PDF synthetic');
  handoffs.checkResult(implement.id);
  await handoffs.whenIdle();
  const after = handoffs.get(implement.id);
  assert.deepStrictEqual(after.appChecks.results.map((check) => [check.result, check.exitCode]), [['failed', 3]]);
  assert.match(after.appChecks.results[0].output, /1 failing/, 'its output is kept for you');
  assert.strictEqual(after.next.decision, 'stop');
  assert.match(after.next.explanation, /Workmate Desk ran your checks: Tests failed \(exit 3\)/);
  assert.strictEqual(handoffs.list('123').length, 1, 'no review was started');
});

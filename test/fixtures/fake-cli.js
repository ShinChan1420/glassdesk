// A stand-in for the claude, codex and copilot CLIs, run as: node fake-cli.js <provider> <their arguments...>
// Behaviour comes from the environment so each test can set it: FAKE_MODE_<provider> = ok | signedout | quota | slow | garbage
// Every call is appended to FAKE_LOG as one JSON line ({ provider, args, stdin }) so tests can check flags.
const fs = require('fs');

const [provider, ...args] = process.argv.slice(2);
const mode = process.env[`FAKE_MODE_${provider}`] || 'ok';
const analysis = { summary: 'Asks for the budget', urgency: 'high', urgency_reason: 'Due soon', action_needed: 'Reply with the budget',
  suggestions: [{ task_gid: '1', confidence: 'high', reason: 'Same budget' }, { task_gid: '999', confidence: 'low', reason: 'Made up' }], new_task: { suggested: false, name: '' } };

let stdin = '';
process.stdin.on('data', (chunk) => { stdin += chunk; });
process.stdin.on('end', main);
if (process.stdin.isTTY) main();

// A handoff request (lib/handoff-*.js): answer with FAKE_HANDOFF_<stage> (a JSON template) or a default result,
// stamped with the handoff id and stage from the assignment it was given.
function handoffResult(input) {
  const id = (input.match(/"handoffId":\s*"(ho_[0-9a-f]+)"/) || [])[1];
  const stage = (input.match(/"stage":\s*"(plan|implement|review)"/) || [])[1];
  if (!id || !stage) return null;
  const defaults = {
    plan: { status: 'done', summary: 'Two steps', planSteps: [{ step: 'Export the budget as PDF', acceptance: 'PDF opens' }, { step: 'Send it to Finance', acceptance: 'Finance replied' }] },
    review: { status: 'done', summary: 'Looks right', findings: [{ severity: 'minor', description: 'Rename the file', location: 'budget.pdf' }], verification: [{ check: 'git diff reviewed', result: 'passed', evidence: '1 file changed' }] },
  };
  const template = process.env[`FAKE_HANDOFF_${stage}`] ? JSON.parse(process.env[`FAKE_HANDOFF_${stage}`]) : defaults[stage] || {};
  return { schema: 'workmate.handoff-result/1', completedWork: [], artifacts: [], verification: [], unresolvedIssues: [], planSteps: [], findings: [], nextAction: { suggestedStage: 'human', description: '' }, summary: '', status: 'done', ...template, handoffId: id, stage };
}

function main() {
  if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ provider, args, cwd: process.cwd(), stdin: stdin.slice(0, 20000) }) + '\n');
  if (args[0] === '--version') return done(0, provider === 'claude' ? '9.9.9 (Claude Code)' : '1.2.3');
  if (mode === 'slow') return setTimeout(() => done(0, '{}'), 30000);
  if (mode === 'quota') return done(1, '', 'Error: usage limit reached, try again later');
  const signedOut = mode === 'signedout';

  if (provider === 'claude') {
    if (args[0] === 'auth') return done(0, JSON.stringify({ loggedIn: !signedOut, authMethod: 'claude.ai' }));
    if (signedOut) return done(1, JSON.stringify({ is_error: true, result: 'Not logged in. Please run /login' }));
    if (mode === 'garbage') return done(0, JSON.stringify({ is_error: false, result: 'no json here' }));
    return done(0, JSON.stringify({ is_error: false, result: '', structured_output: handoffResult(stdin) || analysis }));
  }
  if (provider === 'codex') {
    if (args[0] === 'login') return signedOut ? done(1, '', 'Not logged in') : done(0, 'Logged in using ChatGPT');
    if (signedOut) return done(1, '', 'Error: not logged in. Run codex login');
    const answerFile = args[args.indexOf('-o') + 1];
    fs.writeFileSync(answerFile, mode === 'garbage' ? '{"summary": 3}' : JSON.stringify(handoffResult(stdin) || analysis));
    return done(0, '');
  }
  if (provider === 'copilot') {
    if (signedOut) return done(1, '', 'Error: No authentication information found. Please run copilot login');
    if (/single word OK/.test(stdin)) return done(0, 'OK');
    return done(0, mode === 'garbage' ? 'Sorry, I cannot help with that.' : `Here you go:\n${JSON.stringify(handoffResult(stdin) || analysis)}\n`);
  }
  done(2, '', `unknown provider ${provider}`);
}

function done(code, out, error = '') {
  if (out) process.stdout.write(out);
  if (error) process.stderr.write(error);
  process.exit(code);
}

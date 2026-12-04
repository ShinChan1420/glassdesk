// Completion records: what a finished run (or the handoff it started) produced, in a form the next step can trust.
//
// Workmate Desk writes the record from its own data: which run, its parent, the context revision the agent was given,
// and whether the context moved on since. What the agent reported (status, artifacts, checks, issues) is kept apart
// as claims. Workmate Desk then checks what it can without running anything an agent named:
//   file      exists inside the work folder (never outside it), with its size and SHA-256
//   commit    exists in the work folder's git repository
//   branch    exists there
//   anything else (a pull request, "other") can't be checked here and stays a claim
// A check the agent says passed is a claim too: Workmate Desk doesn't run commands from an agent's result.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { SAFE } = require('./git-evidence');

const SCHEMA = 'workmate.completion/1';
const MAX_FILE_HASH = 50 * 1024 * 1024;

// the real checks; tests pass their own
const git = (folder, args) => new Promise((resolve) => execFile('git', ['-C', folder, ...SAFE, ...args], { timeout: 10000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } }, (error) => resolve(!error)));
const defaultChecks = {
  async file(folder, ref) {
    const root = fs.realpathSync(folder);
    const target = path.resolve(root, ref);
    if (target !== root && !target.startsWith(root + path.sep)) return { found: false, why: 'outside the work folder' };
    let real;
    try { real = fs.realpathSync(target); } catch { return { found: false, why: 'not there' }; }
    if (real !== root && !real.startsWith(root + path.sep)) return { found: false, why: 'a link to outside the work folder' };
    const stat = fs.statSync(real);
    if (!stat.isFile()) return { found: false, why: 'not a file' };
    const sha256 = stat.size <= MAX_FILE_HASH ? crypto.createHash('sha256').update(fs.readFileSync(real)).digest('hex') : null;
    return { found: true, size: stat.size, sha256 };
  },
  commit: async (folder, ref) => (/^[0-9a-f]{7,40}$/i.test(ref) && await git(folder, ['cat-file', '-e', `${ref}^{commit}`]) ? { found: true } : { found: false, why: 'no such commit here' }),
  branch: async (folder, ref) => (/^[\w./-]{1,200}$/.test(ref) && !ref.includes('..') && await git(folder, ['rev-parse', '--verify', '--quiet', `refs/heads/${ref}`]) ? { found: true } : { found: false, why: 'no such branch here' }),
};

// claims -> each artifact with what Workmate Desk found
async function verifyArtifacts(artifacts, folder, checks = defaultChecks) {
  const out = [];
  for (const artifact of artifacts) {
    const check = checks[artifact.kind];
    if (!check || !folder) { out.push({ kind: artifact.kind, ref: artifact.ref, verified: null, why: check ? 'no work folder' : 'can\'t be checked here' }); continue; }
    let found;
    try { found = await check(folder, artifact.ref); } catch (error) { found = { found: false, why: error.message }; }
    out.push({ kind: artifact.kind, ref: artifact.ref, verified: !!found.found, ...(found.found ? { size: found.size, sha256: found.sha256 } : { why: found.why }) });
  }
  return out;
}

// What a record allows next. evidence 'verified': every checkable artifact is there, at least one was checked, and
// no check is claimed failed. The agent's status is a claim; a held, failed or rejected record allows nothing.
function assess(record) {
  if (record.status !== 'returned') return { verified: false, why: record.reason || `the work ${record.status}` };
  if (record.stale) return { verified: false, why: 'the context changed while it worked' };
  const checked = record.artifacts.filter((artifact) => artifact.verified !== null);
  const missing = checked.filter((artifact) => !artifact.verified);
  if (missing.length) return { verified: false, why: `${missing.length} claimed artifact${missing.length > 1 ? 's' : ''} not found (${missing.map((artifact) => `${artifact.kind} ${artifact.ref}`).join(', ').slice(0, 200)})` };
  if (record.claims.checks.some((check) => check.result === 'failed')) return { verified: false, why: 'a check it ran failed' };
  if (record.claims.status !== 'done') return { verified: false, why: `it reported ${record.claims.status}` };
  if (!checked.length && record.requiresArtifacts) return { verified: false, why: 'nothing it produced could be checked' };
  return { verified: true, why: checked.length ? `${checked.length} artifact${checked.length > 1 ? 's' : ''} checked` : 'nothing to check' };
}

// a run that finished on its own (no handoff): Workmate Desk did the work, so there are no agent claims
const fromRun = (run) => ({ schema: SCHEMA, runId: run.id, parentRunId: run.parentRunId || null, automationId: run.automationId, version: run.version, status: 'returned', stale: false, contextRevision: null,
  claims: { status: 'done', summary: run.answer?.summary || '', checks: [], issues: [] }, artifacts: [], requiresArtifacts: false, at: run.finishedAt || run.updatedAt });

// a handoff a run started, when it comes back. Only known fields are copied: an agent can't add any.
async function fromHandoff(run, handoff, { stale = false, checks = defaultChecks, now = Date.now() } = {}) {
  const result = handoff.result || null;
  const status = ['returned', 'accepted'].includes(handoff.status) ? 'returned' : handoff.status === 'conflict' ? 'held' : handoff.status;
  const text = (value, max) => String(value ?? '').slice(0, max);
  const claims = result ? {
    status: result.status, summary: text(result.summary, 2000),
    checks: result.verification.map((check) => ({ check: text(check.check, 500), result: check.result, evidence: text(check.evidence, 1000) })),
    issues: result.unresolvedIssues.map((issue) => text(issue, 1000)),
  } : { status: 'none', summary: '', checks: [], issues: [] };
  const artifacts = result ? await verifyArtifacts(result.artifacts, handoff.workFolder, checks) : [];
  return { schema: SCHEMA, runId: run.id, parentRunId: run.parentRunId || null, automationId: run.automationId, version: run.version, handoffId: handoff.id, stage: handoff.stage,
    status, reason: status === 'held' ? 'the context changed while it worked; you decide whether it counts' : handoff.status === 'rejected' ? 'you rejected it' : handoff.error || (handoff.problems || []).join('; ') || '',
    stale: stale || status === 'held', contextRevision: handoff.context?.revision ?? null, appliedRevision: handoff.appliedRevision ?? null,
    claims, artifacts, requiresArtifacts: handoff.stage === 'implement', at: now };
}

module.exports = { SCHEMA, verifyArtifacts, assess, fromRun, fromHandoff, defaultChecks };

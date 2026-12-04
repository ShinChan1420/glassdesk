// New mail and pull request / pipeline changes as automation events (lib/automation-events.js checks them again).
// Nothing is sent unless an automation that is on listens for that kind of event.
import { state, api } from '../models/core';

let listening = { at: 0, types: new Set() };
async function wanted() {
  if (!api?.automationListening) return new Set();
  if (Date.now() - listening.at > 60000) { try { listening = { at: Date.now(), types: new Set(await api.automationListening()) }; } catch { listening = { at: Date.now(), types: new Set() }; } }
  return listening.types;
}
// a definition changed: ask again on the next refresh
if (typeof window !== 'undefined' && api?.onAutomationChanged) api.onAutomationChanged((change) => { if (change.kind !== 'run') listening.at = 0; });

const send = (events) => (events.length ? api.automationEvents(events.slice(0, 200)).catch(() => null) : null);

// after every inbox refresh: each thread's newest message (the main process keeps a cursor per account, so only
// mail newer than what it has seen counts, and the first refresh only records where the inbox is)
export async function mailEvents(emails) {
  if (!(await wanted()).has('mail.received')) return;
  send(emails.slice(0, 200).map((email) => ({
    type: 'mail.received', stream: `mail:${email.accountId}`, position: +email.date, sourceId: email.key, revision: String(email.id),
    data: { from: email.from, subject: email.subject, snippet: email.snippet, account: email.mailbox, threadKey: email.key, urgency: email.level || '', tasks: state.links?.[email.key] || [] },
  })));
}

// after every Code refresh: the changes noticeChanges found (isNew, beforeStatus, beforeReviewers)
const PR_STATUS = { Merged: 'pr.merged', Closed: 'pr.closed', 'Changes requested': 'pr.changes_requested', Approved: 'pr.approved' };
const RUN_STATUS = { Failed: 'run.failed', Succeeded: 'run.succeeded' };
export async function codeEvents(changes, linkedGids) {
  const types = await wanted();
  if (!types.size) return;
  const events = [];
  for (const { item, isNew, beforeStatus, beforeReviewers } of changes) {
    const kinds = [];
    if (item.kind === 'pr') {
      if (isNew) kinds.push('pr.opened');
      else if (beforeStatus !== item.status && PR_STATUS[item.status]) kinds.push(PR_STATUS[item.status]);
      if (!isNew && beforeReviewers !== undefined && item.reviewers.length > +beforeReviewers) kinds.push('pr.reviewers_added');
    }
    if (item.kind === 'run' && beforeStatus !== item.status && RUN_STATUS[item.status]) kinds.push(RUN_STATUS[item.status]);
    for (const type of kinds.filter((kind) => types.has(kind))) {
      events.push({ type, stream: `code:${item.host}`, position: Date.parse(item.updated) || Date.now(), sourceId: item.id, revision: `${item.status}|${item.updated || ''}|${item.reviewers?.length ?? ''}`,
        data: { host: item.host, kind: item.kind, repo: item.repo, number: String(item.number ?? ''), title: item.title, status: item.status, previousStatus: beforeStatus || '', url: item.url, author: item.author || '', branch: item.branch || '', tasks: linkedGids(item) } });
    }
  }
  send(events);
}

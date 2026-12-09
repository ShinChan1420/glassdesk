const assert = require('assert');
const Sources = require('./sources');
const Urgency = require('./urgency');

const gmailWorkAccount = { id: 'google:ann@acme.com', provider: 'google', email: 'ann@acme.com' };
const gmailHomeAccount = { id: 'google:ann@home.org', provider: 'google', email: 'ann@home.org' };
const outlook = { id: 'microsoft:ann@acme.onmicrosoft.com', provider: 'microsoft', email: 'ann@acme.onmicrosoft.com' };

// the same Gmail thread id in two mailboxes stays two emails
const rawMessage = { id: 'm1', threadId: 't1', internalDate: '1700000000000', snippet: 'Hi &amp; bye', labelIds: ['UNREAD'],
  payload: { headers: [{ name: 'From', value: 'Bo Li <BO@x.io>' }, { name: 'Subject', value: 'Budget' }] } };
const workEmail = Sources.gmailEmail(gmailWorkAccount, rawMessage, (text) => text.replace('&amp;', '&'));
const homeEmail = Sources.gmailEmail(gmailHomeAccount, rawMessage);
assert.notStrictEqual(workEmail.key, homeEmail.key);
assert.strictEqual(workEmail.key, 'google:ann@acme.com|t1');
assert.strictEqual(workEmail.accountId, gmailWorkAccount.id);
assert.strictEqual(workEmail.fromAddress, 'bo@x.io');
assert.strictEqual(workEmail.fromName, 'Bo Li');
assert.strictEqual(workEmail.snippet, 'Hi & bye');
assert.ok(workEmail.webUrl.includes('authuser=ann%40acme.com') && workEmail.webUrl.endsWith('#all/t1'));

// Outlook: conversation id is the thread, flags become the labels the scorer knows
const outlookEmail = Sources.outlookEmail(outlook, {
  id: 'AAMk1', conversationId: 'AAQk9', subject: 'URGENT: invoice', receivedDateTime: '2026-11-10T08:00:00Z', bodyPreview: 'pay today',
  from: { emailAddress: { name: 'Cy', address: 'Cy@Vendor.com' } }, isRead: false, importance: 'high', flag: { flagStatus: 'flagged' },
  inferenceClassification: 'focused', webLink: 'https://outlook.office365.com/owa/?ItemID=AAMk1',
});
assert.strictEqual(outlookEmail.key, `${outlook.id}|AAQk9`);
assert.strictEqual(outlookEmail.provider, 'microsoft');
assert.strictEqual(outlookEmail.mailbox, outlook.email);
assert.strictEqual(outlookEmail.fromAddress, 'cy@vendor.com');
assert.strictEqual(outlookEmail.fromName, 'Cy');
assert.deepStrictEqual(outlookEmail.labelIds, ['UNREAD', 'IMPORTANT', 'STARRED']);
assert.strictEqual(Urgency.scoreEmail(outlookEmail, { now: new Date('2026-11-10T09:00:00Z') }).level, 'urgent');
assert.deepStrictEqual(Sources.outlookLabels({ isRead: true, inferenceClassification: 'other' }), ['CATEGORY_PROMOTIONS']);
// no sender (drafts, some system mail) doesn't break parsing
assert.strictEqual(Sources.outlookEmail(outlook, { id: 'x', conversationId: 'c', receivedDateTime: '2026-11-10T08:00:00Z', isRead: true }).fromAddress, '');

// Jira issue in task shape: urgency and calendar read due_on like an Asana task
const jiraTask = Sources.jiraTask('https://acme.atlassian.net', {
  key: 'OPS-12', fields: { summary: 'Fix login', duedate: '2026-11-10', updated: '2026-11-09T10:00:00.000+0000',
    project: { key: 'OPS', name: 'Operations' }, status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } }, assignee: { displayName: 'Ann' } },
});
assert.strictEqual(jiraTask.gid, 'jira:OPS-12');
assert.strictEqual(jiraTask.name, 'OPS-12 Fix login');
assert.strictEqual(jiraTask.permalink_url, 'https://acme.atlassian.net/browse/OPS-12');
assert.deepStrictEqual(jiraTask.projects, [{ gid: 'jira:OPS', name: 'Operations' }]);
assert.strictEqual(jiraTask.statusCat, 'indeterminate');
assert.strictEqual(Urgency.taskSignal(jiraTask, new Set(), new Date('2026-11-10T09:00:00')).why, 'Due today');
assert.strictEqual(Urgency.matchTasks({ subject: 'Re: [OPS-12] portal', snippet: '' }, [jiraTask]).length, 1);
assert.strictEqual(Urgency.matchTasks({ subject: 'Re: OPS-123 portal', snippet: '' }, [jiraTask]).length, 0);

// ADF comment: one paragraph per non-empty line
assert.deepStrictEqual(Sources.toAtlassianDocument('one\n\n two\r\n').content.map((paragraph) => paragraph.content[0].text), ['one', ' two']);

// SOQL literals can't be broken out of; LIKE wildcards are literal
assert.strictEqual(Sources.soql("O'Brien\\"), "O\\'Brien\\\\");
assert.strictEqual(Sources.soql("x' OR Name LIKE '%"), "x\\' OR Name LIKE \\'%");
assert.strictEqual(Sources.soqlLike('50%_off'), '50\\%\\_off');
assert.ok(Sources.isSalesforceId('500Hs00001XyZab') && Sources.isSalesforceId('500Hs00001XyZabAAA'));
assert.ok(!Sources.isSalesforceId("500' OR Id != '") && !Sources.isSalesforceId('500Hs00001XyZa') && !Sources.isSalesforceId(''));

// task references: Jira keys, both Asana link styles and Azure Boards mentions, each once
assert.deepStrictEqual(Sources.linkedRefs('ABC-12 fix feature/ABC-12-login https://app.asana.com/0/111/222 https://app.asana.com/1/9/project/8/task/333 AB#45').sort(),
  ['222', '333', 'azure:45', 'jira:ABC-12'].sort());

// a review asked of you outranks draft and approval; merged and closed outrank everything
assert.strictEqual(Sources.pullRequestStatus({ reviewRequested: true, draft: true, approved: true }), 'Review requested');
assert.strictEqual(Sources.pullRequestStatus({ merged: true, reviewRequested: true }), 'Merged');
assert.strictEqual(Sources.pullRequestStatus({ changesRequested: true, checksFailing: true }), 'Changes requested');
assert.strictEqual(Sources.pullRequestStatus({}), 'Open');

const githubPr = Sources.githubPullRequest({ number: 7, title: 'PROJ-3 Add login', url: 'u', state: 'OPEN', isDraft: false, merged: false, updatedAt: '2026-12-01T00:00:00Z', headRefName: 'b',
  reviewDecision: 'APPROVED', repository: { nameWithOwner: 'acme/web' }, comments: { totalCount: 2 }, reviews: { totalCount: 1 }, commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] } }, false);
assert.strictEqual(githubPr.status, 'Checks failing');
assert.strictEqual(githubPr.comments, 3);
assert.deepStrictEqual(githubPr.links, ['jira:PROJ-3']);

assert.strictEqual(Sources.githubRun({ id: 1, run_number: 4, name: 'CI', status: 'completed', conclusion: 'timed_out' }).status, 'Failed');
assert.strictEqual(Sources.githubRun({ id: 1, run_number: 4, name: 'CI', status: 'in_progress' }).status, 'Running');

const bitbucketPr = Sources.bitbucketPullRequest({ id: 3, title: 't', state: 'OPEN', destination: { repository: { full_name: 'ws/repo' } },
  participants: [{ role: 'REVIEWER', approved: false, state: null, user: { uuid: '{me}' } }] }, '{me}');
assert.strictEqual(bitbucketPr.status, 'Review requested');
assert.strictEqual(Sources.bitbucketPipeline({ build_number: 9, state: { name: 'COMPLETED', result: { name: 'ERROR' } } }, 'ws/repo').status, 'Failed');

// Azure votes: 0 is "not voted yet", negative is waiting on the author or rejected
const azurePr = Sources.azurePullRequest({ pullRequestId: 5, title: 't', status: 'active', repository: { name: 'r', id: 'rid', project: { name: 'P' } },
  reviewers: [{ id: 'ME', vote: 0 }, { id: 'x', vote: -5 }] }, 'org', 'me');
assert.strictEqual(azurePr.status, 'Review requested');
assert.ok(azurePr.url.endsWith('/org/P/_git/r/pullrequest/5'));
assert.strictEqual(Sources.azureBuild({ id: 1, status: 'completed', result: 'partiallySucceeded' }).status, 'Succeeded');
assert.strictEqual(Sources.azureWorkItem({ id: 45, fields: { 'System.Title': 'x', 'System.State': 'Active', 'System.TeamProject': 'P' } }, 'org').id, 'azure:45');

// reviewers: a review beats a pending request from the same person
const reviewedPr = Sources.githubPullRequest({ number: 8, title: 't', url: 'u', state: 'OPEN', repository: { nameWithOwner: 'a/b' }, createdAt: '2026-12-01T00:00:00Z', baseRefName: 'main',
  latestReviews: { nodes: [{ author: { login: 'ann' }, state: 'APPROVED' }] }, reviewRequests: { nodes: [{ requestedReviewer: { login: 'ann' } }, { requestedReviewer: { login: 'bo' } }] },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] } }, false);
assert.deepStrictEqual(reviewedPr.reviewers, [{ name: 'ann', state: 'approved' }, { name: 'bo', state: 'pending' }]);
assert.strictEqual(reviewedPr.checks, 'passed');
assert.strictEqual(reviewedPr.target, 'main');
assert.deepStrictEqual(Sources.bitbucketPullRequest({ id: 4, title: 't', state: 'OPEN', destination: { repository: { full_name: 'w/r' }, branch: { name: 'master' } },
  participants: [{ role: 'REVIEWER', approved: false, state: 'changes_requested', user: { uuid: '{x}', display_name: 'Mo' } }] }, '{me}').reviewers, [{ name: 'Mo', state: 'changes' }]);

// a failing Bitbucket build makes the status Checks failing; mine comes from the author
const failing = Sources.bitbucketPullRequest({ id: 5, title: 't', state: 'OPEN', author: { uuid: '{me}' }, destination: { repository: { full_name: 'w/r' } }, participants: [] }, '{me}', ['SUCCESSFUL', 'FAILED']);
assert.strictEqual(failing.checks, 'failed');
assert.strictEqual(failing.status, 'Checks failing');
assert.strictEqual(failing.mine, true);
assert.strictEqual(Sources.githubPullRequest({ number: 1, title: 't', url: 'u', state: 'OPEN', repository: { nameWithOwner: 'a/b' }, author: { login: 'Ann' } }, false, 'ann').mine, true);

// status comments: placeholders fill in, unknown ones stay, links become real links and text is escaped
const filled = Sources.fillTemplate('[{pr}]({link}) is merged to {branch}. {nope}', { pr: 'PR #3', link: 'https://x.io/pr/3', branch: 'main' });
assert.strictEqual(filled, '[PR #3](https://x.io/pr/3) is merged to main. {nope}');
assert.strictEqual(Sources.asanaHtml('[PR #3](https://x.io/pr/3) is <done> & merged'), '<body><a href="https://x.io/pr/3">PR #3</a> is &lt;done&gt; &amp; merged</body>');
assert.deepStrictEqual(Sources.atlassianWithLinks('See [PR](https://x.io/1).').content[0].content,
  [{ type: 'text', text: 'See ' }, { type: 'text', text: 'PR', marks: [{ type: 'link', attrs: { href: 'https://x.io/1' } }] }, { type: 'text', text: '.' }]);

// every one of 250 sources is checked, even though the list is re-read every 30 minutes and a refresh comes every 3
const sources = Array.from({ length: 250 }, (_, index) => `repo-${index}`), checked = new Set();
const sweep = { all: [], next: 0, listedAt: 0 };
for (let now = 0; now < 5 * 3600000; now += 180000) {
  if (Sources.needsRelist(sweep, now, 1800000)) { sweep.all = sources; sweep.listedAt = now; }
  const { batch, next } = Sources.nextBatch(sweep.all, sweep.next, 10);
  batch.forEach((source) => checked.add(source)); sweep.next = next;
}
assert.strictEqual(checked.size, 250);
assert.deepStrictEqual(Sources.nextBatch(['a', 'b', 'c'], 5, 2), { batch: ['a', 'b'], next: 2 });

console.log('sources tests passed');

// an Outlook calendar event reads like a Google Calendar one: times in UTC, all-day as dates, your answer on "self"
{
  const timed = Sources.outlookEvent(outlook, {
    id: 'AAMk1', subject: 'Budget review', bodyPreview: 'Agenda', isAllDay: false, isCancelled: false, seriesMasterId: 'SER1', webLink: 'https://outlook.office365.com/owa/?itemid=AAMk1',
    start: { dateTime: '2026-12-08T09:30:00.0000000', timeZone: 'UTC' }, end: { dateTime: '2026-12-08T10:00:00.0000000', timeZone: 'UTC' },
    location: { displayName: 'Room 4' }, onlineMeeting: { joinUrl: 'https://teams.microsoft.com/l/meetup-join/x' },
    organizer: { emailAddress: { name: 'Priya', address: 'Priya@acme.com' } },
    attendees: [{ emailAddress: { name: 'Ann', address: 'ANN@acme.onmicrosoft.com' }, status: { response: 'none' } }, { emailAddress: { name: 'Bo', address: 'bo@acme.com' }, status: { response: 'accepted' } }],
    responseStatus: { response: 'declined' },
  });
  assert.strictEqual(timed.id, 'outlook:AAMk1');
  assert.strictEqual(timed.summary, 'Budget review');
  assert.strictEqual(timed.start.dateTime, '2026-12-08T09:30:00.000Z');
  assert.strictEqual(new Date(timed.end.dateTime).toISOString(), '2026-12-08T10:00:00.000Z');
  assert.strictEqual(timed.recurringEventId, 'outlook:SER1', 'an occurrence of a series counts as routine');
  assert.strictEqual(timed.hangoutLink, 'https://teams.microsoft.com/l/meetup-join/x');
  assert.strictEqual(timed.location, 'Room 4');
  assert.deepStrictEqual(timed.attendees.map((attendee) => [attendee.email, attendee.self, attendee.responseStatus]),
    [['priya@acme.com', false, 'accepted'], ['ann@acme.onmicrosoft.com', true, 'declined'], ['bo@acme.com', false, 'accepted']], 'organizer counts as an attendee; your own answer is on self');

  const allDay = Sources.outlookEvent(outlook, { id: 'AAMk2', subject: 'Offsite', isAllDay: true, start: { dateTime: '2026-12-10T00:00:00.0000000' }, end: { dateTime: '2026-12-12T00:00:00.0000000' }, responseStatus: { response: 'organizer' } });
  assert.deepStrictEqual([allDay.start, allDay.end], [{ date: '2026-12-10' }, { date: '2026-12-12' }], 'all day: dates, end exclusive like Google');
  assert.deepStrictEqual(allDay.attendees, [], 'an event with only you has no attendee list');
  assert.ok(!('recurringEventId' in allDay) && !('hangoutLink' in allDay));
  assert.strictEqual(Sources.outlookEvent(outlook, { id: 'x', isCancelled: true, start: {}, end: {} }).status, 'cancelled');
}

// a monday.com item: the due-date column wins over other dates; a done status is flagged
const mondayItem = Sources.mondayTask({ id: 10, name: 'Launch', url: 'https://x.monday.com/boards/10' }, { id: '501', name: 'Approve budget', column_values: [
  { id: 'status', type: 'status', label: 'Done', is_done: true }, { id: 'd1', type: 'date', date: '2026-12-01', column: { title: 'Start' } }, { id: 'd2', type: 'date', date: '2026-12-11', column: { title: 'Due date' } }] });
assert.strictEqual(mondayItem.gid, 'monday:501');
assert.strictEqual(mondayItem.due_on, '2026-12-11');
assert.strictEqual(mondayItem.done, true);
assert.strictEqual(mondayItem.statusColumn, 'status');
assert.strictEqual(mondayItem.permalink_url, 'https://x.monday.com/boards/10/pulses/501');

const githubOpen = { ...Sources.githubIssue({ number: 7, title: 'Fix login', url: 'u', state: 'OPEN', updatedAt: '2026-12-01T00:00:00Z', repository: { nameWithOwner: 'acme/web' }, milestone: { dueOn: '2026-12-12T08:00:00Z' }, labels: { nodes: [{ name: 'bug' }, { name: 'P1' }] } }), mine: true };
const workItem = { ...Sources.azureWorkItem({ id: 42, fields: { 'System.Title': 'Ship it', 'System.State': 'Active', 'System.WorkItemType': 'Bug', 'System.TeamProject': 'Ops', 'Microsoft.VSTS.Common.Priority': 2 } }, 'org'), mine: true };
const closedItem = { ...workItem, id: 'azure:43', status: 'Closed' };
const [githubTask, azureTask, ...others] = Sources.issueTasks([githubOpen, workItem, closedItem, { ...workItem, id: 'azure:44', done: true }]);
assert.strictEqual(others.length, 0);
assert.strictEqual(githubTask.gid, 'github:issue:acme/web#7');
assert.strictEqual(githubTask.priority, 'High');
assert.strictEqual(githubTask.due_on, '2026-12-12');
assert.strictEqual(azureTask.name, 'Bug 42 Ship it');
assert.strictEqual(azureTask.priority, 'High');
assert.strictEqual(azureTask.source, 'azure');
console.log('issue task tests passed');

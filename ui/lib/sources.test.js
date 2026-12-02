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

console.log('sources tests passed');

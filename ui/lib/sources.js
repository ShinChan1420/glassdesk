// Pure normalizers that turn Gmail, Outlook and Jira data into the shapes the app already uses.
// Shared by the renderer (window.Sources) and the node test.
(function (root) {
  // Thread ids are only unique inside one mailbox, so every mail key carries its account.
  const mailKey = (accountId, threadId) => `${accountId}|${threadId}`;
  const addressOf = (from) => ((from.match(/<([^>]+)>/) || [, from])[1] || '').trim().toLowerCase();
  const nameOf = (from) => from.replace(/<[^>]+>/, '').replace(/"/g, '').trim() || addressOf(from);
  const header = (message, name) => message.payload?.headers?.find((headerEntry) => headerEntry.name.toLowerCase() === name.toLowerCase())?.value || '';

  function email(account, fields) {
    return { ...fields, accountId: account.id, provider: account.provider, mailbox: account.email, key: mailKey(account.id, fields.threadId), fromAddress: addressOf(fields.from), fromName: nameOf(fields.from) };
  }

  function gmailEmail(account, message, decode = (text) => text) {
    return email(account, {
      id: message.id, threadId: message.threadId, from: header(message, 'From'), subject: header(message, 'Subject') || '(no subject)',
      date: new Date(+message.internalDate), snippet: decode(message.snippet), labelIds: message.labelIds || [],
      webUrl: `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(account.email)}#all/${message.threadId}`,
    });
  }

  const addressLine = (recipient) => (recipient?.emailAddress ? `${recipient.emailAddress.name ? `"${recipient.emailAddress.name}" ` : ''}<${recipient.emailAddress.address || ''}>` : '');

  // Outlook flags expressed as the Gmail labels the urgency scorer already understands
  function outlookLabels(message) {
    const labels = [];
    if (!message.isRead) labels.push('UNREAD');
    if (message.importance === 'high') labels.push('IMPORTANT');
    if (message.flag?.flagStatus === 'flagged') labels.push('STARRED');
    if (message.inferenceClassification === 'other') labels.push('CATEGORY_PROMOTIONS'); // Focused Inbox "Other"
    return labels;
  }

  function outlookEmail(account, message) {
    return email(account, {
      id: message.id, threadId: message.conversationId, from: addressLine(message.from), subject: message.subject || '(no subject)',
      date: new Date(message.receivedDateTime), snippet: message.bodyPreview || '', labelIds: outlookLabels(message), webUrl: message.webLink || 'https://outlook.office.com/mail/',
    });
  }

  // a Jira issue in the shape of an Asana task, so Focus, calendar, linking and the AI treat both alike
  function jiraTask(site, issue) {
    const fields = issue.fields || {};
    return {
      gid: `jira:${issue.key}`, key: issue.key, source: 'jira', name: `${issue.key} ${fields.summary || ''}`.trim(),
      due_on: fields.duedate || null, modified_at: fields.updated || null, notes: '',
      projects: fields.project ? [{ gid: `jira:${fields.project.key}`, name: fields.project.name }] : [],
      permalink_url: `${site}/browse/${issue.key}`, status: fields.status?.name || '', statusCat: fields.status?.statusCategory?.key || '',
      assignee: fields.assignee ? { name: fields.assignee.displayName } : null, priority: fields.priority?.name || '',
    };
  }

  // Atlassian Document Format for a plain-text comment: one paragraph per non-empty line
  const toAtlassianDocument = (text) => ({
    type: 'doc', version: 1,
    content: String(text).split(/\r?\n/).filter((line) => line.trim()).map((line) => ({ type: 'paragraph', content: [{ type: 'text', text: line }] })),
  });

  // SOQL string literal escaping; LIKE also needs its wildcards escaped
  const soql = (value) => String(value).replace(/[\\']/g, (character) => '\\' + character).replace(/\n/g, '\\n').replace(/\r/g, '\\r');
  const soqlLike = (value) => soql(value).replace(/[%_]/g, (character) => '\\' + character);
  const isSalesforceId = (value) => /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(String(value || ''));

  const api = { mailKey, gmailEmail, outlookEmail, outlookLabels, addressLine, jiraTask, toAtlassianDocument, soql, soqlLike, isSalesforceId };
  if (typeof module !== 'undefined') module.exports = api; else root.Sources = api;
})(this);

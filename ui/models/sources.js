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
      date: new Date(+message.internalDate), snippet: decode(message.snippet), labelIds: message.labelIds || [], unsubscribe: !!header(message, 'List-Unsubscribe'),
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

  // An Outlook calendar event (Graph calendarView, asked for in UTC) in the shape of a Google Calendar event, so the
  // calendar, triage ("a meeting soon with…"), hiding and routine filters treat both alike.
  const OUTLOOK_RESPONSE = { accepted: 'accepted', organizer: 'accepted', declined: 'declined', tentativelyAccepted: 'tentative', notResponded: 'needsAction', none: 'needsAction' };
  const utc = (dateTime) => (dateTime ? `${String(dateTime).replace(/(\.\d{3})\d*$/, '$1').replace(/Z?$/, '')}Z` : null);
  function outlookEvent(account, event) {
    const me = String(account.email || '').toLowerCase();
    const person = (entry, responseStatus) => ({ email: String(entry?.emailAddress?.address || '').toLowerCase(), displayName: entry?.emailAddress?.name || '', responseStatus, self: String(entry?.emailAddress?.address || '').toLowerCase() === me });
    const attendees = (event.attendees || []).map((attendee) => person(attendee, OUTLOOK_RESPONSE[attendee.status?.response] || 'needsAction'));
    if (event.organizer && !attendees.some((attendee) => attendee.email === String(event.organizer.emailAddress?.address || '').toLowerCase())) attendees.unshift(person(event.organizer, 'accepted'));
    // your own answer is on the event itself: make sure there's a "self" attendee carrying it (declined meetings are dimmed)
    const mine = OUTLOOK_RESPONSE[event.responseStatus?.response];
    const self = attendees.find((attendee) => attendee.self);
    if (self && mine) self.responseStatus = mine; else if (!self && mine) attendees.push({ email: me, displayName: '', responseStatus: mine, self: true });
    const day = (dateTime) => String(dateTime || '').slice(0, 10);
    return {
      id: `outlook:${event.id}`, provider: 'microsoft', accountId: account.id, status: event.isCancelled ? 'cancelled' : 'confirmed',
      summary: event.subject || '(no title)', description: event.bodyPreview || '', location: event.location?.displayName || '',
      start: event.isAllDay ? { date: day(event.start?.dateTime) } : { dateTime: utc(event.start?.dateTime) },
      end: event.isAllDay ? { date: day(event.end?.dateTime) } : { dateTime: utc(event.end?.dateTime) },
      ...(event.seriesMasterId ? { recurringEventId: `outlook:${event.seriesMasterId}` } : {}),
      attendees: attendees.length > 1 || attendees.some((attendee) => !attendee.self) ? attendees : [],
      ...(event.onlineMeeting?.joinUrl ? { hangoutLink: event.onlineMeeting.joinUrl } : {}), htmlLink: event.webLink || 'https://outlook.office.com/calendar/',
    };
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

  // a monday.com item in the shape of an Asana task; a date column titled like a due date wins over other dates
  function mondayTask(board, item) {
    const values = item.column_values || [];
    const status = values.find((value) => value.type === 'status');
    const dates = values.filter((value) => value.type === 'date' && value.date);
    const due = dates.find((value) => /\b(due|deadline|end)\b/i.test(value.column?.title || '')) || dates.find((value) => /^date$/i.test(value.column?.title || ''));
    return {
      gid: `monday:${item.id}`, source: 'monday', name: item.name, due_on: due?.date || null, modified_at: item.updated_at || null, notes: '',
      projects: [{ gid: `monday:board:${board.id}`, name: board.name }], permalink_url: item.url || `${board.url}/pulses/${item.id}`,
      status: status?.label || status?.text || 'No status', statusColumn: status?.id || '', boardId: String(board.id), done: !!status?.is_done,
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

  // ---------- code hosts: pull requests, pipeline runs and issues from GitHub, Bitbucket and Azure DevOps, in one shape ----------
  const lower = (value) => String(value ?? '').toLowerCase();
  const PR_STATUSES = ['Review requested', 'Changes requested', 'Checks failing', 'Approved', 'Open', 'Draft', 'Merged', 'Closed'];
  const RUN_STATUSES = ['Running', 'Queued', 'Failed', 'Succeeded', 'Cancelled'];

  // task references in a title, branch or description: Jira keys, Asana task links, Azure Boards AB#123
  const JIRA_KEY = /\b[A-Z][A-Z0-9]{1,9}-\d+\b/g;
  const ASANA_TASK = /app\.asana\.com\/(?:0\/\d+\/(\d+)|1\/\d+\/(?:[a-z]+\/\d+\/)*task\/(\d+))/g;
  const AZURE_BOARDS = /\bAB#(\d+)\b/g;
  function linkedRefs(text) {
    const refs = new Set();
    for (const [issueKey] of text.matchAll(JIRA_KEY)) refs.add(`jira:${issueKey}`);
    for (const match of text.matchAll(ASANA_TASK)) refs.add(match[1] || match[2]);
    for (const [, workItemId] of text.matchAll(AZURE_BOARDS)) refs.add(`azure:${workItemId}`);
    return [...refs];
  }
  const codeItem = (fields) => ({ comments: null, author: '', branch: '', target: '', created: null, reviewers: [], checks: null, text: '', type: '', due: null, priority: '', ...fields, links: linkedRefs(`${fields.title} ${fields.branch || ''} ${fields.text || ''}`) });

  // what needs you comes first: a review asked of you outranks the pull request's own state
  function pullRequestStatus({ merged, closed, reviewRequested, draft, changesRequested, checksFailing, approved }) {
    if (merged) return 'Merged';
    if (closed) return 'Closed';
    if (reviewRequested) return 'Review requested';
    if (draft) return 'Draft';
    if (changesRequested) return 'Changes requested';
    if (checksFailing) return 'Checks failing';
    return approved ? 'Approved' : 'Open';
  }

  const REVIEW_STATE = { approved: 'approved', changes_requested: 'changes' };
  const CHECKS = { success: 'passed', failure: 'failed', error: 'failed', pending: 'running', expected: 'running', successful: 'passed', failed: 'failed', inprogress: 'running', stopped: 'failed' };
  function githubPullRequest(node, reviewRequested, login = '') {
    const repo = node.repository.nameWithOwner, checks = lower(node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state), decision = lower(node.reviewDecision);
    const reviewed = new Map((node.latestReviews?.nodes || []).map((review) => [review.author?.login, REVIEW_STATE[lower(review.state)] || 'pending']));
    (node.reviewRequests?.nodes || []).forEach((request) => { const who = request.requestedReviewer; const name = who?.login || who?.name; if (name && !reviewed.has(name)) reviewed.set(name, 'pending'); });
    return codeItem({
      id: `github:pr:${repo}#${node.number}`, host: 'github', kind: 'pr', number: node.number, title: node.title, repo, url: node.url, updated: node.updatedAt, mine: !!login && lower(node.author?.login) === lower(login),
      reviewedByMe: !!login && (node.latestReviews?.nodes || []).some((review) => lower(review.author?.login) === lower(login)),
      created: node.createdAt, target: node.baseRefName || '', reviewers: [...reviewed].filter(([name]) => name).map(([name, reviewState]) => ({ name, state: reviewState })), checks: CHECKS[checks] || null,
      author: node.author?.login || '', branch: node.headRefName || '', text: node.body || '', comments: (node.comments?.totalCount || 0) + (node.reviews?.totalCount || 0),
      status: pullRequestStatus({ merged: node.merged, closed: lower(node.state) === 'closed', reviewRequested, draft: node.isDraft, changesRequested: decision === 'changes_requested', checksFailing: checks === 'failure' || checks === 'error', approved: decision === 'approved' }),
      ref: { repo, number: node.number },
    });
  }

  function githubIssue(node) {
    const repo = node.repository.nameWithOwner;
    return codeItem({
      id: `github:issue:${repo}#${node.number}`, host: 'github', kind: 'issue', number: node.number, title: node.title, repo, url: node.url, updated: node.updatedAt,
      author: node.author?.login || '', text: node.body || '', comments: node.comments?.totalCount || 0, status: lower(node.state) === 'closed' ? 'Closed' : 'Open', ref: { repo, number: node.number },
      due: node.milestone?.dueOn || null, priority: githubPriority((node.labels?.nodes || []).map((label) => label.name)),
    });
  }

  // GitHub has no priority field: teams use labels like P1 or "priority: high"
  const githubPriority = (labels) => {
    const label = labels.find((name) => /\b(p[0-4]|priority|critical|urgent|blocker)\b/i.test(name));
    return !label ? '' : /\b(p[01]|critical|urgent|blocker|high)\b/i.test(label) ? 'High' : label;
  };

  const GITHUB_RUN = { in_progress: 'Running', queued: 'Queued', waiting: 'Queued', requested: 'Queued', pending: 'Queued' };
  const GITHUB_CONCLUSION = { success: 'Succeeded', neutral: 'Succeeded', skipped: 'Succeeded', cancelled: 'Cancelled' }; // anything else is a failure
  function githubRun(run) {
    return codeItem({
      id: `github:run:${run.id}`, host: 'github', kind: 'run', number: run.run_number, title: `${run.name || 'Workflow'} #${run.run_number}`, repo: run.repository?.full_name || '',
      url: run.html_url, updated: run.updated_at, author: run.actor?.login || '', branch: run.head_branch || '', text: run.display_title || '',
      status: lower(run.status) === 'completed' ? GITHUB_CONCLUSION[lower(run.conclusion)] || 'Failed' : GITHUB_RUN[lower(run.status)] || 'Running',
    });
  }

  // buildStates: the pull request's build statuses, read separately because the list doesn't carry them
  function bitbucketPullRequest(pullRequest, userUuid, buildStates = []) {
    const repo = pullRequest.destination?.repository?.full_name || '', participants = pullRequest.participants || [], state = lower(pullRequest.state);
    const builds = buildStates.map((buildState) => CHECKS[lower(buildState)]), checks = ['failed', 'running', 'passed'].find((result) => builds.includes(result)) || null;
    const me = participants.find((participant) => participant.user?.uuid === userUuid);
    return codeItem({
      id: `bitbucket:pr:${repo}#${pullRequest.id}`, host: 'bitbucket', kind: 'pr', number: pullRequest.id, title: pullRequest.title, repo, url: pullRequest.links?.html?.href || '',
      updated: pullRequest.updated_on, author: pullRequest.author?.display_name || '', branch: pullRequest.source?.branch?.name || '', text: pullRequest.description || '', comments: pullRequest.comment_count ?? null,
      created: pullRequest.created_on || null, target: pullRequest.destination?.branch?.name || '', checks, mine: !!userUuid && pullRequest.author?.uuid === userUuid,
      reviewedByMe: !!me && (!!me.approved || !!me.state),
      reviewers: participants.filter((participant) => lower(participant.role) === 'reviewer').map((participant) => ({ name: participant.user?.display_name || '', state: participant.approved ? 'approved' : lower(participant.state) === 'changes_requested' ? 'changes' : 'pending' })),
      status: pullRequestStatus({
        merged: state === 'merged', closed: state === 'declined' || state === 'superseded', reviewRequested: lower(me?.role) === 'reviewer' && !me.approved && !me.state, draft: pullRequest.draft, checksFailing: checks === 'failed',
        changesRequested: participants.some((participant) => lower(participant.state) === 'changes_requested'), approved: participants.some((participant) => participant.approved),
      }),
      ref: { repo, id: pullRequest.id },
    });
  }

  const BITBUCKET_RESULT = { successful: 'Succeeded', stopped: 'Cancelled' };
  function bitbucketPipeline(pipeline, repo) {
    const stateName = lower(pipeline.state?.name);
    return codeItem({
      id: `bitbucket:run:${repo}#${pipeline.build_number}`, host: 'bitbucket', kind: 'run', number: pipeline.build_number, title: `Pipeline #${pipeline.build_number}`, repo,
      url: `https://bitbucket.org/${repo}/pipelines/results/${pipeline.build_number}`, updated: pipeline.completed_on || pipeline.created_on,
      author: pipeline.creator?.display_name || '', branch: pipeline.target?.ref_name || '',
      status: stateName === 'completed' ? BITBUCKET_RESULT[lower(pipeline.state.result?.name)] || 'Failed' : stateName === 'pending' ? 'Queued' : 'Running',
    });
  }

  const withoutRefsHeads = (refName) => String(refName || '').replace(/^refs\/heads\//, '');
  function azurePullRequest(pullRequest, org, userId, comments = null) {
    const project = pullRequest.repository?.project?.name || '', repoName = pullRequest.repository?.name || '', reviewers = pullRequest.reviewers || [], status = lower(pullRequest.status);
    const me = reviewers.find((reviewer) => lower(reviewer.id) === lower(userId));
    return codeItem({
      id: `azure:pr:${pullRequest.pullRequestId}`, host: 'azure', kind: 'pr', number: pullRequest.pullRequestId, title: pullRequest.title, repo: `${project}/${repoName}`,
      url: `https://dev.azure.com/${org}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repoName)}/pullrequest/${pullRequest.pullRequestId}`,
      updated: pullRequest.closedDate || pullRequest.creationDate, author: pullRequest.createdBy?.displayName || '', branch: withoutRefsHeads(pullRequest.sourceRefName), text: pullRequest.description || '',
      created: pullRequest.creationDate || null, target: withoutRefsHeads(pullRequest.targetRefName), comments, mine: lower(pullRequest.createdBy?.id) === lower(userId),
      reviewedByMe: !!me && !!me.vote,
      reviewers: reviewers.map((reviewer) => ({ name: reviewer.displayName || '', state: reviewer.vote > 0 ? 'approved' : reviewer.vote < 0 ? 'changes' : 'pending' })),
      status: pullRequestStatus({
        merged: status === 'completed', closed: status === 'abandoned', reviewRequested: !!me && !me.vote, draft: pullRequest.isDraft,
        changesRequested: reviewers.some((reviewer) => reviewer.vote < 0), approved: reviewers.some((reviewer) => reviewer.vote > 0),
      }),
      ref: { project, repoId: pullRequest.repository?.id, id: pullRequest.pullRequestId },
    });
  }

  const AZURE_RESULT = { succeeded: 'Succeeded', partiallysucceeded: 'Succeeded', canceled: 'Cancelled' };
  const AZURE_BUILD = { notstarted: 'Queued', postponed: 'Queued', inprogress: 'Running', cancelling: 'Cancelled' };
  function azureBuild(build) {
    return codeItem({
      id: `azure:run:${build.id}`, host: 'azure', kind: 'run', number: build.id, title: `${build.definition?.name || 'Pipeline'} ${build.buildNumber || ''}`.trim(), repo: build.project?.name || '',
      url: build._links?.web?.href || '', updated: build.finishTime || build.startTime || build.queueTime, author: build.requestedFor?.displayName || '', branch: withoutRefsHeads(build.sourceBranch),
      status: lower(build.status) === 'completed' ? AZURE_RESULT[lower(build.result)] || 'Failed' : AZURE_BUILD[lower(build.status)] || 'Running',
    });
  }

  // A pipeline run's jobs and their steps, the same shape for every host:
  //   [{ name, status, started, finished, url, steps: [{ name, status, started, finished }] }]
  // status: Succeeded, Failed, Cancelled, Skipped, Running or Queued
  const STEP_STATUS = { success: 'Succeeded', successful: 'Succeeded', succeeded: 'Succeeded', succeededwithissues: 'Succeeded', partiallysucceeded: 'Succeeded', neutral: 'Succeeded',
    failure: 'Failed', failed: 'Failed', error: 'Failed', timed_out: 'Failed', startup_failure: 'Failed', action_required: 'Failed',
    cancelled: 'Cancelled', canceled: 'Cancelled', stopped: 'Cancelled', abandoned: 'Cancelled', skipped: 'Skipped', not_run: 'Skipped',
    in_progress: 'Running', inprogress: 'Running', running: 'Running', queued: 'Queued', pending: 'Queued', waiting: 'Queued', notstarted: 'Queued', ready: 'Queued' };
  const stepStatus = (done, result, progress) => (done ? STEP_STATUS[lower(result)] || 'Failed' : STEP_STATUS[lower(progress)] || 'Running');
  function githubJobs(response) {
    return (response?.jobs || []).map((job) => ({
      name: job.name || 'Job', status: stepStatus(lower(job.status) === 'completed', job.conclusion, job.status), started: job.started_at || null, finished: job.completed_at || null, url: job.html_url || '',
      steps: (job.steps || []).map((step) => ({ name: step.name || `Step ${step.number}`, status: stepStatus(lower(step.status) === 'completed', step.conclusion, step.status), started: step.started_at || null, finished: step.completed_at || null })),
    }));
  }
  function bitbucketSteps(response) {
    const steps = (response?.values || []).map((step) => ({ name: step.name || 'Step', status: stepStatus(lower(step.state?.name) === 'completed', step.state?.result?.name, step.state?.name), started: step.started_on || null, finished: step.completed_on || null }));
    return steps.length ? [{ name: 'Pipeline', status: steps.some((step) => step.status === 'Failed') ? 'Failed' : steps.every((step) => step.status === 'Succeeded' || step.status === 'Skipped') ? 'Succeeded' : steps.find((step) => step.status !== 'Succeeded')?.status || 'Running', started: steps[0].started, finished: steps.at(-1).finished, url: '', steps }] : [];
  }
  // Azure's timeline: stages, jobs and tasks in one flat list; jobs carry their tasks (in order) as steps
  function azureTimeline(response) {
    const records = response?.records || [];
    const ofRecord = (record) => ({ name: record.name || '', status: stepStatus(lower(record.state) === 'completed', record.result, record.state), started: record.startTime || null, finished: record.finishTime || null });
    return records.filter((record) => lower(record.type) === 'job').sort((first, second) => (first.order || 0) - (second.order || 0)).map((job) => ({
      ...ofRecord(job), url: '',
      steps: records.filter((record) => lower(record.type) === 'task' && record.parentId === job.id).sort((first, second) => (first.order || 0) - (second.order || 0)).map(ofRecord),
    }));
  }

  function azureWorkItem(workItem, org) {
    const fields = workItem.fields || {}, project = fields['System.TeamProject'] || '';
    return codeItem({
      id: `azure:${workItem.id}`, host: 'azure', kind: 'issue', number: workItem.id, title: fields['System.Title'] || '', repo: project, type: fields['System.WorkItemType'] || '',
      url: `https://dev.azure.com/${org}/${encodeURIComponent(project)}/_workitems/edit/${workItem.id}`, updated: fields['System.ChangedDate'], status: fields['System.State'] || '',
      due: fields['Microsoft.VSTS.Scheduling.DueDate'] || fields['Microsoft.VSTS.Scheduling.TargetDate'] || null, ref: { project, id: workItem.id, type: fields['System.WorkItemType'] || '' },
      priority: AZURE_PRIORITY[fields['Microsoft.VSTS.Common.Priority']] || '',
    });
  }
  const AZURE_PRIORITY = { 1: 'Highest', 2: 'High', 3: 'Medium', 4: 'Low' };

  // open issues and work items assigned to you, in the shape of an Asana task; Azure due dates are UTC times of a local day, GitHub's are Pacific midnight
  const ISSUE_DONE = /^(closed|done|removed|completed)$/i;
  const issueTasks = (items) => items.filter((item) => item.kind === 'issue' && item.mine && !item.done && !ISSUE_DONE.test(item.status)).map(issueTask);
  const issueTask = (item) => ({
    gid: item.id, source: item.host, name: item.host === 'azure' ? `${item.type} ${item.number} ${item.title}` : `#${item.number} ${item.title}`,
    due_on: !item.due ? null : item.host === 'github' ? item.due.slice(0, 10) : new Date(item.due).toLocaleDateString('en-CA'), modified_at: item.updated || null, notes: (item.text || '').slice(0, 2000),
    projects: [{ gid: `${item.host}:repo:${item.repo}`, name: item.repo }], permalink_url: item.url, status: item.status, priority: item.priority,
  });

  // ---------- status comments on tasks: {placeholders} filled in, [label](url) turned into real links ----------
  const fillTemplate = (template, values) => String(template).replace(/\{(\w+)\}/g, (whole, name) => (name in values ? values[name] : whole));
  const LINK = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
  const lineParts = (line) => {
    const parts = []; let last = 0;
    for (const match of line.matchAll(LINK)) {
      if (match.index > last) parts.push({ text: line.slice(last, match.index) });
      parts.push({ text: match[1], href: match[2] }); last = match.index + match[0].length;
    }
    if (last < line.length) parts.push({ text: line.slice(last) });
    return parts;
  };
  const escapeXml = (text) => String(text).replace(/[&<>"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[character]));
  const asanaHtml = (text) => `<body>${String(text).split(/\r?\n/).map((line) => lineParts(line).map((part) => (part.href ? `<a href="${escapeXml(part.href)}">${escapeXml(part.text)}</a>` : escapeXml(part.text))).join('')).join('\n')}</body>`;
  const atlassianWithLinks = (text) => ({
    type: 'doc', version: 1,
    content: String(text).split(/\r?\n/).filter((line) => line.trim()).map((line) => ({ type: 'paragraph', content: lineParts(line).map((part) => (part.href ? { type: 'text', text: part.text, marks: [{ type: 'link', attrs: { href: part.href } }] } : { type: 'text', text: part.text })) })),
  });

  // a rotating check through a long list: re-read the list only once a full pass is done, so every entry gets its turn
  const needsRelist = (sweep, now, relistEvery) => !sweep.all.length || (sweep.next === 0 && now - sweep.listedAt > relistEvery);
  const nextBatch = (list, cursor, size) => {
    const start = cursor < list.length ? cursor : 0;
    return { batch: list.slice(start, start + size), next: start + size >= list.length ? 0 : start + size };
  };

  const api = {
    needsRelist, nextBatch, fillTemplate, asanaHtml, atlassianWithLinks,
    mailKey, gmailEmail, outlookEmail, outlookLabels, outlookEvent, addressLine, jiraTask, mondayTask, toAtlassianDocument, soql, soqlLike, isSalesforceId,
    PR_STATUSES, RUN_STATUSES, CHECKS, linkedRefs, githubJobs, bitbucketSteps, azureTimeline, pullRequestStatus, githubPullRequest, githubIssue, githubRun, bitbucketPullRequest, bitbucketPipeline, azurePullRequest, azureBuild, azureWorkItem, issueTasks, issueTask, ISSUE_DONE,
  };
  if (typeof module !== 'undefined') module.exports = api; else root.Sources = api;
})(this);

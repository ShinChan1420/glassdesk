// Reads everything a task's context is built from: the Asana task or Jira issue, the emails linked to it, the code
// items linked to it, and the AI reads of those emails. Returns what lib/context-model.js merge() expects.
// Each source is read on its own: one that fails is reported as failed and the others still come through.
const htmlText = (html) => String(html || '').replace(/<(br|\/p|\/div|\/li)[^>]*>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();
const day = (date) => (date ? new Date(date).toISOString().slice(0, 10) : '');
const COMMENTS_KEPT = 20;
const CODE_KIND = { pr: 'Pull request', issue: 'Issue', run: 'Pipeline run' };

// deps: asana(apiPath), jira(apiPath), emailSummary(threadKey), aiReadFor(threadKey) -> { cacheKey, result } | null,
//       linkedThreads(linkGid) -> thread keys, manualCodeLinks(linkGid) -> code item ids
function createAssembler({ asana, jira, emailSummary, aiReadFor, linkedThreads, manualCodeLinks }) {
  async function readAsana(gid) {
    const [task, stories] = await Promise.all([
      asana(`/tasks/${gid}?opt_fields=name,notes,completed,due_on,due_at,permalink_url,assignee.name,memberships.project.name,memberships.section.name,custom_fields.name,custom_fields.display_value,dependencies.name,dependencies.completed,parent.name`),
      asana(`/tasks/${gid}/stories?opt_fields=type,text,created_at,created_by.name&limit=100`),
    ]);
    const data = task.data, items = [], gaps = [];
    const boards = (data.memberships || []).filter((membership) => membership.project).map((membership) => `${membership.project.name}${membership.section ? ` → ${membership.section.name}` : ''}`);
    items.push({ id: 's:task:status', section: 'evidence', text: [`Status: ${data.completed ? 'completed' : 'open'}`, data.due_at || data.due_on ? `due ${data.due_at || data.due_on}` : 'no due date', `assigned to ${data.assignee?.name || 'nobody'}`, ...boards].join(' · ') });
    if (data.parent) items.push({ id: 's:task:parent', section: 'evidence', text: `Subtask of "${data.parent.name}"` });
    items.push({ id: 's:task:description', section: 'evidence', text: data.notes ? `Description: ${data.notes}` : 'Description: (none)' });
    for (const field of (data.custom_fields || []).filter((customField) => customField.display_value)) items.push({ id: `s:task:field:${field.name}`, section: 'evidence', text: `${field.name}: ${field.display_value}` });
    for (const dependency of data.dependencies || []) if (!dependency.completed) items.push({ id: `s:task:dep:${dependency.gid}`, section: 'blockers', text: `Blocked by "${dependency.name}" (still open)` });
    const comments = (stories.data || []).filter((story) => story.type === 'comment');
    for (const comment of comments.slice(-COMMENTS_KEPT)) items.push({ id: `s:task:comment:${comment.gid}`, section: 'evidence', text: `Comment by ${comment.created_by?.name || 'Asana'} on ${day(comment.created_at)}: ${comment.text}` });
    if (comments.length > COMMENTS_KEPT) gaps.push(`Only the newest ${COMMENTS_KEPT} of ${comments.length} comments are included`);
    return { title: data.name, source: { kind: 'task', label: `Asana task "${data.name}"`, ref: data.permalink_url, projects: (data.memberships || []).filter((membership) => membership.project).map((membership) => membership.project.name) }, items, gaps };
  }

  async function readJira(key) {
    const [issue, commentPage] = await Promise.all([
      jira(`/issue/${encodeURIComponent(key)}?fields=summary,status,duedate,assignee,priority,description,issuelinks,project&expand=renderedFields`),
      jira(`/issue/${encodeURIComponent(key)}/comment?orderBy=-created&maxResults=${COMMENTS_KEPT}&expand=renderedBody`),
    ]);
    const fields = issue.fields || {}, items = [], gaps = [];
    items.push({ id: 's:task:status', section: 'evidence', text: [`Status: ${fields.status?.name || 'unknown'}`, fields.duedate ? `due ${fields.duedate}` : 'no due date', `assigned to ${fields.assignee?.displayName || 'nobody'}`, fields.priority ? `priority ${fields.priority.name}` : ''].filter(Boolean).join(' · ') });
    const description = htmlText(issue.renderedFields?.description);
    items.push({ id: 's:task:description', section: 'evidence', text: description ? `Description: ${description}` : 'Description: (none)' });
    for (const link of fields.issuelinks || []) {
      const blocker = link.inwardIssue && /block/i.test(link.type?.inward || '') ? link.inwardIssue : null;
      if (blocker && blocker.fields?.status?.statusCategory?.key !== 'done') items.push({ id: `s:task:dep:${blocker.key}`, section: 'blockers', text: `Blocked by ${blocker.key} "${blocker.fields?.summary || ''}" (${blocker.fields?.status?.name || 'open'})` });
    }
    const comments = (commentPage.comments || []).slice().reverse();
    for (const comment of comments) items.push({ id: `s:task:comment:${comment.id}`, section: 'evidence', text: `Comment by ${comment.author?.displayName || 'Jira'} on ${day(comment.created)}: ${htmlText(comment.renderedBody) || ''}` });
    if ((commentPage.total || 0) > comments.length) gaps.push(`Only the newest ${comments.length} of ${commentPage.total} comments are included`);
    return { title: `${key} ${fields.summary || ''}`.trim(), source: { kind: 'task', label: `Jira issue ${key}`, ref: issue.self ? `${new URL(issue.self).origin}/browse/${key}` : '', projects: fields.project?.name ? [fields.project.name] : [] }, items, gaps };
  }

  async function readEmail(threadKey) {
    const email = await emailSummary(threadKey);
    const items = [{ id: `s:email:${threadKey}`, section: 'evidence', text: `Email from ${email.from} on ${email.date}, "${email.subject}" (${email.messages} message${email.messages === 1 ? '' : 's'}): ${email.snippet}` }];
    const read = aiReadFor(threadKey);
    if (read?.result) {
      const { result, cacheKey } = read, by = { provider: result.by || result.provider || 'AI', model: result.model || '' };
      items.push({ id: `a:${cacheKey}:summary`, section: 'evidence', origin: 'ai', text: `${result.summary} (urgency: ${result.urgency}${result.urgency_reason ? `, ${result.urgency_reason}` : ''})`, ...by });
      if (result.action_needed && result.action_needed !== 'None') items.push({ id: `a:${cacheKey}:next`, section: 'nextActions', origin: 'ai', text: result.action_needed, ...by });
    }
    return { source: { kind: 'email', label: `Email "${email.subject}"`, ref: '' }, items, gaps: [] };
  }

  const readCode = (item) => ({
    source: { kind: 'code', label: `${CODE_KIND[item.kind] || 'Code item'} ${item.number ? `#${item.number} ` : ''}in ${item.repo || item.host}`, ref: /^https:\/\//.test(item.url || '') ? item.url : '' },
    items: [{ id: `s:code:${item.id}`, section: 'artifacts', text: `${CODE_KIND[item.kind] || 'Code item'} ${item.number ? `#${item.number} ` : ''}"${item.title}" in ${item.repo || item.host}: ${item.status || 'unknown status'}${item.updated ? `, updated ${day(item.updated)}` : ''}` }],
    gaps: [],
  });

  // codeItems: the code items the app has loaded that link to this task (they're only known to the window);
  // null when the caller has none, in which case code sources already in the record are kept as they are.
  return async function assemble(taskId, { codeItems = null, previous = null } = {}) {
    const [kind, key] = [taskId.slice(0, taskId.indexOf(':')), taskId.slice(taskId.indexOf(':') + 1)];
    const linkGid = kind === 'jira' ? taskId : key;
    const results = [];
    let title = '';
    const attempt = async (id, read, fallback) => {
      try { const result = await read(); if (result.title) title = result.title; results.push({ ...result, source: { id, status: 'ok', ...result.source } }); }
      catch (error) { results.push({ source: { id, status: 'failed', error: error.message, ...fallback }, items: [], gaps: [] }); }
    };
    await attempt('task', () => (kind === 'jira' ? readJira(key) : readAsana(key)), { kind: 'task', label: kind === 'jira' ? `Jira issue ${key}` : `Asana task ${key}` });
    const threads = linkedThreads(linkGid);
    await Promise.all(threads.map((threadKey) => attempt(`email:${threadKey}`, () => readEmail(threadKey), { kind: 'email', label: `Linked email ${threadKey}` })));
    const codeIds = new Set(manualCodeLinks(linkGid).map((id) => `code:${id}`));
    if (codeItems) for (const item of codeItems) { codeIds.add(`code:${item.id}`); results.push({ ...readCode(item), source: { id: `code:${item.id}`, status: 'ok', ...readCode(item).source } }); }
    else for (const source of previous?.sources || []) if (source.kind === 'code') codeIds.add(source.id); // not re-read this time: kept, with their old read time
    const gaps = codeItems ? [...codeIds].filter((id) => !codeItems.some((item) => `code:${item.id}` === id)).map((id) => ({ id, text: `Code item ${id.slice(5)} is linked but wasn't loaded; open the Code tab and refresh` })) : [];
    for (const gap of gaps) results.push({ source: { id: gap.id, kind: 'code', label: `Code item ${gap.id.slice(5)}`, status: 'failed', error: 'not loaded in the Code tab' }, items: [], gaps: [] });
    return { title, scope: ['task', ...threads.map((threadKey) => `email:${threadKey}`), ...codeIds], results };
  };
}

module.exports = { createAssembler, htmlText };

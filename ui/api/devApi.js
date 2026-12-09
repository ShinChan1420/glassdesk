// Stand-in for window.api when the UI runs in a plain browser (npm run dev:ui): sample data, no network,
// so screens can be checked without signing in. Electron always has the real window.api from preload.js.
import Categories from '../models/categories';

const daysFromToday = (dayOffset) => new Date(Date.now() + dayOffset * 864e5).toISOString().slice(0, 10);
const currentUser = { gid: 'u1', name: 'Sam Lee' };
// sample AI state in the shape main.js's publicState() returns (lib/ai-service.js)
const AI_ACTIVITIES = {
  triage: { label: 'Email triage', data: ['email', 'tasks'], needs: 'answer', modes: ['auto', 'on-demand'] },
  planning: { label: 'Planning', data: ['tasks', 'email'], needs: 'answer', modes: ['on-demand'] },
  implementation: { label: 'Implementation', data: ['tasks', 'email'], needs: 'terminal', modes: ['on-demand'] },
  review: { label: 'Code review', data: ['code'], needs: 'terminal', modes: ['on-demand'] },
};
const aiProviders = {};
let aiRouting = { version: 1, activities: { triage: { provider: 'claude', model: '', mode: 'auto', fallbacks: [{ provider: 'codex', model: '' }] }, planning: { provider: 'claude', model: '', mode: 'on-demand', fallbacks: [] }, implementation: { provider: 'claude', model: '', mode: 'on-demand', fallbacks: [] }, review: { provider: 'claude', model: '', mode: 'on-demand', fallbacks: [] } }, overrides: {} };
const aiPermissions = {};
let sampleChecks = [{ name: 'Tests', command: 'npm test' }];
let sampleRules = [
  { id: 'plan-to-implement', enabled: true, name: 'Implement once the plan is done (asks you first)', when: { stage: 'plan', outcome: 'done', checks: 'any', project: '' }, then: { action: 'handoff', stage: 'implement', checkpoint: true } },
  { id: 'implement-to-review', enabled: true, name: 'Review work that is done with every check passed', when: { stage: 'implement', outcome: 'done', checks: 'all-passed', project: '' }, then: { action: 'handoff', stage: 'review', checkpoint: false } },
  { id: 'stop', enabled: true, name: 'Otherwise stop for you', when: { stage: 'any', outcome: 'any', checks: 'any', project: '' }, then: { action: 'stop' } },
];
const sampleHandoffs = [];
const sampleAutomations = [{ id: 'au_sample', version: 1, name: 'Weekly status to task', enabled: false, entryPoints: ['manual'], inputs: [{ name: 'task', type: 'task', required: true, label: 'Task' }], conditions: [],
  ai: { activity: 'planning', provider: '', model: '', fallbacks: [] }, context: { tasks: true, email: false, code: false }, targets: [], approval: 'external-writes', limits: { maxRunsPerHour: 6, timeoutMinutes: 10 },
  steps: [{ type: 'ask', instructions: 'Summarise where this task stands.' }, { type: 'task.comment', task: 'task', text: '{answer.comment}' }] }];
const sampleRuns = [{ id: 'run_sample', automationId: 'au_sample', version: 1, name: 'Weekly status to task', entryPoint: 'manual', by: 'you', status: 'awaiting_approval', createdAt: Date.now() - 60000, inputs: { task: '1201' },
  steps: [{ type: 'ask', status: 'done', attempts: [{ provider: 'claude', outcome: 'answered' }] }, { type: 'task.comment', status: 'pending', attempts: [] }],
  approvals: { 1: { step: 1, type: 'task.comment', payloadHash: 'x', payload: { task: '1201', contextRevision: 3, text: 'Budget export is done; waiting on Finance to confirm.', untrusted: 'written by an assistant that read content other people wrote' }, decision: null } } }];
function sampleHandoff(gid, stage) {
  const plan = stage === 'plan';
  return { id: `ho_${Math.random().toString(16).slice(2, 18)}`, taskGid: gid, stage, status: plan ? 'returned' : stage === 'implement' ? 'waiting' : 'returned', createdAt: Date.now(), createdBy: 'you',
    explanation: `${plan || stage === 'review' ? 'Codex' : 'Claude'} because: Default for ${plan ? 'planning' : stage}`, recipient: { by: plan || stage === 'review' ? 'Codex' : 'Claude', model: 'default' }, context: { revision: 3 },
    ...(plan ? { result: { status: 'done', summary: 'Two steps: export the PDF, then send it to Finance' }, next: { decision: 'handoff', stage: 'implement', status: 'waiting-approval', recipient: 'Claude', explanation: 'Rule 1 "Implement once the plan is done (asks you first)" matched (after plan, outcome done): hand off to implement after you approve' } } : {}),
    ...(stage === 'review' ? { result: { status: 'done', summary: 'Looks right; one minor naming note' }, next: { decision: 'stop', explanation: 'Rule 3 "Otherwise stop for you" matched (any stage, any outcome): stop and wait for you' } } : {}) };
}

// sample shared context in the shape lib/context-service.js returns (the real rules live there; this only shows the panel)
const sampleContexts = {};
const contextNow = () => Date.now();
function sampleContext(gid) {
  const at = contextNow();
  const sources = [{ id: 'task', kind: 'task', label: 'Asana task "Send budget sign-off to finance"', ref: 'https://app.asana.com/0/1/1', status: 'ok', readAt: at },
    { id: 'email:demo|t1', kind: 'email', label: 'Email "URGENT: budget sign-off needed today"', ref: '', status: 'failed', error: 'Sign-in expired', readAt: at - 30 * 3600000 }];
  const items = [
    { id: 's:task:status', section: 'evidence', origin: 'source', sourceId: 'task', text: 'Status: open · due 2026-12-03 · assigned to Sam Lee · Website relaunch → Doing', at },
    { id: 's:task:description', section: 'evidence', origin: 'source', sourceId: 'task', text: 'Description: Finance needs the signed Q1 budget before the books close.', at },
    { id: 's:task:dep:77', section: 'blockers', origin: 'source', sourceId: 'task', text: 'Blocked by "Collect vendor quotes" (still open)', at },
    { id: 's:email:demo|t1', section: 'evidence', origin: 'source', sourceId: 'email:demo|t1', text: 'Email from Priya Shah on 4 Dec 2026, "URGENT: budget sign-off needed today" (2 messages): Can you send it today?', at },
    { id: 'a:demo|t1:m1:next', section: 'nextActions', origin: 'ai', sourceId: 'email:demo|t1', provider: 'Claude', model: 'haiku', text: 'Send Priya the signed budget', at },
  ];
  return { record: { schema: 1, taskId: `asana:${gid}`, title: 'Send budget sign-off to finance', sources, items, gaps: [{ sourceId: 'task', text: 'Only the newest 20 of 26 comments are included' }], dismissed: [] } };
}
function sampleAssess(record) {
  const notes = record.sources.filter((source) => source.status === 'failed').map((source) => ({ level: 'warn', text: `${source.label}: couldn't be read (${source.error}); showing what was read 30 hours ago` }));
  notes.push(...record.gaps.map((gap) => ({ level: 'gap', text: gap.text })));
  if (!record.items.some((item) => item.section === 'acceptanceCriteria' && item.origin === 'human')) notes.push({ level: 'gap', text: 'No acceptance criterion written yet' });
  return { stale: notes.some((note) => note.level === 'warn'), incomplete: true, notes };
}
const sampleStamp = (gid, author, summary) => {
  const entry = sampleContexts[gid];
  entry.history = [{ revision: entry.revision, savedAt: contextNow(), author, summary }, ...(entry.history || [])];
  return { revision: entry.revision, savedAt: contextNow(), author, record: entry.record, assessment: sampleAssess(entry.record) };
};

function sampleAi() {
  const providers = Object.fromEntries(['claude', 'codex', 'copilot'].map((provider) => [provider, aiProviders[provider] ? { connected: true, mode: provider === 'claude' ? 'claude-code' : 'cli', version: 'v1.0.0', ready: true, detail: '', capabilities: { answer: true, terminal: true } } : { connected: false }]));
  for (const provider of Object.keys(aiProviders)) aiPermissions[provider] ||= { share: { email: true, tasks: true, code: true }, terminal: { launch: provider === 'claude', modify: provider === 'claude', publish: false } };
  return { connected: Object.keys(aiProviders).length > 0, providers, routing: aiRouting, permissions: aiPermissions, restingUntil: {}, problems: [], activities: AI_ACTIVITIES,
    providerInfo: { claude: { label: 'Claude', modelSuggestions: ['opus', 'sonnet', 'haiku'], efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }, codex: { label: 'Codex', modelSuggestions: ['gpt-6.2-sol', 'gpt-6-luna'], efforts: ['low', 'medium', 'high', 'xhigh', 'max'], modelEfforts: { 'gpt-6.2-sol': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], 'gpt-6-luna': ['low', 'medium', 'high'] } }, copilot: { label: 'Copilot', modelSuggestions: ['auto'], efforts: ['low', 'medium', 'high', 'xhigh', 'max'] } },
    autoTriage: aiRouting.activities.triage.mode === 'auto', cli: true };
}

const config = {
  accounts: [{ id: 'g1', provider: 'google', email: 'sam@example.com', needsReconnect: false, canModify: true }],
  google: { clientId: 'demo.apps.googleusercontent.com', hasSecret: true }, microsoft: { clientId: '', tenant: '' },
  jira: { connected: false, site: '', email: '', user: null },
  monday: { connected: true, user: { id: '1', name: 'Sam Sample' }, slug: 'sample' },
  salesforce: { connected: false, clientId: '', loginUrl: '', instanceUrl: '', user: null, port: 47890 },
  asana: { connected: true, user: currentUser, workspaces: [{ gid: 'w1', name: 'Example Co' }], workspaceGid: 'w1' },
  everhour: { connected: false, user: null }, github: { connected: true, user: { login: 'samlee', name: 'Sam Lee' } }, mcp: { enabled: false }, ai: sampleAi(),
  ui: { theme: { bg: 'aurora', mode: 'system', dim: 35 }, closeAction: 'ask', pinned: false, widget: false, openAtLogin: false },
};
const proj = { gid: 'p1', name: 'Website relaunch' };
const makeSection = (gid, name) => ({ gid, name });
const task = (gid, name, dueOn, assignee, section) => ({
  gid, name, due_on: dueOn, notes: `Notes for ${name}.`, permalink_url: `https://app.asana.com/0/0/${gid}`, modified_at: daysFromToday(-5), projects: [proj],
  assignee, assignee_section: section, memberships: [{ project: proj, section }], custom_fields: [], dependencies: [], dependents: [],
});
const tasks = [
  task('t1', 'Send budget sign-off to finance', daysFromToday(-1), currentUser, makeSection('s1', 'Doing')),
  task('t2', 'Review homepage copy', daysFromToday(0), currentUser, makeSection('s1', 'Doing')),
  { ...task('t3', 'Book venue for launch event', daysFromToday(4), currentUser, makeSection('s2', 'To do')), start_on: daysFromToday(0) },
  task('t4', 'Write release notes', null, currentUser, makeSection('s2', 'To do')),
];
const teamTasks = [task('t5', 'Design new pricing page', daysFromToday(2), { gid: 'u2', name: 'Priya Shah' }, makeSection('s1', 'Doing')), task('t6', 'Fix contact form', daysFromToday(6), { gid: 'u3', name: 'Ben Ortiz' }, makeSection('s2', 'To do'))];
const mails = [
  ['m1', 'Priya Shah <priya@acme.com>', 'URGENT: budget sign-off needed today', 'Can you confirm the numbers before 3pm? Finance is waiting.', ['INBOX', 'UNREAD', 'IMPORTANT'], 1],
  ['m2', 'Ben Ortiz <ben@acme.com>', 'Homepage copy review', 'I left comments on the hero section, take a look when you can.', ['INBOX', 'UNREAD'], 3],
  ['m3', 'Asana <no-reply@asana.com>', 'Ben commented on Fix contact form', 'Ben Ortiz commented...', ['INBOX'], 5],
  ['m4', 'Lena Park <lena@partner.io>', 'Launch event dates', 'Here are three options for the venue.', ['INBOX'], 26],
  // an ad (Promotions go to Ad, so it stays out of the inbox), a suspected ad (two signs) and a scam (the saved AI reading below)
  ['m5', 'Northwind Store <offers@northwind.example.com>', 'Weekend sale starts now', 'Savings across the whole store.', ['INBOX', 'UNREAD', 'CATEGORY_PROMOTIONS'], 8],
  ['m6', 'Contoso Weekly <news@contoso.example.com>', 'Thanks for being with us', 'New this season, 30% off this week. If you no longer wish to receive these emails, unsubscribe.', ['INBOX', 'UNREAD'], 10],
  ['m7', 'Fabrikam Bank Security <alerts@fabrikam-verify.example.net>', 'Your account is suspended', 'Confirm your card details within 24 hours to restore access.', ['INBOX', 'UNREAD', 'IMPORTANT'], 2],
].map(([id, from, subject, snippet, labelIds, hoursAgo]) => ({ id, threadId: 'th' + id, from, subject, snippet, labelIds, at: Date.now() - hoursAgo * 36e5 }));
const meta = (email) => ({ id: email.id, threadId: email.threadId, snippet: email.snippet, labelIds: email.labelIds, internalDate: String(email.at), payload: { headers: [{ name: 'From', value: email.from }, { name: 'Subject', value: email.subject }] } });
const base64UrlEncode = (text) => btoa(unescape(encodeURIComponent(text))).replace(/\+/g, '-').replace(/\//g, '_');

const ok = (value) => Promise.resolve(value);
let devSecrets = [];
function mail(_account, url) {
  if (/\/threads\/th(\w+)/.test(url)) {
    const email = mails.find((candidate) => candidate.id === url.match(/\/threads\/th(\w+)/)[1]);
    return ok({ messages: [{ ...meta(email), payload: { ...meta(email).payload, mimeType: 'text/plain', body: { data: base64UrlEncode(`${email.snippet}\n\nThanks,\n${email.from.split(' <')[0]}`) } } }] });
  }
  if (/\/messages\/(\w+)\?format=metadata/.test(url)) return ok(meta(mails.find((candidate) => candidate.id === url.match(/\/messages\/(\w+)\?/)[1])));
  if (/\/messages\?/.test(url)) return ok({ messages: mails.map((email) => ({ id: email.id, threadId: email.threadId })) });
  if (/calendar/.test(url)) {
    const timeInHours = (hoursFromNow) => new Date(Date.now() + hoursFromNow * 36e5).toISOString();
    return ok({ items: [
      { id: 'e1', summary: 'Launch sync', start: { dateTime: timeInHours(2) }, end: { dateTime: timeInHours(2.5) }, attendees: [{ email: 'priya@acme.com' }], htmlLink: 'https://calendar.google.com' },
      { id: 'e2', summary: 'Standup', recurringEventId: 'r1', start: { dateTime: timeInHours(20) }, end: { dateTime: timeInHours(20.25) }, htmlLink: 'https://calendar.google.com' },
    ] });
  }
  return ok({});
}
function asana(path, requestOptions) {
  if (requestOptions?.method) return ok({ data: { gid: 'new' + Date.now(), name: 'New task', text: JSON.parse(requestOptions.body || '{}').data?.text, created_at: new Date().toISOString(), created_by: currentUser } });
  if (path.startsWith('/users/me/user_task_list')) return ok({ data: { gid: 'utl' } });
  if (path.startsWith('/user_task_lists/')) return ok({ data: tasks });
  if (path.startsWith('/projects/utl/sections') || path.startsWith('/projects/p1/sections')) return ok({ data: [makeSection('s1', 'Doing'), makeSection('s2', 'To do')] });
  if (path.startsWith('/projects/p1/tasks') && path.includes('resource_subtype')) return ok({ data: [{ gid: 'ms1', name: 'Website launch', due_on: daysFromToday(5), completed: false, resource_subtype: 'milestone' }] });
  if (path.startsWith('/projects/p1/tasks')) return ok({ data: [...tasks, ...teamTasks,
    ...(path.includes('completed_since=20') ? [{ gid: 'd1', name: 'Draft launch announcement', completed: true, completed_at: daysFromToday(-2), assignee: currentUser, projects: [{ gid: 'p1', name: 'Website relaunch' }] }] : [])] });
  if (/^\/tasks\/\w+\/stories/.test(path)) return ok({ data: [{ gid: 'c1', type: 'comment', text: 'Looks good so far.', created_at: daysFromToday(-1), created_by: { gid: 'u2', name: 'Priya Shah' } }] });
  const matchedTask = [...tasks, ...teamTasks].find((candidate) => path.startsWith(`/tasks/${candidate.gid}`));
  if (matchedTask) return ok({ data: matchedTask });
  return ok({ data: [] });
}

// GitHub sample for the Code tab: one PR naming an Asana task, one review asked of you, a failed and a running Actions run, an issue
const pullRequest = (number, title, extra) => ({ number, title, url: `https://github.com/acme/web/pull/${number}`, state: 'OPEN', isDraft: false, merged: false, updatedAt: daysFromToday(0), body: '',
  headRefName: `feature/${number}`, reviewDecision: null, repository: { nameWithOwner: 'acme/web' }, author: { login: 'samlee' }, comments: { totalCount: 1 }, reviews: { totalCount: 0 }, commits: { nodes: [] }, ...extra });
function code(host, path, requestOptions) {
  if (path === '/graphql') {
    const { query, variables = {} } = JSON.parse(requestOptions.body), search = variables.search || '';
    if (query.includes('repository(owner')) return ok({ data: { repository: { id: 'R1', defaultBranchRef: { target: { oid: 'abc123' } }, ...(variables.withIssue ? { issue: { id: 'I1' } } : {}) } } });
    if (query.includes('createLinkedBranch')) return ok({ data: { createLinkedBranch: { linkedBranch: { id: 'LB1' } } } });
    if (query.includes('viewer { projectsV2')) return ok({ data: { viewer: { projectsV2: { nodes: [{ id: 'PJ1', title: 'Web roadmap', closed: false }] }, organizations: { nodes: [] } } } });
    if (query.includes('ProjectV2SingleSelectField')) return ok({ data: { node: { field: { id: 'F1', options: [{ id: 'o1', name: 'Todo' }, { id: 'o2', name: 'In progress' }, { id: 'o3', name: 'Done' }] }, items: { pageInfo: { hasNextPage: false }, nodes: [
      { id: 'IT1', fieldValueByName: { optionId: 'o2' }, content: { __typename: 'Issue', number: 31, title: 'Footer links broken on mobile', url: 'https://github.com/acme/web/issues/31', updatedAt: daysFromToday(-1), repository: { nameWithOwner: 'acme/web' }, assignees: { nodes: [{ login: 'samlee' }] } } },
      { id: 'IT2', fieldValueByName: { optionId: 'o1' }, content: { __typename: 'DraftIssue', title: 'Plan the pricing page', updatedAt: daysFromToday(-2), assignees: { nodes: [] } } },
    ] } } } });
    if (query.includes('ProjectV2ItemFieldValue')) return ok({ data: { updateProjectV2ItemFieldValue: { clientMutationId: null } } });
    const nodes = search.includes('review-requested') ? [pullRequest(14, 'Fix contact form validation', { author: { login: 'benortiz' } })]
      : search.includes('is:issue') ? [{ number: 31, title: 'Footer links broken on mobile', url: 'https://github.com/acme/web/issues/31', state: 'OPEN', updatedAt: daysFromToday(-1), body: 'Tap targets overlap.', repository: { nameWithOwner: 'acme/web' }, author: { login: 'priya' }, comments: { totalCount: 0 }, milestone: { dueOn: daysFromToday(2) }, labels: { nodes: [{ name: 'P1' }] } }]
      : [pullRequest(12, 'Homepage copy updates', { body: 'For https://app.asana.com/0/p1/t2', reviewDecision: 'APPROVED' }), pullRequest(9, 'Old pricing table', { state: 'MERGED', merged: true })];
    return ok({ data: { search: { pageInfo: { hasNextPage: false }, nodes } } });
  }
  if (path.startsWith('/user/repos')) return ok(['acme/web', 'acme/api', 'acme/mobile', 'acme/infra'].map((full_name) => ({ full_name })));
  if (path.includes('/actions/runs')) return ok({ workflow_runs: [
    { id: 501, run_number: 88, name: 'CI', status: 'completed', conclusion: 'failure', html_url: 'https://github.com', updated_at: daysFromToday(0), head_branch: 'feature/12', repository: { full_name: 'acme/web' } },
    { id: 502, run_number: 89, name: 'CI', status: 'in_progress', html_url: 'https://github.com', updated_at: daysFromToday(0), head_branch: 'feature/14', repository: { full_name: 'acme/web' } },
  ] });
  if (path.includes('/comments')) return ok([{ id: 1, user: { login: 'benortiz' }, created_at: daysFromToday(-1), body: 'Can you check the mobile layout?' }]);
  return ok({});
}

let sampleCategories = Categories.DEFAULTS;
const noop = () => {};
const known = {
  reviewOptions: () => ok([{ kind: 'skill', name: 'code-review', invoke: 'code-review', description: 'Review code against the team standards.' }, { kind: 'agent', name: 'innomate-review-tooling:independent-reviewer', invoke: 'innomate-review-tooling:independent-reviewer', description: 'Fresh, independent reviewer for a PR.' }]),
  handoff: () => ok({ folder: 'C:/Users/you/Documents/Workmate Desk/Budget review', provider: 'claude', by: 'Claude', model: 'default', reason: 'Default for implementation' }),
  reviewStart: () => ok({ folder: 'C:/Users/you/Documents/Workmate Desk/Reviews/web #14', provider: 'claude', by: 'Claude', model: 'default', reason: 'Default for code review' }), reviewPickFolder: () => ok('C:\code\web'),
  codeLinks: () => ok({}), setCodeLinks: (itemId, gids) => ok(gids.length ? { [itemId]: gids } : {}),
  config: () => ok(config), uiState: () => ok({ ...localStorage }),
  setUiState: (entries) => { Object.entries(entries).forEach(([entryKey, value]) => (value === null ? localStorage.removeItem(entryKey) : localStorage.setItem(entryKey, value))); return ok(); },
  links: () => ok({}), urgency: () => ok({ threads: {}, senders: {} }), filters: () => ok(['asana.com', 'everhour.com']),
  wallpaper: () => ok(null), aiCached: (keys) => ok(Object.fromEntries(keys.filter((key) => key.endsWith(':m7')).map((key) => [key, { summary: 'Asks for card details to restore an account', urgency: 'urgent', urgency_reason: 'Threatens suspension', action_needed: 'None', suggestions: [], new_task: { suggested: false, name: '' }, category: '', category_reason: '', looks_like: 'scam', looks_like_reason: 'Sender domain is not the bank\'s and it asks for card details', by: 'Claude', provider: 'claude', model: 'sonnet', readOn: new Date().toDateString() }]))), attachments: () => ok([]), mail, asana, code,
  categories: () => ok(Categories.clean(sampleCategories).setup),
  setCategories: (setup) => { const cleaned = Categories.clean(setup); sampleCategories = cleaned.setup; return ok(cleaned); },
  mondayConnect: () => ok(config), mondayDisconnect: () => ok(config),
  monday: (graphql) => ok(/columns\(types: \[people\]\)/.test(graphql) ? { boards: [{ id: '10', name: 'Launch plan', url: 'https://sample.monday.com/boards/10', columns: [{ id: 'person' }] }] }
    : /^\{ b0:/.test(graphql) ? { b0: [{ items_page: { items: [{ id: '501', name: 'Approve launch budget', url: 'https://sample.monday.com/boards/10/pulses/501', updated_at: new Date().toISOString(),
      column_values: [{ id: 'status', type: 'status', label: 'Working on it', is_done: false }, { id: 'date4', type: 'date', date: new Date(Date.now() + 86400000).toISOString().slice(0, 10), column: { title: 'Due date' } }] }] } }] }
    : /settings/.test(graphql) ? { boards: [{ columns: [{ settings: { labels: [{ index: 0, label: 'Working on it' }, { index: 1, label: 'Done', is_done: true }] } }] }] } : { change_simple_column_value: { id: '501' } }),
  planFocus: ({ items }) => ok({ focus: items.slice(1, 4).map((item) => ({ key: item.key, why: 'Sample: due soon' })), upcoming: items.slice(4, 7).map((item) => ({ key: item.key, why: 'Sample: this week' })), notes: '', by: 'Claude', model: 'default' }),
  suggestCategories: () => new Promise((resolve) => setTimeout(() => resolve({
    by: 'Claude', model: 'default', notes: 'Sample proposal', defaultCategory: 'main',
    categories: [{ id: 'focus', name: 'Focus', description: 'Clients and anything urgent' }, { id: 'main', name: 'Main', description: 'Everything else' }, { id: 'reading', name: 'Reading', description: 'Newsletters' }, { id: 'ad', name: 'Ad', description: 'Promotions' }],
    rules: [{ name: 'Newsletters go to Reading', category: 'reading', when: [{ field: 'subject', op: 'contains', value: 'newsletter' }] }, { name: 'Promotions go to Ad', category: 'ad', when: [{ field: 'label', op: 'is', value: 'CATEGORY_PROMOTIONS' }] }],
    questions: [{ id: 'q1', rule: 'Newsletters go to Reading', category: 'reading', also: 'focus', question: 'Newsletters from your clients go to Reading. Should they also show in Focus?', why: 'A client newsletter can carry news you need to act on' }],
  }), 700)),
  setLinks: (linkKey, gids) => ok({ [linkKey]: gids }), setFilters: (filters) => ok(filters), setUrgency: (kind, targetKey, level) => ok({ threads: {}, senders: {}, [kind]: { [targetKey]: level } }),
  pin: (pinned) => ok({ ...config.ui, pinned: pinned }), widget: (widgetEnabled) => ok({ ...(config.ui = { ...config.ui, widget: widgetEnabled }) }), setTheme: (themePatch) => ok({ ...(config.ui = { ...config.ui, theme: { ...config.ui.theme, ...themePatch } }) }),
  open: (url) => { window.open(url, '_blank', 'noopener'); return ok(); },
  aiConnect: (provider) => { aiProviders[provider] = true; config.ai = sampleAi(); return ok({ ...config }); },
  aiPlatform: () => { aiProviders.claude = true; config.ai = sampleAi(); return ok({ ...config }); },
  aiDetect: () => { aiProviders.claude = aiProviders.codex = true; config.ai = sampleAi(); return ok({ ...config, aiSkipped: [{ provider: 'copilot', why: 'Copilot is installed but not signed in: run copilot login in a terminal' }] }); },
  aiRecheck: () => ok({ ...config }),
  aiDisconnect: (provider) => { delete aiProviders[provider]; config.ai = sampleAi(); return ok({ ...config }); },
  aiRouting: (routing) => { aiRouting = routing; config.ai = sampleAi(); return ok({ ...config }); },
  aiOverride: (taskId, activity, choice) => { aiRouting.overrides = { ...aiRouting.overrides, [taskId]: { ...(aiRouting.overrides[taskId] || {}), [activity]: choice || undefined } }; config.ai = sampleAi(); return ok({ ...config }); },
  aiPermissions: (provider, permission) => { aiPermissions[provider] = permission; config.ai = sampleAi(); return ok({ ...config }); },
  aiCancel: () => ok(true),
  contextGet: (gid) => ok(sampleContexts[gid] ? { revision: sampleContexts[gid].revision, savedAt: contextNow(), author: 'refresh', record: sampleContexts[gid].record, assessment: sampleAssess(sampleContexts[gid].record) } : null),
  contextRefresh: (gid) => { const previous = sampleContexts[gid]; const fresh = sampleContext(gid).record; sampleContexts[gid] = { ...previous, revision: (previous?.revision || 0) + 1, record: { ...fresh, items: [...fresh.items.filter((item) => !previous?.record.dismissed.includes(item.id)), ...(previous?.record.items.filter((item) => item.origin === 'human') || [])], dismissed: previous?.record.dismissed || [] } }; return ok(sampleStamp(gid, 'you', 'Read 2 sources, 1 failed')); },
  contextEdit: (gid, base, ops) => {
    const entry = sampleContexts[gid];
    if (base !== entry.revision) return Promise.reject(new Error('This context changed since you opened it. Reload it and make your change again'));
    for (const operation of ops) {
      const item = entry.record.items.find((candidate) => candidate.id === operation.id);
      switch (operation.op) {
        case 'add': { entry.record.items.push({ id: `h:${Math.random().toString(16).slice(2)}`, section: operation.section, origin: 'human', text: operation.text, at: contextNow(), ...(['acceptanceCriteria', 'blockers', 'nextActions', 'verification'].includes(operation.section) ? { status: 'open' } : {}) }); break; }
        case 'edit': { Object.assign(item, operation.text !== undefined ? { text: operation.text } : {}, operation.status ? { status: operation.status } : {}); break; }
        case 'remove': { if (item.origin === 'source') return Promise.reject(new Error("Facts from a source can't be removed; unlink the email or code item instead")); entry.record.items = entry.record.items.filter((candidate) => candidate !== item); if (item.origin === 'ai') entry.record.dismissed.push(item.id); break; }
        case 'confirm': { entry.record.items = entry.record.items.filter((candidate) => candidate !== item); entry.record.dismissed.push(item.id); entry.record.items.push({ ...item, id: `h:${Math.random().toString(16).slice(2)}`, origin: 'human', status: 'open', confirmedFrom: { id: item.id, provider: item.provider } }); break; }
        default: break;
      }
    }
    entry.revision++;
    return ok(sampleStamp(gid, 'you', 'Edited'));
  },
  // sample handoffs: enough to show the panel and the rules card (the real rules live in lib/handoff-*.js)
  handoffList: (gid) => ok(sampleHandoffs.filter((record) => record.taskGid === gid)),
  handoffPreview: (gid, stage) => ok({ stage, label: { plan: 'Plan', implement: 'Implement', review: 'Review' }[stage], runs: stage === 'implement' ? 'terminal' : 'headless', ok: true, contextRevision: 3,
    contextNotes: ['No acceptance criterion written yet'], recipient: { by: stage === 'implement' ? 'Claude' : 'Codex', model: 'default', reason: `Default for ${stage === 'plan' ? 'planning' : stage === 'review' ? 'code review' : 'implementation'}`, fallbacks: [] },
    limits: stage === 'implement' ? 'in a terminal; may change files, but not push, open pull requests or post' : stage === 'review' ? 'headless, read-only: files and git history in the folder you choose' : 'headless, no tools: it only reads the context', sees: ['tasks', 'email', 'code'] }),
  handoffStart: (gid, stage) => { const record = sampleHandoff(gid, stage); sampleHandoffs.unshift(record); return ok(record); },
  handoffApprove: (id) => { const from = sampleHandoffs.find((record) => record.id === id); from.next.status = 'started'; const record = sampleHandoff(from.taskGid, from.next.stage); sampleHandoffs.unshift(record); return ok(record); },
  handoffDecline: (id) => { const record = sampleHandoffs.find((entry) => entry.id === id); record.next.status = 'declined'; return ok(record); },
  handoffInspect: (id, decision) => { const record = sampleHandoffs.find((entry) => entry.id === id); record.status = decision; return ok(record); },
  signInCancel: () => ok(),
  automationUpcoming: () => ok([]),
  // keys for API steps: the window only ever gets their names
  automationSecrets: () => ok(devSecrets), automationSecretSet: (name) => { devSecrets = [...devSecrets.filter((secret) => secret.name !== name), { name, savedAt: Date.now() }]; return ok(devSecrets); },
  automationSecretRemove: (name) => { devSecrets = devSecrets.filter((secret) => secret.name !== name); return ok(devSecrets); },
  copyText: (text) => navigator.clipboard.writeText(text),
  handoffCancel: (id) => { const record = sampleHandoffs.find((entry) => entry.id === id); record.status = 'cancelled'; return ok(record); },
  handoffCheck: (id) => ok(sampleHandoffs.find((entry) => entry.id === id)), handoffResolve: (id) => ok(sampleHandoffs.find((entry) => entry.id === id)), handoffOpen: () => ok(null), handoffPickFolder: () => ok('C:/code/web'),
  handoffRules: () => ok({ rules: sampleRules, defaults: sampleRules, maxAutomatic: 4, checks: sampleChecks, maxChecks: 10 }), handoffSetRules: (rules) => { sampleRules = rules; return ok({ rules }); },
  handoffSetChecks: (checks) => { sampleChecks = checks.map((check) => ({ name: check.name || check.command, command: check.command })); return ok({ checks: sampleChecks }); },
  // automations: one sample automation and an approval waiting, enough to show the screens
  automations: () => ok({ automations: sampleAutomations, settings: { paused: false, unattended: false }, blank: sampleAutomations[0],
    entryPoints: { manual: 'You, from Workmate Desk (Run now or Test)', schedule: 'A schedule on this computer', event: 'New mail or a pull request change', api: 'A local program with an API key you created', mcp: 'Claude Code through the Workmate Desk connection', agent: 'The verified result of another automation' },
    steps: { ask: { label: 'Ask an assistant' }, notify: { label: 'Notify me' }, 'task.comment': { label: 'Comment on the task', external: true }, 'task.move': { label: 'Move the task', external: true }, 'handoff.start': { label: 'Start a handoff stage' }, webhook: { label: 'Send to a webhook', external: true, api: true }, http: { label: 'Call an API', external: true, api: true } },
    approvals: { 'external-writes': 'Changes to other services and terminal work wait for me', always: 'Every step waits for me', none: 'Nothing waits for me' } }),
  automationChats: () => ok([]), automationChatGet: () => ok(null),
  automationChatSend: () => Promise.reject(new Error('AI workflow chat requires the desktop app and a connected Planning assistant.')),
  automationRuns: () => ok(sampleRuns), automationRun: (id) => ok({ ...sampleRuns.find((run) => run.id === id), writes: [], audit: [] }),
  automationPreview: () => ok({ automation: { version: 1 }, conditions: { ok: true, failed: [] }, steps: [{ index: 0, label: 'Ask an assistant', recipient: 'Claude', model: 'default', reason: 'Default for planning', fallbacks: [], share: { tasks: true }, withheld: [], system: '# Role…', prompt: '<instructions>…</instructions>' }] }),
  handoffTestRule: (facts) => ok(facts.stage === 'plan' && facts.outcome === 'done' ? 'Rule 1 "Implement once the plan is done (asks you first)" matched (after plan, outcome done): hand off to implement after you approve' : 'Rule 3 "Otherwise stop for you" matched (any stage, any outcome): stop and wait for you'),
  contextHistory: (gid) => ok(sampleContexts[gid]?.history || []),
  contextRestore: (gid) => ok(sampleStamp(gid, 'you', 'Restored')),
  contextExport: (gid) => { const record = sampleContexts[gid].record; return ok({ exportId: 'ctx-3f9a1c0d2b7e4a6f8c11', fileName: `context-asana-${gid}-r${sampleContexts[gid].revision}-3f9a1c0d2b7e.json`, json: JSON.stringify(record, null, 2), markdown: `# Context: ${record.title}\n\n(sample preview: the real Markdown comes from lib/context-model.js)\n\n${record.items.map((item) => `- [${item.id}] ${item.text}`).join('\n')}` }); },
  teamExport: () => ok('C:/Users/you/Documents/Workmate Desk team setup.json'),
  teamImport: () => ok({ ...config, teamFilled: ['google', 'microsoft'] }),
  analyze: () => new Promise((resolve) => setTimeout(() => resolve({ summary: 'Sample read', urgency: 'high', urgency_reason: 'Due soon', action_needed: 'Reply today', suggestions: [], new_task: { suggested: false, name: '' }, category: '', category_reason: '', by: 'Claude', provider: 'claude', model: 'sonnet', reason: 'Default for email triage', readOn: new Date().toDateString() }), 900)),
  onUi: noop, onLinks: noop, onTimerChanged: noop, onOpenTask: noop, onCloseRequest: noop,
};
export default new Proxy(known, { get: (target, methodName) => target[methodName] || (() => ok({})) });

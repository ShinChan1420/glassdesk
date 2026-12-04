// Stand-in for window.api when the UI runs in a plain browser (npm run dev:ui): sample data, no network,
// so screens can be checked without signing in. Electron always has the real window.api from preload.js.
const daysFromToday = (dayOffset) => new Date(Date.now() + dayOffset * 864e5).toISOString().slice(0, 10);
const currentUser = { gid: 'u1', name: 'Sam Lee' };
const config = {
  accounts: [{ id: 'g1', provider: 'google', email: 'sam@example.com', needsReconnect: false, canModify: true }],
  google: { clientId: 'demo.apps.googleusercontent.com', hasSecret: true }, microsoft: { clientId: '', tenant: '' },
  jira: { connected: false, site: '', email: '', user: null },
  salesforce: { connected: false, clientId: '', loginUrl: '', instanceUrl: '', user: null, port: 47890 },
  asana: { connected: true, user: currentUser, workspaces: [{ gid: 'w1', name: 'Example Co' }], workspaceGid: 'w1' },
  everhour: { connected: false, user: null }, github: { connected: true, user: { login: 'samlee', name: 'Sam Lee' } }, mcp: { enabled: false }, ai: { connected: false, order: [] },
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
].map(([id, from, subject, snippet, labelIds, hoursAgo]) => ({ id, threadId: 'th' + id, from, subject, snippet, labelIds, at: Date.now() - hoursAgo * 36e5 }));
const meta = (email) => ({ id: email.id, threadId: email.threadId, snippet: email.snippet, labelIds: email.labelIds, internalDate: String(email.at), payload: { headers: [{ name: 'From', value: email.from }, { name: 'Subject', value: email.subject }] } });
const base64UrlEncode = (text) => btoa(unescape(encodeURIComponent(text))).replace(/\+/g, '-').replace(/\//g, '_');

const ok = (value) => Promise.resolve(value);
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
    const search = JSON.parse(requestOptions.body).variables.search;
    const nodes = search.includes('review-requested') ? [pullRequest(14, 'Fix contact form validation', { author: { login: 'benortiz' } })]
      : search.includes('is:issue') ? [{ number: 31, title: 'Footer links broken on mobile', url: 'https://github.com/acme/web/issues/31', state: 'OPEN', updatedAt: daysFromToday(-1), body: 'Tap targets overlap.', repository: { nameWithOwner: 'acme/web' }, author: { login: 'priya' }, comments: { totalCount: 0 } }]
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

const noop = () => {};
const known = {
  reviewOptions: () => ok([{ kind: 'skill', name: 'code-review', invoke: 'code-review', description: 'Review code against the team standards.' }, { kind: 'agent', name: 'innomate-review-tooling:independent-reviewer', invoke: 'innomate-review-tooling:independent-reviewer', description: 'Fresh, independent reviewer for a PR.' }]),
  reviewStart: () => ok('C:\Users\you\Documents\Workmate Desk\Reviews\web #14'), reviewPickFolder: () => ok('C:\code\web'),
  codeLinks: () => ok({}), setCodeLinks: (itemId, gids) => ok(gids.length ? { [itemId]: gids } : {}),
  config: () => ok(config), uiState: () => ok({ ...localStorage }),
  setUiState: (entries) => { Object.entries(entries).forEach(([entryKey, value]) => (value === null ? localStorage.removeItem(entryKey) : localStorage.setItem(entryKey, value))); return ok(); },
  links: () => ok({}), urgency: () => ok({ threads: {}, senders: {} }), filters: () => ok(['asana.com', 'everhour.com']),
  wallpaper: () => ok(null), aiCached: () => ok({}), attachments: () => ok([]), mail, asana, code,
  setLinks: (linkKey, gids) => ok({ [linkKey]: gids }), setFilters: (filters) => ok(filters), setUrgency: (kind, targetKey, level) => ok({ threads: {}, senders: {}, [kind]: { [targetKey]: level } }),
  pin: (pinned) => ok({ ...config.ui, pinned: pinned }), widget: (widgetEnabled) => ok({ ...(config.ui = { ...config.ui, widget: widgetEnabled }) }), setTheme: (themePatch) => ok({ ...(config.ui = { ...config.ui, theme: { ...config.ui.theme, ...themePatch } }) }),
  open: (url) => { window.open(url, '_blank', 'noopener'); return ok(); },
  aiCli: (id) => { const order = [...new Set([...config.ai.order, id])]; config.ai = { ...config.ai, connected: true, order, [id]: { version: 'v1.0.0' } }; return ok({ ...config }); },
  aiDetect: () => { config.ai = { connected: true, order: ['claude', 'codex'], claude: { mode: 'claude-code', version: 'v1.0.0' }, codex: { version: 'v1.0.0' }, cli: true }; return ok({ ...config }); },
  aiDisconnect: (id) => { const order = config.ai.order.filter((providerId) => providerId !== id); config.ai = { ...config.ai, connected: !!order.length, order, [id]: undefined }; return ok({ ...config }); },
  onUi: noop, onLinks: noop, onTimerChanged: noop, onOpenTask: noop, onCloseRequest: noop,
};
export default new Proxy(known, { get: (target, methodName) => target[methodName] || (() => ok({})) });

// Stand-in for window.api when the UI runs in a plain browser (npm run dev:ui): sample data, no network,
// so screens can be checked without signing in. Electron always has the real window.api from preload.js.
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const me = { gid: 'u1', name: 'Sam Lee' };
const cfg = {
  accounts: [{ id: 'g1', provider: 'google', email: 'sam@example.com', needsReconnect: false, canModify: true }],
  google: { clientId: 'demo.apps.googleusercontent.com', hasSecret: true }, microsoft: { clientId: '', tenant: '' },
  jira: { connected: false, site: '', email: '', user: null },
  salesforce: { connected: false, clientId: '', loginUrl: '', instanceUrl: '', user: null, port: 47890 },
  asana: { connected: true, user: me, workspaces: [{ gid: 'w1', name: 'Example Co' }], workspaceGid: 'w1' },
  everhour: { connected: false, user: null }, mcp: { enabled: false }, ai: { connected: false, order: [] },
  ui: { theme: { bg: 'aurora', mode: 'system', dim: 35 }, closeAction: 'ask', pinned: false, widget: false, openAtLogin: false },
};
const proj = { gid: 'p1', name: 'Website relaunch' };
const sec = (gid, name) => ({ gid, name });
const task = (gid, name, due, assignee, section) => ({
  gid, name, due_on: due, notes: `Notes for ${name}.`, permalink_url: `https://app.asana.com/0/0/${gid}`, modified_at: day(-5), projects: [proj],
  assignee, assignee_section: section, memberships: [{ project: proj, section }], custom_fields: [], dependencies: [], dependents: [],
});
const tasks = [
  task('t1', 'Send budget sign-off to finance', day(-1), me, sec('s1', 'Doing')),
  task('t2', 'Review homepage copy', day(0), me, sec('s1', 'Doing')),
  task('t3', 'Book venue for launch event', day(4), me, sec('s2', 'To do')),
  task('t4', 'Write release notes', null, me, sec('s2', 'To do')),
];
const teamTasks = [task('t5', 'Design new pricing page', day(2), { gid: 'u2', name: 'Priya Shah' }, sec('s1', 'Doing')), task('t6', 'Fix contact form', day(6), { gid: 'u3', name: 'Ben Ortiz' }, sec('s2', 'To do'))];
const mails = [
  ['m1', 'Priya Shah <priya@acme.com>', 'URGENT: budget sign-off needed today', 'Can you confirm the numbers before 3pm? Finance is waiting.', ['INBOX', 'UNREAD', 'IMPORTANT'], 1],
  ['m2', 'Ben Ortiz <ben@acme.com>', 'Homepage copy review', 'I left comments on the hero section, take a look when you can.', ['INBOX', 'UNREAD'], 3],
  ['m3', 'Asana <no-reply@asana.com>', 'Ben commented on Fix contact form', 'Ben Ortiz commented...', ['INBOX'], 5],
  ['m4', 'Lena Park <lena@partner.io>', 'Launch event dates', 'Here are three options for the venue.', ['INBOX'], 26],
].map(([id, from, subject, snippet, labelIds, h]) => ({ id, threadId: 'th' + id, from, subject, snippet, labelIds, at: Date.now() - h * 36e5 }));
const meta = (m) => ({ id: m.id, threadId: m.threadId, snippet: m.snippet, labelIds: m.labelIds, internalDate: String(m.at), payload: { headers: [{ name: 'From', value: m.from }, { name: 'Subject', value: m.subject }] } });
const b64 = (s) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_');

const ok = (v) => Promise.resolve(v);
function mail(_acct, url) {
  if (/\/threads\/th(\w+)/.test(url)) {
    const m = mails.find((x) => x.id === url.match(/\/threads\/th(\w+)/)[1]);
    return ok({ messages: [{ ...meta(m), payload: { ...meta(m).payload, mimeType: 'text/plain', body: { data: b64(`${m.snippet}\n\nThanks,\n${m.from.split(' <')[0]}`) } } }] });
  }
  if (/\/messages\/(\w+)\?format=metadata/.test(url)) return ok(meta(mails.find((x) => x.id === url.match(/\/messages\/(\w+)\?/)[1])));
  if (/\/messages\?/.test(url)) return ok({ messages: mails.map((m) => ({ id: m.id, threadId: m.threadId })) });
  if (/calendar/.test(url)) {
    const at = (h) => new Date(Date.now() + h * 36e5).toISOString();
    return ok({ items: [
      { id: 'e1', summary: 'Launch sync', start: { dateTime: at(2) }, end: { dateTime: at(2.5) }, attendees: [{ email: 'priya@acme.com' }], htmlLink: 'https://calendar.google.com' },
      { id: 'e2', summary: 'Standup', recurringEventId: 'r1', start: { dateTime: at(20) }, end: { dateTime: at(20.25) }, htmlLink: 'https://calendar.google.com' },
    ] });
  }
  return ok({});
}
function asana(path, init) {
  if (init?.method) return ok({ data: { gid: 'new' + Date.now(), name: 'New task', text: JSON.parse(init.body || '{}').data?.text, created_at: new Date().toISOString(), created_by: me } });
  if (path.startsWith('/users/me/user_task_list')) return ok({ data: { gid: 'utl' } });
  if (path.startsWith('/user_task_lists/')) return ok({ data: tasks });
  if (path.startsWith('/projects/utl/sections') || path.startsWith('/projects/p1/sections')) return ok({ data: [sec('s1', 'Doing'), sec('s2', 'To do')] });
  if (path.startsWith('/projects/p1/tasks')) return ok({ data: [...tasks, ...teamTasks,
    ...(path.includes('completed_since=20') ? [{ gid: 'd1', name: 'Draft launch announcement', completed: true, completed_at: day(-2), assignee: me, projects: [{ gid: 'p1', name: 'Website relaunch' }] }] : [])] });
  if (/^\/tasks\/\w+\/stories/.test(path)) return ok({ data: [{ gid: 'c1', type: 'comment', text: 'Looks good so far.', created_at: day(-1), created_by: { gid: 'u2', name: 'Priya Shah' } }] });
  const t = [...tasks, ...teamTasks].find((x) => path.startsWith(`/tasks/${x.gid}`));
  if (t) return ok({ data: t });
  return ok({ data: [] });
}

const noop = () => {};
const known = {
  config: () => ok(cfg), links: () => ok({}), urgency: () => ok({ threads: {}, senders: {} }), filters: () => ok(['asana.com', 'everhour.com']),
  wallpaper: () => ok(null), aiCached: () => ok({}), attachments: () => ok([]), mail, asana,
  setLinks: (k, gids) => ok({ [k]: gids }), setFilters: (l) => ok(l), setUrgency: (kind, k, level) => ok({ threads: {}, senders: {}, [kind]: { [k]: level } }),
  pin: (on) => ok({ ...cfg.ui, pinned: on }), widget: (on) => ok({ ...(cfg.ui = { ...cfg.ui, widget: on }) }), setTheme: (p) => ok({ ...(cfg.ui = { ...cfg.ui, theme: { ...cfg.ui.theme, ...p } }) }),
  open: (u) => { window.open(u, '_blank', 'noopener'); return ok(); },
  aiCli: (id) => { const order = [...new Set([...cfg.ai.order, id])]; cfg.ai = { ...cfg.ai, connected: true, order, [id]: { version: 'v1.0.0' } }; return ok({ ...cfg }); },
  aiDetect: () => { cfg.ai = { connected: true, order: ['claude', 'codex'], claude: { mode: 'claude-code', version: 'v1.0.0' }, codex: { version: 'v1.0.0' }, cli: true }; return ok({ ...cfg }); },
  aiDisconnect: (id) => { const order = cfg.ai.order.filter((p) => p !== id); cfg.ai = { ...cfg.ai, connected: !!order.length, order, [id]: undefined }; return ok({ ...cfg }); },
  onUi: noop, onLinks: noop, onTimerChanged: noop, onOpenTask: noop, onCloseRequest: noop,
};
export default new Proxy(known, { get: (o, k) => o[k] || (() => ok({})) });

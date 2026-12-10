// The Code tab: pull requests, pipeline runs and issues from GitHub, Bitbucket and Azure DevOps.
import Sources from '../models/sources';
import Urgency from '../models/urgency';
import { state, api, render, latest, toast, store, errorText, pool, DAY, taskById, allTasks, isJira, takesComments, notify, update, markCompleted, unmarkCompleted, recentlyCompleted } from '../models/core';
import { gotoTask } from './asana';
import { htmlLines, openJira, transitionJira } from './jira';
import { startTimer } from './everhour';
import { escapeHtml } from '../api/endpoints';
import { codeEvents } from './automation-events';

export const HOST_NAME = { github: 'GitHub', bitbucket: 'Bitbucket', azure: 'Azure DevOps' };
export const CODE_VIEWS = [['pr', 'Pull requests'], ['run', 'Pipelines'], ['issue', 'Issues']];
const KIND_NAME = { pr: 'pull request', run: 'pipeline run', issue: 'issue' };
export const post = (body, method = 'POST') => ({ method, body: JSON.stringify(body) });

export const connectedHosts = () => Object.keys(HOST_NAME).filter((host) => state.config[host]?.connected);
export const codeOn = () => connectedHosts().length > 0;

export const CLOSED_PR = ['Merged', 'Closed'];

// ---------- statuses that notify you ----------
const DEFAULT_INTEREST = { pr: ['Review requested', 'Changes requested', 'Checks failing'], run: ['Running', 'Failed'], issue: null }; // null: every status
export const interest = (view) => { const saved = store.get('codeInterest') || {}; return view in saved ? saved[view] : DEFAULT_INTEREST[view]; };
export const isInterested = (item) => { const statuses = interest(item.kind); return !statuses || statuses.includes(item.status); };
export const statusesOf = (view) => [...new Set([...({ pr: Sources.PR_STATUSES, run: Sources.RUN_STATUSES }[view] || []), ...state.code.items.filter((item) => item.kind === view).map((item) => item.status)])];
export function toggleInterest(view, status) {
  const saved = store.get('codeInterest') || {}, current = interest(view) || statusesOf(view);
  saved[view] = current.includes(status) ? current.filter((candidate) => candidate !== status) : [...current, status];
  store.set('codeInterest', saved); render();
}
// which statuses the list shows; null shows them all. Pull requests start with the open ones only.
const DEFAULT_SHOWN = { pr: Sources.PR_STATUSES.filter((status) => !CLOSED_PR.includes(status)) };
export const shownStatuses = (view) => { const saved = store.get('codeShow') || {}; return view in saved ? saved[view] : DEFAULT_SHOWN[view] ?? null; };
export const isShown = (item) => { const statuses = shownStatuses(item.kind); return !statuses || statuses.includes(item.status); };
export function toggleShown(view, status) {
  const saved = store.get('codeShow') || {}, current = shownStatuses(view) || statusesOf(view);
  saved[view] = current.includes(status) ? current.filter((candidate) => candidate !== status) : [...current, status];
  store.set('codeShow', saved); render();
}
export const showAllStatuses = (view) => { store.set('codeShow', { ...(store.get('codeShow') || {}), [view]: null }); render(); };
export const starredRepos = () => store.get('codeStars') || [];
export const toggleStar = (repo) => { const stars = starredRepos(); store.set('codeStars', stars.includes(repo) ? stars.filter((starred) => starred !== repo) : [...stars, repo]); render(); };

// ---------- what to watch: chosen in Settings → Code ----------
export const CODE_DAYS = [7, 14, 30, 90, 365, 0];
export const RUN_COUNTS = [10, 25, 50, 100];
const AUTO_COUNT = 10;
export const codeDays = () => store.get('codeDays') ?? 14;
export const runsPerSource = () => store.get('codeRuns') || 10;
const sinceDate = () => (codeDays() ? new Date(Date.now() - codeDays() * DAY).toISOString().slice(0, 10) : '2000-01-01');
// [{ id, name }] you ticked, or null for the most recently active ones
export const watched = (host) => (store.get('codeWatch') || {})[host] ?? null;
export function setWatched(host, list) { store.set('codeWatch', { ...(store.get('codeWatch') || {}), [host]: list }); render(); }
const watchedIds = async (host, automatic) => watched(host)?.map((source) => source.id) ?? (await automatic()).slice(0, AUTO_COUNT);

// every page, however many there are; only the service's own rate limit stops it
const PAGE = 100;
export async function githubAll(apiPath) {
  const items = [];
  for (let page = 1; ; page++) {
    const batch = await api.code('github', `${apiPath}${apiPath.includes('?') ? '&' : '?'}per_page=${PAGE}&page=${page}`);
    items.push(...batch);
    if (batch.length < PAGE) return items;
  }
}
async function bitbucketAll(apiPath) {
  const items = [];
  for (let next = apiPath; next;) {
    const batch = await api.code('bitbucket', next);
    items.push(...batch.values);
    next = batch.next?.replace('https://api.bitbucket.org/2.0', '');
  }
  return items;
}
export const azure = (apiPath, requestOptions) => api.code('azure', apiPath, requestOptions);
export const inProject = (project) => `/${encodeURIComponent(project)}/_apis`;
async function azureAll(apiPath) {
  const items = [];
  for (let skip = 0; ; skip += PAGE) {
    const batch = (await azure(`${apiPath}&$top=${PAGE}&$skip=${skip}`)).value;
    items.push(...batch);
    if (batch.length < PAGE) return items;
  }
}

// Bitbucket retired its cross-workspace repository list in 2026: list your workspaces, then each one's repositories
let bitbucketWorkspaceList = null;
async function bitbucketWorkspaces() {
  const uuid = state.config.bitbucket.user?.uuid;
  if (bitbucketWorkspaceList?.uuid === uuid) return bitbucketWorkspaceList.list;
  const workspaces = (await bitbucketAll(`/user/workspaces?pagelen=${PAGE}`)).map((entry) => entry.workspace?.slug ?? entry.slug).filter(Boolean);
  if (!workspaces.length) throw new Error('Bitbucket shows no workspaces for this token. Create it with the read:workspace:bitbucket scope.');
  bitbucketWorkspaceList = { uuid, list: workspaces };
  return workspaces;
}
async function bitbucketRepos(perWorkspace) {
  const repoPath = (workspace) => `/repositories/${encodeURIComponent(workspace)}?role=member&sort=-updated_on&pagelen=${perWorkspace || PAGE}&fields=next,values.full_name,values.updated_on`;
  const repos = (await pool(await bitbucketWorkspaces(), 4, (workspace) => (perWorkspace ? api.code('bitbucket', repoPath(workspace)).then((page) => page.values) : bitbucketAll(repoPath(workspace))))).flat();
  return repos.sort((first, second) => (second.updated_on || '').localeCompare(first.updated_on || '')).map((repo) => repo.full_name);
}

// the full lists Settings offers to tick
export async function codeSources(host) {
  switch (host) {
    case 'github': return (await githubAll('/user/repos?sort=pushed&affiliation=owner,collaborator,organization_member')).map((repo) => ({ id: repo.full_name, name: repo.full_name }));
    case 'bitbucket': return (await bitbucketRepos()).map((fullName) => ({ id: fullName, name: fullName }));
    default: return (await azureAll('/_apis/projects?api-version=7.1')).map((project) => ({ id: project.name, name: project.name }));
  }
}

// ---------- loading ----------
// a review can be asked in any repository: every 30 minutes look in all of them, and keep reading the ones that had one
const SWEEP_EVERY = 30 * 60 * 1000;
const reviewSweeps = {};
const SWEEP_BATCH = 10; // checks per refresh: keeps a large workspace well inside the service's hourly request limit
async function reviewSources(host, allSources, hasPullRequestForMe) {
  const sweep = reviewSweeps[host] ||= { listedAt: 0, all: [], next: 0, lastHit: { ...(store.get('reviewSweepHits') || {})[host] } };
  if (Sources.needsRelist(sweep, Date.now(), SWEEP_EVERY)) {
    try { sweep.all = await allSources(); sweep.listedAt = Date.now(); } catch (error) { console.warn(`${host} sweep list:`, errorText(error)); }
  }
  const { batch, next } = Sources.nextBatch(sweep.all, sweep.next, SWEEP_BATCH);
  sweep.next = next;
  // a check that fails leaves the source as it was: unknown, not "no pull request here"
  await pool(batch, 4, async (source) => { if (await hasPullRequestForMe(source)) sweep.lastHit[source] = Date.now(); return true; });
  // a source found once stays read for the whole look-back, so a merge there is still seen; kept across restarts
  const keepSince = Date.now() - (codeDays() || 3650) * DAY;
  sweep.lastHit = Object.fromEntries(Object.entries(sweep.lastHit).filter(([, hitAt]) => hitAt > keepSince));
  store.set('reviewSweepHits', { ...(store.get('reviewSweepHits') || {}), [host]: sweep.lastHit });
  return Object.keys(sweep.lastHit);
}

const GITHUB_PR = 'number title url state isDraft merged createdAt updatedAt body headRefName baseRefName reviewDecision repository { nameWithOwner } author { login } comments { totalCount } reviews { totalCount } '
  + 'latestReviews(first: 20) { nodes { author { login } state } } reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } ... on Team { name } ... on Bot { login } ... on Mannequin { login } } } } commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }';
const GITHUB_ISSUE = 'number title url state updatedAt body repository { nameWithOwner } author { login } comments { totalCount } milestone { dueOn } labels(first: 10) { nodes { name } }';
const githubSearchQuery = (fields) => `query($search: String!, $after: String) { search(query: $search, type: ISSUE, first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { ${fields} } } }`;
// GitHub's search itself stops at 1,000 results
async function githubSearch(search, fields) {
  const nodes = [];
  for (let after = null; ;) {
    const response = await api.code('github', '/graphql', post({ query: githubSearchQuery(fields), variables: { search, after } }));
    if (!response.data) throw new Error(`GitHub: ${response.errors?.[0]?.message || 'no answer'}`);
    nodes.push(...response.data.search.nodes.filter((node) => node.number));
    if (!response.data.search.pageInfo.hasNextPage) return nodes;
    after = response.data.search.pageInfo.endCursor;
  }
}

async function loadGithub() {
  const login = state.config.github.user.login;
  const reposPromise = watchedIds('github', async () => (await api.code('github', `/user/repos?sort=pushed&per_page=${AUTO_COUNT}&affiliation=owner,collaborator,organization_member`)).map((repo) => repo.full_name));
  const [mineOpen, mine, review, reviewed, issues, runs, repos] = await Promise.all([
    githubSearch('is:pr is:open author:@me archived:false', `... on PullRequest { ${GITHUB_PR} }`),
    githubSearch(`is:pr author:@me updated:>=${sinceDate()}`, `... on PullRequest { ${GITHUB_PR} }`),
    githubSearch('is:pr is:open review-requested:@me archived:false', `... on PullRequest { ${GITHUB_PR} }`),
    githubSearch(`is:pr reviewed-by:@me -author:@me updated:>=${sinceDate()}`, `... on PullRequest { ${GITHUB_PR} }`),
    githubIssues(),
    reposPromise.then((repoNames) => pool(repoNames, 4, async (repo) => (await api.code('github', `/repos/${repo}/actions/runs?actor=${encodeURIComponent(login)}&created=>=${sinceDate()}&per_page=${runsPerSource()}`)).workflow_runs || [])),
    reposPromise,
  ]);
  update('code', (code) => { code.sources.github = repos; });
  const pullRequests = new Map();
  [...mineOpen, ...mine].forEach((node) => pullRequests.set(node.url, Sources.githubPullRequest(node, false, login)));
  reviewed.forEach((node) => pullRequests.set(node.url, Sources.githubPullRequest(node, false, login)));
  review.forEach((node) => pullRequests.set(node.url, Sources.githubPullRequest(node, true, login)));
  return [...pullRequests.values(), ...issues, ...runs.flat().map((run) => ({ ...Sources.githubRun(run), mine: true }))];
}

const BITBUCKET_PR_FIELDS = ['id', 'title', 'state', 'draft', 'updated_on', 'comment_count', 'description', 'author.display_name', 'author.uuid', 'source.branch.name', 'destination.repository.full_name', 'destination.branch.name', 'created_on',
  'links.html.href', 'participants.role', 'participants.state', 'participants.approved', 'participants.user.uuid', 'participants.user.display_name'].map((field) => 'values.' + field).concat('next').join(',');
async function loadBitbucket() {
  const uuid = state.config.bitbucket.user?.uuid;
  const repos = await watchedIds('bitbucket', () => bitbucketRepos(AUTO_COUNT));
  update('code', (code) => { code.sources.bitbucket = repos; });
  const openOrRecent = `(state="OPEN" OR updated_on > ${sinceDate()})`;
  const pullRequestList = (apiPath, query) => bitbucketAll(`${apiPath}?state=OPEN&state=MERGED&state=DECLINED&pagelen=50&q=${encodeURIComponent(query)}&fields=${BITBUCKET_PR_FIELDS}`);
  const [authored, reviewing, pipelines] = await Promise.all([
    bitbucketWorkspaces().then((workspaces) => pool(workspaces, 4, (workspace) => pullRequestList(`/workspaces/${encodeURIComponent(workspace)}/pullrequests/${encodeURIComponent(uuid)}`, openOrRecent))),
    reviewSources('bitbucket', () => bitbucketRepos(), async (repo) => (await api.code('bitbucket', `/repositories/${repo}/pullrequests?state=OPEN&state=MERGED&state=DECLINED&pagelen=1&q=${encodeURIComponent(`reviewers.uuid="${uuid}" AND ${openOrRecent}`)}`)).values.length > 0)
      .then((swept) => pool([...new Set([...repos, ...swept])], 4, (repo) => pullRequestList(`/repositories/${repo}/pullrequests`, `reviewers.uuid="${uuid}" AND ${openOrRecent}`))),
    pool(repos, 4, async (repo) => (await api.code('bitbucket', `/repositories/${repo}/pipelines?sort=-created_on&pagelen=${runsPerSource()}`)).values.map((pipeline) => ({ ...Sources.bitbucketPipeline(pipeline, repo), mine: pipeline.creator?.uuid === uuid }))),
  ]);
  const unique = [...new Map([...authored.flat(), ...reviewing.flat()].map((pullRequest) => [`${pullRequest.destination?.repository?.full_name}#${pullRequest.id}`, pullRequest])).values()];
  // the list has no build status: read it for open pull requests only
  const buildStates = new Map(await pool(unique.filter((pullRequest) => String(pullRequest.state).toLowerCase() === 'open'), 4, async (pullRequest) =>
    [pullRequest, (await api.code('bitbucket', `/repositories/${pullRequest.destination.repository.full_name}/pullrequests/${pullRequest.id}/statuses?pagelen=50`)).values.map((buildStatus) => buildStatus.state)]));
  const lastChecks = { passed: ['SUCCESSFUL'], failed: ['FAILED'], running: ['INPROGRESS'] };
  return [...unique.map((pullRequest) => {
    const previous = codeById(`bitbucket:pr:${pullRequest.destination?.repository?.full_name}#${pullRequest.id}`);
    return Sources.bitbucketPullRequest(pullRequest, uuid, buildStates.has(pullRequest) ? buildStates.get(pullRequest) : lastChecks[previous?.checks] || []); // a failed status read keeps the last result
  }), ...pipelines.flat()];
}

const AZURE_FIELDS = ['System.Title', 'System.State', 'System.WorkItemType', 'System.TeamProject', 'System.ChangedDate', 'Microsoft.VSTS.Scheduling.DueDate', 'Microsoft.VSTS.Scheduling.TargetDate', 'Microsoft.VSTS.Scheduling.StartDate', 'Microsoft.VSTS.Common.Priority', 'System.BoardColumn', 'System.AssignedTo'];
const AZURE_BATCH = 200; // the most ids workitemsbatch takes in one call

const azureWorkItems = async (wiql) => azureItemsById((await azure('/_apis/wit/wiql?api-version=7.1', post({ query: wiql }))).workItems.map((workItem) => workItem.id));
export async function azureItemsById(ids) {
  const batches = [];
  for (let index = 0; index < ids.length; index += AZURE_BATCH) batches.push(ids.slice(index, index + AZURE_BATCH));
  return (await Promise.all(batches.map(async (batch) => (await azure('/_apis/wit/workitemsbatch?api-version=7.1', post({ ids: batch, fields: AZURE_FIELDS, errorPolicy: 'omit' }))).value))).flat().filter(Boolean);
}

// open pull requests plus the ones closed inside the look-back period, where you're author or reviewer
async function azurePullRequests(project, userId) {
  const base = `${inProject(project)}/git/pullrequests?api-version=7.1`;
  const queries = ['creatorId', 'reviewerId'].flatMap((role) => [
    `${base}&searchCriteria.${role}=${userId}&searchCriteria.status=active`,
    `${base}&searchCriteria.${role}=${userId}&searchCriteria.status=all&searchCriteria.queryTimeRangeType=closed&searchCriteria.minTime=${sinceDate()}`,
  ]);
  return (await Promise.all(queries.map(azureAll))).flat();
}

// people's comments on an Azure pull request, without the system notes
const azureTextComments = async (project, repoId, id) => (await azure(`${inProject(project)}/git/repositories/${repoId}/pullRequests/${id}/threads?api-version=7.1`)).value
  .flatMap((thread) => (thread.comments || []).filter((comment) => String(comment.commentType).toLowerCase() === 'text' && !comment.isDeleted)
    .map((comment) => ({ id: `${thread.id}.${comment.id}`, author: comment.author?.displayName, date: comment.publishedDate, text: comment.content || '' })));

async function loadAzure() {
  const { org, user } = state.config.azure;
  const projects = await watchedIds('azure', async () => (await azure(`/_apis/projects?$top=${AUTO_COUNT}&api-version=7.1`)).value.map((project) => project.name));
  update('code', (code) => { code.sources.azure = projects; });
  const [pullRequests, builds, workItems] = await Promise.all([
    reviewSources('azure', async () => (await azureAll('/_apis/projects?api-version=7.1')).map((project) => project.name),
      async (project) => (await Promise.all(['reviewerId', 'creatorId'].flatMap((role) => [
        azure(`${inProject(project)}/git/pullrequests?searchCriteria.${role}=${user.id}&searchCriteria.status=active&$top=1&api-version=7.1`),
        azure(`${inProject(project)}/git/pullrequests?searchCriteria.${role}=${user.id}&searchCriteria.status=all&searchCriteria.queryTimeRangeType=closed&searchCriteria.minTime=${sinceDate()}&$top=1&api-version=7.1`),
      ]))).some((response) => response.value.length > 0))
      .then((swept) => pool([...new Set([...projects, ...swept])], 4, (project) => azurePullRequests(project, user.id))),
    pool(projects, 4, async (project) => (await azure(`${inProject(project)}/build/builds?requestedFor=${user.id}&minTime=${sinceDate()}&$top=${runsPerSource()}&queryOrder=queueTimeDescending&api-version=7.1`)).value),
    azureIssues(),
  ]);
  const unique = [...new Map(pullRequests.flat().map((pullRequest) => [pullRequest.pullRequestId, pullRequest])).values()];
  // the list has no comment count, so read it for open pull requests: new comments can then notify you
  const counts = new Map(await pool(unique.filter((pullRequest) => String(pullRequest.status).toLowerCase() === 'active'), 4, async (pullRequest) => [pullRequest.pullRequestId, (await azureTextComments(pullRequest.repository.project.name, pullRequest.repository.id, pullRequest.pullRequestId)).length]));
  return [
    ...unique.map((pullRequest) => Sources.azurePullRequest(pullRequest, org, user.id, counts.has(pullRequest.pullRequestId) ? counts.get(pullRequest.pullRequestId) : codeById(`azure:pr:${pullRequest.pullRequestId}`)?.comments ?? null)),
    ...builds.flat().map((build) => ({ ...Sources.azureBuild(build), mine: true })), ...workItems,
  ];
}

const githubIssues = async () => (await githubSearch('is:issue is:open assignee:@me archived:false', `... on Issue { ${GITHUB_ISSUE} }`)).map((node) => ({ ...Sources.githubIssue(node), mine: true }));
const azureIssues = async () => (await azureWorkItems("SELECT [System.Id] FROM WorkItems WHERE [System.AssignedTo] = @Me AND [System.State] NOT IN ('Closed', 'Done', 'Removed', 'Completed') ORDER BY [System.ChangedDate] DESC"))
  .map((workItem) => ({ ...Sources.azureWorkItem(workItem, state.config.azure.org), mine: true }));
const byUpdated = (firstItem, secondItem) => (new Date(secondItem.updated) || 0) - (new Date(firstItem.updated) || 0);
// a just-completed issue keeps your copy, in case the host's search still lists it open
const keepCompleted = (item) => (recentlyCompleted(item.id) && codeById(item.id)) || item;

const LOADERS = { github: loadGithub, bitbucket: loadBitbucket, azure: loadAzure };
let loadingCode = null, codeLoadsDone = 0;
export const loadCode = () => (loadingCode ||= loadCodeNow().finally(() => { loadingCode = null; codeLoadsDone++; }));

// just your issues and work items, quietly: ahead of the slow full load, and for the every-minute task refresh
let loadingIssues = null;
export const loadIssues = () => (loadingIssues ||= loadIssuesNow().finally(() => { loadingIssues = null; }));
async function loadIssuesNow() {
  const hosts = connectedHosts().filter((host) => host === 'github' || host === 'azure'), startedAfter = codeLoadsDone;
  if (!hosts.length) return;
  const results = await Promise.allSettled(hosts.map((host) => (host === 'github' ? githubIssues() : azureIssues())));
  if (codeLoadsDone !== startedAfter) return; // a full load landed meanwhile: its answer is newer
  const fresh = hosts.filter((host, index) => results[index].status === 'fulfilled' && connectedHosts().includes(host));
  if (!fresh.length) return;
  const issues = results.flatMap((result, index) => (fresh.includes(hosts[index]) ? result.value : [])).map(keepCompleted);
  update('code', (code) => { code.items = [...code.items.filter((item) => !(item.kind === 'issue' && fresh.includes(item.host))), ...issues].sort(byUpdated); });
}

async function loadCodeNow() {
  const hosts = connectedHosts(), items = [];
  if (!hosts.length) { update('code', (code) => { code.items = []; }); return; }
  const loaded = [];
  (await Promise.allSettled(hosts.map((host) => LOADERS[host]()))).forEach((result, hostIndex) => {
    if (result.status === 'fulfilled') { items.push(...result.value); loaded.push(hosts[hostIndex]); return; }
    toast(errorText(result.reason));
    items.push(...state.code.items.filter((item) => item.host === hosts[hostIndex])); // a host that failed keeps what it showed
  });
  const stillConnected = new Set(connectedHosts()); // a host disconnected while this load ran stays gone
  items.splice(0, items.length, ...new Map(items.filter((item) => stillConnected.has(item.host)).map((item) => [item.id, item])).values()); // a repo listed twice gives its runs twice
  loaded.splice(0, loaded.length, ...loaded.filter((host) => stillConnected.has(host)));
  const sorted = items.map(keepCompleted).sort(byUpdated);
  update('code', (code) => { code.items = sorted; code.loaded = true; });
  noticeChanges(loaded, sorted);
}

// ---------- what changed since the last refresh: unread dots, and notices for statuses you're interested in ----------
const signature = (item) => `${item.status}|${item.comments ?? ''}|${item.reviewers.length}`;
// in words, what changed about an item since it was last seen ('' when nothing worth saying)
function changeLabel(item, before, beforeStatus, beforeComments, beforeReviewers) {
  switch (true) {
    case !before: return `New ${KIND_NAME[item.kind]}`;
    case beforeStatus !== item.status: return `${beforeStatus} → ${item.status}`;
    case beforeComments !== '' && +item.comments > +beforeComments: return 'New comment';
    case beforeReviewers !== undefined && item.reviewers.length > +beforeReviewers: return 'Reviewers added'; // signatures saved before reviewers were tracked have no third part
    default: return '';
  }
}
// hosts: the ones that loaded this time; a host that failed is never marked as seen, so its first real load stays quiet
function noticeChanges(hosts, items) {
  const seen = store.get('codeSeen') || {}, unread = state.code.unread, changes = [], allChanges = [];
  for (const item of items) {
    const before = seen[item.id];
    if (!seen[`@${item.host}`] || before === signature(item)) continue; // a host's first load only records what exists
    const [beforeStatus, beforeComments, beforeReviewers] = (before || '').split('|');
    const what = changeLabel(item, before, beforeStatus, beforeComments, beforeReviewers);
    if (!what) continue;
    unread.add(item.id);
    allChanges.push({ item, isNew: !before, beforeStatus, beforeReviewers });
    const task = linkedGids(item).map(taskById).find(Boolean);
    const starredOut = item.kind === 'run' && starredRepos().length && !starredRepos().includes(item.repo);
    if ((isInterested(item) && !starredOut) || task) changes.push({ item, what: task ? `${what} · ${task.name}` : what });
  }
  // an item missing this time (a request failed, or it left the list) keeps its entry, so its return isn't news
  const current = new Set(items.map((item) => item.id));
  const kept = Object.entries(seen).filter(([seenKey]) => !seenKey.startsWith('@') && !current.has(seenKey)).slice(-3000);
  const nextSeen = Object.fromEntries([...Object.entries(seen).filter(([seenKey]) => seenKey.startsWith('@')), ...hosts.map((host) => [`@${host}`, 1]), ...kept, ...items.map((item) => [item.id, signature(item)])]);
  store.set('codeSeen', nextSeen);
  [...unread].filter((id) => !(id in nextSeen)).forEach((id) => unread.delete(id));
  store.set('codeUnread', [...unread]);
  if (changes.length === 1) notify(`${HOST_NAME[changes[0].item.host]}: ${changes[0].what}`, changes[0].item.title, () => gotoCode(changes[0].item.id));
  else if (changes.length > 1) notify(`${changes.length} updates in Code`, changes.slice(0, 3).map((change) => `${change.what}: ${change.item.title}`).join('\n'), showCode);
  runTaskActions(allChanges);
  codeEvents(allChanges, linkedGids); // automations that start on pull request or pipeline changes (only if one listens)
}

// ---------- telling linked tasks how a pull request is doing ----------
export const DEFAULT_TEMPLATES = {
  review: '[{pr}]({link}) is currently being reviewed by {reviewers}, and it is under review.',
  merged: '[{pr}]({link}) is merged to {branch}.',
};
export const taskTemplates = () => ({ ...DEFAULT_TEMPLATES, ...(store.get('taskTemplates') || {}) });
export const taskActions = () => ({ onReview: false, onMerge: false, moveTo: '', ...(store.get('taskActions') || {}) });
const noLinks = (text) => String(text ?? '').replace(/[[\]]/g, ''); // others write these: they mustn't become links in your comment
export const statusComment = (item, which = item.status === 'Merged' ? 'merged' : 'review') => Sources.fillTemplate(taskTemplates()[which], {
  pr: `PR #${item.number}`, link: item.url, title: noLinks(item.title), reviewers: noLinks(item.reviewers.map((reviewer) => reviewer.name).join(', ')) || 'no one yet',
  branch: noLinks(item.target) || 'its target branch', source: noLinks(item.branch), author: noLinks(item.author), repo: noLinks(item.repo),
});

export async function commentOnTask(gid, text) {
  if (isJira(gid)) await api.jira(`/issue/${encodeURIComponent(gid.slice(5))}/comment`, post({ body: Sources.atlassianWithLinks(text) }));
  else await api.asana(`/tasks/${gid}/stories`, post({ data: { html_text: Sources.asanaHtml(text) } }));
}

// when your pull request gets reviewers or merges: comment on its linked tasks (and move them), once each, if you turned it on
const RECENT_PR = 3 * DAY;
let taskActionsRunning = Promise.resolve();
const runTaskActions = (changes) => (taskActionsRunning = taskActionsRunning.then(() => runTaskActionsNow(changes)).catch(() => {}));
async function runTaskActionsNow(changes) {
  const actions = taskActions();
  if (!actions.onReview && !actions.onMerge) return;
  const posted = store.get('taskPosts') || {};
  for (const { item, isNew, beforeStatus, beforeReviewers } of changes.filter((change) => change.item.kind === 'pr' && change.item.mine)) {
    // only real transitions act: a pull request that merged now, or one that just got reviewers or was just opened
    const mergedNow = item.status === 'Merged' && !isNew && beforeStatus !== 'Merged';
    const reviewNow = item.reviewers.length && !CLOSED_PR.includes(item.status) && (isNew ? Date.now() - new Date(item.created) < RECENT_PR : beforeReviewers !== undefined && item.reviewers.length > +beforeReviewers);
    const which = mergedNow && actions.onMerge ? 'merged' : reviewNow && actions.onReview ? 'review' : null;
    if (!which) continue;
    for (const gid of linkedGids(item).filter((ref) => taskById(ref) && takesComments(ref))) {
      const postKey = `${item.id}|${gid}|${which}`;
      if (posted[postKey]) continue; // posted before these went through the automation engine
      // The engine records the comment before it's sent and settles it from the answer, so it's posted once: the key
      // makes this change of this pull request one run, and a comment whose outcome is unknown is checked, not resent.
      try {
        const { created, run } = await api.automationPrUpdate({ task: String(gid), text: statusComment(item, which), moveTo: which === 'merged' ? actions.moveTo.trim() : '' }, `pr:${postKey}`);
        if (!created) continue;
        const name = taskById(gid)?.name || 'Task';
        if (run.status === 'succeeded') toast(`${name}: posted that ${item.title} ${which === 'merged' ? 'merged' : 'is under review'}`);
        else if (run.status === 'needs_reconciliation') toast(`${name}: not sure the comment was posted. Check it under Settings → Automations`);
        else if (['failed', 'cancelled'].includes(run.status)) toast(`${name}: ${run.error || run.status}`);
      } catch (error) { toast(`${taskById(gid)?.name || 'Task'}: ${errorText(error)}`); }
    }
  }
}

// ---------- navigation ----------
export function showCode() {
  state.view = 'code';
  if (!state.code.loaded) loadCode().then(render);
  render();
}
export function markAllRead(view) {
  update('code', (code) => { code.items.filter((item) => item.kind === view).forEach((item) => code.unread.delete(item.id)); });
  store.set('codeUnread', [...state.code.unread]);
}
export function openCodeSettings() { state.backTo = 'code'; state.view = 'setup'; state.fromSettings = true; state.setupTab = 'code'; render(); }
export function forgetHost(host) {
  delete reviewSweeps[host];
  const { [host]: _forgotten, ...otherHits } = store.get('reviewSweepHits') || {};
  store.set('reviewSweepHits', otherHits);
  const seen = store.get('codeSeen') || {};
  store.set('codeSeen', Object.fromEntries(Object.entries(seen).filter(([seenKey]) => seenKey !== `@${host}` && !seenKey.startsWith(`${host}:`))));
}
export function closeCodeItem() { update('code', (code) => { code.selection = null; code.detail = null; }); }
export function gotoCode(id) { state.view = 'code'; openCodeItem(id); }
export const selectedCodeItem = () => codeById(state.code.selection);

// tasks, Jira issues and Azure work items this item names
// links you made by hand, kept apart from email links
export const manualLinks = (item) => state.codeLinks[item.id] || [];
export async function setCodeLinks(item, gids) { state.codeLinks = await api.setCodeLinks(item.id, gids); render(); }
const linkedGids = (item) => [...new Set([...item.links, ...manualLinks(item)])];

// tasks whose names share words with the pull request, like the suggestions on an email
export const suggestedTasks = (item) => {
  const linked = new Set(linkedGids(item));
  return Urgency.matchTasks({ subject: item.title, snippet: `${item.branch} ${item.text}`.slice(0, 2000) }, allTasks()).filter((task) => !linked.has(task.gid) && takesComments(task.gid)).slice(0, 5);
};

let byId = new Map(), byIdFrom = null;
const codeById = (id) => { if (byIdFrom !== state.code.items) { byId = new Map(state.code.items.map((item) => [item.id, item])); byIdFrom = state.code.items; } return byId.get(id); };

// a task that isn't loaded still links: it opens by its id, and a Jira key counts only if its project exists
export const linkedOf = (item) => linkedGids(item).map((ref) => {
  const task = taskById(ref);
  if (task) return { id: ref, name: task.name, open: () => gotoTask(ref) };
  const [source, id] = ref.includes(':') ? ref.split(':') : ['asana', ref];
  switch (source) {
    case 'azure': {
      const workItem = codeById(ref);
      if (workItem) return { id: ref, name: `${workItem.type} ${workItem.number} ${workItem.title}`, open: () => gotoCode(ref) };
      return state.config.azure?.connected && { id: ref, name: `Azure work item ${id}`, open: () => api.open(`https://dev.azure.com/${state.config.azure.org}/_workitems/edit/${id}`) };
    }
    case 'jira': return state.jiraProjectKeys?.has(id.split('-')[0]) && { id: ref, name: id, open: () => gotoTask(ref) };
    default: return state.config.asana.connected && { id: ref, name: `Asana task ${id}`, open: () => gotoTask(ref) };
  }
}).filter(Boolean);
// a review asked of you, your pull request sent back or failing, or the newest run on your branch failing
// ponytail: newest run per branch, so a second failing workflow on a branch hides behind a passing one
const NEEDS_YOU = { 'Review requested': 'Your review is requested', 'Changes requested': 'Changes requested on your pull request', 'Checks failing': 'Checks failing on your pull request' };
export function codeNeedsYou() {
  const branchOf = (item) => `${item.host}|${item.repo}|${item.branch}`, newestRun = new Map(); // items are sorted newest first
  state.code.items.filter((item) => item.kind === 'run' && item.mine).forEach((run) => { if (!newestRun.has(branchOf(run))) newestRun.set(branchOf(run), run); });
  // the pull request already says its checks fail, or the branch is finished
  state.code.items.filter((item) => item.kind === 'pr' && item.mine && ['Checks failing', ...CLOSED_PR].includes(item.status)).forEach((pullRequest) => newestRun.delete(branchOf(pullRequest)));
  return [
    ...state.code.items.filter((item) => item.kind === 'pr' && (item.mine ? ['Changes requested', 'Checks failing'].includes(item.status) : item.status === 'Review requested'))
      .map((item) => ({ item, why: NEEDS_YOU[item.status], tier: item.status === 'Changes requested' ? 1 : 0 })),
    ...[...newestRun.values()].filter((run) => run.status === 'Failed').map((item) => ({ item, why: `Build failing${item.branch ? ` on ${item.branch}` : ''}`, tier: 0 })),
  ];
}
// one pass over code items: gids any item names, and per gid your merged pull requests unless one of yours is still open
export function codeLinks() {
  const coded = new Set(), merged = new Map(), stillOpen = new Set();
  for (const item of state.code.items) {
    const gids = linkedGids(item);
    gids.forEach((gid) => coded.add(gid));
    if (item.kind !== 'pr' || !item.mine) continue;
    if (item.status === 'Merged') gids.forEach((gid) => merged.set(gid, [...(merged.get(gid) || []), item]));
    else if (!CLOSED_PR.includes(item.status)) gids.forEach((gid) => stillOpen.add(gid));
  }
  stillOpen.forEach((gid) => merged.delete(gid));
  return { coded, merged };
}
export const codeForTask = (gid) => state.code.items.filter((item) => linkedGids(item).includes(gid));

// notification emails from the code hosts, matched to an item by its title
const CODE_SENDER = /(^|[@.])(github\.com|bitbucket\.org|dev\.azure\.com|visualstudio\.com)$|^azuredevops@microsoft\.com$/;
const MIN_TITLE = 8; // shorter titles match too many unrelated subjects
const isCodeMail = (email) => CODE_SENDER.test(email.fromAddress || '');
const mentions = (email, item) => item.title.length >= MIN_TITLE && (email.subject || '').toLowerCase().includes(item.title.toLowerCase());
export const mailForCode = (item) => state.emails.filter((email) => isCodeMail(email) && mentions(email, item));
export const codeForMail = (email) => (isCodeMail(email) ? state.code.items.filter((item) => item.kind !== 'run' && mentions(email, item)) : []);

// ---------- detail: description, comments and (for issues) the states it can move to ----------
async function fetchComments(item) {
  const { ref } = item;
  switch (`${item.host}:${item.kind}`) {
    case 'github:pr': case 'github:issue':
      return (await githubAll(`/repos/${ref.repo}/issues/${ref.number}/comments`)).map((comment) => ({ id: comment.id, author: comment.user?.login, date: comment.created_at, text: comment.body || '' }));
    case 'bitbucket:pr':
      return (await bitbucketAll(`/repositories/${ref.repo}/pullrequests/${ref.id}/comments?pagelen=100`)).filter((comment) => !comment.deleted)
        .map((comment) => ({ id: comment.id, author: comment.user?.display_name, date: comment.created_on, text: comment.content?.raw || '' }));
    case 'azure:pr':
      return (await azureTextComments(ref.project, ref.repoId, ref.id)).sort((firstComment, secondComment) => new Date(firstComment.date) - new Date(secondComment.date));
    case 'azure:issue':
      return (await azure(`${inProject(ref.project)}/wit/workItems/${ref.id}/comments?api-version=7.1-preview.4`)).comments.reverse()
        .map((comment) => ({ id: comment.id, author: comment.createdBy?.displayName, date: comment.createdDate, text: htmlLines(comment.text) }));
    default: return [];
  }
}

// a pipeline run's jobs and steps (Sources.githubJobs / bitbucketSteps / azureTimeline: one shape for all three)
async function fetchRunSteps(item) {
  const [, , rest] = item.id.split(':');
  switch (item.host) {
    case 'github': return Sources.githubJobs(await api.code('github', `/repos/${item.repo}/actions/runs/${rest}/jobs?per_page=100`));
    case 'bitbucket': return Sources.bitbucketSteps(await api.code('bitbucket', `/repositories/${item.repo}/pipelines/${item.number}/steps/?pagelen=100`));
    case 'azure': return Sources.azureTimeline(await azure(`${inProject(item.repo)}/build/builds/${item.number}/timeline?api-version=7.1`));
    default: return [];
  }
}

async function fetchIssueExtras(item) {
  if (item.kind !== 'issue') return {};
  if (item.host === 'github') return { states: ['Open', 'Closed'] };
  const [workItem, states] = await Promise.all([
    azure(`/_apis/wit/workitems/${item.ref.id}?fields=System.Description&api-version=7.1`),
    azure(`${inProject(item.ref.project)}/wit/workitemtypes/${encodeURIComponent(item.ref.type)}/states?api-version=7.1`),
  ]);
  return { description: htmlLines(workItem.fields?.['System.Description'] || ''), states: states.value.map((workItemState) => workItemState.name) };
}

export async function openCodeItem(id) {
  const isNewest = latest('codeDetail'); // a newer open of any item, or this one again, wins
  const code = state.code, item = codeById(id);
  if (!item) { render(); return; }
  code.selection = id; code.view = item.kind;
  if (code.unread.delete(id)) store.set('codeUnread', [...code.unread]);
  code.detail = { id, loading: true };
  render();
  if (item.kind === 'run') {
    try { const jobs = await fetchRunSteps(item); if (isNewest()) code.detail = { id, jobs }; } catch (error) { if (isNewest()) code.detail = { id, error: errorText(error) }; }
    render();
    return;
  }
  try {
    const [comments, extras] = await Promise.all([fetchComments(item), fetchIssueExtras(item)]);
    if (isNewest()) code.detail = { id, comments, ...extras };
  } catch (error) { if (isNewest()) code.detail = { id, error: errorText(error) }; }
  render();
}

export async function postCodeComment(text) {
  const item = selectedCodeItem(), { ref } = item;
  text = text.trim();
  if (!text) throw new Error('Write a comment first');
  switch (`${item.host}:${item.kind}`) {
    case 'github:pr': case 'github:issue': await api.code('github', `/repos/${ref.repo}/issues/${ref.number}/comments`, post({ body: text })); break;
    case 'bitbucket:pr': await api.code('bitbucket', `/repositories/${ref.repo}/pullrequests/${ref.id}/comments`, post({ content: { raw: text } })); break;
    case 'azure:pr': await azure(`${inProject(ref.project)}/git/repositories/${ref.repoId}/pullRequests/${ref.id}/threads?api-version=7.1`, post({ comments: [{ parentCommentId: 0, content: text, commentType: 1 }], status: 1 })); break;
    case 'azure:issue': await azure(`${inProject(ref.project)}/wit/workItems/${ref.id}/comments?api-version=7.1-preview.4`, post({ text: escapeHtml(text).replace(/\n/g, '<br>') })); break;
    default: throw new Error("This item can't take comments");
  }
  toast(`Comment posted to ${HOST_NAME[item.host]}`);
  openCodeItem(item.id);
}

export async function writeIssueStatus(item, status) {
  if (item.host === 'github') await api.code('github', `/repos/${item.ref.repo}/issues/${item.ref.number}`, post({ state: status.toLowerCase() }, 'PATCH'));
  else await azure(`/_apis/wit/workitems/${item.ref.id}?api-version=7.1`, { method: 'PATCH', headers: { 'Content-Type': 'application/json-patch+json' }, body: JSON.stringify([{ op: 'add', path: '/fields/System.State', value: status }]) });
}
export const setItemStatus = (id, status, done = false) => {
  (done || Sources.ISSUE_DONE.test(status) ? markCompleted : unmarkCompleted)(id);
  update('code', (code) => { const item = code.items.find((candidate) => candidate.id === id); if (item) Object.assign(item, { status, done }); });
};

export async function setIssueStatus(status) {
  const item = selectedCodeItem(), before = item.status;
  setItemStatus(item.id, status); render();
  try {
    await writeIssueStatus(item, status);
    toast(`${item.title}: ${status}`);
  } catch (error) { setItemStatus(item.id, before); render(); toast(`Couldn't change it: ${errorText(error)}`); }
}

// state names differ by Azure process, so ask the work item type which of its states counts as completed
export async function completeIssue(id, item = codeById(id)) {
  if (!item) throw new Error('issue not found');
  const status = item.host === 'github' ? 'Closed'
    : (await azure(`${inProject(item.ref.project)}/wit/workitemtypes/${encodeURIComponent(item.ref.type)}/states?api-version=7.1`)).value.find((workItemState) => workItemState.category === 'Completed')?.name;
  if (!status) throw new Error(`${item.type} has no completed state`);
  await writeIssueStatus(item, status);
  setItemStatus(id, status, true);
}

export async function moveIssue(id, status) {
  const item = codeById(id);
  if (!item || item.status === status) return;
  if (item.host === 'github' && !/^(open|closed)$/i.test(status)) { toast('A GitHub issue can only be open or closed'); return; }
  try {
    await writeIssueStatus(item, status);
    setItemStatus(id, status);
    toast(`Moved to ${status}`);
  } catch (error) { toast(`Couldn't move it: ${errorText(error)}`); }
  render();
}


// ---------- start work: a branch for a task or issue, linked to it, and the item moved to In Progress ----------
export const choiceKey = (choice) => `${choice.host}|${choice.repo}`;
const memoryKey = (gid) => (taskById(gid) || state.taskDetail?.task)?.projects?.[0]?.gid || 'any';
export const lastRepo = (gid) => (store.get('workRepos') || {})[memoryKey(gid)] || '';
const slug = (text) => String(text).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 40).replace(/-+$/, '');
export function branchName(gid, name) {
  const issue = codeById(gid), key = issue ? String(issue.number) : isJira(gid) ? gid.slice(5) : '';
  return `feature/${[key, slug(issue ? issue.title : String(name).replace(key, ''))].filter(Boolean).join('-') || `task-${gid}`}`;
}

const azureRepos = new Map(); // project -> promise of its repositories, once per session
const reposIn = (project) => {
  if (!azureRepos.has(project)) azureRepos.set(project, azure(`${inProject(project)}/git/repositories?api-version=7.1`)
    .then((response) => response.value.filter((repo) => !repo.isDisabled).map((repo) => ({ host: 'azure', repo: `${project}/${repo.name}`, id: repo.id, project }))).catch(() => { azureRepos.delete(project); return []; }));
  return azureRepos.get(project);
};
export async function repoChoices(gid) {
  const issue = codeById(gid), hosts = new Set(connectedHosts()), last = lastRepo(gid);
  if (issue?.host === 'github') return [{ host: 'github', repo: issue.repo }];
  const sources = (host) => (hosts.has(host) ? state.code.sources[host] || [] : []);
  const choices = issue?.host === 'azure' ? await reposIn(issue.ref.project)
    : [...sources('github').map((repo) => ({ host: 'github', repo })), ...sources('bitbucket').map((repo) => ({ host: 'bitbucket', repo })), ...(await pool(sources('azure'), 4, reposIn)).flat().filter(Boolean)];
  return [...choices].sort((first, second) => (choiceKey(second) === last) - (choiceKey(first) === last));
}

export async function githubGraphql(query, variables) {
  const response = await api.code('github', '/graphql', post({ query, variables }));
  if (!response.data || response.errors?.length) throw new Error(`GitHub: ${response.errors?.[0]?.message || 'no answer'}`);
  return response.data;
}
// an issue's own branch goes through createLinkedBranch, so GitHub shows it on the issue
async function githubBranch(repo, branch, issueNumber) {
  const [owner, name] = repo.split('/');
  const { repository } = await githubGraphql('query($owner: String!, $name: String!, $number: Int!, $withIssue: Boolean!) { repository(owner: $owner, name: $name) { id defaultBranchRef { target { oid } } issue(number: $number) @include(if: $withIssue) { id } } }',
    { owner, name, number: issueNumber || 0, withIssue: !!issueNumber });
  if (!repository?.defaultBranchRef) throw new Error(`${repo} has no default branch yet`);
  const oid = repository.defaultBranchRef.target.oid;
  if (repository.issue) await githubGraphql('mutation($input: CreateLinkedBranchInput!) { createLinkedBranch(input: $input) { linkedBranch { id } } }', { input: { issueId: repository.issue.id, oid, name: branch, repositoryId: repository.id } });
  else await api.code('github', `/repos/${repo}/git/refs`, post({ ref: `refs/heads/${branch}`, sha: oid }));
}
async function bitbucketBranch(repo, branch) {
  const main = (await api.code('bitbucket', `/repositories/${repo}`)).mainbranch?.name;
  if (!main) throw new Error(`${repo} has no main branch yet`);
  await api.code('bitbucket', `/repositories/${repo}/refs/branches`, post({ name: branch, target: { hash: main } }));
}
// returns a warning when the branch exists but the work item link failed
async function azureBranch(choice, branch, workItem) {
  const base = `${inProject(choice.project)}/git/repositories/${choice.id}`, repository = await azure(`${base}?api-version=7.1`);
  const head = (await azure(`${base}/refs?filter=${encodeURIComponent(String(repository.defaultBranch).replace(/^refs\//, ''))}&api-version=7.1`)).value.find((ref) => ref.name === repository.defaultBranch);
  if (!head) throw new Error(`${choice.repo} has no default branch yet`);
  const [result] = (await azure(`${base}/refs?api-version=7.1`, post([{ name: `refs/heads/${branch}`, oldObjectId: '0'.repeat(40), newObjectId: head.objectId }]))).value;
  if (!result?.success) throw new Error(`Azure DevOps: ${result?.customMessage || result?.updateStatus || 'branch not created'}`);
  if (!workItem) return '';
  try {
    await azure(`/_apis/wit/workitems/${workItem.ref.id}?api-version=7.1`, { method: 'PATCH', headers: { 'Content-Type': 'application/json-patch+json' },
      body: JSON.stringify([{ op: 'add', path: '/relations/-', value: { rel: 'ArtifactLink', url: `vstfs:///Git/Ref/${repository.project.id}%2F${repository.id}%2FGB${encodeURIComponent(branch)}`, attributes: { name: 'Branch' } } }]) });
    return '';
  } catch (error) { return `couldn't link it to the work item: ${errorText(error)}`; }
}

// Jira and Azure only; returns the new status, or '' when it already was in progress or has no such state
async function moveToInProgress(gid, issue) {
  if (isJira(gid)) {
    if ((taskById(gid) || state.taskDetail?.task)?.statusCat === 'indeterminate') return '';
    const { transitions } = await api.jira(`/issue/${encodeURIComponent(gid.slice(5))}/transitions`);
    const started = transitions.filter((transition) => transition.to?.statusCategory?.key === 'indeterminate');
    const pick = started.find((transition) => /progress/i.test(transition.to?.name || '')) || started[0];
    return pick ? transitionJira(gid, (transition) => transition.id === pick.id) : '';
  }
  if (issue?.host !== 'azure') return '';
  const states = (await azure(`${inProject(issue.ref.project)}/wit/workitemtypes/${encodeURIComponent(issue.ref.type)}/states?api-version=7.1`)).value;
  const status = states.find((workItemState) => workItemState.category === 'InProgress')?.name;
  if (!status || states.some((workItemState) => workItemState.name === issue.status && workItemState.category === 'InProgress')) return '';
  await writeIssueStatus(issue, status);
  setItemStatus(issue.id, status);
  return status;
}

export async function startWork(gid, name, choice) {
  const issue = codeById(gid), branch = branchName(gid, name);
  toast(`Creating ${branch}…`);
  let warning = '';
  try {
    switch (choice.host) {
      case 'github': await githubBranch(choice.repo, branch, issue?.host === 'github' ? issue.number : null); break;
      case 'bitbucket': await bitbucketBranch(choice.repo, branch); break;
      default: warning = await azureBranch(choice, branch, issue?.host === 'azure' ? issue : null);
    }
  } catch (error) { toast(`Couldn't create the branch: ${errorText(error)}`); return; }
  store.set('workRepos', { ...(store.get('workRepos') || {}), [memoryKey(gid)]: choiceKey(choice) });
  const moved = await moveToInProgress(gid, issue).catch(() => '');
  if (isJira(gid) && state.taskSelection === gid) openJira(gid);
  if (/^\d+$/.test(gid) && state.config.everhour?.connected && !state.timer) await startTimer(gid).catch(() => {}); // Everhour tracks Asana tasks; a running timer stays
  const command = `git fetch && git checkout ${branch}`;
  const copied = await api.copyText(command).then(() => true, () => false);
  toast(`Created ${branch} in ${choice.repo}${moved ? `, moved to ${moved}` : ''}${warning ? `, but ${warning}` : ''}. ${copied ? 'Copied' : 'Run'}: ${command}`);
  render();
}

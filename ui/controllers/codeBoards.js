// Azure Boards and GitHub Projects as Tasks boards: the board's own columns, drag a card to move it.
import Sources from '../models/sources';
import { state, api, render, toast, errorText, pool, taskById } from '../models/core';
import { azure, azureItemsById, completeIssue, connectedHosts, githubGraphql, gotoCode, post, setItemStatus, writeIssueStatus } from './code';

export const isCodeBoard = (gid) => /^(azboard|ghproject):/.test(String(gid || ''));
export const isCard = (gid) => String(gid || '').startsWith('ghitem:');
const teamPath = (project, team) => `/${encodeURIComponent(project)}/${encodeURIComponent(team)}/_apis`;
const cardById = (gid) => (state.board?.columns || []).flatMap((column) => column.tasks).find((card) => card.gid === gid);

// ponytail: once per session; your teams' boards on watched Azure projects, your and your orgs' first 20 GitHub projects
let loading = null;
export const loadCodeBoards = () => (loading ||= loadBoardsNow().catch(() => { loading = null; }));
async function loadBoardsNow() {
  const hosts = new Set(connectedHosts()), boards = [];
  if (hosts.has('azure')) {
    const teams = (await pool(state.code.sources.azure || [], 4, async (project) => (await azure(`/_apis/projects/${encodeURIComponent(project)}/teams?$mine=true&api-version=7.1`)).value.map((team) => ({ project, team: team.name })))).flat().filter(Boolean);
    const teamBoards = await pool(teams, 4, async ({ project, team }) => (await azure(`${teamPath(project, team)}/work/boards?api-version=7.1`)).value
      .map((board) => ({ gid: `azboard:${project}|${team}|${board.name}`, name: `Azure: ${team} · ${board.name}` })));
    boards.push(...teamBoards.flat().filter(Boolean));
  }
  if (hosts.has('github')) {
    const projects = (list, owner) => (list?.nodes || []).filter((project) => !project.closed).map((project) => ({ gid: `ghproject:${project.id}`, name: `GitHub: ${owner ? `${owner} · ` : ''}${project.title}` }));
    const viewer = (await api.code('github', '/graphql', post({ query: '{ viewer { projectsV2(first: 20) { nodes { id title closed } } organizations(first: 10) { nodes { login projectsV2(first: 20) { nodes { id title closed } } } } } }' })).catch(() => null))?.data?.viewer;
    if (viewer) boards.push(...projects(viewer.projectsV2), ...(viewer.organizations?.nodes || []).filter(Boolean).flatMap((org) => projects(org.projectsV2, org.login))); // partial data when one org refuses; none without the project scope
  }
  state.codeBoards = boards;
  render();
}

export async function loadCodeBoard(gid) {
  state.board = { source: gid, loading: true, columns: [] };
  render();
  try {
    const columns = gid.startsWith('azboard:') ? await azureBoard(gid) : await githubProject(gid);
    if (state.boardSource === gid) state.board = { source: gid, loading: false, columns };
  } catch (error) { toast(errorText(error)); if (state.boardSource === gid) state.board = { source: gid, loading: false, columns: [] }; }
  render();
}

// the team's current sprint; a team without sprints shows what changed in the last 30 days
async function azureBoard(gid) {
  const [project, team, boardName] = gid.slice('azboard:'.length).split('|'), base = teamPath(project, team);
  const board = await azure(`${base}/work/boards/${encodeURIComponent(boardName)}?api-version=7.1`);
  const quote = (text) => `'${String(text).replace(/'/g, "''")}'`;
  const types = [...new Set(board.columns.flatMap((column) => Object.keys(column.stateMappings || {})))].map(quote).join(', ');
  // teams sharing a project usually share sprints and differ by area path
  const teamField = await azure(`${base}/work/teamsettings/teamfieldvalues?api-version=7.1`);
  const field = `[${teamField.field?.referenceName || 'System.AreaPath'}]`;
  const areas = (teamField.values || []).map((area) => `${field} ${area.includeChildren ? 'UNDER' : '='} ${quote(area.value)}`).join(' OR ');
  const query = (extra) => azure(`${base}/wit/wiql?$top=300&api-version=7.1`, post({ query: `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.WorkItemType] IN (${types}) AND [System.State] <> 'Removed'${areas ? ` AND (${areas})` : ''} ${extra} ORDER BY [System.ChangedDate] DESC` }));
  const { workItems } = await query('AND [System.IterationPath] = @CurrentIteration').catch(() => query('AND [System.ChangedDate] >= @Today - 30'));
  const columns = board.columns.map((column) => ({ gid: column.name, name: column.name, stateMappings: column.stateMappings || {}, tasks: [] }));
  const me = state.config.azure.user?.id;
  for (const workItem of await azureItemsById(workItems.map((item) => item.id))) {
    const item = Sources.azureWorkItem(workItem, state.config.azure.org), assignee = workItem.fields['System.AssignedTo'];
    const column = columns.find((candidate) => candidate.name === workItem.fields['System.BoardColumn']) || columns.find((candidate) => candidate.stateMappings[item.type] === item.status);
    if (column) column.tasks.push({ ...Sources.issueTask(item), ...item, gid: item.id, name: `${item.type} ${item.number} ${item.title}`, mine: !!me && assignee?.id === me, assignee: assignee && assignee.id !== me ? { name: assignee.displayName } : null });
  }
  return columns;
}

const CONTENT = 'number title url state updatedAt repository { nameWithOwner } assignees(first: 10) { nodes { login } }';
async function githubProject(gid) {
  const projectId = gid.slice('ghproject:'.length), items = [];
  let field = null;
  for (let after = null, page = 0; page < 5; page++) { // ponytail: the first 500 items
    const { node } = await githubGraphql(`query($id: ID!, $after: String) { node(id: $id) { ... on ProjectV2 { field(name: "Status") { ... on ProjectV2SingleSelectField { id options { id name } } }
      items(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { id isArchived fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { optionId } }
        content { __typename ... on Issue { ${CONTENT} } ... on PullRequest { ${CONTENT} } ... on DraftIssue { title updatedAt assignees(first: 10) { nodes { login } } } } } } } } }`, { id: projectId, after });
    field = node.field;
    items.push(...node.items.nodes.filter((item) => !item.isArchived && item.content));
    if (!node.items.pageInfo.hasNextPage) break;
    after = node.items.pageInfo.endCursor;
  }
  if (!field?.options) throw new Error('this project has no single-select Status field');
  const login = state.config.github.user?.login;
  const columns = [...field.options.map((option) => ({ gid: option.id, name: option.name, tasks: [] })), { gid: NO_STATUS, name: 'No status', tasks: [] }];
  for (const item of items) {
    const content = item.content, repo = content.repository?.nameWithOwner || '';
    const card = {
      gid: `ghitem:${item.id}`, name: content.number ? `#${content.number} ${content.title}` : content.title, permalink_url: content.url || '', modified_at: content.updatedAt || null,
      due_on: null, notes: '', projects: repo ? [{ gid: `github:repo:${repo}`, name: repo }] : [], mine: (content.assignees?.nodes || []).some((assignee) => assignee.login === login),
      host: 'github', kind: content.__typename, ref: { repo, number: content.number }, project: { projectId, itemId: item.id, fieldId: field.id },
    };
    (columns.find((column) => column.gid === item.fieldValueByName?.optionId) || columns[columns.length - 1]).tasks.push(card);
  }
  return columns.filter((column) => column.gid !== NO_STATUS || column.tasks.length);
}
const NO_STATUS = 'gh-no-status'; // 'none' would make the board treat the column as fixed

// the Code tab's id for a card, so a card and the same issue in Tasks, Focus and Priority stay in step
const codeId = (card) => (card?.project ? (card.kind === 'Issue' ? `github:issue:${card.ref.repo}#${card.ref.number}` : '') : card?.gid || '');

function placeCard(gid, columnGid, changes = {}) {
  const card = cardById(gid);
  if (!card) return;
  state.board = { ...state.board, columns: state.board.columns.map((column) => ({ ...column, tasks: column.gid === columnGid ? [...column.tasks.filter((task) => task.gid !== gid), { ...card, ...changes }] : column.tasks.filter((task) => task.gid !== gid) })) };
}

export async function moveCard(gid, columnGid) {
  const source = state.board?.source, card = cardById(gid), column = state.board?.columns.find((candidate) => candidate.gid === columnGid);
  if (!card || !column || column.tasks.some((task) => task.gid === gid)) return;
  try {
    let status;
    if (card.project) {
      const { projectId, itemId, fieldId } = card.project, clear = columnGid === NO_STATUS;
      await githubGraphql(clear ? 'mutation($input: ClearProjectV2ItemFieldValueInput!) { clearProjectV2ItemFieldValue(input: $input) { clientMutationId } }'
        : 'mutation($input: UpdateProjectV2ItemFieldValueInput!) { updateProjectV2ItemFieldValue(input: $input) { clientMutationId } }',
      { input: { projectId, itemId, fieldId, ...(clear ? {} : { value: { singleSelectOptionId: columnGid } }) } });
    } else {
      status = column.stateMappings[card.type];
      if (!status || status === card.status) { toast('That column has the same state: move it on the board in Azure DevOps'); return; }
      await writeIssueStatus(card, status);
      setItemStatus(card.gid, status);
    }
    if (state.board?.source === source) placeCard(gid, columnGid, status ? { status } : {});
    toast(`Moved to ${column.name}`);
  } catch (error) { toast(`Couldn't move it: ${errorText(error)}`); }
  render();
}

export async function completeCard(gid) {
  const card = cardById(gid);
  if (!card) throw new Error('card not found');
  if (card.project && card.kind !== 'Issue') throw new Error('only issues can be completed here');
  await completeIssue(codeId(card), card.project ? { ...card, status: card.status || 'Open' } : card);
}

// your own issue opens in the Code tab; anything else opens on its site
export function openCard(gid) {
  const card = cardById(gid), id = card ? codeId(card) : gid;
  if (id && taskById(id)) return gotoCode(id);
  const url = card?.permalink_url || taskById(gid)?.permalink_url;
  if (url) api.open(url); else toast('A draft lives only in the GitHub project');
  return undefined;
}

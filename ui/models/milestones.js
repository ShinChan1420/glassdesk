// Milestones for the calendar: Asana milestone tasks on your boards, Jira versions of your issues' projects, GitHub milestones of your repositories.
import { state, api, render, toast, store, errorText, pool, key, DAY } from './core';
import { asanaAll } from '../controllers/data';
import { watched, githubAll } from '../controllers/code';

const RECENT_DAYS = 30;
const recentlyDone = (date) => date && Date.now() - new Date(date) < RECENT_DAYS * DAY;

// [{ id, name }] Asana projects you ticked in Settings, or null for your 10 busiest boards
export const milestoneBoards = () => store.get('milestoneBoards') ?? null;
export const setMilestoneBoards = (list) => { store.set('milestoneBoards', list); state.milestones = null; render(); };
export const asanaProjects = async () => (await asanaAll(`/workspaces/${state.config.asana.workspaceGid}/projects?archived=false&opt_fields=name`)).map((project) => ({ id: project.gid, name: project.name }));

async function asanaMilestones() {
  if (!state.config.asana.connected) return [];
  const since = new Date(Date.now() - RECENT_DAYS * DAY).toISOString();
  const boards = milestoneBoards()?.map((board) => ({ gid: board.id, name: board.name })) ?? state.boards.slice(0, 10);
  const perBoard = await pool(boards, 4, async (board) => (await asanaAll(`/projects/${board.gid}/tasks?completed_since=${since}&opt_fields=name,due_on,completed,resource_subtype,permalink_url`))
    .filter((task) => String(task.resource_subtype).toLowerCase() === 'milestone')
    .map((task) => ({ id: `asana:${task.gid}`, gid: task.gid, source: 'Asana', name: task.name, project: board.name, due: task.due_on, done: task.completed, url: task.permalink_url })));
  return perBoard.flat();
}

async function jiraMilestones() {
  if (!state.config.jira.connected) return [];
  const projectKeys = [...new Set(state.jira.flatMap((task) => task.projects.map((project) => project.gid.slice(5))))];
  const versions = (await pool(projectKeys, 4, async (projectKey) => (await api.jira(`/project/${encodeURIComponent(projectKey)}/versions`))
    .filter((version) => !version.archived && (!version.released || recentlyDone(version.releaseDate)))
    .map((version) => ({ id: `jira:${version.id}`, versionId: version.id, source: 'Jira', name: version.name, project: projectKey, due: version.releaseDate || null, done: version.released,
      url: `${state.config.jira.site}/projects/${projectKey}/versions/${version.id}` })))).flat();
  await pool(versions.filter((version) => !version.done), 4, async (version) => {
    const counts = await api.jira(`/version/${version.versionId}/unresolvedIssueCount`);
    Object.assign(version, { open: counts.issuesUnresolvedCount, total: counts.issuesCount });
    return true;
  });
  return versions;
}

async function githubMilestones() {
  if (!state.config.github?.connected) return [];
  const repos = [...new Set([...(watched('github')?.map((repo) => repo.id) || []), ...state.code.items.filter((item) => item.host === 'github' && item.kind !== 'run').map((item) => item.repo)])];
  return (await pool(repos, 4, async (repo) => (await githubAll(`/repos/${repo}/milestones?state=all&sort=due_on&direction=desc`))
    .filter((milestone) => milestone.state === 'open' || recentlyDone(milestone.closed_at))
    .map((milestone) => ({ id: `github:${milestone.id}`, source: 'GitHub', name: milestone.title, project: repo, due: milestone.due_on ? milestone.due_on.slice(0, 10) : null,
      done: milestone.state === 'closed', url: milestone.html_url, open: milestone.open_issues, total: milestone.open_issues + milestone.closed_issues })))).flat();
}

export async function loadMilestones() {
  state.milestones = { loading: true, list: state.milestones?.list || [] }; render();
  const results = await Promise.allSettled([asanaMilestones(), jiraMilestones(), githubMilestones()]);
  results.filter((result) => result.status === 'rejected').forEach((result) => toast(`Milestones: ${errorText(result.reason)}`));
  const list = results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
  state.milestones = { loading: false, at: Date.now(), list: list.sort((first, second) => (first.due || '9999').localeCompare(second.due || '9999')) };
  render();
}

// the quick check: done, overdue, due within a week, later, or no date yet
export function milestoneState(milestone, today = key(new Date())) {
  if (milestone.done) return 'Done';
  if (!milestone.due) return 'No date';
  if (milestone.due < today) return 'Overdue';
  return milestone.due <= key(new Date(Date.now() + 7 * DAY)) ? 'Due this week' : 'Upcoming';
}

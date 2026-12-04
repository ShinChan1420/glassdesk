// Jira: issues assigned to you, shown as tasks; status transitions and comments.
// Split out of data.js by feature; functions still change `state` and then call render() (see core.js).
/* eslint-disable no-unused-vars */
import Urgency from '../models/urgency';
import Sources from '../models/sources';
import { codeOn, loadCode } from './code';
import { loadMilestones } from '../models/milestones';
import { state, api, render, latest, toast, store, loadStore, errorText, decodeEntities, htmlToText, hue, initials, pool, DAY, key, allTasks, taskById, isJira, accountOf, primaryGoogle, providerName } from '../models/core';
import { GMAIL, GRAPH, GCAL, escapeHtml } from '../api/endpoints';


// ---------- Jira (issues assigned to me, shown as tasks) ----------
export const JIRA_FIELDS = ['summary', 'status', 'duedate', 'updated', 'project', 'assignee', 'priority'];
export async function loadJira() {
  if (!state.config.jira.connected) { state.jira = []; return; }
  let issues = [], nextPageToken;
  for (let page = 0; page < 5; page++) { // ponytail: first 500 open issues; raise if someone has more
    const response = await api.jira('/search/jql', { method: 'POST', body: JSON.stringify({ jql: 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC', fields: JIRA_FIELDS, maxResults: 100, nextPageToken }) });
    issues = issues.concat(response.issues || []);
    nextPageToken = response.nextPageToken;
    if (!nextPageToken || response.isLast) break;
  }
  state.jira = issues.map((issue) => Sources.jiraTask(state.config.jira.site, issue));
  // every project you can see, so a key named in a pull request can link to an issue that isn't yours
  state.jiraProjectKeys = new Set((await api.jira('/project').catch(() => [])).map((project) => project.key));
  state.jiraLoaded = true;
}

// one column per status, in workflow order: to do, in progress, then done
const CAT_ORDER = { new: 0, indeterminate: 1, done: 2 };
export function jiraColumns() {
  const columns = new Map();
  for (const task of state.jira) {
    if (!columns.has(task.status)) columns.set(task.status, { gid: task.status, name: task.status, cat: CAT_ORDER[task.statusCat] ?? 1, tasks: [] });
    columns.get(task.status).tasks.push(task);
  }
  return [...columns.values()].sort((firstColumn, secondColumn) => firstColumn.cat - secondColumn.cat || firstColumn.name.localeCompare(secondColumn.name));
}

export async function openJira(gid) {
  const isNewest = latest('taskDetail'); // a newer open of any item, or this one again, wins
  state.taskSelection = gid; state.files = []; state.taskDetail = { gid, loading: true };
  render();
  const issueKey = gid.slice(5);
  try {
    const [issue, commentsResponse, transitionsResponse] = await Promise.all([
      api.jira(`/issue/${encodeURIComponent(issueKey)}?fields=${JIRA_FIELDS},description,issuetype,reporter&expand=renderedFields`),
      api.jira(`/issue/${encodeURIComponent(issueKey)}/comment?orderBy=-created&maxResults=50&expand=renderedBody`),
      api.jira(`/issue/${encodeURIComponent(issueKey)}/transitions`),
    ]);
    if (isNewest()) state.taskDetail = { gid, jira: true, issue, task: Sources.jiraTask(state.config.jira.site, issue), comments: commentsResponse.comments.reverse(), transitions: transitionsResponse.transitions };
  } catch (error) { if (isNewest()) state.taskDetail = { gid, error: errorText(error) }; }
  render();
}

// Jira renders rich text to HTML; show it as plain text with its line breaks
export function htmlLines(html) {
  const parsedDocument = new DOMParser().parseFromString(html || '', 'text/html');
  parsedDocument.querySelectorAll('br').forEach((lineBreak) => lineBreak.replaceWith('\n'));
  parsedDocument.querySelectorAll('p,div,li,h1,h2,h3,h4,h5,h6,tr,pre,blockquote').forEach((block) => block.append('\n'));
  return parsedDocument.body.textContent.replace(/\n{3,}/g, '\n\n').trim();
}

// drag to a column, or pick in the detail: Jira only allows the transitions its workflow offers
export async function transitionJira(gid, pick) {
  const issueKey = gid.slice(5), task = state.jira.find((jiraTask) => jiraTask.gid === gid);
  const { transitions } = await api.jira(`/issue/${encodeURIComponent(issueKey)}/transitions`);
  const transition = transitions.find(pick);
  if (!transition) throw new Error(`Jira's workflow has no move from ${task?.status || 'here'} to that status`);
  await api.jira(`/issue/${encodeURIComponent(issueKey)}/transitions`, { method: 'POST', body: JSON.stringify({ transition: { id: transition.id } }) });
  if (transition.to?.statusCategory?.key === 'done') state.jira = state.jira.filter((jiraTask) => jiraTask.gid !== gid); // boards only show open issues
  else if (task) { task.status = transition.to?.name || task.status; task.statusCat = transition.to?.statusCategory?.key || task.statusCat; }
  return transition.to?.name || transition.name;
}

export async function moveJira(gid, status) {
  const task = state.jira.find((jiraTask) => jiraTask.gid === gid);
  if (!task || task.status === status) return;
  try {
    toast(`Moved to ${await transitionJira(gid, (transition) => transition.to?.name === status)}`);
    if (state.taskSelection === gid) openJira(gid);
  } catch (error) { toast(`Couldn't move it: ${errorText(error)}`); }
  render();
}

export function pickJiraTransition(id) {
  const gid = state.taskDetail.gid;
  transitionJira(gid, (transition) => transition.id === id).then((name) => { toast(`Moved to ${name}`); openJira(gid); })
    .catch((error) => { toast(`Couldn't move it: ${errorText(error)}`); render(); });
}

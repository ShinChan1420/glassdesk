// monday.com: items assigned to you on your boards, shown as tasks; status changes.
import Sources from '../models/sources';
import { state, api, render, toast, errorText } from '../models/core';

const VALUES = 'column_values(types: [status, date]) { id type text column { title } ... on StatusValue { label is_done } ... on DateValue { date } }';
const BATCH = 10;

// ponytail: your 50 most recently used boards and 100 of your items on each; raise if someone has more
export async function loadMonday() {
  if (!state.config.monday?.connected) { state.monday = []; return; }
  const { boards } = await api.monday('{ boards(limit: 50, state: active, order_by: used_at) { id name url columns(types: [people]) { id } } }');
  const me = JSON.stringify(`person-${state.config.monday.user.id}`);
  const withPeople = (boards || []).filter((board) => board.columns?.length);
  const tasks = [];
  for (let start = 0; start < withPeople.length; start += BATCH) {
    const batch = withPeople.slice(start, start + BATCH);
    const query = batch.map((board, index) => {
      const rules = board.columns.map((column) => `{ column_id: ${JSON.stringify(column.id)}, compare_value: [${me}], operator: any_of }`).join(', ');
      return `b${index}: boards(ids: [${JSON.stringify(String(board.id))}]) { items_page(limit: 100, query_params: { operator: or, rules: [${rules}] }) { items { id name url updated_at ${VALUES} } } }`;
    }).join('\n');
    const data = await api.monday(`{ ${query} }`);
    batch.forEach((board, index) => (data[`b${index}`]?.[0]?.items_page?.items || []).forEach((item) => tasks.push(Sources.mondayTask(board, item))));
  }
  state.monday = tasks.filter((task) => !task.done);
  state.mondayLoaded = true;
}

export const mondayColumns = () => statusColumns(state.monday);
export function statusColumns(tasks) {
  const columns = new Map();
  for (const task of tasks) {
    if (!columns.has(task.status)) columns.set(task.status, { gid: task.status, name: task.status, tasks: [] });
    columns.get(task.status).tasks.push(task);
  }
  return [...columns.values()].sort((first, second) => (first.name === 'No status') - (second.name === 'No status') || first.name.localeCompare(second.name));
}

// newer API versions mark done per label; older ones list done colours
async function doneLabel(task) {
  const read = async (field) => (await api.monday(`{ boards(ids: [${JSON.stringify(task.boardId)}]) { columns(ids: [${JSON.stringify(task.statusColumn)}]) { ${field} } } }`)).boards[0].columns[0][field];
  let settings = await read('settings').catch(() => read('settings_str'));
  if (typeof settings === 'string') settings = JSON.parse(settings);
  const labels = Array.isArray(settings?.labels) ? settings.labels
    : Object.entries(settings?.labels || {}).map(([index, label]) => ({ index: +index, label, is_done: (settings.done_colors || []).includes(+index) }));
  const done = labels.find((label) => label.is_done) || labels.find((label) => /^(done|complete|completed)$/i.test(label.label || ''));
  if (!done) throw new Error('this board has no status marked as done');
  return done.label;
}

async function setStatus(task, label) {
  if (!task.statusColumn) throw new Error('this item has no status column');
  await api.monday('mutation ($board: ID!, $item: ID!, $column: String!, $value: String!) { change_simple_column_value(board_id: $board, item_id: $item, column_id: $column, value: $value) { id } }',
    { board: task.boardId, item: task.gid.slice(7), column: task.statusColumn, value: label });
}

export async function completeMonday(gid) {
  const task = state.monday.find((candidate) => candidate.gid === gid);
  if (!task) throw new Error('monday.com item not found');
  await setStatus(task, await doneLabel(task));
  state.monday = state.monday.filter((candidate) => candidate.gid !== gid);
}

export async function moveMonday(gid, status) {
  const task = state.monday.find((candidate) => candidate.gid === gid);
  if (!task || task.status === status) return;
  try {
    await setStatus(task, status);
    state.monday = state.monday.map((candidate) => (candidate.gid === gid ? { ...candidate, status } : candidate));
    toast(`Moved to ${status}`);
  } catch (error) { toast(`Couldn't move it: ${errorText(error)}`); }
  render();
}

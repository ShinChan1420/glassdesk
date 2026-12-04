// External writes an automation can make, each with a way to find out afterwards whether it happened.
//
//   run(payload, { signal })  sends it. An error with a 4xx `status` means the service answered and refused, so it
//                             didn't happen (definitive); anything else (timeout, network, 5xx) leaves it uncertain.
//   reconcile(intent)         asks the service whether an uncertain write landed: { found: true, result } or
//                             { found: false }; throws when it can't tell.
//   idempotent                sending it twice does no harm (a move), so after "not found" it may simply be sent again.
//
// deps: asana(path, options) and jira(path, options) as main.js has them, me() -> { asanaGid, jiraAccountId },
// Sources (ui/lib/sources.js: the same comment formatting the window uses).
const definitive = (error) => Number.isInteger(error?.status) && error.status >= 400 && error.status < 500 && error.status !== 408;
const failWith = (error) => { if (definitive(error)) error.definitive = true; throw error; };
const post = (body) => ({ method: 'POST', body: JSON.stringify(body) });
const isJira = (task) => String(task).startsWith('jira:');
const jiraKey = (task) => encodeURIComponent(String(task).slice(5));

// what a person sees of a comment: [label](url) shows as label; spacing doesn't matter
const visible = (text) => String(text || '').replace(/\[([^\]]*)\]\((https?:[^)\s]+)\)/g, '$1').replace(/\s+/g, ' ').trim().toLowerCase();
const adfText = (node) => (!node ? '' : node.type === 'text' ? node.text || '' : (node.content || []).map(adfText).join(node.type === 'paragraph' ? '\n' : ''));
const CLOCK_SLACK = 2 * 60 * 1000; // the service's clock and ours can differ a little

function createTaskActions({ asana, jira, me, Sources }) {
  const comment = {
    label: 'Comment on the task', idempotent: false,
    async run({ task, text }) {
      try {
        if (isJira(task)) { const created = await jira(`/issue/${jiraKey(task)}/comment`, post({ body: Sources.atlassianWithLinks(text) })); return { id: String(created?.id || '') }; }
        const created = await asana(`/tasks/${task}/stories`, post({ data: { html_text: Sources.asanaHtml(text) } }));
        return { id: String(created?.data?.gid || '') };
      } catch (error) { return failWith(error); }
    },
    async reconcile({ payload, attemptedAt }) {
      const wanted = visible(payload.text).slice(0, 200), after = (attemptedAt || 0) - CLOCK_SLACK;
      if (isJira(payload.task)) {
        const { comments = [] } = await jira(`/issue/${jiraKey(payload.task)}/comment?orderBy=-created&maxResults=50`);
        const match = comments.find((entry) => entry.author?.accountId === me().jiraAccountId && Date.parse(entry.created) >= after && visible(adfText(entry.body)).includes(wanted));
        return match ? { found: true, result: { id: String(match.id) } } : { found: false };
      }
      // Asana lists stories oldest first: page through to the newest
      for (let offset = '', pages = 0; pages < 20; pages++) {
        const page = await asana(`/tasks/${payload.task}/stories?opt_fields=type,text,created_at,created_by.gid&limit=100${offset ? `&offset=${encodeURIComponent(offset)}` : ''}`);
        const match = (page.data || []).find((story) => story.type === 'comment' && story.created_by?.gid === me().asanaGid && Date.parse(story.created_at) >= after && visible(story.text).includes(wanted));
        if (match) return { found: true, result: { id: String(match.gid) } };
        offset = page.next_page?.offset;
        if (!offset) return { found: false };
      }
      throw new Error('The task has too many comments to check');
    },
  };

  // moves a task to the column (Asana section) or status (Jira) you named, only where its board allows it
  const move = {
    label: 'Move the task', idempotent: true,
    async run({ task, to }) {
      const wanted = String(to).trim().toLowerCase();
      try {
        if (isJira(task)) {
          const { transitions = [] } = await jira(`/issue/${jiraKey(task)}/transitions`);
          const transition = transitions.find((candidate) => String(candidate.to?.name).toLowerCase() === wanted || String(candidate.name).toLowerCase() === wanted);
          if (!transition) throw Object.assign(new Error(`Jira's workflow doesn't let ${task.slice(5)} move to "${to}"`), { definitive: true });
          await jira(`/issue/${jiraKey(task)}/transitions`, post({ transition: { id: transition.id } }));
          return { moved: 1 };
        }
        const { data } = await asana(`/tasks/${task}?opt_fields=memberships.project.name`);
        let moved = 0;
        for (const project of data.memberships.map((membership) => membership.project).filter(Boolean)) {
          const section = (await asana(`/projects/${project.gid}/sections?opt_fields=name`)).data.find((candidate) => String(candidate.name).toLowerCase() === wanted);
          if (section) { await asana(`/sections/${section.gid}/addTask`, post({ data: { task } })); moved++; }
        }
        if (!moved) throw Object.assign(new Error(`none of this task's boards has a "${to}" column`), { definitive: true });
        return { moved };
      } catch (error) { return failWith(error); }
    },
    async reconcile({ payload }) {
      const wanted = String(payload.to).trim().toLowerCase();
      if (isJira(payload.task)) {
        const issue = await jira(`/issue/${jiraKey(payload.task)}?fields=status`);
        return String(issue.fields?.status?.name).toLowerCase() === wanted ? { found: true, result: { moved: 1 } } : { found: false };
      }
      const { data } = await asana(`/tasks/${payload.task}?opt_fields=memberships.section.name`);
      return data.memberships.some((membership) => String(membership.section?.name).toLowerCase() === wanted) ? { found: true, result: { moved: 1 } } : { found: false };
    },
  };

  return { 'task.comment': comment, 'task.move': move };
}

module.exports = { createTaskActions, definitive, visible, adfText };

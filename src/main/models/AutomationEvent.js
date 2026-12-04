// Mail and pull request changes as standard automation events. The window finds them (it already fetches mail and
// code); everything it sends is checked here, field by field, before it is stored or matched.
//
// An event: { source, type, stream, position, sourceId, revision, data }
//   stream    one ordered feed: an account ("mail:<account>") or a code host ("code:github")
//   position  where in that feed (a received or updated time, ms); a saved cursor per stream skips what was seen
//   sourceId  the item (a mail thread, a pull request); revision: its version (newest message id, status + update time)
// The same sourceId at the same revision is one event, however often it's sent (a restart, a refresh).
const EVENT_TYPES = {
  'mail.received': 'New mail',
  'pr.opened': 'Pull request opened', 'pr.reviewers_added': 'Pull request got reviewers', 'pr.changes_requested': 'Changes requested',
  'pr.approved': 'Pull request approved', 'pr.merged': 'Pull request merged', 'pr.closed': 'Pull request closed',
  'run.failed': 'Pipeline failed', 'run.succeeded': 'Pipeline succeeded',
};
const SOURCE_OF = (type) => (type.startsWith('mail.') ? 'mail' : 'code');
const FIELDS = {
  mail: { from: 300, subject: 500, snippet: 1000, account: 200, threadKey: 300, urgency: 20 },
  code: { host: 20, kind: 10, repo: 200, number: 10, title: 500, status: 40, previousStatus: 40, url: 500, author: 120, branch: 200 },
};
const TASK_REF = /^(\d{6,24}|jira:[A-Z][A-Z0-9_]{0,20}-\d{1,9})$/;
const MAX_BATCH = 200;

class EventError extends Error { constructor(message) { super(message); this.code = 'BAD_EVENT'; } }

// which automations an event starts: on, started by events, listening for this type

class AutomationEvent {
  static EVENT_TYPES = EVENT_TYPES;
  static MAX_BATCH = MAX_BATCH;
  static EventError = EventError;

  // raw (from the window) -> a clean event, or throws. Unknown fields are dropped, long text is cut.
  static cleanEvent(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new EventError('An event is an object');
    const type = String(raw.type || '');
    if (!EVENT_TYPES[type]) throw new EventError(`"${type.slice(0, 40)}" isn't an event Workmate Desk knows`);
    const source = SOURCE_OF(type);
    const text = (value, max) => String(value ?? '').slice(0, max);
    const stream = text(raw.stream, 220), sourceId = text(raw.sourceId, 300), revision = text(raw.revision, 200);
    if (!new RegExp(`^${source}:[\\w.@|:-]{1,200}$`).test(stream)) throw new EventError('Bad stream');
    if (!sourceId || !revision) throw new EventError('An event needs a source id and a revision');
    const position = Number(raw.position);
    if (!Number.isFinite(position) || position <= 0) throw new EventError('Bad position');
    const data = Object.fromEntries(Object.entries(FIELDS[source]).map(([field, max]) => [field, text(raw.data?.[field], max)]).filter(([, value]) => value !== ''));
    const tasks = (Array.isArray(raw.data?.tasks) ? raw.data.tasks : []).map(String).filter((task) => TASK_REF.test(task)).slice(0, 10);
    if (tasks.length) { data.tasks = tasks; data.task = tasks[0]; } // event.task: the first linked task, for steps that act on it
    return { source, type, stream, position, sourceId, revision, data, dedupeKey: `${source}|${sourceId}|${revision}|${type}` };
  }

  static cleanEventsField(raw, problems) {
    const types = [...new Set((Array.isArray(raw?.types) ? raw.types : []).map(String))];
    for (const type of types) if (!EVENT_TYPES[type]) problems.push(`"${type}" isn't an event Workmate Desk knows`);
    if (!types.length) problems.push('Pick at least one event that starts it');
    return { types };
  }

  static listensTo(definition, event) { return !definition.system && definition.enabled && definition.entryPoints.includes('event') && (definition.events?.types || []).includes(event.type); }
}

module.exports = AutomationEvent;

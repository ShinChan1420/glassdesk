// The steps an automation can take, one class each. A step knows the fields it needs (checked when you save), the
// exact payload it would send (what an approval is bound to), when that payload is empty, how it runs and how it
// shows in a preview. The engine walks the steps and never asks which kind a step is; adding a kind of step is one
// class here.
//
//   AutomationStep           abstract
//     AskStep                asks an assistant; its answer feeds the steps after it
//     NotifyStep             a notification on this computer
//     WriteStep              abstract: a change sent once through the engine's write path, reconciled when unsure
//       TaskCommentStep      a comment on the task (another service: waits for you by default)
//       TaskMoveStep         moves the task to a column or status (another service)
//       HandoffStartStep     starts a handoff stage (terminal work for implement: always waits for you)
//     ApiStep                abstract: a call to an address you typed (another service, so external)
//       WebhookStep          POSTs JSON to a webhook (Slack, Teams, Zapier, n8n…); nothing comes back
//       ApiCallStep          calls an API with a method, headers and a body; its reply is {response.status} and
//                            {response.body.…} for the steps after it
//
// The engine hands each method a context:
//   payload(ctx)  ctx: { run, definition, step, index, values, fill, task() (the step's), firstTask() (the automation's),
//                       revision(task), recipients() }
//   run(ctx)      ctx: { run, definition, step, index, payload, engine: { ask(), notify(payload), perform(payload) } }
const Text = require('../util/Text');
const { StepStatus } = require('../../../ui/models/statuses');

const HANDOFF_STAGES = ['plan', 'implement', 'review'];

// ---------- calls to an address you typed ----------
// The site (scheme, host and port) is fixed in the definition: placeholders may fill the path and query only, so
// nothing an email or an assistant writes can send a call somewhere else. HTTPS, or plain HTTP to this computer.
// API keys live in Settings → Automations → Keys for API steps and are named in a header as {secret.NAME}: the
// payload (what you approve, what the run history keeps) holds the name, never the key; it's filled in when sent.
const API_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const RUN_VALUE = /\{(answer|input|event|run|response)\.[\w.]{1,40}\}/g;
const SECRET = /\{secret\.([A-Za-z0-9_]{1,40})\}/g;
const HEADER_NAME = /^[A-Za-z0-9-]{1,60}$/;
const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'connection', 'transfer-encoding']);
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const MAX_HEADERS = 10;
// content other people wrote, which the call would carry: marked for you to read with care before approving
const OUTSIDE = /\{(answer|event|response)\./;

function siteOf(template) {
  const match = /^(https?):\/\/([^/?#{}\s]+)(.*)$/i.exec(String(template || '').trim());
  if (!match) return null;
  try {
    const url = new URL(`${match[1]}://${match[2]}`);
    if (url.username || url.password) return null;
    if (url.protocol === 'http:' && !LOCAL_HOSTS.has(url.hostname)) return null;
    return { origin: url.origin, rest: match[3] };
  } catch { return null; }
}
// a value as it goes into the path or query
const fillUrl = (rest, values, fill) => rest.replace(RUN_VALUE, (placeholder) => encodeURIComponent(fill(placeholder, values)));
// a value as it goes inside a JSON string: escaped, so it can't end the string or add fields
const fillJson = (template, values, fill) => template.replace(RUN_VALUE, (placeholder) => JSON.stringify(fill(placeholder, values)).slice(1, -1));

class AutomationStep {
  constructor() { if (new.target === AutomationStep) throw new TypeError('AutomationStep is abstract: extend it'); }
  get type() { throw new Error(`${this.constructor.name}: type isn't set`); }
  get label() { throw new Error(`${this.constructor.name}: label isn't set`); }
  get external() { return false; } // a change to another service: waits for your approval unless you said otherwise
  get acts() { return this.external; } // changes something: an automation others can start must name its targets
  // the fields this kind of step has, checked (problems are added to the list)
  fields() { return {}; }
  payload() { throw new Error(`${this.constructor.name}: payload() isn't implemented`); }
  isEmpty() { return false; }
  async run() { throw new Error(`${this.constructor.name}: run() isn't implemented`); }
  preview(ctx, shown) { return { ...shown, payload: ctx.payload() }; }
  needsApproval(definition) {
    if (definition.approval === 'always') return true;
    if (definition.approval === 'none') return false;
    return this.external;
  }
  describe() { return { label: this.label, external: this.external }; }
}

class AskStep extends AutomationStep {
  get type() { return 'ask'; }
  get label() { return 'Ask an assistant'; }
  fields(step, where, problems) {
    const instructions = Text.clip(step.instructions, 4000).trim();
    if (!instructions) problems.push(`${where}: tell the assistant what to do`);
    return { instructions };
  }
  payload({ run, step, index, firstTask, revision, recipients, definition }) {
    const taskId = firstTask();
    return { step: index, type: this.type, instructions: step.instructions, inputs: run.inputs, recipients: recipients(), context: { task: taskId, revision: taskId ? revision(taskId) : null, kinds: definition.context } };
  }
  run({ engine }) { return engine.ask(); }
  preview(ctx) { return ctx.askPreview(); }
}

class NotifyStep extends AutomationStep {
  get type() { return 'notify'; }
  get label() { return 'Notify me'; }
  fields(step) { return { text: Text.clip(step.text, 500).trim() || '{answer.summary}' }; }
  payload({ step, index, definition, values, fill }) { return { step: index, type: this.type, title: definition.name, text: fill(step.text, values).slice(0, 500) }; }
  isEmpty(payload) { return !payload.text.trim(); }
  async run({ run, payload, engine }) {
    if (run.test) return { status: StepStatus.SIMULATED, output: { payload } };
    await engine.notify(payload);
    return { status: StepStatus.DONE, output: { shown: payload.text } };
  }
}

// writes name their resource and the revision of its context you saw: approval is bound to both
class WriteStep extends AutomationStep {
  constructor() { super(); if (new.target === WriteStep) throw new TypeError('WriteStep is abstract: extend it'); }
  get acts() { return true; }
  // what this kind of write sends besides its target: { field: value }
  body() { return {}; }
  payload(ctx) {
    const { run, step, index, task, revision } = ctx;
    const target = task(), seen = target ? revision(target) : null;
    // text that an assistant wrote is marked as such, for you to read with care before approving
    const fromAssistant = run.answer && /\{answer\./.test(`${step.text || ''}${step.to || ''}`) ? { untrusted: 'written by an assistant that read content other people wrote' } : {};
    return { step: index, type: this.type, task: target, contextRevision: seen, ...this.body(ctx), ...fromAssistant };
  }
  async run({ payload, engine }) {
    const result = await engine.perform(payload);
    return { status: result.simulated ? StepStatus.SIMULATED : StepStatus.DONE, output: result };
  }
}

class TaskCommentStep extends WriteStep {
  get type() { return 'task.comment'; }
  get label() { return 'Comment on the task'; }
  get external() { return true; }
  fields(step, where, problems) {
    const text = Text.clip(step.text, 4000).trim();
    if (!text) problems.push(`${where}: write the comment (it may use {answer.comment})`);
    return { text };
  }
  body({ step, values, fill }) { return { text: fill(step.text, values).slice(0, 4000) }; }
  isEmpty(payload) { return !payload.text.trim(); }
}

class TaskMoveStep extends WriteStep {
  get type() { return 'task.move'; }
  get label() { return 'Move the task'; }
  get external() { return true; }
  fields(step, where, problems) {
    const to = Text.clip(step.to, 80).trim();
    if (!to) problems.push(`${where}: name the column or status to move the task to`);
    return { to };
  }
  body({ step, values, fill }) { return { to: fill(step.to, values).slice(0, 80) }; }
  isEmpty(payload) { return !payload.to.trim(); }
}

class HandoffStartStep extends WriteStep {
  get type() { return 'handoff.start'; }
  get label() { return 'Start a handoff stage'; }
  fields(step, where, problems) {
    const stage = String(step.stage || '');
    if (!HANDOFF_STAGES.includes(stage)) problems.push(`${where}: hand off to plan, implement or review`);
    return { stage };
  }
  payload(ctx) {
    const { run, index, task, revision, step } = ctx;
    const target = task();
    return { step: index, type: this.type, task: target, contextRevision: target ? revision(target) : null, stage: step.stage, runId: run.id };
  }
  // terminal work (an implement stage) always waits for you, whatever the definition says
  needsApproval(definition, step) { return step.stage === 'implement' || super.needsApproval(definition, step); }
}

class ApiStep extends AutomationStep {
  constructor() { super(); if (new.target === ApiStep) throw new TypeError('ApiStep is abstract: extend it'); }
  get external() { return true; }
  get acts() { return false; } // it touches no task; where it goes is fixed in the definition
  // you decide per step ("Ask me before each call", on unless you turn it off); the automation's own setting
  // (every step waits, or nothing waits) still wins
  needsApproval(definition, step) {
    if (definition.approval === 'always') return true;
    if (definition.approval === 'none') return false;
    return step.confirm !== false;
  }
  describe() { return { ...super.describe(), api: true }; }
  urlField(step, where, problems) {
    const url = Text.clip(step.url, 2000).trim();
    if (!url) problems.push(`${where}: type the address to call`);
    else if (!siteOf(url)) problems.push(`${where}: the address must start with https:// and a site, with no {…} before the first "/" (plain http only to localhost)`);
    return url;
  }
  bodyField(step, where, problems) {
    const body = Text.clip(step.body, 8000).trim();
    if (body) { try { JSON.parse(body.replace(RUN_VALUE, 'x').replace(SECRET, 'x')); } catch { problems.push(`${where}: the body must be JSON; put {…} values inside quotes, e.g. {"text": "{answer.summary}"}`); } }
    if (SECRET.test(body)) problems.push(`${where}: keys ({secret.…}) go in a header, not the body`);
    SECRET.lastIndex = 0;
    return body;
  }
  callPayload({ run, step, index, values, fill }, method, headers) {
    const site = siteOf(step.url);
    const usesOutside = OUTSIDE.test(`${step.url}${step.body || ''}`);
    return {
      step: index, type: this.type, method, url: site ? site.origin + fillUrl(site.rest, values, fill) : '', headers,
      ...(step.body ? { body: fillJson(step.body, values, fill) } : {}),
      ...(usesOutside && (run.answer || run.event || run.response) ? { untrusted: 'filled in from content other people wrote (an email, an assistant\'s answer or an API\'s reply)' } : {}),
    };
  }
}

class WebhookStep extends ApiStep {
  get type() { return 'webhook'; }
  get label() { return 'Send to a webhook'; }
  fields(step, where, problems) {
    const body = this.bodyField({ body: step.body ?? '{"text": "{answer.summary}"}' }, where, problems);
    if (!body) problems.push(`${where}: write what to send, e.g. {"text": "{answer.summary}"}`);
    return { url: this.urlField(step, where, problems), body, confirm: step.confirm !== false };
  }
  payload(ctx) { return this.callPayload(ctx, 'POST', []); }
  async run({ payload, engine }) {
    const result = await engine.perform(payload);
    return { status: result.simulated ? StepStatus.SIMULATED : StepStatus.DONE, output: result.simulated ? result : { status: result.status } };
  }
}

class ApiCallStep extends ApiStep {
  get type() { return 'http'; }
  get label() { return 'Call an API'; }
  fields(step, where, problems) {
    const method = API_METHODS.includes(String(step.method || '').toUpperCase()) ? String(step.method).toUpperCase() : 'GET';
    const headers = (Array.isArray(step.headers) ? step.headers : []).slice(0, MAX_HEADERS).map((header, position) => {
      const name = Text.clip(header?.name, 60).trim(), value = Text.clip(header?.value, 2000).trim();
      if (!name && !value) return null;
      if (!HEADER_NAME.test(name) || FORBIDDEN_HEADERS.has(name.toLowerCase())) problems.push(`${where}: header ${position + 1} needs a name of letters, digits and dashes (not Host or Content-Length)`);
      // a header carries text you typed and {secret.NAME} only: nothing from the run, so no content can set it
      if (RUN_VALUE.test(value)) problems.push(`${where}: header "${name}" can use {secret.NAME} but no {answer.…}, {input.…} or {event.…}`);
      RUN_VALUE.lastIndex = 0;
      return { name, value };
    }).filter(Boolean);
    const body = method === 'GET' || method === 'DELETE' ? '' : this.bodyField(step, where, problems);
    return { method, url: this.urlField(step, where, problems), headers, ...(body ? { body } : {}), confirm: step.confirm !== false };
  }
  payload(ctx) { return this.callPayload(ctx, ctx.step.method || 'GET', ctx.step.headers || []); }
  async run({ payload, engine }) {
    const result = await engine.perform(payload);
    if (result.simulated) return { status: StepStatus.SIMULATED, output: result, response: { status: 0, body: '(test: the call was not sent)' } };
    return { status: StepStatus.DONE, output: { status: result.status, body: result.body }, response: { status: result.status, body: result.body } };
  }
}

const STEPS = Object.freeze(Object.fromEntries([new AskStep(), new NotifyStep(), new TaskCommentStep(), new TaskMoveStep(), new HandoffStartStep(), new WebhookStep(), new ApiCallStep()].map((step) => [step.type, step])));

module.exports = { STEPS, HANDOFF_STAGES, API_METHODS, SECRET, siteOf, AutomationStep, AskStep, NotifyStep, WriteStep, TaskCommentStep, TaskMoveStep, HandoffStartStep, ApiStep, WebhookStep, ApiCallStep };

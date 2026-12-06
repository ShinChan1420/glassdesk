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
//
// The engine hands each method a context:
//   payload(ctx)  ctx: { run, definition, step, index, values, fill, task() (the step's), firstTask() (the automation's),
//                       revision(task), recipients() }
//   run(ctx)      ctx: { run, definition, step, index, payload, engine: { ask(), notify(payload), perform(payload) } }
const Text = require('../util/Text');
const { StepStatus } = require('../../../ui/models/statuses');

const HANDOFF_STAGES = ['plan', 'implement', 'review'];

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

const STEPS = Object.freeze(Object.fromEntries([new AskStep(), new NotifyStep(), new TaskCommentStep(), new TaskMoveStep(), new HandoffStartStep()].map((step) => [step.type, step])));

module.exports = { STEPS, HANDOFF_STAGES, AutomationStep, AskStep, NotifyStep, WriteStep, TaskCommentStep, TaskMoveStep, HandoffStartStep };

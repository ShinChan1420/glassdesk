// What starts automations on their own: schedules and events. Both only call engine.start(), so every check there
// (turned on, entry point allowed, unattended starts on, inputs, conditions, rate limit) applies to them too.
//
// Schedules run in the main process, so the window can be hidden, minimised or a widget. They can't run while the
// computer is asleep or Workmate Desk is closed; when it's back, each schedule's missed-run policy decides.
// Each schedule keeps a cursor (when it was last checked) in the database, and each slot is one run (its idempotency
// key), so a restart or a second check never runs a slot twice.
const Schedule = require('../models/Schedule');
const Events = require('../models/AutomationEvent');

const HEARTBEAT = 60 * 1000; // checked at least this often, so a wake from sleep is noticed within a minute

function createTriggers({ engine, storage, getSettings = () => ({}), now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout, newId = () => `ev_${require('crypto').randomBytes(8).toString('hex')}` }) {
  let timer = null, stopped = false;
  const audit = (entry) => storage.addAudit({ at: now(), ...entry });

  // ---------- schedules ----------
  const scheduled = () => engine.list().filter((definition) => definition.schedule);
  const live = (definition) => definition.enabled && definition.entryPoints.includes('schedule') && getSettings().unattended && !getSettings().paused;

  function tick() {
    const at = now();
    for (const definition of scheduled()) {
      const key = `schedule:${definition.id}`, last = storage.cursor(key);
      // off (or just turned on): time while it was off isn't "missed", so nothing from then runs
      if (!live(definition) || last === null) { storage.setCursor(key, at, at); continue; }
      const { run, skipped } = Schedule.dueSlots(definition.schedule, last, at);
      for (const { slot, late } of run) {
        const when = new Date(slot).toISOString();
        try {
          engine.start({ automationId: definition.id, entryPoint: 'schedule', inputs: definition.schedule.inputs, idempotencyKey: `schedule:${when}`, by: late ? 'schedule (a missed run)' : 'schedule',
            event: { id: `sched:${definition.id}:${when}`, source: 'schedule', type: late ? 'schedule.missed' : 'schedule.due', data: { slot: when, late } } });
        } catch (error) { engine.problem(null, 'schedule:refused', { automationId: definition.id, slot: when, code: error.code, why: `"${definition.name}" didn't run at ${when}: ${error.message}` }); }
      }
      if (skipped) audit({ kind: 'schedule:skipped', automationId: definition.id, skipped, why: 'missed while the computer was asleep or Workmate Desk was closed; its policy skips them' });
      storage.setCursor(key, at, at);
    }
    storage.checkpoint();
    plan();
  }
  function plan() {
    if (stopped) return;
    clearTimer(timer);
    const at = now();
    const next = Math.min(...scheduled().filter(live).map((definition) => Schedule.nextAfter(definition.schedule, at) ?? Infinity));
    timer = setTimer(tick, Math.max(1000, Math.min(HEARTBEAT, next - at)));
    timer?.unref?.();
  }
  // when the next run of each schedule is, for the window
  const upcoming = () => scheduled().map((definition) => ({ automationId: definition.id, live: live(definition), next: live(definition) ? Schedule.nextAfter(definition.schedule, now()) : null }));

  // ---------- events ----------
  // A batch from the window. Each event is checked field by field; the first batch from a feed only sets its cursor
  // (what's already in your inbox isn't news); after that, anything at or before the cursor was seen, and the same
  // item at the same revision is stored once. Returns counts, and which automations started or were refused.
  function ingest(rawEvents) {
    if (!Array.isArray(rawEvents) || rawEvents.length > Events.MAX_BATCH) throw new Events.EventError(`Send 1 to ${Events.MAX_BATCH} events at a time`);
    const summary = { accepted: 0, duplicates: 0, seen: 0, baseline: 0, invalid: 0, ignored: 0, started: [], refused: [] };
    const clean = [];
    for (const raw of rawEvents) { try { clean.push(Events.cleanEvent(raw)); } catch { summary.invalid++; } }
    const streams = new Map();
    for (const event of clean) streams.set(event.stream, [...(streams.get(event.stream) || []), event]);
    const listeners = engine.list().filter((definition) => definition.entryPoints.includes('event'));
    for (const [stream, events] of streams) {
      const key = `stream:${stream}`, cursor = storage.cursor(key);
      const newest = Math.max(...events.map((event) => event.position));
      if (cursor === null) { // first sight: record where the feed is and what's in it, start nothing
        for (const event of events) if (listeners.some((definition) => Events.listensTo(definition, event))) storage.insertEvent({ ...event, id: newId(), receivedAt: now(), baseline: true });
        storage.setCursor(key, newest, now()); summary.baseline += events.length; continue;
      }
      for (const event of events.sort((a, b) => a.position - b.position)) {
        if (event.position < cursor) { summary.seen++; continue; }
        const interested = listeners.filter((definition) => Events.listensTo(definition, event));
        if (!interested.length) { summary.ignored++; continue; } // nothing listens: not stored
        const { event: stored, created } = storage.insertEvent({ ...event, id: newId(), receivedAt: now() });
        if (!created) { summary.duplicates++; continue; }
        summary.accepted++;
        for (const definition of interested) {
          const taskInput = definition.inputs.find((input) => input.type === 'task');
          try {
            const { run, created: started } = engine.start({ automationId: definition.id, entryPoint: 'event', inputs: taskInput && event.data.task ? { [taskInput.name]: event.data.task } : {},
              idempotencyKey: `event:${stored.dedupeKey}`, event: { id: stored.id, source: event.source, type: event.type, data: event.data }, by: `event: ${Events.EVENT_TYPES[event.type]}` });
            if (started) summary.started.push({ automationId: definition.id, runId: run.id });
          } catch (error) {
            summary.refused.push({ automationId: definition.id, code: error.code, why: error.message });
            if (error.code !== 'CONDITIONS') engine.problem(null, 'event:refused', { automationId: definition.id, eventId: stored.id, code: error.code, why: `"${definition.name}" didn't start for ${Events.EVENT_TYPES[event.type].toLowerCase()}: ${error.message}` });
          }
        }
      }
      if (newest > cursor) storage.setCursor(key, newest, now());
    }
    storage.checkpoint();
    return summary;
  }
  // which event types anything listens for, so the window only sends those
  const listening = () => [...new Set(engine.list().filter((definition) => definition.enabled && definition.entryPoints.includes('event')).flatMap((definition) => definition.events?.types || []))];

  return { tick, wake: tick, plan, upcoming, ingest, listening, stop: () => { stopped = true; clearTimer(timer); } };
}

module.exports = { createTriggers, HEARTBEAT };

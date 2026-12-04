// Schedules for automations, as pure functions: when is the next run, which runs were missed, in any time zone,
// across daylight-saving changes. Uses only Intl (no library), so it follows the operating system's time zone data.
//
// A schedule: { kind: 'daily' | 'weekly' | 'interval', time: 'HH:MM', days: [0-6] (weekly; 0 = Sunday),
//   everyMinutes (interval), timezone: IANA name, missed: 'skip' | 'latest' | 'all', inputs: { ... } }
//
// Daylight saving (the same choice as Temporal's "compatible"):
//   a time that doesn't exist (clocks jump forward past it) runs later by the length of the jump (02:30 → 03:30)
//   a time that happens twice (clocks go back) runs once, the first time
// Missed runs (the computer was asleep or Workmate Desk was closed): 'skip' runs none, 'latest' runs the most
// recent one once, 'all' runs each of them (at most MAX_CATCH_UP).
const GRACE = 2 * 60 * 1000; // a run this late still counts as on time
const MAX_CATCH_UP = 10;
const MISSED = { skip: 'Skip missed runs', latest: 'Run the most recent missed run once', all: `Run every missed run (up to ${MAX_CATCH_UP})` };
const KINDS = ['daily', 'weekly', 'interval'];
const DAY = 86400000;

const formatters = new Map();
function formatter(zone) {
  if (!formatters.has(zone)) formatters.set(zone, new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }));
  return formatters.get(zone);
}

const offsetAt = (instant, zone) => { const wall = Schedule.wallOf(instant, zone); return Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute) - Math.floor(instant / 60000) * 60000; };
const sameWall = (a, b) => a.year === b.year && a.month === b.month && a.day === b.day && a.hour === b.hour && a.minute === b.minute;

class Schedule {
  static GRACE = GRACE;
  static MAX_CATCH_UP = MAX_CATCH_UP;
  static MISSED = MISSED;
  static KINDS = KINDS;

  // the wall clock in a zone at an instant
  static wallOf(instant, zone) {
    const parts = Object.fromEntries(formatter(zone).formatToParts(new Date(instant)).filter((part) => part.type !== 'literal').map((part) => [part.type, Number(part.value)]));
    return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour % 24, minute: parts.minute };
  }

  // a wall-clock time in a zone -> the instant it happens (see the daylight-saving rules above)
  static instantOf(wall, zone) {
    const local = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
    const before = offsetAt(local - DAY, zone), after = offsetAt(local + DAY, zone);
    const candidates = [...new Set([local - before, local - after])].filter((instant) => sameWall(Schedule.wallOf(instant, zone), wall)).sort((a, b) => a - b);
    return candidates.length ? candidates[0] : local - before; // none: in the gap, so later by the jump
  }

  // every scheduled instant in (from, to], oldest first
  static slotsBetween(schedule, from, to, limit = 1000) {
    const slots = [];
    if (to <= from) return slots;
    if (schedule.kind === 'interval') {
      const step = schedule.everyMinutes * 60000;
      for (let slot = Math.floor(from / step) * step + step; slot <= to && slots.length < limit; slot += step) slots.push(slot);
      return slots;
    }
    const [hour, minute] = schedule.time.split(':').map(Number);
    const start = Schedule.wallOf(from, schedule.timezone);
    // walk calendar days in the zone (a UTC date as a plain counter), from the day before to be safe
    for (let date = Date.UTC(start.year, start.month - 1, start.day) - DAY; slots.length < limit; date += DAY) {
      const day = new Date(date);
      const wall = { year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(), hour, minute };
      const slot = Schedule.instantOf(wall, schedule.timezone);
      if (slot > to) break;
      if (slot > from && (schedule.kind === 'daily' || schedule.days.includes(day.getUTCDay()))) slots.push(slot);
    }
    return slots;
  }

  // What to start now. lastChecked: when the schedule was last looked at (its saved cursor).
  // Returns [{ slot, late }]: on-time slots always run; late (missed) ones follow the schedule's missed policy.
  static dueSlots(schedule, lastChecked, now) {
    const slots = Schedule.slotsBetween(schedule, lastChecked, now, 5000);
    const onTime = slots.filter((slot) => now - slot <= GRACE).map((slot) => ({ slot, late: false }));
    const missed = slots.filter((slot) => now - slot > GRACE);
    const catchUp = schedule.missed === 'all' ? missed.slice(-MAX_CATCH_UP) : schedule.missed === 'latest' ? missed.slice(-1) : [];
    return { run: [...catchUp.map((slot) => ({ slot, late: true })), ...onTime], skipped: missed.length - catchUp.length };
  }

  // raw -> a clean schedule, or problems in words
  static cleanSchedule(raw, problems) {
    const kind = KINDS.includes(raw?.kind) ? raw.kind : null;
    if (!kind) { problems.push('A schedule is daily, weekly or every few minutes'); return null; }
    const clean = { kind, missed: Object.hasOwn(MISSED, raw?.missed) ? raw.missed : 'skip', inputs: raw?.inputs && typeof raw.inputs === 'object' && !Array.isArray(raw.inputs) ? raw.inputs : {} };
    if (kind === 'interval') {
      clean.everyMinutes = Math.round(Number(raw?.everyMinutes));
      if (!(clean.everyMinutes >= 15 && clean.everyMinutes <= 1440)) problems.push('Repeat every 15 to 1440 minutes');
    } else {
      clean.time = String(raw?.time || '');
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(clean.time)) problems.push('The time is HH:MM, 24-hour');
      clean.timezone = String(raw?.timezone || '');
      if (!Schedule.validZone(clean.timezone)) problems.push(`"${clean.timezone}" isn't a time zone (for example Australia/Sydney)`);
      if (kind === 'weekly') {
        clean.days = [...new Set((Array.isArray(raw?.days) ? raw.days : []).map(Number).filter((day) => Number.isInteger(day) && day >= 0 && day <= 6))].sort();
        if (!clean.days.length) problems.push('Pick at least one day of the week');
      }
    }
    return clean;
  }

  static nextAfter(schedule, instant) { return Schedule.slotsBetween(schedule, instant, instant + 8 * DAY, 1)[0] ?? null; }
  static validZone(zone) { try { formatter(zone); return true; } catch { return false; } }
}

module.exports = Schedule;

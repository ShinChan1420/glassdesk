// The running Everhour timer, shared by the app, the widget, the Command Palette dock and Claude Code: polled every 15 s,
// and this week's time grouped by day then task, like Everhour's own Time list.
const Dates = require('../util/Dates');

const POLL_EVERY = 15000;

class EverhourTimer {
  #everhour; #getConfig; #notify;
  #timer = { at: 0, data: null };
  #week = { at: 0, data: null };
  #projectNames = new Map();
  #lastSignature;
  #poller = null;

  constructor({ everhour, getConfig, notify = () => {} }) { this.#everhour = everhour; this.#getConfig = getConfig; this.#notify = notify; }

  get connected() { return !!this.#getConfig().everhour?.key; }
  #requireConnected() { if (!this.connected) throw new Error('Everhour is not connected in Workmate Desk'); }
  #changed() { this.#timer.at = 0; this.#week.at = 0; this.#notify('timer:changed'); }

  async status() {
    if (!this.connected) return { glassdesk: true, everhour: false, running: false };
    if (Date.now() - this.#timer.at > 20000) this.#timer = { at: Date.now(), data: await this.#everhour('/timers/current') }; // normally fresh from the poller
    const timer = this.#timer.data || {};
    const running = timer.status === 'active';
    const id = String(timer.task?.id || '');
    return { glassdesk: true, everhour: true, running, task: running ? { gid: id.startsWith('as:') ? id.slice(3) : '', name: timer.task?.name || 'Timer' } : null,
      // logged earlier today + the running session, like Everhour's own clock
      today: running ? (timer.today || 0) + (timer.duration || 0) + Math.floor((Date.now() - this.#timer.at) / 1000) : 0 };
  }

  async poll() {
    if (!this.connected) return;
    try {
      const timer = await this.#everhour('/timers/current');
      this.#timer = { at: Date.now(), data: timer };
      const signature = timer.status === 'active' ? String(timer.task?.id) : 'stopped';
      if (this.#lastSignature !== undefined && signature !== this.#lastSignature) { this.#week.at = 0; this.#notify('timer:changed'); }
      this.#lastSignature = signature;
    } catch { /* offline: keep the last known state */ }
  }
  startPolling() { if (!this.#poller) { this.poll(); this.#poller = setInterval(() => this.poll(), POLL_EVERY); this.#poller.unref?.(); } }

  // on an Asana task (Claude Code), or on any Everhour task id such as "as:1213..." (the dock's list)
  async startTask(gid) {
    this.#requireConnected();
    const timer = await this.#everhour('/timers', { method: 'POST', body: JSON.stringify({ task: `as:${gid}` }) });
    this.#changed();
    return timer;
  }
  async startEntry(id) {
    this.#requireConnected();
    if (!/^[a-z]{2}:[\w-]+$/i.test(String(id))) throw new Error('Bad task id');
    await this.#everhour('/timers', { method: 'POST', body: JSON.stringify({ task: id }) });
    this.#changed();
  }
  async stop() {
    this.#requireConnected();
    await this.#everhour('/timers/current', { method: 'DELETE' });
    this.#changed();
  }

  #projectName(id) {
    if (!id) return Promise.resolve('');
    if (!this.#projectNames.has(id)) this.#projectNames.set(id, this.#everhour(`/projects/${id}`).then((project) => project.name || '').catch(() => ''));
    return this.#projectNames.get(id);
  }

  // This week's entries by day then task. Time records only hold committed time, so the running session is added to
  // today's entry for its task (under the date Everhour actually uses for it, so a wrong date shows instead of hiding).
  async week() {
    if (!this.connected) return { everhour: false };
    const status = await this.status();
    if (Date.now() - this.#week.at > 30000 || !this.#week.data) {
      const userId = this.#getConfig().everhour?.user?.id;
      if (!userId) throw new Error('Reconnect Everhour in Workmate Desk Settings');
      const now = new Date(), monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
      this.#week = { at: Date.now(), data: await this.#everhour(`/users/${userId}/time?from=${Dates.localDay(monday)}&to=${Dates.localDay(now)}&limit=1000`) };
    }
    const today = Dates.localDay(new Date()), yesterday = Dates.localDay(new Date(Date.now() - 86400000));
    const days = new Map();
    const entry = (date, id, name, projectId) => {
      if (!days.has(date)) days.set(date, new Map());
      const entries = days.get(date);
      if (!entries.has(id)) entries.set(id, { taskId: id, gid: id.startsWith('as:') ? id.slice(3) : '', name, projectId, seconds: 0, running: false });
      return entries.get(id);
    };
    for (const record of this.#week.data || []) entry(record.date, record.task?.id || 'none', record.task?.name || '(no task)', record.task?.projects?.[0]).seconds += record.time || 0;
    const timer = this.#timer.data;
    let session = 0;
    if (status.running && timer?.task?.id) {
      session = (timer.duration || 0) + Math.floor((Date.now() - this.#timer.at) / 1000);
      const running = entry(timer.userDate || today, timer.task.id, timer.task.name || 'Timer', timer.task.projects?.[0]);
      running.seconds += session; running.running = true;
    }
    const summaries = [];
    for (const [date, entries] of [...days].sort((first, second) => second[0].localeCompare(first[0]))) {
      const sorted = [...entries.values()].sort((first, second) => second.running - first.running || second.seconds - first.seconds);
      await Promise.all(sorted.map(async (timeEntry) => { timeEntry.project = await this.#projectName(timeEntry.projectId); delete timeEntry.projectId; }));
      summaries.push({ date, label: EverhourTimer.#dayLabel(date, today, yesterday), total: sorted.reduce((sum, timeEntry) => sum + timeEntry.seconds, 0), entries: sorted });
    }
    return { everhour: true, running: status.running ? { ...status.task, session, today: status.today } : null,
      todayTotal: summaries.find((day) => day.date === today)?.total || 0, weekTotal: summaries.reduce((sum, day) => sum + day.total, 0), days: summaries };
  }
  static #dayLabel(date, today, yesterday) {
    switch (date) {
      case today: return 'Today';
      case yesterday: return 'Yesterday';
      default: return new Date(`${date}T00:00:00`).toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'short' });
    }
  }
}

module.exports = EverhourTimer;

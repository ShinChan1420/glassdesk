// The small JSON API the Windows Command Palette dock band uses for the Everhour timer (its own key, /dock/* only).
const WorkspaceReader = require('../services/WorkspaceReader');

class DockApi {
  #timer; #notify;

  constructor({ timer, notify = () => {} }) { this.#timer = timer; this.#notify = notify; }

  // -> the answer's JSON (a 404 is { notFound: true })
  async handle(method, pathname, body) {
    switch (`${method} ${pathname}`) {
      case 'GET /dock/status': return this.#timer.status();
      case 'GET /dock/week': return this.#timer.week();
      case 'POST /dock/stop': await this.#timer.stop(); return { ok: true };
      case 'POST /dock/start': await this.#timer.startEntry(String(body?.taskId || '')); return { ok: true };
      case 'POST /dock/open': this.#notify('open-task', body?.task ? WorkspaceReader.taskGid(body.task) : ''); return { ok: true };
      default: return { notFound: true };
    }
  }
}

module.exports = DockApi;

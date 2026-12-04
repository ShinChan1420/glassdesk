// Desktop notifications. Anything that needs you, or went wrong, is announced: never only logged. Stops you made
// yourself aren't news.
const { Notification } = require('electron');

class Notifier {
  show(title, body) { try { if (Notification.isSupported()) new Notification({ title, body: String(body).slice(0, 300) }).show(); } catch {} }

  // a change the automation engine reported
  automationChange(change) {
    if (change.kind === 'problem') { this.show('An automation didn\'t start', `${change.why} (Settings → Automations)`); return; }
    if (change.kind !== 'run' || change.test) return;
    const message = Notifier.runMessage(change);
    if (message) this.show(change.name || 'Automation', message);
  }

  static runMessage(change) {
    switch (change.status) {
      case 'awaiting_approval': return 'Waiting for your approval (Settings → Automations)';
      case 'needs_reconciliation': return 'A change may or may not have been made. Check it under Settings → Automations';
      case 'failed': return `Failed: ${change.error || 'see Settings → Automations'}. You can retry it from the step that failed`;
      case 'cancelled': return change.byYou ? null : `Stopped: ${change.error || 'see Settings → Automations'}`;
      default: return null;
    }
  }
}

module.exports = Notifier;

// Every change Claude Code asks for through the connection (comment, link, timer) waits for your yes here, whatever
// the client decided. One question at a time; no window means no. The dialog shows the whole payload (the bridge
// refuses anything too long to show in full).
const { dialog } = require('electron');

class ApprovalDialog {
  #window;
  #queue = Promise.resolve();

  constructor({ window }) { this.#window = window; }

  ask({ tool, summary }) {
    const question = async () => {
      if (!this.#window.exists) return false;
      this.#window.bringForward();
      const { response } = await dialog.showMessageBox(this.#window.browserWindow, {
        type: 'question', title: 'Claude Code is asking', buttons: ['Don\'t allow', 'Allow'], defaultId: 0, cancelId: 0, noLink: true,
        message: `Claude Code wants to ${tool.replace(/_/g, ' ')}`, detail: `${summary}\n\nThis came through the Claude Code connection. Allow it only if you asked for it.`,
      });
      return response === 1;
    };
    const answer = this.#queue.then(question, question);
    this.#queue = answer.catch(() => false);
    return answer;
  }
}

module.exports = ApprovalDialog;

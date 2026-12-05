// Where assistants work on a task: Documents/Workmate Desk/<task name> [<task id>], private to this user; each handoff
// gets handoffs/<id>/ inside it, and reviews get Reviews/<repository> #<number>. Briefs Workmate Desk wrote are deleted
// after 14 days; everything else there is the assistant's or your work and is left alone.
const fs = require('fs');
const path = require('path');
const Text = require('../util/Text');

const BRIEF_FILES = ['TASK.md', 'CONTEXT.md', 'INSTRUCTIONS.md', 'PR.md', 'launch.cmd', 'ASSIGNMENT.json', 'result.schema.json']; // an agent's RESULT.json is its work, and stays
const CONTEXT_EXPORT = /^context-[\w-]+-r\d+-[0-9a-f]{12}\.json$/;

class TaskFolders {
  #documents;

  constructor({ documents }) { this.#documents = documents; }

  root() { return path.join(this.#documents(), 'Workmate Desk'); }
  forTask(contextId, title) {
    const folder = path.join(this.root(), `${Text.plainName(title, 40) || 'Task'} [${contextId.replace(/[^\w-]/g, '-')}]`);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    return folder;
  }

  // RESULT.json appearing (or being rewritten) in a terminal stage's folder; debounced while it's being written
  static watch(file, onChange) {
    let timer = null, watcher = null;
    try { watcher = fs.watch(path.dirname(file), (_event, name) => { if (name === path.basename(file)) { clearTimeout(timer); timer = setTimeout(onChange, 500); } }); } catch {}
    return () => { clearTimeout(timer); watcher?.close(); };
  }

  cleanBriefs(keepDays = 14) {
    const cutoff = Date.now() - keepDays * 86400000;
    const folders = (root) => { try { return fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => path.join(root, entry.name)); } catch { return []; } };
    const tasks = folders(this.root());
    for (const folder of [...tasks, ...folders(path.join(this.root(), 'Reviews')), ...tasks.flatMap((task) => folders(path.join(task, 'handoffs')))]) {
      let names = BRIEF_FILES;
      try { names = [...BRIEF_FILES, ...fs.readdirSync(folder).filter((name) => CONTEXT_EXPORT.test(name))]; } catch {}
      for (const name of names) {
        const file = path.join(folder, name);
        try { if (fs.statSync(file).mtimeMs < cutoff) fs.rmSync(file, { force: true }); } catch {}
      }
    }
  }
}

module.exports = TaskFolders;

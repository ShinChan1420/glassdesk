// A task's shared context: read, refresh (the window passes the task's code items), edit, history, restore, preview.
const IpcController = require('../interfaces/IpcController');
const CodeItem = require('../models/CodeItem');

class ContextController extends IpcController {
  #context; #contextIdOf;

  constructor({ context, contextIdOf }) { super(); this.#context = context; this.#contextIdOf = contextIdOf; }

  routes() {
    const context = this.#context, id = (gid) => this.#contextIdOf(gid);
    return {
      'context:get': (gid) => context.get(id(gid)),
      'context:refresh': (gid, codeItems) => context.refresh(id(gid), { codeItems: CodeItem.cleanList(codeItems), author: 'you' }),
      'context:edit': (gid, baseRevision, ops) => context.edit(id(gid), Number(baseRevision) || 0, Array.isArray(ops) ? ops.slice(0, 50) : []),
      'context:history': (gid) => context.history(id(gid)),
      'context:restore': (gid, revision, baseRevision) => context.restore(id(gid), Number(revision), Number(baseRevision)),
      'context:export': (gid) => { const exported = context.exportFor(id(gid)); return { markdown: exported.markdown, json: JSON.stringify(exported.json, null, 2), exportId: exported.exportId, fileName: exported.fileName }; },
    };
  }
}

module.exports = ContextController;

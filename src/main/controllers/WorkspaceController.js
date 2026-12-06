// The window's own remembered choices: links between email, code and tasks, priorities you set, muted senders, and
// list state (filters, sizes, what you've seen).
const IpcController = require('../interfaces/IpcController');
const Categories = require('../../../ui/models/categories');

const URGENCY_KINDS = ['threads', 'senders', 'tasks'];
const URGENCY_LEVELS = ['', 'urgent', 'high', 'medium', 'normal'];

class WorkspaceController extends IpcController {
  #config; #storage;

  constructor({ config, storage }) { super(); this.#config = config; this.#storage = storage; }

  // one item's links to tasks; an empty list removes them
  #setLinks(field, key, gids) {
    const links = this.#config.data[field];
    if (gids.length) links[key] = [...new Set(gids)]; else delete links[key];
    this.#config.save();
    return links;
  }
  // kind: one email (threads), a sender rule (senders) or a task (tasks); level '' goes back to automatic
  #setUrgency(kind, key, level) {
    if (!URGENCY_KINDS.includes(kind) || !URGENCY_LEVELS.includes(level)) throw new Error('Bad urgency value');
    const levels = (this.#config.data.urgency[kind] ||= {});
    if (level) levels[key] = level; else delete levels[key];
    this.#config.save();
    return this.#config.data.urgency;
  }
  // full addresses or domains, lower-case, no duplicates
  #setMuted(list) {
    this.#config.data.muted = [...new Set(list.map((sender) => String(sender).trim().toLowerCase()).filter((sender) => /^[^\s]+\.[^\s]+$/.test(sender)))];
    this.#config.save();
    return this.#config.data.muted;
  }

  // mail categories and their rules: checked before they're kept; anything wrong comes back in problems
  #categories() { return Categories.clean(this.#config.data.mailCategories || Categories.DEFAULTS).setup; }
  #setCategories(raw) {
    const { setup, problems } = Categories.clean(raw);
    this.#config.data.mailCategories = setup;
    this.#config.save();
    return { setup, problems };
  }

  routes() {
    const config = this.#config;
    return {
      'ui-state:get': () => this.#storage.readUiState(),
      'ui-state:set': (entries) => this.#storage.setUiState(entries),
      'links:get': () => config.data.links,
      'links:set': (threadId, gids) => this.#setLinks('links', threadId, gids),
      'code-links:get': () => config.data.codeLinks,
      'code-links:set': (itemId, gids) => this.#setLinks('codeLinks', itemId, gids),
      'urgency:get': () => config.data.urgency,
      'urgency:set': (kind, key, level) => this.#setUrgency(kind, key, level),
      'filters:get': () => config.data.muted,
      'filters:set': (list) => this.#setMuted(list),
      'categories:get': () => this.#categories(),
      'categories:set': (setup) => this.#setCategories(setup),
    };
  }
}

module.exports = WorkspaceController;

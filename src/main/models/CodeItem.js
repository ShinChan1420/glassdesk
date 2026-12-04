// Code items (pull requests, issues, pipeline runs) as the window sends them: only the window knows which are
// loaded, so every field is checked and limited here before anything stores or shows it to an assistant.
const ID = /^(github|bitbucket|azure):(pr|issue|run):[\w./#:@-]{1,200}$/;

class CodeItem {
  static ID = ID;
  // a list from the window -> at most 50 clean items, or null when it isn't a list
  static cleanList(items) {
    if (!Array.isArray(items)) return null;
    return items.filter((item) => ID.test(String(item?.id))).slice(0, 50).map((item) => ({
      id: String(item.id), host: String(item.host || ''), kind: String(item.kind || ''), number: Number(item.number) || 0, title: String(item.title || '').slice(0, 300),
      repo: String(item.repo || '').slice(0, 200), url: /^https:\/\//.test(item.url || '') ? String(item.url) : '', status: String(item.status || '').slice(0, 60), updated: String(item.updated || '').slice(0, 40),
    }));
  }
}

module.exports = CodeItem;

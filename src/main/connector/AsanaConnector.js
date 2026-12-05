// Asana: a personal access token from Asana → My apps.
class AsanaConnector {
  static API = 'https://app.asana.com/api/1.0';
  #config;

  constructor({ config }) { this.#config = config; }

  // a 4xx/5xx is thrown with its status, so an automation knows the service answered (and refused)
  async request(apiPath, options = {}, accessToken = this.#config.decrypt(this.#config.data.asana.pat)) {
    if (!apiPath.startsWith('/')) throw new Error('Bad Asana path');
    const response = await fetch(AsanaConnector.API + apiPath, {
      ...options, headers: { ...options.headers, Authorization: `Bearer ${accessToken}`, Accept: 'application/json', 'Content-Type': 'application/json' },
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(body.errors?.[0]?.message || `Asana API ${response.status}`), { status: response.status });
    return body;
  }

  async connect(accessToken) {
    const token = String(accessToken || '').trim();
    if (!token) throw new Error('Paste an Asana personal access token');
    const user = (await this.request('/users/me?opt_fields=name,email,workspaces.name', {}, token)).data;
    this.#config.data.asana = {
      pat: this.#config.encrypt(token), user: { gid: user.gid, name: user.name, email: user.email },
      workspaces: user.workspaces.map((workspace) => ({ gid: workspace.gid, name: workspace.name })), workspaceGid: user.workspaces[0]?.gid || '',
    };
    this.#config.save();
  }
  setWorkspace(gid) { this.#config.data.asana.workspaceGid = gid; this.#config.save(); }
  disconnect() { this.#config.data.asana = {}; this.#config.save(); }
  token() { return this.#config.decrypt(this.#config.data.asana.pat); }
}

module.exports = AsanaConnector;

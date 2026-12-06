// Asana: a personal access token from Asana → My apps.
const HttpConnector = require('../interfaces/HttpConnector');

class AsanaConnector extends HttpConnector {
  static API = 'https://app.asana.com/api/1.0';

  get name() { return 'Asana'; }
  settings() { return this.config.asana; }
  isConnected(settings) { return !!settings?.pat; }
  baseUrl() { return AsanaConnector.API; }
  authHeaders(settings) { return { Authorization: `Bearer ${this.decrypt(settings.pat)}` }; }
  errorMessage(body) { return body.errors?.[0]?.message; }

  async connect(accessToken) {
    const token = String(accessToken || '').trim();
    if (!token) throw new Error('Paste an Asana personal access token');
    const pat = this.encrypt(token);
    const user = (await this.request('/users/me?opt_fields=name,email,workspaces.name', {}, { pat })).data;
    this.config.asana = {
      pat, user: { gid: user.gid, name: user.name, email: user.email },
      workspaces: user.workspaces.map((workspace) => ({ gid: workspace.gid, name: workspace.name })), workspaceGid: user.workspaces[0]?.gid || '',
    };
    this.saveConfig();
  }
  setWorkspace(gid) { this.config.asana.workspaceGid = gid; this.saveConfig(); }
  disconnect() { this.config.asana = {}; this.saveConfig(); }
  token() { return this.decrypt(this.config.asana.pat); }
}

module.exports = AsanaConnector;

// The local server on 127.0.0.1: Claude Code's MCP connection (/mcp), the Command Palette dock (/dock/*) and the
// automation API (/automations/v1/*). Three audiences, three kinds of key: the MCP key only opens /mcp, the dock key
// only /dock/*, and API keys (checked by the automation API) only /automations/v1/*. Web pages can't call it.
const http = require('http');
const Secrets = require('../util/Secrets');
const WorkspaceReader = require('../services/WorkspaceReader');
const EverhourTimer = require('../services/EverhourTimer');
const McpApi = require('./McpApi');
const DockApi = require('./DockApi');

const API_BODY_LIMIT = 32 * 1024, DOCK_BODY_LIMIT = 1e5, MCP_BODY_LIMIT = 1e6;
const LOCAL_ORIGIN = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;

class BridgeServer {
  #mcp; #dock; #automationApi;
  #server = null;

  constructor({ mcp, dock, automationApi = null, reader, timer }) {
    this.#mcp = mcp; this.#dock = dock; this.#automationApi = automationApi;
    this.reader = reader; this.timer = timer;
  }

  // Everything the bridge needs, built from the app's services. deps: mail, asana, everhour, getConfig, saveConfig,
  // notify, allowed, authorize, audit, taskContext, addContextNote, automations, automationApi (see McpApi and WorkspaceReader)
  static create({ mail, asana, everhour, getConfig, saveConfig, notify = () => {}, allowed, authorize, audit, taskContext, addContextNote = null, automations = null, automationApi = null }) {
    const reader = new WorkspaceReader({ mail, asana, everhour, getConfig, saveConfig, notify, allowed });
    const timer = new EverhourTimer({ everhour, getConfig, notify });
    const mcp = new McpApi({ reader, timer, taskContext, addContextNote, allowed, authorize, audit, automations });
    const dock = new DockApi({ timer, notify });
    return new BridgeServer({ mcp, dock, automationApi, reader, timer });
  }

  // the same reads the app itself uses
  taskBrief(reference, options) { return this.reader.taskBrief(reference, options); }
  taskMarkdown(reference) { return this.reader.taskMarkdown(reference); }
  emailSummary(threadKey) { return this.reader.threadSummary(threadKey); }
  rpc(message) { return this.#mcp.handle(message); }
  startPolling() { this.timer.startPolling(); }
  refreshTimer() { return this.timer.poll(); }
  running() { return !!this.#server; }

  static #readBody(request, limit, onTooLarge) {
    return new Promise((resolve) => {
      let raw = '', tooLarge = false;
      request.on('data', (chunk) => { raw += chunk; if (raw.length > limit && !tooLarge) { tooLarge = true; onTooLarge(); request.destroy(); } });
      request.on('end', () => resolve(tooLarge ? null : raw));
    });
  }
  static #json(response, code, payload) { response.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(payload)); }

  async #automationRequest(request, response, pathname) {
    const tooLarge = () => BridgeServer.#json(response, 413, { error: 'TOO_LARGE', message: 'Requests are limited to 32 KB' });
    if (Number(request.headers['content-length']) > API_BODY_LIMIT) { tooLarge(); request.destroy(); return; }
    const raw = await BridgeServer.#readBody(request, API_BODY_LIMIT, tooLarge);
    if (raw === null) return;
    try { const result = this.#automationApi.handle({ method: request.method, pathname, headers: request.headers, body: raw }); BridgeServer.#json(response, result.status, result.body); }
    catch { BridgeServer.#json(response, 500, { error: 'FAILED' }); }
  }
  async #dockRequest(request, response, pathname) {
    const raw = await BridgeServer.#readBody(request, DOCK_BODY_LIMIT, () => {});
    if (raw === null) return;
    try {
      const answer = await this.#dock.handle(request.method, pathname, raw ? JSON.parse(raw) : {});
      if (answer?.notFound) BridgeServer.#json(response, 404, { error: 'not found' }); else BridgeServer.#json(response, 200, answer);
    } catch (error) { BridgeServer.#json(response, 500, { error: error.message }); }
  }
  async #mcpRequest(request, response) {
    if (request.method !== 'POST') { response.writeHead(405, { Allow: 'POST' }).end(); return; } // no server-initiated stream
    const raw = await BridgeServer.#readBody(request, MCP_BODY_LIMIT, () => {});
    if (raw === null) return;
    let body;
    try { body = JSON.parse(raw); } catch { response.writeHead(400).end(); return; }
    const replies = (await Promise.all([].concat(body).map((message) => this.#mcp.handle(message)))).filter(Boolean);
    if (!replies.length) { response.writeHead(202).end(); return; } // notifications only
    BridgeServer.#json(response, 200, Array.isArray(body) ? replies : replies[0]);
  }

  #route(request, response, { mcpToken, dockToken }) {
    if (request.headers.origin && !LOCAL_ORIGIN.test(request.headers.origin)) { response.writeHead(403).end(); return; } // DNS-rebinding guard
    const pathname = new URL(request.url, 'http://x').pathname;
    if (this.#automationApi && pathname.startsWith('/automations/v1/')) { this.#automationRequest(request, response, pathname); return; } // its own keys, checked there
    const isDock = pathname.startsWith('/dock/');
    if (!Secrets.same(request.headers.authorization, `Bearer ${isDock ? dockToken : mcpToken}`)) { response.writeHead(401).end(); return; }
    if (isDock) { this.#dockRequest(request, response, pathname); return; }
    if (pathname !== '/mcp') { response.writeHead(404).end(); return; }
    this.#mcpRequest(request, response);
  }

  start(port, keys) {
    return new Promise((resolve, reject) => {
      const server = http.createServer((request, response) => this.#route(request, response, keys));
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => { this.#server = server; resolve(server.address().port); }); // port 0: any free one
    });
  }
  stop() { return new Promise((resolve) => (this.#server ? this.#server.close(() => { this.#server = null; resolve(); }) : resolve())); }
}

module.exports = BridgeServer;

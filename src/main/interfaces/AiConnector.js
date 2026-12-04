// What every AI assistant connector does, so routing, the queue and the UI treat Claude, Codex and Copilot alike.
//   detect(config)                         -> { installed, version }
//   authStatus(config, { key, signal })    -> { ready: true | false | null (couldn't tell), detail }
//   ask(config, request, { model, key, signal }) -> a structured answer, checked against request.schema
//       request: { system, prompt, schema (zod), jsonSchema (text), access: 'none' | 'read', cwd?, after?, refusal?, unattended? }
//       access 'none': every tool off (triage, planning, automations); 'read': read files in cwd only (headless review)
//   answer(config, input, options)         -> the email triage: ask() with the triage request
//   terminal(config, { model, prompt, profile, cwd }) -> { command, prefixArguments, args } to open it in a terminal
// Errors are AiErrors (models/AiError.js).
const { AiError } = require('../models/AiError');
const CliRunner = require('../connector/ai/CliRunner');
const TriagePrompt = require('../connector/ai/TriagePrompt');

class AiConnector {
  // which(name): finds a CLI on PATH (replaceable in tests)
  constructor(id, { which = CliRunner.onPath } = {}) {
    if (new.target === AiConnector) throw new TypeError('AiConnector is an interface: use ClaudeConnector, CodexConnector or CopilotConnector');
    this.id = id;
    this.which = which;
  }

  async detect() { throw new Error(`${this.id}: detect() isn't implemented`); }
  async authStatus() { throw new Error(`${this.id}: authStatus() isn't implemented`); }
  async ask() { throw new Error(`${this.id}: ask() isn't implemented`); }
  async terminal() { throw new Error(`${this.id}: terminal() isn't implemented`); }
  answer(config, input, options) { return this.ask(config, TriagePrompt.request(input), options); }

  // shared by the CLI connectors
  cli(name = this.id) { const cli = this.which(name); if (!cli) throw new AiError('MISSING', 'is not installed on this computer', { provider: this.id }); return cli; }
  async cliVersion(cli) {
    const { code, out } = await CliRunner.run(cli, ['--version'], '', { provider: this.id, timeoutMilliseconds: 20000 });
    if (code !== 0) throw new AiError('MISSING', 'is not installed on this computer', { provider: this.id });
    return 'v' + (out.match(/\d+(\.\d+)+/)?.[0] || out.trim());
  }
  static modelArguments(flag, model) { return model ? [flag, model] : []; }
  // an answer checked against its schema, then the request's own clean-up (e.g. dropping made-up task ids)
  finish(request, data) {
    const parsed = request.schema.safeParse(data);
    if (!parsed.success) throw new AiError('BAD_OUTPUT', 'returned an answer that does not match the expected format', { provider: this.id });
    return request.after ? request.after(parsed.data) : parsed.data;
  }
}

module.exports = AiConnector;

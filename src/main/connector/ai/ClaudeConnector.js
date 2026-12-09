// Claude: Claude Code on this computer (CLI), or the Claude API with a key or a Claude Platform sign-in.
const Anthropic = require('@anthropic-ai/sdk').default;
const { betaZodOutputFormat } = require('@anthropic-ai/sdk/helpers/beta/zod');
const AiConnector = require('../../interfaces/AiConnector');
const { AiError, classify } = require('../../models/AiError');
const CliRunner = require('./CliRunner');
const ClaudeInstall = require('./ClaudeInstall');
const ExecutionProfiles = require('./ExecutionProfiles');

const DEFAULT_API_MODEL = 'claude-opus-5-5';

// apiKey undefined = Claude Platform login: the SDK resolves the `ant auth login` profile (or ANTHROPIC_API_KEY /
// ANTHROPIC_AUTH_TOKEN if set) and refreshes the token itself. One client per key.
class AnthropicClients {
  static #client = null;
  static #key = null;
  static get(apiKey) {
    const wanted = apiKey || 'platform';
    if (!AnthropicClients.#client || AnthropicClients.#key !== wanted) { AnthropicClients.#client = new Anthropic(apiKey ? { apiKey } : {}); AnthropicClients.#key = wanted; }
    return AnthropicClients.#client;
  }
}

class ClaudeConnector extends AiConnector {
  static DEFAULT_API_MODEL = DEFAULT_API_MODEL;
  #findInstall;
  #anthropic;

  constructor({ findClaudeInstall = () => ClaudeInstall.find(), anthropic = (key) => AnthropicClients.get(key), ...options } = {}) {
    super('claude', options);
    this.#findInstall = findClaudeInstall;
    this.#anthropic = anthropic;
  }

  static #usesCli(config) { return config?.mode === 'claude-code'; }

  async #cli() {
    try { const install = await this.#findInstall(); return { command: install.executablePath, prefixArguments: install.prefixArguments || [] }; }
    catch { throw new AiError('MISSING', 'Claude Code is not installed on this computer', { provider: 'claude' }); }
  }

  async detect(config) {
    if (!ClaudeConnector.#usesCli(config)) return { installed: true, version: '' };
    try { const install = await this.#findInstall(); return { installed: true, version: 'v' + install.version.replace(/\s*\(Claude Code\)/i, '') }; } catch { return { installed: false, version: '' }; }
  }

  async authStatus(config, { key, signal } = {}) {
    if (ClaudeConnector.#usesCli(config)) {
      const { code, out, error } = await CliRunner.run(await this.#cli(), ['auth', 'status', '--json'], '', { provider: 'claude', env: ExecutionProfiles.claudeEnvironment(), signal, timeoutMilliseconds: 20000 });
      let status = null;
      try { status = JSON.parse(out); } catch {}
      if (status && typeof status.loggedIn === 'boolean') return { ready: status.loggedIn, detail: status.loggedIn ? '' : 'run claude auth login in a terminal' };
      return { ready: null, detail: CliRunner.lastLine(error) || `claude auth status exited with ${code}` };
    }
    try { await this.#anthropic(key).models.retrieve(DEFAULT_API_MODEL); return { ready: true, detail: '' }; } catch (error) {
      return classify(error.message) === 'SIGNED_OUT' ? { ready: false, detail: config?.mode === 'key' ? 'the API key was refused' : 'sign in with Claude Platform again' } : { ready: null, detail: error.message };
    }
  }

  async ask(config, request, options = {}) {
    return ClaudeConnector.#usesCli(config) ? this.#askCli(request, options) : this.#askApi(request, options);
  }

  async #askApi(request, { model, effort, key, signal } = {}) {
    if (request.access === 'read') throw new AiError('UNSUPPORTED', 'can only read files through Claude Code', { provider: 'claude' });
    let response;
    try {
      response = await this.#anthropic(key).beta.messages.parse({
        model: model || DEFAULT_API_MODEL, max_tokens: 8000, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
        output_config: { effort: effort || 'low', format: betaZodOutputFormat(request.schema) },
        system: request.system, messages: [{ role: 'user', content: request.prompt }],
      }, { signal });
    } catch (error) { if (signal?.aborted) throw signal.reason; throw CliRunner.failure('claude', error.message); }
    if (response.stop_reason === 'refusal') throw new AiError('FAILED', request.refusal || 'declined the request', { provider: 'claude' });
    if (!response.parsed_output) throw new AiError('BAD_OUTPUT', 'returned an unreadable answer', { provider: 'claude' });
    return this.finish(request, response.parsed_output);
  }

  // Untrusted input: tools off ('none') or reading the working folder only ('read'); the user's CLAUDE.md, hooks,
  // plugins, MCP servers and saved settings are skipped
  async #askCli(request, { model, effort, signal } = {}) {
    const { code, out, error } = await CliRunner.run(await this.#cli(), [...ExecutionProfiles.claudeHeadless(request.access), '-p', '--safe-mode', '--no-session-persistence',
      ...AiConnector.modelArguments('--model', model), ...AiConnector.modelArguments('--effort', effort), '--output-format', 'json', '--json-schema', request.jsonSchema, '--system-prompt', request.system], request.prompt,
    { provider: 'claude', env: ExecutionProfiles.claudeEnvironment(), signal, ...(request.cwd ? { cwd: request.cwd } : {}) });
    let cliResult;
    try { cliResult = JSON.parse(out); } catch { throw CliRunner.failure('claude', CliRunner.lastLine(error) || 'returned no answer'); }
    if (code !== 0 || cliResult.is_error) throw CliRunner.failure('claude', cliResult.result || CliRunner.lastLine(error) || `exited with ${code}`);
    let data = cliResult.structured_output;
    if (data === undefined) try { data = JSON.parse(cliResult.result); } catch { data = null; }
    return this.finish(request, data);
  }

  async terminal(config, { model, effort, prompt, profile }) {
    if (!ClaudeConnector.#usesCli(config)) throw new AiError('UNSUPPORTED', 'can only work in a terminal through Claude Code', { provider: 'claude' });
    return { ...(await this.#cli()), args: [...ExecutionProfiles.terminal('claude', profile), ...AiConnector.modelArguments('--model', model), ...AiConnector.modelArguments('--effort', effort), prompt] };
  }
}

module.exports = ClaudeConnector;

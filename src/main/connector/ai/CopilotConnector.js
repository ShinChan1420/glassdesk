// Copilot: the user's signed-in GitHub Copilot CLI. Every built-in tool kind is denied, its built-in and your own MCP
// servers are off, and COPILOT_ALLOW_ALL isn't passed on; the answer format goes in the prompt.
const AiConnector = require('../../interfaces/AiConnector');
const { AiError, classify } = require('../../models/AiError');
const CliRunner = require('./CliRunner');
const ExecutionProfiles = require('./ExecutionProfiles');

class CopilotConnector extends AiConnector {
  constructor(options = {}) { super('copilot', options); }

  #run(prompt, { model, effort, signal, timeoutMilliseconds, access = 'none', cwd }) {
    return CliRunner.inTemporaryDirectory((temporaryFolder) => {
      const folder = access === 'read' && cwd ? cwd : temporaryFolder;
      const flags = access === 'read' ? ExecutionProfiles.COPILOT_READ_ONLY : ExecutionProfiles.COPILOT_LOCKED;
      return CliRunner.run(this.cli(), [...flags, ...ExecutionProfiles.copilotMcpOff(folder), ...AiConnector.modelArguments('--model', model), ...AiConnector.modelArguments('--reasoning-effort', effort)], prompt,
        { provider: 'copilot', cwd: folder, env: ExecutionProfiles.copilotEnvironment(), signal, timeoutMilliseconds });
    });
  }

  async detect() { try { return { installed: true, version: await this.cliVersion(this.cli()) }; } catch { return { installed: false, version: '' }; } }

  // Copilot has no "am I signed in" command: a one-word request is the only reliable check. Only run on Connect or
  // Check again, never in the background, because it uses a request.
  async authStatus(_config, { signal } = {}) {
    const { code, out, error } = await this.#run('Reply with the single word OK.', { signal, timeoutMilliseconds: 60000 });
    if (code === 0 && /\bOK\b/i.test(out)) return { ready: true, detail: '' };
    const message = CliRunner.lastLine(error) || CliRunner.lastLine(out) || `exited with ${code}`;
    return classify(message) === 'SIGNED_OUT' ? { ready: false, detail: 'run copilot login in a terminal' } : { ready: null, detail: message };
  }

  async ask(_config, request, { model, effort, signal } = {}) {
    const prompt = `${request.system}\n\n# Output format\nReply with only the JSON object, no code fence, matching this JSON Schema:\n${request.jsonSchema}\n\n${request.prompt}`;
    const { code, out, error } = await this.#run(prompt, { model, effort, signal, access: request.access, cwd: request.cwd });
    if (code !== 0) throw CliRunner.failure('copilot', CliRunner.lastLine(error) || CliRunner.lastLine(out) || `exited with ${code}`);
    const objects = CliRunner.jsonObjects(out);
    if (!objects.length) throw new AiError('BAD_OUTPUT', `returned an unreadable answer${out.trim() ? `: "${CliRunner.snippet(out)}"` : ' (it was empty)'}`, { provider: 'copilot' });
    return this.finish(request, objects.find((candidate) => request.schema.safeParse(candidate).success) ?? objects[objects.length - 1]);
  }

  // without publish, your own MCP servers (which reach GitHub, chat services...) are off too
  async terminal(_config, { model, effort, prompt, profile, cwd }) {
    return { ...this.cli(), args: [...ExecutionProfiles.terminal('copilot', profile), ...(profile?.publish ? [] : ExecutionProfiles.copilotMcpOff(cwd)), ...AiConnector.modelArguments('--model', model), ...AiConnector.modelArguments('--reasoning-effort', effort), '-i', prompt] };
  }
}

module.exports = CopilotConnector;

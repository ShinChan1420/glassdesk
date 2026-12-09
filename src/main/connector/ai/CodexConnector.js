// Codex: the user's signed-in Codex CLI (ChatGPT account). Untrusted input, so every tool feature is off; user config,
// MCP servers and exec-policy rules are skipped, nothing is saved, and --output-schema holds the answer to the schema.
// Its read-only sandbox (no writes, no network) is the operating system's: checked directly with codex-cli 0.160.0.
const fs = require('fs');
const os = require('os');
const path = require('path');
const AiConnector = require('../../interfaces/AiConnector');
const { AiError } = require('../../models/AiError');
const CliRunner = require('./CliRunner');
const ExecutionProfiles = require('./ExecutionProfiles');

class CodexConnector extends AiConnector {
  constructor(options = {}) { super('codex', options); }

  // the models Codex itself lists, and each one's effort levels, from the catalogue it caches after sign-in
  catalogue() {
    try {
      const cache = JSON.parse(fs.readFileSync(path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json'), 'utf8'));
      const listed = cache.models.filter((model) => model.visibility === 'list');
      return { modelSuggestions: listed.map((model) => model.slug), modelEfforts: Object.fromEntries(listed.map((model) => [model.slug, (model.supported_reasoning_levels || []).map((level) => level.effort)])) };
    } catch { return null; }
  }

  async detect() { try { return { installed: true, version: await this.cliVersion(this.cli()) }; } catch { return { installed: false, version: '' }; } }

  async authStatus(_config, { signal } = {}) {
    const { code, out, error } = await CliRunner.run(this.cli(), ['login', 'status'], '', { provider: 'codex', signal, timeoutMilliseconds: 20000 });
    return code === 0 ? { ready: true, detail: '' } : { ready: false, detail: CliRunner.lastLine(error) || CliRunner.lastLine(out) || 'run codex login in a terminal' };
  }

  ask(_config, request, { model, effort, signal } = {}) {
    return CliRunner.inTemporaryDirectory(async (temporaryFolder) => {
      const schemaFile = path.join(temporaryFolder, 'schema.json'), answerFile = path.join(temporaryFolder, 'answer.json');
      fs.writeFileSync(schemaFile, request.jsonSchema);
      // 'read' keeps the shell inside the read-only sandbox (no network, no writes: enforced by the OS); 'none' has nothing
      const off = request.access === 'read' ? ExecutionProfiles.CODEX_TOOLS_OFF.filter((feature) => feature !== 'shell_tool' && feature !== 'unified_exec') : ExecutionProfiles.CODEX_TOOLS_OFF;
      const workFolder = request.access === 'read' && request.cwd ? request.cwd : temporaryFolder;
      const { code, out, error } = await CliRunner.run(this.cli(), ['exec', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules',
        '--sandbox', 'read-only', '-C', workFolder, ...AiConnector.modelArguments('-m', model), '-c', `model_reasoning_effort="${effort || 'low'}"`, '-c', 'web_search="disabled"', '--color', 'never',
        ...off.flatMap((feature) => ['--disable', feature]), '--output-schema', schemaFile, '-o', answerFile, '-'], `${request.system}\n\n${request.prompt}`, { provider: 'codex', cwd: workFolder, signal });
      if (code !== 0 || !fs.existsSync(answerFile)) throw CliRunner.failure('codex', CliRunner.lastLine(error) || CliRunner.lastLine(out) || `exited with ${code}`);
      let data;
      try { data = JSON.parse(fs.readFileSync(answerFile, 'utf8')); } catch { throw new AiError('BAD_OUTPUT', 'returned an unreadable answer', { provider: 'codex' }); }
      return this.finish(request, data);
    });
  }

  async terminal(_config, { model, effort, prompt, profile }) {
    return { ...this.cli(), args: [...ExecutionProfiles.terminal('codex', profile), ...AiConnector.modelArguments('-m', model), ...(effort ? ['-c', `model_reasoning_effort="${effort}"`] : []), prompt] };
  }
}

module.exports = CodexConnector;

// The flags each assistant runs with, enforced by the CLI itself rather than by instructions in the prompt.
//
// Terminal work (you watch it): profile.modify false = read-only (code review), true = may edit the work folder;
// profile.publish false = pushing, opening or merging pull requests and posting comments are denied. Command-line
// deny rules and sandbox flags take precedence over the CLI's saved settings, so a permissive config can't widen them.
//
// Headless work (nobody watches its tool calls): an allow list of tools that exist at all, which saved permissions
// can't widen. In Claude Code 2.1.330, --safe-mode turns off customisations but "permissions work normally", so a
// user's or a repository's allow rules would still apply to any tool that is available.
//   access 'none'  no tools at all (triage, planning, automations)
//   access 'read'  read files in the working folder; no shell, no web, no MCP (git history comes as data)
const os = require('os');
const path = require('path');
const Json = require('../../util/Json');

const WORKMATE_WRITE_TOOLS = ['add_task_comment', 'link_email_to_task', 'start_timer', 'stop_timer'];
const CLAUDE_EDIT_TOOLS = ['Edit', 'Write', 'NotebookEdit'];
const CLAUDE_READ_TOOLS = ['Read', 'Grep', 'Glob'];
const CLAUDE_PUBLISH_TOOLS = ['Bash(git push:*)', 'Bash(gh pr create:*)', 'Bash(gh pr merge:*)', 'Bash(gh pr comment:*)', 'Bash(gh pr review:*)', 'Bash(gh pr close:*)',
  'Bash(gh issue comment:*)', 'Bash(gh issue create:*)', 'Bash(gh issue close:*)', 'Bash(gh api:*)', 'Bash(gh release:*)', ...WORKMATE_WRITE_TOOLS.map((tool) => `mcp__workmate-desk__${tool}`)];
const COPILOT_PUBLISH_TOOLS = ['shell(git push)', 'shell(gh pr create)', 'shell(gh pr merge)', 'shell(gh pr comment)', 'shell(gh pr review)', 'shell(gh pr close)',
  'shell(gh issue comment)', 'shell(gh issue create)', 'shell(gh issue close)', 'shell(gh api)', 'shell(gh release)', ...WORKMATE_WRITE_TOOLS.map((tool) => `workmate-desk(${tool})`)];
// --setting-sources '': no user, project or local settings file (a repository's own .claude/settings.json included).
// Verified with Claude Code 2.1.330: shell and web don't exist, and a read outside the folder is denied.
const CLAUDE_HEADLESS_LOCK = ['--setting-sources', '', '--strict-mcp-config', '--permission-mode', 'dontAsk'];
// Copilot CLI 1.0.120: deny rules win over every allow; its built-in GitHub MCP server can publish through the API,
// which no shell rule covers; --disallow-temp-dir because it may otherwise read the system temp folder (verified).
const COPILOT_HEADLESS_LOCK = ['--disable-builtin-mcps', '--no-custom-instructions', '--disallow-temp-dir'];
const COPILOT_LOCKED = ['-s', '--no-ask-user', '--deny-tool', 'shell, write, read, url, memory', ...COPILOT_HEADLESS_LOCK];
const COPILOT_READ_ONLY = ['-s', '--no-ask-user', '--deny-tool', 'shell, write, url, memory', '--allow-tool', 'read', ...COPILOT_HEADLESS_LOCK];
// Codex: every tool feature off for headless answers (checked against codex-cli 0.160.0's feature list)
const CODEX_TOOLS_OFF = ['shell_tool', 'unified_exec', 'apps', 'plugins', 'computer_use', 'browser_use', 'browser_use_external',
  'in_app_browser', 'image_generation', 'memories', 'hooks', 'view_image', 'goals', 'skill_search', 'tool_suggest'];

class ExecutionProfiles {
  static WORKMATE_WRITE_TOOLS = WORKMATE_WRITE_TOOLS;
  static CLAUDE_EDIT_TOOLS = CLAUDE_EDIT_TOOLS;
  static CLAUDE_READ_TOOLS = CLAUDE_READ_TOOLS;
  static CLAUDE_PUBLISH_TOOLS = CLAUDE_PUBLISH_TOOLS;
  static CLAUDE_HEADLESS_LOCK = CLAUDE_HEADLESS_LOCK;
  static COPILOT_HEADLESS_LOCK = COPILOT_HEADLESS_LOCK;
  static COPILOT_LOCKED = COPILOT_LOCKED;
  static COPILOT_READ_ONLY = COPILOT_READ_ONLY;
  static CODEX_TOOLS_OFF = CODEX_TOOLS_OFF;

  // Terminal flags for one provider. List-valued flags come first so the next option ends the list; the prompt is last.
  static terminal(provider, { modify = false, publish = false } = {}) {
    switch (provider) {
      case 'claude': {
        const denied = [...(modify ? [] : CLAUDE_EDIT_TOOLS), ...(publish ? [] : CLAUDE_PUBLISH_TOOLS)];
        return [...(denied.length ? ['--disallowedTools', denied.join(',')] : []), '--permission-mode', modify ? 'manual' : 'plan'];
      }
      case 'codex': {
        // without publish the OS sandbox's network stays off, said explicitly (-c beats a config.toml that turned it on)
        const network = modify && publish ? ['-c', 'sandbox_workspace_write.network_access=true'] : ['-c', 'sandbox_workspace_write.network_access=false', '-c', 'web_search="disabled"'];
        return ['--sandbox', modify ? 'workspace-write' : 'read-only', '--ask-for-approval', 'on-request', ...network];
      }
      case 'copilot': {
        const denied = [...(modify ? [] : ['write']), ...(publish ? [] : COPILOT_PUBLISH_TOOLS)];
        return [...(denied.length ? ['--deny-tool', denied.join(', ')] : []), ...(publish ? [] : ['--disable-builtin-mcps'])];
      }
      default: throw new Error(`No execution profile for ${provider}`);
    }
  }

  // Claude Code's headless tool flags: nothing at all, or reading files in the working folder only. No --allowedTools:
  // an unscoped "Read" rule pre-approves reading any file on the computer (verified: it read a file in the home folder).
  static claudeHeadless(access) {
    const tools = access === 'read'
      ? ['--tools', CLAUDE_READ_TOOLS.join(','), '--disallowedTools', [...CLAUDE_EDIT_TOOLS, 'Bash', 'WebFetch', 'WebSearch', ...CLAUDE_PUBLISH_TOOLS].join(',')]
      : ['--tools', ''];
    return [...tools, ...CLAUDE_HEADLESS_LOCK];
  }

  // --disable-builtin-mcps leaves the MCP servers you added yourself (~/.copilot/mcp-config.json) and a trusted folder's
  // .mcp.json: they're named one by one
  static copilotMcpServers(cwd, home = process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot')) {
    const names = new Set();
    const add = (config) => Object.keys(config?.mcpServers || {}).forEach((name) => names.add(name));
    add(Json.readJsonc(path.join(home, 'mcp-config.json')));
    for (let directory = cwd ? path.resolve(cwd) : null; directory;) {
      add(Json.readJsonc(path.join(directory, '.mcp.json'))); add(Json.readJsonc(path.join(directory, '.github', 'mcp.json')));
      const parent = path.dirname(directory);
      directory = parent === directory ? null : parent;
    }
    return [...names].filter((name) => /^[\w.@/:-]{1,120}$/.test(name));
  }
  static copilotMcpOff(cwd, home) { return ExecutionProfiles.copilotMcpServers(cwd, home).flatMap((name) => ['--disable-mcp-server', name]); }
  // COPILOT_ALLOW_ALL in the environment would approve every tool without asking: never passed on
  static copilotEnvironment() { const environment = { ...process.env }; delete environment.COPILOT_ALLOW_ALL; return environment; }
  // CLAUDECODE is set when Workmate Desk itself was started from a Claude Code terminal
  static claudeEnvironment() { const environment = { ...process.env }; delete environment.CLAUDECODE; return environment; }
}

module.exports = ExecutionProfiles;

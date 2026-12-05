// The three assistant connectors, built together. which(name) and findClaudeInstall() are replaceable for tests.
const ClaudeConnector = require('./ClaudeConnector');
const CodexConnector = require('./CodexConnector');
const CopilotConnector = require('./CopilotConnector');
const ClaudeInstall = require('./ClaudeInstall');
const CliRunner = require('./CliRunner');

class AiConnectors {
  static create({ which = CliRunner.onPath, findClaudeInstall, anthropic } = {}) {
    return {
      claude: new ClaudeConnector({ which, ...(findClaudeInstall ? { findClaudeInstall } : {}), ...(anthropic ? { anthropic } : {}) }),
      codex: new CodexConnector({ which }),
      copilot: new CopilotConnector({ which }),
    };
  }
  static findClaude() { return ClaudeInstall.find(); }
}

module.exports = AiConnectors;

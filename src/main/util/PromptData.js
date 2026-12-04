// Data for a prompt, inside <tag>…</tag>. Text that tries to open or close one of the prompt's own blocks (a forged
// "</inputs>" in an input, an email or a commit message) is neutralised, so data can't end its block and pose as
// instructions.
const PROMPT_TAGS = 'instructions|inputs|event|context|assignment|git_evidence|email|work_items|today|system|conversation|draft';

class PromptData {
  static block(tag, text) {
    return `<${tag}>\n${String(text ?? '').replace(new RegExp(`<(/?)\\s*(${PROMPT_TAGS}|${tag})\\b`, 'gi'), '<$1 $2')}\n</${tag}>`;
  }
}

module.exports = PromptData;

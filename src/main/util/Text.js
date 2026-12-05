// Small text helpers used across models and services.
class Text {
  // a value as text, cut to max characters
  static clip(value, max) { return String(value ?? '').slice(0, max); }
  // a number within [min, max], or the fallback when it isn't one
  // a name others wrote (a task, a pull request) as something safe for a folder name: plain characters only
  static plainName(text, max) { return String(text || '').replace(/[^\p{L}\p{N} _.,()#-]/gu, ' ').replace(/\s+/g, ' ').replace(/^[ .]+|[ .]+$/g, '').slice(0, max); }
  static bounded(value, [min, max, fallback]) { const number = Math.round(Number(value)); return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback; }
}

module.exports = Text;

// Small text helpers used across models and services.
class Text {
  // a value as text, cut to max characters
  static clip(value, max) { return String(value ?? '').slice(0, max); }
  // a number within [min, max], or the fallback when it isn't one
  static bounded(value, [min, max, fallback]) { const number = Math.round(Number(value)); return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback; }
}

module.exports = Text;

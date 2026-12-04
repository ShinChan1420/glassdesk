// JSON helpers: a stable form (keys sorted, so equal content hashes equally), its hash, and lenient JSONC reading.
const crypto = require('crypto');
const fs = require('fs');

class Json {
  static stableStringify(value) {
    if (Array.isArray(value)) return `[${value.map((entry) => Json.stableStringify(entry)).join(',')}]`;
    if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${Json.stableStringify(value[key])}`).join(',')}}`;
    return JSON.stringify(value ?? null);
  }
  static hash(value) { return crypto.createHash('sha256').update(Json.stableStringify(value)).digest('hex'); }
  // JSON with comments and trailing commas (VS Code style settings files); null when missing or unreadable
  static readJsonc(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'\\])\/\/.*$/gm, '$1').replace(/,\s*([}\]])/g, '$1')); } catch { return null; }
  }
}

module.exports = Json;

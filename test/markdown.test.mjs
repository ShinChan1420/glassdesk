// Pull request text as Markdown, drawn as elements: never as HTML.
import test from 'node:test';
import assert from 'node:assert';
import { register } from 'node:module';

register('./helpers/resolve-js.mjs', import.meta.url);
globalThis.window = { api: {} };
const { renderToStaticMarkup } = await import('react-dom/server');
const { createElement } = await import('react');
const Markdown = (await import('../ui/views/Markdown.js')).default;
const html = (text) => renderToStaticMarkup(createElement(Markdown, { text }));

test('headings, nested lists, code, bold and links render as elements', () => {
  const out = html("## What's in it\n\n- **Shared layers** (`backend/src`)\n  - Domain: base types\n- Tests\n\n1. First\n2. Second\n\nSee [docs](https://example.com) or https://example.org.");
  assert.match(out, /<h4 class="md-h">What&#x27;s in it<\/h4>/);
  assert.match(out, /<ul><li><strong>Shared layers<\/strong> \(<code>backend\/src<\/code>\)<ul><li>Domain: base types<\/li><\/ul><\/li><li>Tests<\/li><\/ul>/);
  assert.match(out, /<ol><li>First<\/li><li>Second<\/li><\/ol>/);
  assert.match(out, /<a href="https:\/\/example.com">docs<\/a>/);
  assert.match(out, /<a href="https:\/\/example.org">https:\/\/example.org<\/a>\./);
});

test('HTML in the text stays text, and only web links become links', () => {
  const out = html('<img src=x onerror=alert(1)> [click](javascript:alert(1))');
  assert.ok(!out.includes('<img'), 'no tag from the text');
  assert.match(out, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.ok(!out.includes('javascript:'), 'not a link');
});

test('code blocks, tables, quotes and task lists', () => {
  const out = html('```\nnpm test\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n> quoted\n\n- [x] done\n- [ ] todo');
  assert.match(out, /<pre class="md-code"><code>npm test<\/code><\/pre>/);
  assert.match(out, /<th>A<\/th><th>B<\/th>.*<td>1<\/td><td>2<\/td>/);
  assert.match(out, /<blockquote><p>quoted<\/p><\/blockquote>/);
  assert.match(out, /<li class="md-task"><input type="checkbox" readOnly="" disabled="" checked=""\/>done<\/li>/);
});

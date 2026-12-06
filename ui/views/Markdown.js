// Markdown as GitHub and Bitbucket write it (pull request descriptions, comments), drawn as React elements: never as
// HTML, so nothing in someone else's text can run in the app. Headings, paragraphs (a single newline is a line
// break, as on GitHub), nested lists, task lists, quotes, code blocks, tables and rules; inside text: bold, italics,
// strikethrough, code, links (opened in your browser) and bare URLs. Pictures show as a link, not loaded.
import { openLink } from '../models/core';

const safeUrl = (url) => (/^https?:\/\//i.test(url) ? url : null);
const Link = ({ url, children }) => (safeUrl(url) ? <a href={url} onClick={(clickEvent) => { clickEvent.preventDefault(); openLink(url)(); }}>{children}</a> : <>{children}</>);

// inside a line: the earliest match wins, text between matches stays text
const INLINE = [
  ['code', /`([^`]+)`/], ['image', /!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/], ['link', /\[([^\]]+)\]\(([^)\s]+)[^)]*\)/],
  ['bold', /\*\*([^*]+?)\*\*|__([^_]+?)__/], ['strike', /~~([^~]+?)~~/], ['italic', /(?<![\w*])\*([^*\s][^*]*?)\*(?!\w)|(?<![\w_])_([^_\s][^_]*?)_(?![\w])/],
  ['url', /\bhttps?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/],
];
function inline(text, keyPrefix = 'i') {
  const out = [];
  let rest = String(text), key = 0;
  while (rest) {
    let best = null;
    for (const [kind, pattern] of INLINE) {
      const match = pattern.exec(rest);
      if (match && (!best || match.index < best.match.index)) best = { kind, match };
    }
    if (!best) { out.push(rest); break; }
    const { kind, match } = best;
    if (match.index) out.push(rest.slice(0, match.index));
    const id = `${keyPrefix}${key++}`;
    if (kind === 'code') out.push(<code key={id}>{match[1]}</code>);
    else if (kind === 'image') out.push(<Link key={id} url={match[2]}>🖼 {match[1] || 'picture'}</Link>);
    else if (kind === 'link') out.push(<Link key={id} url={match[2]}>{inline(match[1], `${id}-`)}</Link>);
    else if (kind === 'bold') out.push(<strong key={id}>{inline(match[1] ?? match[2], `${id}-`)}</strong>);
    else if (kind === 'strike') out.push(<s key={id}>{inline(match[1], `${id}-`)}</s>);
    else if (kind === 'italic') out.push(<em key={id}>{inline(match[1] ?? match[2], `${id}-`)}</em>);
    else out.push(<Link key={id} url={match[0]}>{match[0]}</Link>);
    rest = rest.slice(match.index + match[0].length);
  }
  return out;
}
// lines joined by line breaks
const withBreaks = (lines, keyPrefix) => lines.flatMap((line, index) => (index ? [<br key={`${keyPrefix}b${index}`} />, ...inline(line, `${keyPrefix}${index}-`)] : inline(line, `${keyPrefix}${index}-`)));

const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());

// lines -> blocks
function blocks(lines, keyPrefix = 'b') {
  const out = [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index], key = `${keyPrefix}${index}`;
    if (!line.trim()) { index++; continue; }
    const fence = line.match(/^\s*(```|~~~)/);
    if (fence) {
      const body = [];
      for (index++; index < lines.length && !lines[index].trim().startsWith(fence[1]); index++) body.push(lines[index]);
      index++;
      out.push(<pre key={key} className="md-code"><code>{body.join('\n')}</code></pre>);
      continue;
    }
    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (heading) { const Tag = `h${Math.min(6, heading[1].length + 2)}`; out.push(<Tag key={key} className="md-h">{inline(heading[2], key)}</Tag>); index++; continue; }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(<hr key={key} />); index++; continue; }
    if (/^\s*>/.test(line)) {
      const quoted = [];
      for (; index < lines.length && /^\s*>/.test(lines[index]); index++) quoted.push(lines[index].replace(/^\s*>\s?/, ''));
      out.push(<blockquote key={key}>{blocks(quoted, `${key}q`)}</blockquote>);
      continue;
    }
    if (line.includes('|') && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[index + 1] || '')) {
      const head = cells(line), rows = [];
      for (index += 2; index < lines.length && lines[index].includes('|') && lines[index].trim(); index++) rows.push(cells(lines[index]));
      out.push(<div key={key} className="md-table"><table><thead><tr>{head.map((cell, column) => <th key={column}>{inline(cell, `${key}h${column}`)}</th>)}</tr></thead>
        <tbody>{rows.map((row, rowIndex) => <tr key={rowIndex}>{head.map((_cell, column) => <td key={column}>{inline(row[column] || '', `${key}r${rowIndex}c${column}`)}</td>)}</tr>)}</tbody></table></div>);
      continue;
    }
    if (LIST_ITEM.test(line)) {
      const items = [];
      const first = line.match(LIST_ITEM), baseIndent = first[1].replace(/\t/g, '    ').length, ordered = /\d/.test(first[2]);
      // a top-level item of the other kind (bullets after numbers, or the reverse) starts a new list
      const sameList = (candidate) => { const item = candidate.match(LIST_ITEM); return !item || item[1].replace(/\t/g, '    ').length > baseIndent || /\d/.test(item[2]) === ordered; };
      for (; index < lines.length; index++) {
        const current = lines[index];
        if (!current.trim()) { const after = lines[index + 1] || ''; if ((LIST_ITEM.test(after) && sameList(after)) || /^\s{2,}\S/.test(after)) continue; break; }
        if (!sameList(current)) break;
        const item = current.match(LIST_ITEM);
        if (item) items.push({ indent: item[1].replace(/\t/g, '    ').length, ordered: /\d/.test(item[2]), text: [item[3]] });
        else if (items.length && /^\s+\S/.test(current)) items[items.length - 1].text.push(current.trim()); // a wrapped line of the item above
        else break;
      }
      out.push(list(items, key));
      continue;
    }
    const paragraph = [];
    for (; index < lines.length && lines[index].trim() && !LIST_ITEM.test(lines[index]) && !/^\s*(#{1,6}\s|>|```|~~~)/.test(lines[index]); index++) paragraph.push(lines[index].trim());
    out.push(<p key={key}>{withBreaks(paragraph, key)}</p>);
  }
  return out;
}

// flat items with indents -> nested lists
function list(items, key) {
  const build = (from, indent) => {
    const children = [];
    let index = from;
    while (index < items.length && items[index].indent >= indent) {
      const item = items[index];
      let nested = null, next = index + 1;
      if (next < items.length && items[next].indent > item.indent) { const built = build(next, items[next].indent); nested = built.element; next = built.next; }
      const task = item.text[0].match(/^\[([ xX])\]\s+(.*)$/);
      const text = task ? [task[2], ...item.text.slice(1)] : item.text;
      children.push(<li key={index} className={task ? 'md-task' : undefined}>{task && <input type="checkbox" checked={task[1] !== ' '} readOnly disabled />}{withBreaks(text, `${key}l${index}`)}{nested}</li>);
      index = next;
    }
    const Tag = items[from].ordered ? 'ol' : 'ul';
    return { element: <Tag key={`${key}-${from}`}>{children}</Tag>, next: index };
  };
  return build(0, items[0].indent).element;
}

export default function Markdown({ text, className }) {
  return <div className={['md', className].filter(Boolean).join(' ')}>{blocks(String(text || '').replace(/\r\n?/g, '\n').split('\n'))}</div>;
}

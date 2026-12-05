// Mail: loading Gmail and Outlook inboxes, grouping, reading conversations, readable email colours and the conversation document.
// Split out of data.js by feature; functions still change `state` and then call render() (see core.js).
import Sources from '../models/sources';
import { state, api, render, toast, store, errorText, decodeEntities, htmlToText, hue, initials, pool, DAY, accountOf, providerName } from '../models/core';
import { GMAIL, GRAPH, escapeHtml } from '../api/endpoints';
import { mailEvents } from './automation-events';

export const aiKey = (email) => `${email.key}:${email.id}`; // account + thread + newest message: a new reply means a fresh read
// Triage (triage.js) scores mail and reads it with AI. It plugs itself in here, so mail.js doesn't import it back.
let triage = { rescore: () => {}, analyze: () => {} };
export const connectTriage = (hooks) => { triage = hooks; };

// ---------- mail ----------

// Each account fetches up to `want` threads not in `known` (mail keys), newest first. `cursor` '' = first page.
// next: where to resume ('' or a page token / Graph nextLink), or null when that inbox is exhausted.
// If we stop part-way through a page, we resume from that same page; `known` skips what we already have.
async function fetchGmail(account, want, cursor, known) {
  const query = encodeURIComponent('in:inbox' + (state.mailDays ? ` newer_than:${state.mailDays}d` : ''));
  const picked = [];
  let pageToken = cursor, next = null;
  for (;;) {
    const list = await api.mail(account.id, `${GMAIL}/messages?maxResults=${Math.min(500, Math.max(50, want * 2))}&q=${query}${pageToken ? `&pageToken=${pageToken}` : ''}`);
    let stoppedMidPage = false;
    for (const message of list.messages || []) {
      const threadKey = Sources.mailKey(account.id, message.threadId);
      if (known.has(threadKey)) continue;
      if (picked.length >= want) { stoppedMidPage = true; break; }
      known.add(threadKey); picked.push(message);
    }
    next = stoppedMidPage ? pageToken : list.nextPageToken || null;
    if (stoppedMidPage || !list.nextPageToken) break;
    pageToken = list.nextPageToken;
  }
  // ponytail: one metadata call per thread; Gmail's batch endpoint would cut requests if 500+ feels slow
  const meta = await pool(picked, 8, (message) => api.mail(account.id, `${GMAIL}/messages/${message.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`));
  return { emails: meta.map((message) => Sources.gmailEmail(account, message, decodeEntities)), next };
}

const OUTLOOK_FIELDS = 'id,conversationId,from,subject,receivedDateTime,bodyPreview,isRead,importance,flag,inferenceClassification,webLink';
async function fetchOutlook(account, want, cursor, known) {
  const since = state.mailDays ? `&$filter=receivedDateTime ge ${new Date(Date.now() - state.mailDays * DAY).toISOString()}` : '';
  const first = `${GRAPH}/mailFolders/inbox/messages?$top=${Math.min(250, Math.max(50, want * 2))}&$orderby=receivedDateTime desc&$select=${OUTLOOK_FIELDS}${since}`;
  const picked = [];
  let pageUrl = cursor, next = null;
  for (;;) {
    const page = await api.mail(account.id, pageUrl || first);
    let stoppedMidPage = false;
    for (const message of page.value || []) { // newest first, so the first message seen is the conversation's newest
      const threadKey = Sources.mailKey(account.id, message.conversationId);
      if (known.has(threadKey)) continue;
      if (picked.length >= want) { stoppedMidPage = true; break; }
      known.add(threadKey); picked.push(message);
    }
    next = stoppedMidPage ? pageUrl : page['@odata.nextLink'] || null;
    if (stoppedMidPage || !page['@odata.nextLink']) break;
    pageUrl = page['@odata.nextLink'];
  }
  return { emails: picked.map((message) => Sources.outlookEmail(account, message)), next };
}

// every account in parallel, merged newest first; one failing account doesn't empty the inbox
// ponytail: "Load more" takes `want` from every account that has more, not `want` in total
async function fetchMail(want, cursors, known) {
  const accountResults = await Promise.all(state.config.accounts.filter((account) => cursors[account.id] !== null).map((account) =>
    (account.provider === 'microsoft' ? fetchOutlook : fetchGmail)(account, want, cursors[account.id] || '', known)
      .then((result) => ({ id: account.id, ...result }))
      .catch((error) => { toast(`${account.email}: ${errorText(error)}`); return { id: account.id, emails: [], next: cursors[account.id] || '' }; })));
  const emails = accountResults.flatMap((accountResult) => accountResult.emails).sort((firstEmail, secondEmail) => secondEmail.date - firstEmail.date);
  const saved = await api.aiCached(emails.map(aiKey)).catch(() => ({}));
  for (const email of emails) {
    const cachedRead = saved[aiKey(email)] || store.get('ai:' + email.id);
    if (!cachedRead) continue;
    state.ai[aiKey(email)] = cachedRead;
    if (!saved[aiKey(email)]) api.aiSave(aiKey(email), cachedRead); // move reads saved by older versions into the file
  }
  return { emails, next: Object.fromEntries(accountResults.map((accountResult) => [accountResult.id, accountResult.next])) };
}

export async function loadEmails() {
  // keep however many you've loaded with "Load more" when the app refreshes
  const most = Math.max(state.mailMax, ...state.config.accounts.map((account) => state.emails.filter((email) => email.accountId === account.id).length));
  const result = await fetchMail(Math.min(1000, most), {}, new Set());
  state.emails = result.emails; state.mailNext = result.next;
  triage.rescore(); // other loads are still running; every email must have its score before the next redraw
  mailEvents(result.emails); // automations that start on new mail (only if one listens)
}

export async function loadMore() {
  const result = await fetchMail(50, state.mailNext, new Set(state.emails.map((email) => email.key)));
  state.emails = [...state.emails, ...result.emails].sort((firstEmail, secondEmail) => secondEmail.date - firstEmail.date); state.mailNext = { ...state.mailNext, ...result.next };
  triage.rescore(); render();
}

const base64UrlToBase64 = (base64Url) => base64Url.replace(/-/g, '+').replace(/_/g, '/');
const base64ToBytes = (base64Text) => Uint8Array.from(atob(base64UrlToBase64(base64Text)), (character) => character.charCodeAt(0));
const decodePart = (base64Text) => new TextDecoder().decode(base64ToBytes(base64Text));
const partHeader = (part, headerName) => part?.headers?.find((header) => header.name.toLowerCase() === headerName.toLowerCase())?.value || '';
const stripAngleBrackets = (text) => (text || '').replace(/[<>]/g, '');

const PICTURE_TYPE_BY_EXTENSION = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' };
// some mailers label pictures application/octet-stream; the file name still says what they are
const pictureType = (contentType, fileName) => (/^image\/(png|jpe?g|gif|webp|bmp)$/i.test(contentType || '')
  ? contentType
  : PICTURE_TYPE_BY_EXTENSION[(fileName.match(/\.(\w+)$/) || [])[1]?.toLowerCase()] || '');

// Gmail answers {data}, Graph answers {contentBytes, contentId}
const fetchAttachment = async (account, attachment) => {
  if (attachment.inlineData) return { data: attachment.inlineData };
  if (attachment.downloadUrl) return api.mail(account, attachment.downloadUrl);
  return {};
};

// Every picture becomes a data: URL, newest message first so signature logos in older replies can't use up the budget.
async function loadPictures(account, messages) {
  let remainingPictures = 40; // ponytail: 40 pictures of up to 10 MB per thread; lazy loading if threads outgrow it
  const pictures = [...messages].reverse().flatMap((message) => message.images)
    .filter((picture) => (picture.size || 0) <= 10 * 1024 * 1024 && remainingPictures-- > 0);
  await Promise.all(pictures.map(async (picture) => {
    const response = await fetchAttachment(account, picture).catch(() => ({}));
    if (response.contentId) picture.contentId = stripAngleBrackets(response.contentId);
    const base64Content = response.data || response.contentBytes;
    if (base64Content) picture.url = `data:${picture.type};base64,${base64UrlToBase64(base64Content)}`;
  }));
  for (const message of messages) { // inline pictures are part of the message, not attachments
    message.files = message.files.filter((file) => !file.contentId || !message.html.includes(`cid:${file.contentId}`));
  }
  return messages;
}

// The whole conversation, oldest first; each message keeps its pictures (inline cid: and attached) and downloadable files.
async function gmailThread(email) {
  const thread = await api.mail(email.accountId, `${GMAIL}/threads/${email.threadId}?format=full`);
  return loadPictures(email.accountId, thread.messages.map((gmailMessage) => {
    const message = { id: gmailMessage.id, from: partHeader(gmailMessage.payload, 'From'), date: new Date(+gmailMessage.internalDate), snippet: decodeEntities(gmailMessage.snippet), html: '', text: '', images: [], files: [] };
    const walk = (part) => {
      if (!part) return;
      const fileName = part.filename || '', partBody = part.body || {};
      const imageType = pictureType(part.mimeType, fileName);
      const attachment = {
        name: fileName || 'image', type: imageType || part.mimeType, size: partBody.size, contentId: stripAngleBrackets(partHeader(part, 'Content-ID')),
        inlineData: partBody.data, downloadUrl: partBody.attachmentId && `${GMAIL}/messages/${gmailMessage.id}/attachments/${partBody.attachmentId}`,
      };
      if (imageType) message.images.push(attachment);
      if (fileName && (partBody.data || partBody.attachmentId)) message.files.push(attachment);
      else if (!imageType && partBody.data) {
        if (part.mimeType === 'text/html' && !message.html) message.html = decodePart(partBody.data);
        if (part.mimeType === 'text/plain' && !message.text) message.text = decodePart(partBody.data);
      }
      (part.parts || []).forEach(walk);
    };
    walk(gmailMessage.payload);
    return message;
  }));
}

const odataString = (text) => `'${String(text).replace(/'/g, "''")}'`;
async function outlookThread(email) {
  // no $orderby: Graph rejects it together with a conversationId filter
  const response = await api.mail(email.accountId, `${GRAPH}/messages?$filter=conversationId eq ${odataString(email.threadId)}&$select=id,from,receivedDateTime,bodyPreview,body,hasAttachments&$top=50`);
  const outlookMessages = (response.value || []).sort((first, second) => new Date(first.receivedDateTime) - new Date(second.receivedDateTime));
  return loadPictures(email.accountId, await Promise.all(outlookMessages.map(async (outlookMessage) => {
    const messageBody = outlookMessage.body || {};
    const message = {
      id: outlookMessage.id, from: Sources.addressLine(outlookMessage.from), date: new Date(outlookMessage.receivedDateTime), snippet: outlookMessage.bodyPreview || '',
      html: messageBody.contentType === 'html' ? messageBody.content : '', text: messageBody.contentType === 'text' ? messageBody.content : '', images: [], files: [],
    };
    if (!outlookMessage.hasAttachments && !message.html.includes('cid:')) return message; // hasAttachments is false when every attachment is inline
    const attachmentsUrl = `${GRAPH}/messages/${encodeURIComponent(outlookMessage.id)}/attachments`;
    const listing = await api.mail(email.accountId, `${attachmentsUrl}?$select=id,name,contentType,size,isInline`).catch(() => ({ value: [] }));
    for (const listed of listing.value) {
      if (!/fileAttachment/.test(listed['@odata.type'] || 'fileAttachment')) continue; // attached emails and cloud links have no bytes
      const fileName = listed.name || 'attachment', imageType = pictureType(listed.contentType, fileName);
      const attachment = { name: fileName, type: imageType || listed.contentType, size: listed.size, downloadUrl: `${attachmentsUrl}/${encodeURIComponent(listed.id)}` };
      if (imageType) message.images.push(attachment);
      message.files.push(attachment);
    }
    return message;
  })));
}

export async function saveAttachment(email, attachment) {
  const response = await fetchAttachment(email.accountId, attachment);
  const base64Content = response.data || response.contentBytes;
  if (!base64Content) throw new Error(`Could not download ${attachment.name}`);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([base64ToBytes(base64Content)], { type: attachment.type || 'application/octet-stream' }));
  link.download = attachment.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

export async function loadBody(email) {
  const bodyKey = aiKey(email); // newest message: a new reply loads the thread again
  if (state.bodies[bodyKey]) return state.bodies[bodyKey];
  const messages = await (email.provider === 'microsoft' ? outlookThread : gmailThread)(email);
  if (!messages.length) throw new Error('This conversation is empty or was moved');
  const last = messages[messages.length - 1];
  const body = { messages, text: last.text || htmlToText(last.html) }; // the AI reads the newest message
  state.bodies[bodyKey] = body;
  const bodyKeys = Object.keys(state.bodies);
  if (bodyKeys.length > 15) delete state.bodies[bodyKeys[0]]; // keep memory flat
  return body;
}

// ---------- readable email colours: WCAG AA, 4.5:1 ----------
let colorContext;
export function parseColor(value) {
  if (!value || /^(inherit|initial|unset|revert|currentcolor|transparent)$/i.test(value.trim())) return null;
  colorContext ||= document.createElement('canvas').getContext('2d');
  colorContext.fillStyle = '#010203'; colorContext.fillStyle = value; // an invalid value leaves the sentinel
  const normalized = colorContext.fillStyle;
  if (normalized === '#010203') return null;
  if (normalized[0] === '#') return [1, 3, 5].map((index) => parseInt(normalized.slice(index, index + 2), 16));
  const [red, green, blue, alpha = 1] = normalized.match(/[\d.]+/g).map(Number);
  return alpha < 0.5 ? null : [red, green, blue];
}
const luminance = (rgb) => {
  const [red, green, blue] = rgb.map((channel) => (channel /= 255) <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};
export const contrast = (first, second) => { const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a); return (light + 0.05) / (dark + 0.05); };
// moves the text colour toward black or white, whichever the background allows, until it reads at 4.5:1
function readable(foreground, background) {
  const target = contrast([0, 0, 0], background) > contrast([255, 255, 255], background) ? [0, 0, 0] : [255, 255, 255];
  for (let step = 1; step <= 10; step++) {
    const mixed = foreground.map((channel, index) => Math.round(channel + (target[index] - channel) * step / 10));
    if (contrast(mixed, background) >= 4.5) return mixed;
  }
  return target;
}
// ponytail: inline colours only; text coloured by the email's <style> classes can't be resolved without rendering it
function raiseContrast(root) {
  for (const element of root.querySelectorAll('[style*="color" i], [style*="background" i], font[color], [bgcolor]')) {
    let foreground = null, background = null, overPicture = false;
    for (let node = element; node && !(foreground && background); node = node.parentElement) {
      foreground ||= parseColor(node.style.color || (node.tagName === 'FONT' ? node.getAttribute('color') : ''));
      if (background) continue;
      background = parseColor(node.style.backgroundColor || node.getAttribute('bgcolor'));
      if (!background && ((node.style.backgroundImage && node.style.backgroundImage !== 'none') || node.hasAttribute('background'))) { overPicture = true; break; }
    }
    if (overPicture) continue; // text over a picture: unknown backdrop
    if (!foreground && element.hasAttribute('class')) continue; // its colour comes from the email's own CSS
    foreground ||= [29, 29, 31]; // our body text colour
    background ||= [255, 255, 255];
    if (contrast(foreground, background) < 4.5) element.style.setProperty('color', `rgb(${readable(foreground, background).join(',')})`, 'important');
  }
}

// ---------- conversation view (a whole document for the sandboxed iframe) ----------
// Split a message into what's new and the quoted history (Gmail, Outlook web/desktop, Apple Mail, Yahoo, Thunderbird).
const QUOTE_SELECTOR = '.gmail_quote, .gmail_attr, blockquote[type="cite"], #divRplyFwdMsg, #appendonsend, .yahoo_quoted, [id^="OLK_SRC_BODY_SECTION"], .moz-cite-prefix, .OutlookMessageHeader';
function splitHtml(html, images) {
  for (const picture of images) if (picture.contentId && picture.url) html = html.split(`cid:${picture.contentId}`).join(picture.url);
  const parsedDocument = new DOMParser().parseFromString(html, 'text/html'); // inert: nothing runs
  const styles = [...parsedDocument.querySelectorAll('style')].map((styleElement) => styleElement.outerHTML).join('');
  const root = parsedDocument.body;
  root.querySelectorAll('img[src^="cid:"]').forEach((imageElement) => imageElement.remove()); // embedded picture we couldn't fetch: no broken-image icon
  raiseContrast(root);
  let start = root.querySelector(QUOTE_SELECTOR);
  // Outlook desktop has no class: a short block starting "From:" with "Sent:"/"Date:" in it
  if (!start) start = [...root.querySelectorAll('div, p')].find((element) => /^\s*From:\s/.test(element.textContent) && /\b(Sent|Date):\s/.test(element.textContent) && element.textContent.length < 700);
  // Outlook puts a divider line right above its quoted block: hide it with the quote
  while (start?.previousElementSibling?.tagName === 'HR' || (start && start.previousElementSibling?.tagName === 'BR' && start.previousElementSibling.previousElementSibling?.tagName === 'HR')) start = start.previousElementSibling;
  let quoted = '';
  if (start) {
    const range = parsedDocument.createRange();
    range.setStartBefore(start); range.setEndAfter(root.lastChild);
    const holder = parsedDocument.createElement('div'); holder.append(range.extractContents()); quoted = holder.innerHTML;
  }
  return { styles, main: root.innerHTML, quoted };
}
function splitText(text) {
  const lines = text.split(/\r?\n/);
  const quoteStart = lines.findIndex((line, lineIndex) => /^On .{5,200}wrote:\s*$/.test(line) || (/^On .{5,200}/.test(line) && /wrote:\s*$/.test(lines[lineIndex + 1] || ''))
    || /^-{2,}\s*Original Message\s*-{2,}/i.test(line) || (/^From:\s/.test(line) && lines.slice(lineIndex + 1, lineIndex + 5).some((followingLine) => /^(Sent|Date):\s/.test(followingLine)))
    || (/^>/.test(line) && lines.slice(lineIndex).filter((followingLine) => followingLine.trim()).every((followingLine) => /^>/.test(followingLine))));
  const wrapInPre = (plainText) => `<pre>${escapeHtml(plainText.replace(/\s+$/, ''))}</pre>`;
  return quoteStart < 0 ? { styles: '', main: wrapInPre(text), quoted: '' } : { styles: '', main: wrapInPre(lines.slice(0, quoteStart).join('\n')), quoted: wrapInPre(lines.slice(quoteStart).join('\n')) };
}

export function threadDocument(body) {
  const messages = [...body.messages].reverse(); // newest first, like Apple Mail
  const blocks = messages.map((message, messageIndex) => {
    const part = message.html ? splitHtml(message.html, message.images) : splitText(message.text || message.snippet);
    const inline = new Set(message.images.filter((picture) => picture.contentId && (message.html || '').includes(`cid:${picture.contentId}`)));
    const gallery = message.images.filter((picture) => picture.url && !inline.has(picture));
    const name = message.from.replace(/<[^>]+>/, '').replace(/"/g, '').trim() || message.from;
    const senderAddress = (message.from.match(/<([^>]+)>/) || [, message.from])[1];
    return `${part.styles}<details class="gd-msg" ${messageIndex === 0 ? 'open' : ''}>
      <summary><span class="gd-av" style="background:hsl(${hue(senderAddress.toLowerCase())} 60% 52%)">${escapeHtml(initials(name))}</span>
        <span class="gd-who"><b>${escapeHtml(name)}</b><span class="gd-when">${message.date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</span></span>
        <span class="gd-snip">${escapeHtml(message.snippet)}</span></summary>
      <div class="gd-body">${part.main}
        ${gallery.length ? `<div class="gd-gallery">${gallery.map((picture) => `<img src="${picture.url}" alt="${escapeHtml(picture.name)}" title="${escapeHtml(picture.name)}">`).join('')}</div>` : ''}
        ${part.quoted ? `<details class="gd-quoted"><summary title="Show quoted text">•••</summary>${part.quoted}</details>` : ''}
      </div></details>`;
  }).join('');
  const css = `<style>
    html,body{margin:0}body{font:14px/1.5 -apple-system,"Segoe UI Variable Text","Segoe UI",sans-serif;color:#1d1d1f;word-wrap:break-word;background:#fff}
    img{max-width:100%;height:auto}pre{white-space:pre-wrap;font:inherit;margin:0}
    .gd-msg{border-bottom:1px solid #ececf0}
    .gd-msg>summary{list-style:none;display:grid;grid-template-columns:34px auto 1fr;align-items:center;gap:10px;padding:12px 18px;cursor:pointer}
    .gd-msg>summary::-webkit-details-marker{display:none}
    .gd-msg>summary:hover{background:#f6f6f8}
    .gd-av{width:34px;height:34px;border-radius:50%;color:#fff;display:grid;place-items:center;font:600 12px -apple-system,"Segoe UI",sans-serif}
    .gd-who{display:flex;flex-direction:column;min-width:0}.gd-who b{font-weight:600}
    .gd-when{font-size:12px;color:#636366}
    .gd-snip{color:#6e6e73;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gd-msg[open]>summary .gd-snip{visibility:hidden}
    .gd-body{padding:0 18px 16px 62px}
    .gd-gallery{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}.gd-gallery img{max-height:220px;border-radius:8px;border:1px solid #ececf0}
    .gd-quoted{margin-top:10px}
    .gd-quoted>summary{display:inline-block;list-style:none;cursor:pointer;padding:0 8px;border-radius:6px;background:#efeff4;color:#545458;font-weight:700;letter-spacing:1px;line-height:18px}
    .gd-quoted>summary::-webkit-details-marker{display:none}
    .gd-quoted[open]>summary{margin-bottom:8px}
    .gd-quoted>div,.gd-quoted>blockquote,.gd-quoted>pre{border-left:3px solid #d6d6de;padding-left:10px;color:#555}
    .gd-count{padding:10px 18px;font-size:12px;color:#636366;border-bottom:1px solid #ececf0}
  </style>`;
  return `<meta charset="utf-8"><base target="_blank">${css}${messages.length > 1 ? `<div class="gd-count">${messages.length} messages in this conversation · newest first</div>` : ''}${blocks}`;
}

// noise: Asana/Everhour notifications, plus any sender you muted; collapsed into one row
// a muted entry is a full address (ann@acme.com) or a domain (everhour.com, also matches its subdomains)
export const mutes = (address, mutedEntry) => (mutedEntry.includes('@') ? address === mutedEntry : address.endsWith('@' + mutedEntry) || address.endsWith('.' + mutedEntry));
export const isNoise = (email) => state.muted.some((mutedEntry) => mutes(email.fromAddress, mutedEntry));
export function mutedSources(list) {
  const names = [...new Set(list.map((email) => /asana\.com/i.test(email.fromAddress) ? 'Asana' : /everhour\.com/i.test(email.fromAddress) ? 'Everhour' : email.fromName))];
  return names.slice(0, 4).join(', ') + (names.length > 4 ? ` and ${names.length - 4} more` : '');
}

// Same sender + same subject (ignoring Re:/Fwd:) = one row. Gmail sometimes files the same email,
// e.g. a calendar update sent twice, as separate threads; opening the row marks all of them read.
export const baseSubject = (email) => email.subject.replace(/^((re|fwd?|fw)\s*:\s*)+/i, '').trim();
// what a task or case made from an email says about it
export const mailNotes = (email, line) => `From: ${email.from}\n${line}\n${providerName(email.provider)}: ${email.webUrl}\n\n${state.ai[aiKey(email)]?.summary || email.snippet}`;
const dupKey = (email) => `${email.fromAddress}|${baseSubject(email).toLowerCase()}`;
let groupMap = new Map(), groupedFrom = null;
function regroup() {
  if (groupedFrom === state.emails) return;
  groupedFrom = state.emails; groupMap = new Map();
  for (const email of state.emails) { const groupKey = dupKey(email); if (!groupMap.has(groupKey)) groupMap.set(groupKey, []); groupMap.get(groupKey).push(email); }
}
export const groupOf = (email) => { regroup(); return groupMap.get(dupKey(email)) || [email]; };
export const groupUnread = (email) => groupOf(email).some((groupEmail) => groupEmail.labelIds.includes('UNREAD'));
export const heads = (list) => { const seen = new Set(); return list.filter((email) => { const groupKey = dupKey(email); return !seen.has(groupKey) && seen.add(groupKey); }); }; // newest of each group

export const inScope = () => (state.accountFilter ? state.emails.filter((email) => email.accountId === state.accountFilter) : state.emails);
export function visibleEmails() {
  const query = state.query.toLowerCase();
  let list = heads(inScope()).filter((email) => !query || groupOf(email).some((groupEmail) => (groupEmail.subject + groupEmail.from + groupEmail.snippet).toLowerCase().includes(query)));
  const asana = list.filter(isNoise);
  if (state.filter === 'asana') return { list: asana, asana };
  list = list.filter((email) => !isNoise(email));
  if (state.filter === 'urgent') list = list.filter((email) => email.urgency.level !== 'normal').sort((firstEmail, secondEmail) => secondEmail.urgency.score - firstEmail.urgency.score);
  // strictly unread and not muted (an email you open leaves this list; the reading pane keeps showing it)
  if (state.filter === 'unread') list = list.filter(groupUnread);
  return { list, asana };
}
export const selectedEmail = () => state.emails.find((email) => email.key === state.selection);

// Opening an email marks its whole conversation read in its own mailbox, like Gmail and Outlook do.
async function markRead(email) {
  if (!email.labelIds.includes('UNREAD') || !accountOf(email.accountId)?.canModify) return;
  email.labelIds = email.labelIds.filter((label) => label !== 'UNREAD'); // optimistic
  triage.rescore(); render();
  const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    if (email.provider === 'microsoft') {
      const response = await api.mail(email.accountId, `${GRAPH}/messages?$filter=conversationId eq ${odataString(email.threadId)} and isRead eq false&$select=id&$top=50`);
      await Promise.all((response.value || []).map((message) => api.mail(email.accountId, `${GRAPH}/messages/${encodeURIComponent(message.id)}`, json('PATCH', { isRead: true }))));
    } else await api.mail(email.accountId, `${GMAIL}/threads/${email.threadId}/modify`, json('POST', { removeLabelIds: ['UNREAD'] }));
  } catch (error) {
    email.labelIds.push('UNREAD'); triage.rescore(); render();
    toast(`Couldn't mark as read: ${errorText(error)}`);
  }
}
export const markSelectedRead = () => { const email = selectedEmail(); if (email) markRead(email); };

export function openMail(emailKey) {
  state.selection = emailKey;
  render();
  const email = selectedEmail();
  if (email) { triage.analyze(email, false, 'auto'); groupOf(email).forEach(markRead); }
}

export async function gotoMail(emailKey) {
  if (state.ui.widget) state.ui = await api.widget(false);
  state.view = 'mail'; state.filter = 'all'; state.query = '';
  openMail(emailKey);
}

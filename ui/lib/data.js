// Everything that loads or changes data. Ported from the old renderer with the logic unchanged:
// functions mutate state, then call render().
import Urgency from './urgency';
import Sources from './sources';
import { codeOn, loadCode } from './code';
import { loadMilestones } from './milestones';
import { state, api, render, toast, store, loadStore, errorText, decodeEntities, htmlToText, hue, initials, pool, DAY, key, allTasks, taskById, isJira, accountOf, primaryGoogle, providerName } from './core';

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const GRAPH = 'https://graph.microsoft.com/v1.0/me';
const GCAL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character])); // only for the email iframe document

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

async function loadEmails() {
  // keep however many you've loaded with "Load more" when the app refreshes
  const most = Math.max(state.mailMax, ...state.config.accounts.map((account) => state.emails.filter((email) => email.accountId === account.id).length));
  const result = await fetchMail(Math.min(1000, most), {}, new Set());
  state.emails = result.emails; state.mailNext = result.next;
  rescore(); // other loads are still running; every email must have its score before the next redraw
}

export async function loadMore() {
  const result = await fetchMail(50, state.mailNext, new Set(state.emails.map((email) => email.key)));
  state.emails = [...state.emails, ...result.emails].sort((firstEmail, secondEmail) => secondEmail.date - firstEmail.date); state.mailNext = { ...state.mailNext, ...result.next };
  rescore(); render();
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
function parseColor(value) {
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
const contrast = (first, second) => { const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a); return (light + 0.05) / (dark + 0.05); };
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
const mailNotes = (email, line) => `From: ${email.from}\n${line}\n${providerName(email.provider)}: ${email.webUrl}\n\n${state.ai[aiKey(email)]?.summary || email.snippet}`;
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
  rescore(); render();
  const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    if (email.provider === 'microsoft') {
      const response = await api.mail(email.accountId, `${GRAPH}/messages?$filter=conversationId eq ${odataString(email.threadId)} and isRead eq false&$select=id&$top=50`);
      await Promise.all((response.value || []).map((message) => api.mail(email.accountId, `${GRAPH}/messages/${encodeURIComponent(message.id)}`, json('PATCH', { isRead: true }))));
    } else await api.mail(email.accountId, `${GMAIL}/threads/${email.threadId}/modify`, json('POST', { removeLabelIds: ['UNREAD'] }));
  } catch (error) {
    email.labelIds.push('UNREAD'); rescore(); render();
    toast(`Couldn't mark as read: ${errorText(error)}`);
  }
}
export const markSelectedRead = () => { const email = selectedEmail(); if (email) markRead(email); };

export function openMail(emailKey) {
  state.selection = emailKey;
  render();
  const email = selectedEmail();
  if (email) { analyze(email); groupOf(email).forEach(markRead); }
}

export async function gotoMail(emailKey) {
  if (state.ui.widget) state.ui = await api.widget(false);
  state.view = 'mail'; state.filter = 'all'; state.query = '';
  openMail(emailKey);
}

// ---------- Asana ----------
const DEPENDENCY_FIELDS = ['name', 'completed', 'assignee.name', 'permalink_url'];
const TASK_FIELDS = ['name,start_on,due_on,due_at,notes,permalink_url,modified_at,projects.name,assignee_section.name,assignee.name,assignee.gid,parent.name,parent.projects.name,custom_fields.name,custom_fields.enum_value.name,custom_fields.enum_value.color',
  ...DEPENDENCY_FIELDS.map((field) => `dependencies.${field}`), ...DEPENDENCY_FIELDS.map((field) => `dependents.${field}`)].join(',');
export const openDependencies = (list) => (list || []).filter((dependency) => !dependency.completed);
export const taskUrl = (task) => task.permalink_url || `https://app.asana.com/0/0/${task.gid}/f`;

// ponytail: stops at maxPages*100 items; raise maxPages if someone has more
export async function asanaAll(path, maxPages = 20) {
  let items = [], offset = '';
  for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
    const response = await api.asana(`${path}${path.includes('?') ? '&' : '?'}limit=100${offset ? '&offset=' + offset : ''}`);
    items = items.concat(response.data);
    offset = response.next_page?.offset;
    if (!offset) break;
  }
  return items;
}

// every incomplete task in the user's My Tasks list, in My Tasks order
async function loadTasks() {
  const workspaceGid = state.config.asana.workspaceGid;
  if (!state.config.asana.connected || !workspaceGid) { state.tasks = []; state.boards = []; return; }
  if (!state.userTaskList) state.userTaskList = (await api.asana(`/users/me/user_task_list?workspace=${workspaceGid}`)).data.gid;
  const [tasks, mySections] = await Promise.all([
    asanaAll(`/user_task_lists/${state.userTaskList}/tasks?completed_since=now&opt_fields=${TASK_FIELDS}`),
    api.asana(`/projects/${state.userTaskList}/sections?opt_fields=name`).catch(() => ({ data: [] })),
  ]);
  state.tasks = tasks;
  state.tasksLoaded = true;
  state.mySections = mySections.data;
  // every board I have an open task on, busiest first
  const boards = new Map();
  for (const task of tasks) for (const project of boardsOf(task)) {
    const board = boards.get(project.gid) || { gid: project.gid, name: project.name, taskCount: 0 };
    board.taskCount++; boards.set(project.gid, board);
  }
  state.boards = [...boards.values()].sort((firstBoard, secondBoard) => secondBoard.taskCount - firstBoard.taskCount || firstBoard.name.localeCompare(secondBoard.name));
}

// a subtask has no project of its own; it lives on its parent's board
const boardsOf = (task) => (task.projects?.length ? task.projects : task.parent?.projects || []);

export async function loadBoard(boardSource) {
  if (state.doneView && state.boardSource !== boardSource) { state.boardSource = boardSource; loadDone(); }
  state.boardSource = boardSource;
  if (boardSource === 'my' || boardSource === 'jira') { render(); return; }
  state.board = { source: boardSource, loading: true, columns: [] };
  render();
  try {
    const [sections, tasks] = await Promise.all([
      api.asana(`/projects/${boardSource}/sections?opt_fields=name`),
      asanaAll(`/projects/${boardSource}/tasks?completed_since=now&opt_fields=${TASK_FIELDS},memberships.section.gid,memberships.project.gid`),
    ]);
    const columns = sections.data.map((section) => ({ gid: section.gid, name: section.name, tasks: [] }));
    const byGid = new Map(columns.map((column) => [column.gid, column]));
    // the whole team's tasks; the board narrows them to mine in Me view
    const myUserGid = state.config.asana.user?.gid;
    const mine = new Set(state.tasks.map((task) => task.gid));
    const columnByTaskGid = new Map(), placed = new Set();
    for (const task of tasks) {
      const column = byGid.get(task.memberships?.find((membership) => membership.project?.gid === boardSource)?.section?.gid);
      if (column) columnByTaskGid.set(task.gid, column);
      const isMine = task.assignee?.gid === myUserGid || mine.has(task.gid);
      task.mine = isMine;
      task.blocksMe = !isMine && (task.dependents || []).some((dependent) => mine.has(dependent.gid));
      task.waitsOnMe = !isMine && (task.dependencies || []).some((dependency) => mine.has(dependency.gid));
      if (column) { column.tasks.push(task); placed.add(task.gid); }
    }
    // my subtasks go in their parent's column (the project endpoint only lists top-level tasks)
    for (const task of state.tasks) if (!placed.has(task.gid) && task.parent && columnByTaskGid.has(task.parent.gid)) columnByTaskGid.get(task.parent.gid).tasks.push({ ...task, mine: true });
    if (state.boardSource === boardSource) state.board = { source: boardSource, loading: false, columns };
  } catch (error) { toast(errorText(error)); state.board = { source: boardSource, loading: false, columns: [] }; }
  render();
}

// My Tasks board: the user's own sections, in their order
export function myColumns() {
  const columns = new Map(state.mySections.map((section) => [section.gid, { gid: section.gid, name: section.name, tasks: [] }]));
  for (const task of state.tasks) {
    const section = task.assignee_section || { gid: 'none', name: 'Untitled section' };
    if (!columns.has(section.gid)) columns.set(section.gid, { gid: section.gid, name: section.name, tasks: [] });
    columns.get(section.gid).tasks.push(task);
  }
  return [...columns.values()];
}

// Board order of preference: the default you starred, else your busiest board; My Tasks only as the last resort
export const homeBoard = () => state.defaultBoard || state.boards[0]?.gid || (state.config.asana.connected || !state.config.jira.connected ? 'my' : 'jira');
function boardForTask(gid) {
  if (isJira(gid)) return 'jira';
  const task = state.tasks.find((candidate) => candidate.gid === gid) || (state.board?.columns || []).flatMap((column) => column.tasks).find((candidate) => candidate.gid === gid);
  const boardGids = new Set(task ? boardsOf(task).map((project) => project.gid) : []);
  if (boardGids.has(homeBoard())) return homeBoard();
  if (state.boardSource !== 'my' && boardGids.has(state.boardSource)) return state.boardSource; // already looking at a board it's on
  return state.boards.find((board) => boardGids.has(board.gid))?.gid || [...boardGids][0] || 'my';
}
export const allBoards = () => [...state.boards, ...(state.config.jira.connected ? [{ gid: 'jira', name: 'Jira: my issues', taskCount: state.jira.length }] : []),
  ...(state.config.asana.connected ? [{ gid: 'my', name: 'My Tasks', taskCount: state.tasks.length }] : [])]; // My Tasks is always the last choice
export const boardName = (gid) => allBoards().find((board) => board.gid === gid)?.name || (gid === 'jira' ? 'Jira: my issues' : 'My Tasks');

// first visit to Tasks this session opens the default board
export function showTasks() {
  state.view = 'tasks';
  if (!state.boardOpened) { state.boardOpened = true; if (homeBoard() !== 'my') { loadBoard(homeBoard()); return; } }
  render();
}

export async function gotoTask(gid) {
  if (state.ui.widget) state.ui = await api.widget(false);
  state.view = 'tasks'; state.boardOpened = true;
  const target = boardForTask(gid);
  if (target !== 'my' && (state.boardSource !== target || !state.board || state.board.source !== target)) loadBoard(target); else { state.boardSource = target; render(); }
  openTask(gid);
}

// close the detail panel: the board gets the full width again
export function closeTask() { state.taskSelection = null; state.taskDetail = null; state.files = []; render(); }

export async function openTask(gid) {
  if (isJira(gid)) return openJira(gid);
  state.taskSelection = gid; state.files = []; state.taskDetail = { gid, loading: true };
  loadAttachments(gid);
  loadTaskTime(gid);
  render();
  try {
    const [taskResponse, stories] = await Promise.all([
      api.asana(`/tasks/${gid}?opt_fields=${TASK_FIELDS},memberships.section.name,memberships.project.name,completed,custom_fields.resource_subtype,custom_fields.enum_options.name,custom_fields.enum_options.enabled`),
      asanaAll(`/tasks/${gid}/stories?opt_fields=type,text,created_at,created_by.name,is_edited`, 5),
    ]);
    if (state.taskSelection === gid) state.taskDetail = { gid, task: taskResponse.data, comments: stories.filter((story) => story.type === 'comment') };
  } catch (error) { if (state.taskSelection === gid) state.taskDetail = { gid, error: errorText(error) }; }
  render();
}

export async function createTaskFromMail(email, name) {
  name ||= baseSubject(email);
  const notes = mailNotes(email, `Subject: ${email.subject}`);
  const response = await api.asana('/tasks?opt_fields=name,due_on,due_at,notes,permalink_url,modified_at,projects.name', {
    method: 'POST',
    body: JSON.stringify({ data: { name, notes, assignee: state.config.asana.user.gid, workspace: state.config.asana.workspaceGid } }),
  });
  state.tasks = [...state.tasks, response.data]; // a new array: taskById caches by array
  await setLinks(email.key, [...(state.links[email.key] || []), response.data.gid]);
  toast(`Created “${name}” in Asana and linked it`);
}

// optimistic: move it on screen first, then tell Asana; put it back if Asana says no
export async function moveTask(gid, sectionGid) {
  if (isJira(gid)) return moveJira(gid, sectionGid);
  const isMyTasks = state.boardSource === 'my';
  const columns = isMyTasks ? null : state.board.columns;
  const task = state.tasks.find((candidate) => candidate.gid === gid);
  const from = isMyTasks ? (task ? task.assignee_section || { gid: 'none' } : null) : columns.find((column) => column.tasks.some((candidate) => candidate.gid === gid));
  if (!from || from.gid === sectionGid) return;
  const name = (isMyTasks ? myColumns() : columns).find((column) => column.gid === sectionGid)?.name;
  const apply = (target) => {
    if (isMyTasks) { state.tasks.find((candidate) => candidate.gid === gid).assignee_section = target; return; }
    const sourceColumn = columns.find((column) => column.tasks.some((candidate) => candidate.gid === gid));
    const movedTask = sourceColumn.tasks.find((candidate) => candidate.gid === gid);
    sourceColumn.tasks = sourceColumn.tasks.filter((candidate) => candidate.gid !== gid);
    columns.find((column) => column.gid === target.gid).tasks.unshift(movedTask);
  };
  apply({ gid: sectionGid, name });
  render();
  try {
    await api.asana(`/sections/${sectionGid}/addTask`, { method: 'POST', body: JSON.stringify({ data: { task: gid } }) });
    toast(`Moved to ${name}`);
  } catch (error) {
    apply(isMyTasks ? (from.gid === 'none' ? null : from) : { gid: from.gid });
    render();
    toast(`Couldn't move it: ${errorText(error)}`);
  }
}

export async function loadSections(projectGid) {
  if (state.sections[projectGid]) return;
  state.sections[projectGid] = 'loading';
  try { state.sections[projectGid] = (await api.asana(`/projects/${projectGid}/sections?opt_fields=name`)).data; } catch { state.sections[projectGid] = 'failed'; } // don't retry on every redraw
  render();
}

// keep the board copies of a task in step with the detail copy
const boardCopies = (gid) => [state.tasks.find((candidate) => candidate.gid === gid), ...(state.board?.columns || []).flatMap((column) => column.tasks.filter((candidate) => candidate.gid === gid))].filter(Boolean);

// boards, Focus and Priority only show open tasks
function dropTask(gid) {
  state.tasks = state.tasks.filter((task) => task.gid !== gid);
  (state.board?.columns || []).forEach((column) => { column.tasks = column.tasks.filter((task) => task.gid !== gid); });
}

// Like Asana: the tick turns green and the row fades while it saves, then leaves; it stays if the save fails
export async function completeTask(gid) {
  const name = (taskById(gid) || boardCopies(gid)[0])?.name || 'task';
  state.completing.add(gid); render();
  try {
    if (isJira(gid)) await transitionJira(gid, (transition) => transition.to?.statusCategory?.key === 'done'); // also drops it from state.jira
    else await api.asana(`/tasks/${gid}`, { method: 'PUT', body: JSON.stringify({ data: { completed: true } }) });
    dropTask(gid);
    if (state.taskSelection === gid) { if (isJira(gid)) openJira(gid); else if (state.taskDetail?.task) state.taskDetail.task.completed = true; }
    toast(state.taskSelection === gid && !isJira(gid) ? `Completed "${name}". Click Completed to reopen it.` : `Completed "${name}"`);
  } catch (error) { toast(`Couldn't complete it: ${errorText(error)}`); }
  state.completing.delete(gid); render();
}

// the Completed / Mark complete button in the task panel (also reopens)
export function toggleComplete() {
  const task = state.taskDetail.task;
  return task.completed ? reopenTask(task.gid) : completeTask(task.gid);
}

// ---------- completed tasks: the board's Completed view, to look back and reopen ----------
const DONE_DAYS = 30;
export async function loadDone() {
  const boardSource = state.boardSource;
  state.done = { source: boardSource, loading: true, tasks: [] }; render();
  try {
    let tasks;
    if (boardSource === 'jira') {
      const response = await api.jira('/search/jql', { method: 'POST', body: JSON.stringify({ jql: `assignee = currentUser() AND statusCategory = Done AND updated >= -${DONE_DAYS}d ORDER BY updated DESC`, fields: JIRA_FIELDS, maxResults: 100 }) });
      tasks = (response.issues || []).map((issue) => ({ ...Sources.jiraTask(state.config.jira.site, issue), completed: true }));
    } else {
      // completed_since returns open tasks plus those completed since then; keep the completed ones, newest first
      const since = new Date(Date.now() - DONE_DAYS * DAY).toISOString(), myUserGid = state.config.asana.user?.gid;
      const list = await asanaAll(`${boardSource === 'my' ? `/user_task_lists/${state.userTaskList}` : `/projects/${boardSource}`}/tasks?completed_since=${since}&opt_fields=${TASK_FIELDS},completed,completed_at`, 5);
      tasks = list.filter((task) => task.completed).map((task) => ({ ...task, mine: boardSource === 'my' || task.assignee?.gid === myUserGid }))
        .sort((firstTask, secondTask) => (secondTask.completed_at || '').localeCompare(firstTask.completed_at || ''));
    }
    if (state.done.source === boardSource) state.done = { source: boardSource, loading: false, tasks };
  } catch (error) { toast(errorText(error)); if (state.done.source === boardSource) state.done = { source: boardSource, loading: false, tasks: [] }; }
  render();
}
export function setDoneView(showCompleted) {
  state.doneView = showCompleted;
  if (showCompleted) loadDone(); else render();
}

export async function reopenTask(gid) {
  const name = (state.done?.tasks.find((task) => task.gid === gid) || state.taskDetail?.task)?.name || 'task';
  state.completing.add(gid); render();
  try {
    if (isJira(gid)) await transitionJira(gid, (transition) => transition.to?.statusCategory?.key !== 'done');
    else await api.asana(`/tasks/${gid}`, { method: 'PUT', body: JSON.stringify({ data: { completed: false } }) });
    if (state.done) state.done.tasks = state.done.tasks.filter((task) => task.gid !== gid);
    if (state.taskDetail?.task?.gid === gid) state.taskDetail.task.completed = false;
    toast(`Reopened "${name}"`);
    if (state.boardSource !== 'my' && state.boardSource !== 'jira') loadBoard(state.boardSource); // back on the open board, in its section
    loadAll(); // and back in My Tasks, Jira, Focus and Priority
  } catch (error) { toast(`Couldn't reopen it: ${errorText(error)}`); }
  state.completing.delete(gid); render();
}

export function setSection(projectGid, sectionGid) {
  const task = state.taskDetail.task;
  const membership = task.memberships.find((taskMembership) => taskMembership.project?.gid === projectGid), before = membership.section;
  membership.section = (Array.isArray(state.sections[projectGid]) ? state.sections[projectGid] : []).find((section) => section.gid === sectionGid) || { gid: sectionGid };
  if (state.boardSource === projectGid) { moveTask(task.gid, sectionGid); return; } // same as dragging the card
  render();
  api.asana(`/sections/${sectionGid}/addTask`, { method: 'POST', body: JSON.stringify({ data: { task: task.gid } }) })
    .then(() => toast(`Moved to ${membership.section.name}`))
    .catch((error) => { membership.section = before; render(); toast(`Couldn't move it: ${errorText(error)}`); });
}

// Asana puts the task in the project's first section; re-read memberships to learn which
export async function addToProject(projectGid) {
  const task = state.taskDetail.task, name = state.boards.find((board) => board.gid === projectGid)?.name || 'project';
  try {
    await api.asana(`/tasks/${task.gid}/addProject`, { method: 'POST', body: JSON.stringify({ data: { project: projectGid } }) });
    const { data } = await api.asana(`/tasks/${task.gid}?opt_fields=memberships.section.name,memberships.project.name`);
    task.memberships = data.memberships;
    boardCopies(task.gid).forEach((taskCopy) => { taskCopy.projects = [...(taskCopy.projects || []), { gid: projectGid, name }]; });
    loadSections(projectGid);
    toast(`Added to ${name}`);
  } catch (error) { toast(`Couldn't add it: ${errorText(error)}`); }
  render();
}

export function setCustomField(fieldGid, optionGid) {
  const task = state.taskDetail.task;
  const field = task.custom_fields.find((customField) => customField.gid === fieldGid), before = field.enum_value;
  const setAll = (enumValue) => boardCopies(task.gid).forEach((taskCopy) => {
    const copyField = (taskCopy.custom_fields || []).find((customField) => customField.gid === fieldGid);
    if (copyField) copyField.enum_value = enumValue; else (taskCopy.custom_fields ||= []).push({ gid: fieldGid, name: field.name, enum_value: enumValue });
  });
  field.enum_value = optionGid ? field.enum_options.find((option) => option.gid === optionGid) : null;
  setAll(field.enum_value); render();
  api.asana(`/tasks/${task.gid}`, { method: 'PUT', body: JSON.stringify({ data: { custom_fields: { [fieldGid]: optionGid } } }) })
    .then(() => toast(`${field.name}: ${field.enum_value?.name || 'None'}`))
    .catch((error) => { field.enum_value = before; setAll(before); render(); toast(`Couldn't change it: ${errorText(error)}`); });
}

export async function postComment(text) {
  const gid = state.taskSelection, files = [...state.files];
  text = text.trim();
  if (isJira(gid)) {
    if (!text) throw new Error('Write a comment first');
    const createdComment = await api.jira(`/issue/${encodeURIComponent(gid.slice(5))}/comment?expand=renderedBody`, { method: 'POST', body: JSON.stringify({ body: Sources.toAtlassianDocument(text) }) });
    if (state.taskDetail?.gid === gid) { state.taskDetail.comments.push({ ...createdComment, plain: text }); render(); }
    toast('Comment posted to Jira');
    return;
  }
  if (!text && !files.length) throw new Error('Write a comment or attach a file first');
  for (const file of files) await api.upload(gid, { name: file.name, type: file.type, base64: file.base64 });
  if (files.length) { text += `${text ? '\n\n' : ''}📎 Attached: ${files.map((file) => file.name).join(', ')}`; state.files = []; loadAttachments(gid); }
  const response = await api.asana(`/tasks/${gid}/stories?opt_fields=type,text,created_at,created_by.name,is_edited`, {
    method: 'POST', body: JSON.stringify({ data: { text } }),
  });
  if (state.taskDetail?.gid === gid) { state.taskDetail.comments.push(response.data); render(); }
  toast('Comment posted to Asana');
}

export async function saveCommentEdit(comment, text) {
  text = text.trim();
  if (!text) throw new Error("A comment can't be empty");
  if (text !== comment.text) {
    await api.asana(`/stories/${comment.gid}`, { method: 'PUT', body: JSON.stringify({ data: { text } }) });
    comment.text = text; comment.is_edited = true;
  }
  render(); toast('Comment updated in Asana');
}

// ---------- task attachments ----------
async function loadAttachments(gid) {
  state.attachments[gid] = 'loading';
  try { state.attachments[gid] = await api.attachments(gid); } catch { state.attachments[gid] = []; }
  render();
}
export function addFiles(list) {
  for (const file of list) {
    if (file.size > 25 * 1024 * 1024) { toast(`${file.name} is over 25 MB`); continue; }
    const now = new Date(), twoDigits = (number) => String(number).padStart(2, '0');
    const stamp = `${now.getFullYear()}${twoDigits(now.getMonth() + 1)}${twoDigits(now.getDate())}-${twoDigits(now.getHours())}${twoDigits(now.getMinutes())}${twoDigits(now.getSeconds())}`; // local time
    const name = !file.name || /^image\.(png|jpe?g)$/i.test(file.name) ? `screenshot-${stamp}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}` : file.name;
    const reader = new FileReader();
    reader.onload = () => {
      const url = reader.result;
      state.files = [...state.files, { name, type: file.type, size: file.size, base64: url.slice(url.indexOf(',') + 1), preview: file.type.startsWith('image/') ? url : '' }];
      render();
    };
    reader.readAsDataURL(file);
  }
}

// ---------- Jira (issues assigned to me, shown as tasks) ----------
const JIRA_FIELDS = ['summary', 'status', 'duedate', 'updated', 'project', 'assignee', 'priority'];
async function loadJira() {
  if (!state.config.jira.connected) { state.jira = []; return; }
  let issues = [], nextPageToken;
  for (let page = 0; page < 5; page++) { // ponytail: first 500 open issues; raise if someone has more
    const response = await api.jira('/search/jql', { method: 'POST', body: JSON.stringify({ jql: 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC', fields: JIRA_FIELDS, maxResults: 100, nextPageToken }) });
    issues = issues.concat(response.issues || []);
    nextPageToken = response.nextPageToken;
    if (!nextPageToken || response.isLast) break;
  }
  state.jira = issues.map((issue) => Sources.jiraTask(state.config.jira.site, issue));
  state.jiraLoaded = true;
}

// one column per status, in workflow order: to do, in progress, then done
const CAT_ORDER = { new: 0, indeterminate: 1, done: 2 };
export function jiraColumns() {
  const columns = new Map();
  for (const task of state.jira) {
    if (!columns.has(task.status)) columns.set(task.status, { gid: task.status, name: task.status, cat: CAT_ORDER[task.statusCat] ?? 1, tasks: [] });
    columns.get(task.status).tasks.push(task);
  }
  return [...columns.values()].sort((firstColumn, secondColumn) => firstColumn.cat - secondColumn.cat || firstColumn.name.localeCompare(secondColumn.name));
}

export async function openJira(gid) {
  state.taskSelection = gid; state.files = []; state.taskDetail = { gid, loading: true };
  render();
  const issueKey = gid.slice(5);
  try {
    const [issue, commentsResponse, transitionsResponse] = await Promise.all([
      api.jira(`/issue/${encodeURIComponent(issueKey)}?fields=${JIRA_FIELDS},description,issuetype,reporter&expand=renderedFields`),
      api.jira(`/issue/${encodeURIComponent(issueKey)}/comment?orderBy=-created&maxResults=50&expand=renderedBody`),
      api.jira(`/issue/${encodeURIComponent(issueKey)}/transitions`),
    ]);
    if (state.taskSelection === gid) state.taskDetail = { gid, jira: true, issue, task: Sources.jiraTask(state.config.jira.site, issue), comments: commentsResponse.comments.reverse(), transitions: transitionsResponse.transitions };
  } catch (error) { if (state.taskSelection === gid) state.taskDetail = { gid, error: errorText(error) }; }
  render();
}

// Jira renders rich text to HTML; show it as plain text with its line breaks
export function htmlLines(html) {
  const parsedDocument = new DOMParser().parseFromString(html || '', 'text/html');
  parsedDocument.querySelectorAll('br').forEach((lineBreak) => lineBreak.replaceWith('\n'));
  parsedDocument.querySelectorAll('p,div,li,h1,h2,h3,h4,h5,h6,tr,pre,blockquote').forEach((block) => block.append('\n'));
  return parsedDocument.body.textContent.replace(/\n{3,}/g, '\n\n').trim();
}

// drag to a column, or pick in the detail: Jira only allows the transitions its workflow offers
export async function transitionJira(gid, pick) {
  const issueKey = gid.slice(5), task = state.jira.find((jiraTask) => jiraTask.gid === gid);
  const { transitions } = await api.jira(`/issue/${encodeURIComponent(issueKey)}/transitions`);
  const transition = transitions.find(pick);
  if (!transition) throw new Error(`Jira's workflow has no move from ${task?.status || 'here'} to that status`);
  await api.jira(`/issue/${encodeURIComponent(issueKey)}/transitions`, { method: 'POST', body: JSON.stringify({ transition: { id: transition.id } }) });
  if (transition.to?.statusCategory?.key === 'done') state.jira = state.jira.filter((jiraTask) => jiraTask.gid !== gid); // boards only show open issues
  else if (task) { task.status = transition.to?.name || task.status; task.statusCat = transition.to?.statusCategory?.key || task.statusCat; }
  return transition.to?.name || transition.name;
}

async function moveJira(gid, status) {
  const task = state.jira.find((jiraTask) => jiraTask.gid === gid);
  if (!task || task.status === status) return;
  try {
    toast(`Moved to ${await transitionJira(gid, (transition) => transition.to?.name === status)}`);
    if (state.taskSelection === gid) openJira(gid);
  } catch (error) { toast(`Couldn't move it: ${errorText(error)}`); }
  render();
}

export function pickJiraTransition(id) {
  const gid = state.taskDetail.gid;
  transitionJira(gid, (transition) => transition.id === id).then((name) => { toast(`Moved to ${name}`); openJira(gid); })
    .catch((error) => { toast(`Couldn't move it: ${errorText(error)}`); render(); });
}

// ---------- Everhour timer ----------
// Asana tasks are known to Everhour as "as:<asana gid>"
export const timerGid = () => (state.timer?.task?.id?.startsWith('as:') ? state.timer.task.id.slice(3) : null);
// Everhour's clock = time already logged on the task today (`today`, excludes the running session)
// + the running session (`duration`), counting on from when we fetched it.
export const elapsed = () => (state.timer ? (state.timer.today || 0) + (state.timer.duration || 0) + Math.floor((Date.now() - state.timer.at) / 1000) : 0);
export const formatClock = (seconds) => [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60].map((value) => String(value).padStart(2, '0')).join(':');
export const formatDuration = (seconds) => { const hours = Math.floor(seconds / 3600), minutes = Math.floor((seconds % 3600) / 60); return hours ? `${hours}h ${String(minutes).padStart(2, '0')}m` : `${minutes}m`; };
const everhourErrorText = (error) => (errorText(error) === 'NOT_IN_EVERHOUR' ? "This task isn't in Everhour yet. Connect its Asana project in Everhour first." : errorText(error));

async function loadTimer() {
  if (!state.config.everhour?.connected) { state.timer = null; return; }
  const timer = await api.everhour('/timers/current');
  state.timer = timer?.status === 'active' ? { ...timer, at: Date.now() } : null;
}

async function loadTaskTime(gid) {
  if (!state.config.everhour?.connected) return;
  try { state.everhourTime[gid] = (await api.everhour(`/tasks/as:${gid}`)).time?.total || 0; } catch { state.everhourTime[gid] = null; }
  render();
}

export async function startTimer(gid) {
  try { state.timer = { ...(await api.everhour('/timers', { method: 'POST', body: JSON.stringify({ task: `as:${gid}` }) })), at: Date.now() }; }
  catch (error) { throw new Error(everhourErrorText(error)); }
  render();
}

export async function stopTimer() {
  const gid = timerGid();
  try { await api.everhour('/timers/current', { method: 'DELETE' }); } catch (error) { toast(everhourErrorText(error)); return; }
  state.timer = null; render();
  if (gid) loadTaskTime(gid);
  toast('Timer stopped, time saved to Everhour');
}

// every typed word must appear in the task name or its project names (any order, any case)
export function matchesQuery(task, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const searchText = `${task.name} ${(task.projects || []).map((project) => project.name).join(' ')}`.toLowerCase();
  return words.every((word) => searchText.includes(word));
}

// ---------- calendar ----------
export const eventStart = (calendarEvent) => new Date(calendarEvent.start.dateTime || calendarEvent.start.date + 'T00:00:00');
export const eventEnd = (calendarEvent) => new Date(calendarEvent.end.dateTime || calendarEvent.end.date + 'T00:00:00');
export const declined = (calendarEvent) => calendarEvent.attendees?.some((attendee) => attendee.self && attendee.responseStatus === 'declined');
// events hidden in Workmate Desk (by single event or whole recurring series); Google Calendar is never changed
export const isHiddenEvent = (calendarEvent) => state.hiddenEvents.ids.includes(calendarEvent.id) || (!!calendarEvent.recurringEventId && state.hiddenEvents.series.includes(calendarEvent.recurringEventId));
// hiding a task only takes it off the calendar
export const isHiddenTask = (gid) => (state.hiddenTasks || []).includes(gid);
export function hideTask(gid, hidden) {
  state.hiddenTasks = hidden ? [...new Set([...(state.hiddenTasks || []), gid])] : (state.hiddenTasks || []).filter((hiddenGid) => hiddenGid !== gid);
  store.set('hiddenTasks', state.hiddenTasks); state.calendarItem = null; render();
  toast(hidden ? 'Task hidden on the calendar. Hidden (N) shows it again.' : 'Task shown on the calendar again');
}

export function setHidden(patch, message) {
  state.hiddenEvents = { ...state.hiddenEvents, ...patch };
  store.set('hiddenEvents', state.hiddenEvents);
  if (!state.showHidden) state.calendarItem = null;
  render(); toast(message);
}

export function calendarGrid(month) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const lead = (first.getDay() + 6) % 7; // Monday first
  return Array.from({ length: 42 }, (_, index) => new Date(first.getFullYear(), first.getMonth(), 1 - lead + index));
}

function calendarRange() {
  const grid = calendarGrid(state.calendarMonth);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const from = new Date(Math.min(grid[0], today));
  const to = new Date(Math.max(+grid[41] + DAY, +today + 3 * DAY));
  return [from, to];
}

async function loadEvents() {
  const account = primaryGoogle();
  if (!account) { state.events = []; return; }
  const [from, to] = calendarRange();
  const response = await api.mail(account.id, `${GCAL}?singleEvents=true&orderBy=startTime&maxResults=250&timeMin=${from.toISOString()}&timeMax=${to.toISOString()}`);
  state.events = (response.items || []).filter((calendarEvent) => calendarEvent.status !== 'cancelled');
}

export async function setCalendarMonth(month, day) {
  state.calendarMonth = month; if (day) state.calendarDay = day;
  render();
  await loadEvents().catch((error) => toast(errorText(error)));
  render();
}

const localDate = (dateText) => { const [year, month, day] = dateText.split('-').map(Number); return new Date(year, month - 1, day); };
export const startOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
// tasks that run over several days: drawn as one bar from start to due
export const rangeTasks = () => (state.showRanges ? allTasks() : []).filter((task) => (state.showHidden || !isHiddenTask(task.gid)) && task.start_on && Urgency.dueDate(task) && localDate(task.start_on) < startOfDay(Urgency.dueDate(task)))
  .map((task) => ({ task, start: localDate(task.start_on), end: startOfDay(Urgency.dueDate(task)) }));
export function itemsByDay() {
  const itemsByDayKey = new Map();
  const addItem = (dayKey, item) => { if (!itemsByDayKey.has(dayKey)) itemsByDayKey.set(dayKey, []); itemsByDayKey.get(dayKey).push(item); };
  for (const calendarEvent of state.events) {
    if (!state.showRoutine && calendarEvent.recurringEventId) continue; // routine = instance of a recurring series
    if (!state.showHidden && isHiddenEvent(calendarEvent)) continue; // hidden by you in Workmate Desk only
    const allDay = !!calendarEvent.start.date;
    if (allDay) for (let day = eventStart(calendarEvent); day < eventEnd(calendarEvent); day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)) addItem(key(day), { kind: 'event', id: calendarEvent.id, calendarEvent, allDay, sort: -1 });
    else addItem(key(eventStart(calendarEvent)), { kind: 'event', id: calendarEvent.id, calendarEvent, allDay, sort: +eventStart(calendarEvent) });
  }
  for (const task of allTasks()) {
    const dueDate = Urgency.dueDate(task);
    if (!dueDate || (!state.showHidden && isHiddenTask(task.gid))) continue;
    addItem(key(dueDate), { kind: 'task', id: task.gid, task, sort: task.due_at ? +dueDate : Infinity });
    // a task with a start date also shows on every day from its start up to the day before it's due
    if (state.showRanges && task.start_on) for (let day = localDate(task.start_on); day < startOfDay(dueDate); day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)) addItem(key(day), { kind: 'task', id: task.gid, task, span: true, sort: Infinity });
  }
  if (state.milestones) for (const milestone of state.milestones.list) if (milestone.due) addItem(milestone.due, { kind: 'milestone', id: milestone.id, milestone, sort: -2 });
  itemsByDayKey.forEach((dayItems) => dayItems.sort((firstItem, secondItem) => firstItem.sort - secondItem.sort));
  return itemsByDayKey;
}

// ---------- urgency, linking, AI ----------
export const aiKey = (email) => `${email.key}:${email.id}`; // account + thread + newest message: a new reply means a fresh read
export const linkedTasks = (email) => (state.links[email.key] || []).map(taskById).filter(Boolean);

function relatedTasks(email) {
  const tasksByGid = new Map();
  linkedTasks(email).forEach((task) => tasksByGid.set(task.gid, task));
  (state.ai[aiKey(email)]?.suggestions || []).filter((suggestion) => suggestion.confidence === 'high').forEach((suggestion) => { const task = taskById(suggestion.task_gid); if (task) tasksByGid.set(task.gid, task); });
  if (Urgency.isAsanaNotification(email.from)) Urgency.matchTasks(email, state.tasks).forEach((task) => tasksByGid.set(task.gid, task));
  return [...tasksByGid.values()];
}

// emails per task gid (linked or related), rebuilt by rescore: matching every task against every email per redraw is too slow
let mailsByTask = new Map();
export const threadsForTask = (gid) => mailsByTask.get(gid) || [];

// call after emails, links, AI reads, urgency rules or tasks change
export function rescore() {
  const now = new Date();
  const soon = new Set();
  for (const calendarEvent of state.events) {
    const startsAt = eventStart(calendarEvent);
    if (startsAt > now && startsAt - now < DAY) (calendarEvent.attendees || []).forEach((attendee) => !attendee.self && soon.add(attendee.email.toLowerCase()));
  }
  const byTask = new Map();
  for (const email of state.emails) {
    const related = relatedTasks(email);
    const auto = Urgency.scoreEmail(email, { linkedTasks: related, meetingSoonWith: soon, ai: state.ai[aiKey(email)], now });
    email.urgency = Urgency.applyOverride(auto, state.urgencyOverrides.threads[email.key], state.urgencyOverrides.senders[email.fromAddress]);
    for (const gid of new Set([...(state.links[email.key] || []), ...related.map((task) => task.gid)])) byTask.set(gid, [...(byTask.get(gid) || []), email]);
  }
  mailsByTask = byTask;
}

const signalGids = () => new Set([...Object.entries(state.links).filter(([linkKey]) => !linkKey.startsWith('code:')).flatMap(([, gids]) => gids), ...mailsByTask.keys()]);

// tasks worth attention now (Focus pane, Priority tab, widget), most pressing first
export function rankedTasks(maxRank = 9) {
  const linked = signalGids(), now = new Date(), farFuture = 8.64e15;
  return allTasks().map((task) => ({ task, signal: Urgency.taskSignal(task, linked, now, state.urgencyOverrides.tasks?.[task.gid]), due: +(Urgency.dueDate(task) || farFuture) }))
    .filter((ranked) => maxRank >= 9 || (ranked.signal.signal && ranked.signal.rank <= maxRank))
    .sort((firstRanked, secondRanked) => firstRanked.signal.rank - secondRanked.signal.rank || firstRanked.due - secondRanked.due);
}
export const attentionMail = () => heads(state.emails).filter((email) => email.urgency && email.urgency.level !== 'normal' && !isNoise(email)).sort((firstEmail, secondEmail) => secondEmail.urgency.score - firstEmail.urgency.score);

export async function setLinks(threadKey, gids) {
  state.links = await api.setLinks(threadKey, gids);
  rescore(); render();
}

export async function setUrgency(kind, itemKey, level) {
  state.urgencyOverrides = await api.setUrgency(kind, itemKey, level);
  rescore(); render();
}

export async function analyze(email, force) {
  const analysisKey = aiKey(email);
  if (!state.config.ai.connected || state.aiPending.has(analysisKey) || (!force && state.ai[analysisKey])) return;
  state.aiPending.add(analysisKey); delete state.aiErrors[analysisKey];
  render();
  try {
    const body = await loadBody(email);
    // ponytail: AI sees the 150 most time-relevant tasks, not all of them, to keep each call small
    const farFuture = 8.64e15;
    const aiTasks = allTasks().sort((firstTask, secondTask) => (Urgency.dueDate(firstTask) || farFuture) - (Urgency.dueDate(secondTask) || farFuture)).slice(0, 150);
    state.ai[analysisKey] = await api.analyze({
      email: { from: email.from, date: email.date.toString(), subject: email.subject, body: body.text },
      tasks: aiTasks, today: new Date().toDateString(), cacheKey: analysisKey, force: !!force,
    });
  } catch (error) { state.aiErrors[analysisKey] = errorText(error); }
  state.aiPending.delete(analysisKey);
  rescore(); render();
}

// AI pre-reads the newest unread emails so urgency is known before you open them.
function backgroundAnalyze() {
  if (!state.config.ai.connected) return;
  const todo = heads(state.emails).filter((email) => email.labelIds.includes('UNREAD') && !state.ai[aiKey(email)] && !isNoise(email)
    && !email.labelIds.some((label) => /CATEGORY_(PROMOTIONS|SOCIAL|FORUMS)/.test(label))).slice(0, 8);
  pool(todo, state.config.ai.cli ? 1 : 2, (email) => analyze(email)); // one local AI process at a time keeps the PC light
}

// leave Settings for the tab you opened it from (first-run setup lands on Mail)
export function leaveSetup() {
  state.view = state.backTo || 'mail'; state.fromSettings = false;
  render(); loadAll();
}

export async function setMuted(list) { state.muted = await api.setFilters(list); render(); }

// ---------- notices (Windows notifications) ----------
export function notify(title, body, onClick) {
  if (store.get('notify') === false) return;
  const notification = new Notification(title, { body });
  notification.onclick = () => { api.showWindow(); onClick(); };
}

// After each refresh: tasks and Jira issues newly assigned to me, and urgent unread mail not announced before.
// The first run of each only records what exists, so you aren't flooded on day one.
function noticeNew(storeKey, list, label) {
  const previousGids = store.get(storeKey);
  if (previousGids) {
    const seen = new Set(previousGids), fresh = list.filter((task) => !seen.has(task.gid));
    if (fresh.length === 1) notify(`New ${label} for you`, fresh[0].name, () => gotoTask(fresh[0].gid));
    else if (fresh.length > 1) notify(`${fresh.length} new ${label}s for you`, fresh.slice(0, 3).map((task) => task.name).join('\n'), showTasks);
  }
  store.set(storeKey, list.map((task) => task.gid));
}
function checkNotices() {
  if (state.tasksLoaded) noticeNew('seenTasks', state.tasks, 'Asana task');
  if (state.jiraLoaded) noticeNew('seenJira', state.jira, 'Jira issue');
  const first = store.get('seenUrgent') === null;
  const told = new Set(store.get('seenUrgent') || []);
  const urgent = heads(state.emails).filter((email) => email.urgency?.level === 'urgent' && email.labelIds.includes('UNREAD') && !isNoise(email) && !told.has(email.key));
  if (!first) for (const email of urgent.slice(0, 3)) notify(`Urgent: ${email.fromName}`, email.subject, () => gotoMail(email.key));
  store.set('seenUrgent', [...told, ...urgent.map((email) => email.key)].slice(-500));
}

// ---------- load everything ----------
export async function loadAll() {
  if (state.loading) return;
  state.loading = true; state.lastLoad = Date.now(); render();
  const jobs = [loadEmails(), loadEvents(), loadTasks(), loadJira(), loadTimer(), state.config.salesforce.connected && state.cases.loaded ? loadCases() : null, codeOn() ? loadCode() : null];
  (await Promise.allSettled(jobs)).forEach((result) => result.status === 'rejected' && toast(errorText(result.reason)));
  state.loading = false;
  rescore(); render();
  if (state.milestones) loadMilestones(); // after boards, Jira and Code: milestones come from their projects
  // Tasks opened before boards loaded fell back to My Tasks: move to the real home board unless you picked one
  if (state.view === 'tasks' && state.boardSource === 'my' && !state.pickedBoard && homeBoard() !== 'my') loadBoard(homeBoard());
  checkNotices();
  backgroundAnalyze();
}

// ---------- Salesforce Cases ----------
const salesforceQuery = (soql) => api.salesforce(`/query?q=${encodeURIComponent(soql)}`);
const CASE_FIELDS = 'Id, CaseNumber, Subject, Status, Priority, IsClosed, OwnerId, Owner.Name, Account.Name, Contact.Name, LastModifiedDate';
export const caseUrl = (id) => `${state.config.salesforce.instanceUrl}/lightning/r/Case/${id}/view`;
const later = (callback, delayMilliseconds = 350) => { let timeoutId; return () => { clearTimeout(timeoutId); timeoutId = setTimeout(callback, delayMilliseconds); }; };

export async function loadCases() {
  const cases = state.cases, searchSequence = (cases.seq = (cases.seq || 0) + 1);
  const where = [];
  if (cases.scope === 'mine') where.push(`OwnerId = '${Sources.soql(state.config.salesforce.user?.id || '')}'`);
  if (cases.scope !== 'all') where.push('IsClosed = false');
  const query = cases.query.trim();
  if (query) where.push(`(Subject LIKE '%${Sources.soqlLike(query)}%' OR CaseNumber LIKE '%${Sources.soqlLike(query)}%')`);
  cases.loading = true; render();
  try {
    const response = await salesforceQuery(`SELECT ${CASE_FIELDS} FROM Case${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY LastModifiedDate DESC LIMIT 200`);
    if (searchSequence !== cases.seq) return; // a newer search is on its way
    cases.list = response.records; cases.error = '';
  } catch (error) { if (searchSequence !== cases.seq) return; cases.error = errorText(error); }
  cases.loading = false; cases.loaded = true;
  render();
}
export const searchCasesSoon = later(loadCases);

// Status and Priority choices are set up per org, so read them from Salesforce once
export async function caseMeta() {
  if (!state.cases.meta) {
    const description = await api.salesforce('/sobjects/Case/describe');
    const values = (fieldName) => description.fields.find((field) => field.name === fieldName)?.picklistValues || [];
    const pick = (fieldName) => values(fieldName).filter((picklistValue) => picklistValue.active).map((picklistValue) => picklistValue.value);
    state.cases.meta = { status: pick('Status'), priority: pick('Priority'), defaultPriority: values('Priority').find((picklistValue) => picklistValue.defaultValue)?.value || '' };
  }
  return state.cases.meta;
}

export async function openCase(id) {
  if (!Sources.isSalesforceId(id)) return;
  const cases = state.cases;
  cases.selection = id; cases.form = null; cases.ownerQuery = ''; cases.owners = []; cases.detail = { id, loading: true };
  render();
  try {
    const [caseResult, commentsResult] = await Promise.all([
      salesforceQuery(`SELECT ${CASE_FIELDS}, Description, Type, ContactEmail FROM Case WHERE Id = '${id}'`),
      salesforceQuery(`SELECT Id, CommentBody, CreatedDate, CreatedBy.Name, IsPublished FROM CaseComment WHERE ParentId = '${id}' ORDER BY CreatedDate ASC LIMIT 200`),
      caseMeta(),
    ]);
    if (!caseResult.records.length) throw new Error('This case no longer exists, or you lost access to it');
    if (cases.selection === id) cases.detail = { id, rec: caseResult.records[0], comments: commentsResult.records };
  } catch (error) { if (cases.selection === id) cases.detail = { id, error: errorText(error) }; }
  render();
}

export async function patchCase(fields, message) {
  const id = state.cases.detail.id;
  await api.salesforce(`/sobjects/Case/${id}`, { method: 'PATCH', body: JSON.stringify(fields) });
  toast(message);
  openCase(id); loadCases();
}

async function searchOwners() {
  const cases = state.cases, query = cases.ownerQuery.trim();
  const response = query ? await salesforceQuery(`SELECT Id, Name FROM User WHERE IsActive = true AND UserType = 'Standard' AND Name LIKE '%${Sources.soqlLike(query)}%' ORDER BY Name LIMIT 8`).catch((error) => { toast(errorText(error)); return { records: [] }; }) : { records: [] };
  if (query !== cases.ownerQuery.trim()) return;
  cases.owners = response.records;
  render();
}
export const searchOwnersSoon = later(searchOwners, 300);

export async function createCase() {
  const form = state.cases.form;
  if (!form.Subject.trim()) throw new Error('Give the case a subject');
  const response = await api.salesforce('/sobjects/Case', { method: 'POST', body: JSON.stringify({ Subject: form.Subject.trim(), Description: form.Description, Priority: form.Priority || undefined }) });
  state.cases.form = null;
  toast('Case created in Salesforce');
  loadCases(); openCase(response.id);
}

export async function commentCase(text) {
  const id = state.cases.detail.id;
  text = text.trim();
  if (!text) throw new Error('Write a comment first');
  await api.salesforce('/sobjects/CaseComment', { method: 'POST', body: JSON.stringify({ ParentId: id, CommentBody: text }) });
  toast('Comment posted to Salesforce');
  openCase(id);
}

export async function caseFromMail(email) {
  let meta;
  try { meta = await caseMeta(); } catch (error) { toast(errorText(error)); return; }
  const urgent = email.urgency?.level === 'urgent' && meta.priority.find((priority) => /critical|urgent|high/i.test(priority));
  state.cases.form = {
    Subject: baseSubject(email), fromMail: email.subject, Priority: urgent || meta.defaultPriority,
    Description: mailNotes(email, `Received: ${email.date.toLocaleString()} in ${email.mailbox}`),
  };
  state.view = 'cases'; render();
  if (!state.cases.loaded) loadCases();
}

export function showCases() {
  state.view = 'cases';
  if (!state.cases.loaded && !state.cases.loading) loadCases();
  render();
}

// ---------- appearance ----------
export function applyTheme() {
  const theme = state.ui.theme || { bg: 'aurora', dim: 35 };
  document.documentElement.dataset.bg = theme.bg === 'picture' && !state.pic ? 'aurora' : theme.bg;
  document.documentElement.style.setProperty('--dim', String((theme.dim ?? 35) / 100));
  document.documentElement.style.setProperty('--glass-alpha', String((theme.glass ?? 82) / 100));
  if (theme.text) document.documentElement.style.setProperty('--text', theme.text); else document.documentElement.style.removeProperty('--text');
  const wallpaper = document.querySelector('.wallpaper');
  if (wallpaper) wallpaper.style.backgroundImage = theme.bg === 'picture' && state.pic ? `url("${state.pic}")` : '';
}
export async function setTheme(patch) { state.ui = await api.setTheme(patch); applyTheme(); render(); }

// ---------- start-up ----------
export async function boot() {
  await loadStore();
  [state.config, state.links, state.urgencyOverrides, state.muted, state.pic] = await Promise.all([api.config(), api.links(), api.urgency(), api.filters(), api.wallpaper()]);
  state.ui = state.config.ui;
  state.mailDays = store.get('mailDays') ?? 14;
  state.mailMax = store.get('mailMax') ?? 100;
  state.teamView = store.get('teamView') === true;
  state.showRoutine = store.get('showRoutine') ?? true;
  state.showRanges = store.get('showRanges') ?? true;
  state.hiddenEvents = store.get('hiddenEvents') || { ids: [], series: [] };
  state.hiddenTasks = store.get('hiddenTasks') || [];
  state.defaultBoard = store.get('defaultBoard') || null;
  state.accountFilter = store.get('acctFilter') || '';
  state.code.unread = new Set(store.get('codeUnread') || []);
  if (!accountOf(state.accountFilter)) state.accountFilter = '';
  // urgent-mail notices recorded before multi-account used bare Gmail thread ids
  const seen = store.get('seenUrgent'), account = primaryGoogle();
  if (account && seen?.some((threadKey) => !threadKey.includes('|'))) store.set('seenUrgent', seen.map((threadKey) => (threadKey.includes('|') ? threadKey : Sources.mailKey(account.id, threadKey))));
  applyTheme();
  document.documentElement.dataset.os = typeof api.platform === 'string' ? api.platform : 'win32';
  api.onUi((ui) => { state.ui = ui; render(); });
  api.onLinks((links) => { state.links = links; rescore(); render(); });
  api.onTimerChanged(() => loadTimer().then(render).catch(() => {}));
  // the Command Palette dock asked to open a task (or just Workmate Desk)
  api.onOpenTask((gid) => { if (gid) gotoTask(gid); });
  api.onCloseRequest(() => { state.closeAsk = true; render(); });
  state.view = state.config.accounts.length ? 'mail' : 'setup';
  render();
  if (state.config.accounts.length) loadAll();
  // refresh only while the window is visible; catch up when it comes back
  const refreshDue = () => state.config.accounts.length && state.view !== 'setup' && !document.hidden && Date.now() - state.lastLoad > 3 * 60 * 1000;
  setInterval(() => { if (refreshDue()) loadAll(); }, 60 * 1000);
  document.addEventListener('visibilitychange', () => {
    if (refreshDue()) loadAll();
    // timer changes made elsewhere (Everhour web, the dock, Claude Code): re-read when the window comes back
    if (!document.hidden && state.config?.everhour?.connected) loadTimer().then(render).catch(() => {});
  });
  for (const sizeName of ['w-list', 'w-focus', 'w-task', 'w-cal']) { const savedSize = store.get(`size--${sizeName}`); if (savedSize) document.documentElement.style.setProperty(`--${sizeName}`, savedSize); }
}

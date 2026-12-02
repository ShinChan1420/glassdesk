// Everything that loads or changes data. Ported from the old renderer with the logic unchanged:
// functions mutate S, then call render().
import Urgency from './urgency';
import Sources from './sources';
import { S, api, render, toast, store, clean, decodeEntities, htmlToText, hue, initials, pool, DAY, key, allTasks, taskById, isJira, acctOf, primaryGoogle, providerName } from './core';

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const GRAPH = 'https://graph.microsoft.com/v1.0/me';
const GCAL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); // only for the email iframe document

// ---------- mail ----------

// Each account fetches up to `want` threads not in `known` (mail keys), newest first. `cursor` '' = first page.
// next: where to resume ('' or a page token / Graph nextLink), or null when that inbox is exhausted.
// If we stop part-way through a page, we resume from that same page; `known` skips what we already have.
async function fetchGmail(a, want, cursor, known) {
  const q = encodeURIComponent('in:inbox' + (S.mailDays ? ` newer_than:${S.mailDays}d` : ''));
  const picked = [];
  let cur = cursor, next = null;
  for (;;) {
    const list = await api.mail(a.id, `${GMAIL}/messages?maxResults=${Math.min(500, Math.max(50, want * 2))}&q=${q}${cur ? `&pageToken=${cur}` : ''}`);
    let cut = false;
    for (const m of list.messages || []) {
      const k = Sources.mailKey(a.id, m.threadId);
      if (known.has(k)) continue;
      if (picked.length >= want) { cut = true; break; }
      known.add(k); picked.push(m);
    }
    next = cut ? cur : list.nextPageToken || null;
    if (cut || !list.nextPageToken) break;
    cur = list.nextPageToken;
  }
  // ponytail: one metadata call per thread; Gmail's batch endpoint would cut requests if 500+ feels slow
  const meta = await pool(picked, 8, (m) => api.mail(a.id, `${GMAIL}/messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`));
  return { emails: meta.map((m) => Sources.gmailEmail(a, m, decodeEntities)), next };
}

const OUTLOOK_FIELDS = 'id,conversationId,from,subject,receivedDateTime,bodyPreview,isRead,importance,flag,inferenceClassification,webLink';
async function fetchOutlook(a, want, cursor, known) {
  const since = S.mailDays ? `&$filter=receivedDateTime ge ${new Date(Date.now() - S.mailDays * DAY).toISOString()}` : '';
  const first = `${GRAPH}/mailFolders/inbox/messages?$top=${Math.min(250, Math.max(50, want * 2))}&$orderby=receivedDateTime desc&$select=${OUTLOOK_FIELDS}${since}`;
  const picked = [];
  let cur = cursor, next = null;
  for (;;) {
    const page = await api.mail(a.id, cur || first);
    let cut = false;
    for (const m of page.value || []) { // newest first, so the first message seen is the conversation's newest
      const k = Sources.mailKey(a.id, m.conversationId);
      if (known.has(k)) continue;
      if (picked.length >= want) { cut = true; break; }
      known.add(k); picked.push(m);
    }
    next = cut ? cur : page['@odata.nextLink'] || null;
    if (cut || !page['@odata.nextLink']) break;
    cur = page['@odata.nextLink'];
  }
  return { emails: picked.map((m) => Sources.outlookEmail(a, m)), next };
}

// every account in parallel, merged newest first; one failing account doesn't empty the inbox
// ponytail: "Load more" takes `want` from every account that has more, not `want` in total
async function fetchMail(want, cursors, known) {
  const rs = await Promise.all(S.cfg.accounts.filter((a) => cursors[a.id] !== null).map((a) =>
    (a.provider === 'microsoft' ? fetchOutlook : fetchGmail)(a, want, cursors[a.id] || '', known)
      .then((r) => ({ id: a.id, ...r }))
      .catch((e) => { toast(`${a.email}: ${clean(e)}`); return { id: a.id, emails: [], next: cursors[a.id] || '' }; })));
  const emails = rs.flatMap((r) => r.emails).sort((x, y) => y.date - x.date);
  const saved = await api.aiCached(emails.map(aiKey)).catch(() => ({}));
  for (const e of emails) {
    const c = saved[aiKey(e)] || store.get('ai:' + e.id);
    if (!c) continue;
    S.ai[aiKey(e)] = c;
    if (!saved[aiKey(e)]) api.aiSave(aiKey(e), c); // move reads saved by older versions into the file
  }
  return { emails, next: Object.fromEntries(rs.map((r) => [r.id, r.next])) };
}

async function loadEmails() {
  // keep however many you've loaded with "Load more" when the app refreshes
  const most = Math.max(S.mailMax, ...S.cfg.accounts.map((a) => S.emails.filter((m) => m.acct === a.id).length));
  const r = await fetchMail(Math.min(1000, most), {}, new Set());
  S.emails = r.emails; S.mailNext = r.next;
  rescore(); // other loads are still running; every email must have its score before the next redraw
}

export async function loadMore() {
  const r = await fetchMail(50, S.mailNext, new Set(S.emails.map((m) => m.key)));
  S.emails = [...S.emails, ...r.emails].sort((x, y) => y.date - x.date); S.mailNext = { ...S.mailNext, ...r.next };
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
  const thread = await api.mail(email.acct, `${GMAIL}/threads/${email.threadId}?format=full`);
  return loadPictures(email.acct, thread.messages.map((gmailMessage) => {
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
  const response = await api.mail(email.acct, `${GRAPH}/messages?$filter=conversationId eq ${odataString(email.threadId)}&$select=id,from,receivedDateTime,bodyPreview,body,hasAttachments&$top=50`);
  const outlookMessages = (response.value || []).sort((first, second) => new Date(first.receivedDateTime) - new Date(second.receivedDateTime));
  return loadPictures(email.acct, await Promise.all(outlookMessages.map(async (outlookMessage) => {
    const messageBody = outlookMessage.body || {};
    const message = {
      id: outlookMessage.id, from: Sources.addrLine(outlookMessage.from), date: new Date(outlookMessage.receivedDateTime), snippet: outlookMessage.bodyPreview || '',
      html: messageBody.contentType === 'html' ? messageBody.content : '', text: messageBody.contentType === 'text' ? messageBody.content : '', images: [], files: [],
    };
    if (!outlookMessage.hasAttachments && !message.html.includes('cid:')) return message; // hasAttachments is false when every attachment is inline
    const attachmentsUrl = `${GRAPH}/messages/${encodeURIComponent(outlookMessage.id)}/attachments`;
    const listing = await api.mail(email.acct, `${attachmentsUrl}?$select=id,name,contentType,size,isInline`).catch(() => ({ value: [] }));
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
  const response = await fetchAttachment(email.acct, attachment);
  const base64Content = response.data || response.contentBytes;
  if (!base64Content) throw new Error(`Could not download ${attachment.name}`);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([base64ToBytes(base64Content)], { type: attachment.type || 'application/octet-stream' }));
  link.download = attachment.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

export async function loadBody(email) {
  const k = aiKey(email); // newest message: a new reply loads the thread again
  if (S.bodies[k]) return S.bodies[k];
  const messages = await (email.provider === 'microsoft' ? outlookThread : gmailThread)(email);
  if (!messages.length) throw new Error('This conversation is empty or was moved');
  const last = messages[messages.length - 1];
  const body = { messages, text: last.text || htmlToText(last.html) }; // the AI reads the newest message
  S.bodies[k] = body;
  const ids = Object.keys(S.bodies);
  if (ids.length > 15) delete S.bodies[ids[0]]; // keep memory flat
  return body;
}

// ---------- conversation view (a whole document for the sandboxed iframe) ----------
// Split a message into what's new and the quoted history (Gmail, Outlook web/desktop, Apple Mail, Yahoo, Thunderbird).
const QUOTE_SEL = '.gmail_quote, .gmail_attr, blockquote[type="cite"], #divRplyFwdMsg, #appendonsend, .yahoo_quoted, [id^="OLK_SRC_BODY_SECTION"], .moz-cite-prefix, .OutlookMessageHeader';
function splitHtml(html, images) {
  for (const picture of images) if (picture.contentId && picture.url) html = html.split(`cid:${picture.contentId}`).join(picture.url);
  const doc = new DOMParser().parseFromString(html, 'text/html'); // inert: nothing runs
  const styles = [...doc.querySelectorAll('style')].map((x) => x.outerHTML).join('');
  const root = doc.body;
  root.querySelectorAll('img[src^="cid:"]').forEach((img) => img.remove()); // embedded picture we couldn't fetch: no broken-image icon
  let start = root.querySelector(QUOTE_SEL);
  // Outlook desktop has no class: a short block starting "From:" with "Sent:"/"Date:" in it
  if (!start) start = [...root.querySelectorAll('div, p')].find((el) => /^\s*From:\s/.test(el.textContent) && /\b(Sent|Date):\s/.test(el.textContent) && el.textContent.length < 700);
  // Outlook puts a divider line right above its quoted block: hide it with the quote
  while (start?.previousElementSibling?.tagName === 'HR' || (start && start.previousElementSibling?.tagName === 'BR' && start.previousElementSibling.previousElementSibling?.tagName === 'HR')) start = start.previousElementSibling;
  let quoted = '';
  if (start) {
    const r = doc.createRange();
    r.setStartBefore(start); r.setEndAfter(root.lastChild);
    const holder = doc.createElement('div'); holder.append(r.extractContents()); quoted = holder.innerHTML;
  }
  return { styles, main: root.innerHTML, quoted };
}
function splitText(text) {
  const lines = text.split(/\r?\n/);
  const cut = lines.findIndex((l, i) => /^On .{5,200}wrote:\s*$/.test(l) || (/^On .{5,200}/.test(l) && /wrote:\s*$/.test(lines[i + 1] || ''))
    || /^-{2,}\s*Original Message\s*-{2,}/i.test(l) || (/^From:\s/.test(l) && lines.slice(i + 1, i + 5).some((x) => /^(Sent|Date):\s/.test(x)))
    || (/^>/.test(l) && lines.slice(i).filter((x) => x.trim()).every((x) => /^>/.test(x))));
  const pre = (t) => `<pre>${esc(t.replace(/\s+$/, ''))}</pre>`;
  return cut < 0 ? { styles: '', main: pre(text), quoted: '' } : { styles: '', main: pre(lines.slice(0, cut).join('\n')), quoted: pre(lines.slice(cut).join('\n')) };
}

export function threadDoc(body) {
  const msgs = [...body.messages].reverse(); // newest first, like Apple Mail
  const blocks = msgs.map((m, i) => {
    const part = m.html ? splitHtml(m.html, m.images) : splitText(m.text || m.snippet);
    const inline = new Set(m.images.filter((picture) => picture.contentId && (m.html || '').includes(`cid:${picture.contentId}`)));
    const gallery = m.images.filter((picture) => picture.url && !inline.has(picture));
    const name = m.from.replace(/<[^>]+>/, '').replace(/"/g, '').trim() || m.from;
    const addr = (m.from.match(/<([^>]+)>/) || [, m.from])[1];
    return `${part.styles}<details class="gd-msg" ${i === 0 ? 'open' : ''}>
      <summary><span class="gd-av" style="background:hsl(${hue(addr.toLowerCase())} 60% 52%)">${esc(initials(name))}</span>
        <span class="gd-who"><b>${esc(name)}</b><span class="gd-when">${m.date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</span></span>
        <span class="gd-snip">${esc(m.snippet)}</span></summary>
      <div class="gd-body">${part.main}
        ${gallery.length ? `<div class="gd-gallery">${gallery.map((picture) => `<img src="${picture.url}" alt="${esc(picture.name)}" title="${esc(picture.name)}">`).join('')}</div>` : ''}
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
    .gd-when{font-size:12px;color:#8e8e93}
    .gd-snip{color:#6e6e73;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gd-msg[open]>summary .gd-snip{visibility:hidden}
    .gd-body{padding:0 18px 16px 62px}
    .gd-gallery{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}.gd-gallery img{max-height:220px;border-radius:8px;border:1px solid #ececf0}
    .gd-quoted{margin-top:10px}
    .gd-quoted>summary{display:inline-block;list-style:none;cursor:pointer;padding:0 8px;border-radius:6px;background:#efeff4;color:#6e6e73;font-weight:700;letter-spacing:1px;line-height:18px}
    .gd-quoted>summary::-webkit-details-marker{display:none}
    .gd-quoted[open]>summary{margin-bottom:8px}
    .gd-quoted>div,.gd-quoted>blockquote,.gd-quoted>pre{border-left:3px solid #d6d6de;padding-left:10px;color:#555}
    .gd-count{padding:10px 18px;font-size:12px;color:#8e8e93;border-bottom:1px solid #ececf0}
  </style>`;
  return `<meta charset="utf-8"><base target="_blank">${css}${msgs.length > 1 ? `<div class="gd-count">${msgs.length} messages in this conversation · newest first</div>` : ''}${blocks}`;
}

// noise: Asana/Everhour notifications, plus any sender you muted; collapsed into one row
// a muted entry is a full address (ann@acme.com) or a domain (everhour.com, also matches its subdomains)
export const mutes = (addr, p) => (p.includes('@') ? addr === p : addr.endsWith('@' + p) || addr.endsWith('.' + p));
export const isNoise = (m) => S.muted.some((p) => mutes(m.fromAddr, p));
export function mutedSources(list) {
  const names = [...new Set(list.map((m) => /asana\.com/i.test(m.fromAddr) ? 'Asana' : /everhour\.com/i.test(m.fromAddr) ? 'Everhour' : m.fromName))];
  return names.slice(0, 4).join(', ') + (names.length > 4 ? ` and ${names.length - 4} more` : '');
}

// Same sender + same subject (ignoring Re:/Fwd:) = one row. Gmail sometimes files the same email,
// e.g. a calendar update sent twice, as separate threads; opening the row marks all of them read.
export const baseSubject = (m) => m.subject.replace(/^((re|fwd?|fw)\s*:\s*)+/i, '').trim();
// what a task or case made from an email says about it
const mailNotes = (m, line) => `From: ${m.from}\n${line}\n${providerName(m.provider)}: ${m.webUrl}\n\n${S.ai[aiKey(m)]?.summary || m.snippet}`;
const dupKey = (m) => `${m.fromAddr}|${baseSubject(m).toLowerCase()}`;
let groupMap = new Map(), groupedFrom = null;
function regroup() {
  if (groupedFrom === S.emails) return;
  groupedFrom = S.emails; groupMap = new Map();
  for (const m of S.emails) { const k = dupKey(m); if (!groupMap.has(k)) groupMap.set(k, []); groupMap.get(k).push(m); }
}
export const groupOf = (m) => { regroup(); return groupMap.get(dupKey(m)) || [m]; };
export const groupUnread = (m) => groupOf(m).some((x) => x.labelIds.includes('UNREAD'));
export const heads = (list) => { const seen = new Set(); return list.filter((m) => { const k = dupKey(m); return !seen.has(k) && seen.add(k); }); }; // newest of each group

export const inScope = () => (S.acctFilter ? S.emails.filter((m) => m.acct === S.acctFilter) : S.emails);
export function visibleEmails() {
  const q = S.q.toLowerCase();
  let list = heads(inScope()).filter((m) => !q || groupOf(m).some((x) => (x.subject + x.from + x.snippet).toLowerCase().includes(q)));
  const asana = list.filter(isNoise);
  if (S.filter === 'asana') return { list: asana, asana };
  list = list.filter((m) => !isNoise(m));
  if (S.filter === 'urgent') list = list.filter((m) => m.u.level !== 'normal').sort((a, b) => b.u.score - a.u.score);
  // strictly unread and not muted (an email you open leaves this list; the reading pane keeps showing it)
  if (S.filter === 'unread') list = list.filter(groupUnread);
  return { list, asana };
}
export const selectedEmail = () => S.emails.find((m) => m.key === S.sel);

// Opening an email marks its whole conversation read in its own mailbox, like Gmail and Outlook do.
async function markRead(m) {
  if (!m.labelIds.includes('UNREAD') || !acctOf(m.acct)?.canModify) return;
  m.labelIds = m.labelIds.filter((l) => l !== 'UNREAD'); // optimistic
  rescore(); render();
  const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    if (m.provider === 'microsoft') {
      const r = await api.mail(m.acct, `${GRAPH}/messages?$filter=conversationId eq ${odataString(m.threadId)} and isRead eq false&$select=id&$top=50`);
      await Promise.all((r.value || []).map((x) => api.mail(m.acct, `${GRAPH}/messages/${encodeURIComponent(x.id)}`, json('PATCH', { isRead: true }))));
    } else await api.mail(m.acct, `${GMAIL}/threads/${m.threadId}/modify`, json('POST', { removeLabelIds: ['UNREAD'] }));
  } catch (e) {
    m.labelIds.push('UNREAD'); rescore(); render();
    toast(`Couldn't mark as read: ${clean(e)}`);
  }
}
export const markSelectedRead = () => { const m = selectedEmail(); if (m) markRead(m); };

export function openMail(k) {
  S.sel = k;
  render();
  const m = selectedEmail();
  if (m) { analyze(m); groupOf(m).forEach(markRead); }
}

export async function gotoMail(k) {
  if (S.ui.widget) S.ui = await api.widget(false);
  S.view = 'mail'; S.filter = 'all'; S.q = '';
  openMail(k);
}

// ---------- Asana ----------
const DEP_FIELDS = ['name', 'completed', 'assignee.name', 'permalink_url'];
const TASK_FIELDS = ['name,due_on,due_at,notes,permalink_url,modified_at,projects.name,assignee_section.name,assignee.name,assignee.gid,parent.name,parent.projects.name,custom_fields.name,custom_fields.enum_value.name,custom_fields.enum_value.color',
  ...DEP_FIELDS.map((f) => `dependencies.${f}`), ...DEP_FIELDS.map((f) => `dependents.${f}`)].join(',');
export const openDeps = (list) => (list || []).filter((d) => !d.completed);
export const taskUrl = (t) => t.permalink_url || `https://app.asana.com/0/0/${t.gid}/f`;

// ponytail: stops at maxPages*100 items; raise maxPages if someone has more
async function asanaAll(path, maxPages = 20) {
  let out = [], offset = '';
  for (let i = 0; i < maxPages; i++) {
    const r = await api.asana(`${path}${path.includes('?') ? '&' : '?'}limit=100${offset ? '&offset=' + offset : ''}`);
    out = out.concat(r.data);
    offset = r.next_page?.offset;
    if (!offset) break;
  }
  return out;
}

// every incomplete task in the user's My Tasks list, in My Tasks order
async function loadTasks() {
  const ws = S.cfg.asana.workspaceGid;
  if (!S.cfg.asana.connected || !ws) { S.tasks = []; S.boards = []; return; }
  if (!S.utl) S.utl = (await api.asana(`/users/me/user_task_list?workspace=${ws}`)).data.gid;
  const [tasks, mySecs] = await Promise.all([
    asanaAll(`/user_task_lists/${S.utl}/tasks?completed_since=now&opt_fields=${TASK_FIELDS}`),
    api.asana(`/projects/${S.utl}/sections?opt_fields=name`).catch(() => ({ data: [] })),
  ]);
  S.tasks = tasks;
  S.tasksLoaded = true;
  S.mySections = mySecs.data;
  // every board I have an open task on, busiest first
  const boards = new Map();
  for (const t of tasks) for (const p of boardsOf(t)) {
    const b = boards.get(p.gid) || { gid: p.gid, name: p.name, n: 0 };
    b.n++; boards.set(p.gid, b);
  }
  S.boards = [...boards.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
}

// a subtask has no project of its own; it lives on its parent's board
const boardsOf = (t) => (t.projects?.length ? t.projects : t.parent?.projects || []);

export async function loadBoard(src) {
  if (S.doneView && S.boardSrc !== src) { S.boardSrc = src; loadDone(); }
  S.boardSrc = src;
  if (src === 'my' || src === 'jira') { render(); return; }
  S.board = { src, loading: true, columns: [] };
  render();
  try {
    const [secs, tasks] = await Promise.all([
      api.asana(`/projects/${src}/sections?opt_fields=name`),
      asanaAll(`/projects/${src}/tasks?completed_since=now&opt_fields=${TASK_FIELDS},memberships.section.gid,memberships.project.gid`),
    ]);
    const cols = secs.data.map((s) => ({ gid: s.gid, name: s.name, tasks: [] }));
    const byGid = new Map(cols.map((c) => [c.gid, c]));
    // the whole team's tasks; the board narrows them to mine in Me view
    const me = S.cfg.asana.user?.gid;
    const mine = new Set(S.tasks.map((t) => t.gid));
    const colOf = new Map(), placed = new Set();
    for (const t of tasks) {
      const col = byGid.get(t.memberships?.find((m) => m.project?.gid === src)?.section?.gid);
      if (col) colOf.set(t.gid, col);
      const isMine = t.assignee?.gid === me || mine.has(t.gid);
      t.mine = isMine;
      t.blocksMe = !isMine && (t.dependents || []).some((d) => mine.has(d.gid));
      t.waitsOnMe = !isMine && (t.dependencies || []).some((d) => mine.has(d.gid));
      if (col) { col.tasks.push(t); placed.add(t.gid); }
    }
    // my subtasks go in their parent's column (the project endpoint only lists top-level tasks)
    for (const t of S.tasks) if (!placed.has(t.gid) && t.parent && colOf.has(t.parent.gid)) colOf.get(t.parent.gid).tasks.push({ ...t, mine: true });
    if (S.boardSrc === src) S.board = { src, loading: false, columns: cols };
  } catch (e) { toast(clean(e)); S.board = { src, loading: false, columns: [] }; }
  render();
}

// My Tasks board: the user's own sections, in their order
export function myColumns() {
  const cols = new Map(S.mySections.map((s) => [s.gid, { gid: s.gid, name: s.name, tasks: [] }]));
  for (const t of S.tasks) {
    const s = t.assignee_section || { gid: 'none', name: 'Untitled section' };
    if (!cols.has(s.gid)) cols.set(s.gid, { gid: s.gid, name: s.name, tasks: [] });
    cols.get(s.gid).tasks.push(t);
  }
  return [...cols.values()];
}

// Board order of preference: the default you starred, else your busiest board; My Tasks only as the last resort
export const homeBoard = () => S.defaultBoard || S.boards[0]?.gid || (S.cfg.asana.connected || !S.cfg.jira.connected ? 'my' : 'jira');
function boardForTask(gid) {
  if (isJira(gid)) return 'jira';
  const t = S.tasks.find((x) => x.gid === gid) || (S.board?.columns || []).flatMap((c) => c.tasks).find((x) => x.gid === gid);
  const on = new Set(t ? boardsOf(t).map((p) => p.gid) : []);
  if (on.has(homeBoard())) return homeBoard();
  if (S.boardSrc !== 'my' && on.has(S.boardSrc)) return S.boardSrc; // already looking at a board it's on
  return S.boards.find((b) => on.has(b.gid))?.gid || [...on][0] || 'my';
}
export const allBoards = () => [...S.boards, ...(S.cfg.jira.connected ? [{ gid: 'jira', name: 'Jira: my issues', n: S.jira.length }] : []),
  ...(S.cfg.asana.connected ? [{ gid: 'my', name: 'My Tasks', n: S.tasks.length }] : [])]; // My Tasks is always the last choice
export const boardName = (gid) => allBoards().find((b) => b.gid === gid)?.name || (gid === 'jira' ? 'Jira: my issues' : 'My Tasks');

// first visit to Tasks this session opens the default board
export function showTasks() {
  S.view = 'tasks';
  if (!S.boardOpened) { S.boardOpened = true; if (homeBoard() !== 'my') { loadBoard(homeBoard()); return; } }
  render();
}

export async function gotoTask(gid) {
  if (S.ui.widget) S.ui = await api.widget(false);
  S.view = 'tasks'; S.boardOpened = true;
  const target = boardForTask(gid);
  if (target !== 'my' && (S.boardSrc !== target || !S.board || S.board.src !== target)) loadBoard(target); else { S.boardSrc = target; render(); }
  openTask(gid);
}

// close the detail panel: the board gets the full width again
export function closeTask() { S.taskSel = null; S.taskDetail = null; S.files = []; render(); }

export async function openTask(gid) {
  if (isJira(gid)) return openJira(gid);
  S.taskSel = gid; S.files = []; S.taskDetail = { gid, loading: true };
  loadAttachments(gid);
  loadTaskTime(gid);
  render();
  try {
    const [t, stories] = await Promise.all([
      api.asana(`/tasks/${gid}?opt_fields=${TASK_FIELDS},memberships.section.name,memberships.project.name,completed,custom_fields.resource_subtype,custom_fields.enum_options.name,custom_fields.enum_options.enabled`),
      asanaAll(`/tasks/${gid}/stories?opt_fields=type,text,created_at,created_by.name,is_edited`, 5),
    ]);
    if (S.taskSel === gid) S.taskDetail = { gid, task: t.data, comments: stories.filter((s) => s.type === 'comment') };
  } catch (e) { if (S.taskSel === gid) S.taskDetail = { gid, error: clean(e) }; }
  render();
}

export async function createTaskFromMail(m, name) {
  name ||= baseSubject(m);
  const notes = mailNotes(m, `Subject: ${m.subject}`);
  const r = await api.asana('/tasks?opt_fields=name,due_on,due_at,notes,permalink_url,modified_at,projects.name', {
    method: 'POST',
    body: JSON.stringify({ data: { name, notes, assignee: S.cfg.asana.user.gid, workspace: S.cfg.asana.workspaceGid } }),
  });
  S.tasks = [...S.tasks, r.data]; // a new array: taskById caches by array
  await setLinks(m.key, [...(S.links[m.key] || []), r.data.gid]);
  toast(`Created “${name}” in Asana and linked it`);
}

// optimistic: move it on screen first, then tell Asana; put it back if Asana says no
export async function moveTask(gid, sectionGid) {
  if (isJira(gid)) return moveJira(gid, sectionGid);
  const my = S.boardSrc === 'my';
  const cols = my ? null : S.board.columns;
  const task = S.tasks.find((t) => t.gid === gid);
  const from = my ? (task ? task.assignee_section || { gid: 'none' } : null) : cols.find((c) => c.tasks.some((t) => t.gid === gid));
  if (!from || from.gid === sectionGid) return;
  const name = (my ? myColumns() : cols).find((c) => c.gid === sectionGid)?.name;
  const apply = (target) => {
    if (my) { S.tasks.find((t) => t.gid === gid).assignee_section = target; return; }
    const src = cols.find((c) => c.tasks.some((t) => t.gid === gid));
    const tk = src.tasks.find((t) => t.gid === gid);
    src.tasks = src.tasks.filter((t) => t.gid !== gid);
    cols.find((c) => c.gid === target.gid).tasks.unshift(tk);
  };
  apply({ gid: sectionGid, name });
  render();
  try {
    await api.asana(`/sections/${sectionGid}/addTask`, { method: 'POST', body: JSON.stringify({ data: { task: gid } }) });
    toast(`Moved to ${name}`);
  } catch (err) {
    apply(my ? (from.gid === 'none' ? null : from) : { gid: from.gid });
    render();
    toast(`Couldn't move it: ${clean(err)}`);
  }
}

export async function loadSections(projectGid) {
  if (S.sections[projectGid]) return;
  S.sections[projectGid] = 'loading';
  try { S.sections[projectGid] = (await api.asana(`/projects/${projectGid}/sections?opt_fields=name`)).data; } catch { S.sections[projectGid] = 'failed'; } // don't retry on every redraw
  render();
}

// keep the board copies of a task in step with the detail copy
const boardCopies = (gid) => [S.tasks.find((t) => t.gid === gid), ...(S.board?.columns || []).flatMap((c) => c.tasks.filter((t) => t.gid === gid))].filter(Boolean);

// boards, Focus and Priority only show open tasks
function dropTask(gid) {
  S.tasks = S.tasks.filter((x) => x.gid !== gid);
  (S.board?.columns || []).forEach((c) => { c.tasks = c.tasks.filter((x) => x.gid !== gid); });
}

// Like Asana: the tick turns green and the row fades while it saves, then leaves; it stays if the save fails
export async function completeTask(gid) {
  const name = (taskById(gid) || boardCopies(gid)[0])?.name || 'task';
  S.completing.add(gid); render();
  try {
    if (isJira(gid)) await transitionJira(gid, (x) => x.to?.statusCategory?.key === 'done'); // also drops it from S.jira
    else await api.asana(`/tasks/${gid}`, { method: 'PUT', body: JSON.stringify({ data: { completed: true } }) });
    dropTask(gid);
    if (S.taskSel === gid) { if (isJira(gid)) openJira(gid); else if (S.taskDetail?.task) S.taskDetail.task.completed = true; }
    toast(S.taskSel === gid && !isJira(gid) ? `Completed "${name}". Click Completed to reopen it.` : `Completed "${name}"`);
  } catch (e) { toast(`Couldn't complete it: ${clean(e)}`); }
  S.completing.delete(gid); render();
}

// the Completed / Mark complete button in the task panel (also reopens)
export function toggleComplete() {
  const t = S.taskDetail.task;
  return t.completed ? reopenTask(t.gid) : completeTask(t.gid);
}

// ---------- completed tasks: the board's Completed view, to look back and reopen ----------
const DONE_DAYS = 30;
export async function loadDone() {
  const src = S.boardSrc;
  S.done = { src, loading: true, tasks: [] }; render();
  try {
    let tasks;
    if (src === 'jira') {
      const r = await api.jira('/search/jql', { method: 'POST', body: JSON.stringify({ jql: `assignee = currentUser() AND statusCategory = Done AND updated >= -${DONE_DAYS}d ORDER BY updated DESC`, fields: JIRA_FIELDS, maxResults: 100 }) });
      tasks = (r.issues || []).map((i) => ({ ...Sources.jiraTask(S.cfg.jira.site, i), completed: true }));
    } else {
      // completed_since returns open tasks plus those completed since then; keep the completed ones, newest first
      const since = new Date(Date.now() - DONE_DAYS * DAY).toISOString(), me = S.cfg.asana.user?.gid;
      const list = await asanaAll(`${src === 'my' ? `/user_task_lists/${S.utl}` : `/projects/${src}`}/tasks?completed_since=${since}&opt_fields=${TASK_FIELDS},completed,completed_at`, 5);
      tasks = list.filter((t) => t.completed).map((t) => ({ ...t, mine: src === 'my' || t.assignee?.gid === me }))
        .sort((a, b) => (b.completed_at || '').localeCompare(a.completed_at || ''));
    }
    if (S.done.src === src) S.done = { src, loading: false, tasks };
  } catch (e) { toast(clean(e)); if (S.done.src === src) S.done = { src, loading: false, tasks: [] }; }
  render();
}
export function setDoneView(on) {
  S.doneView = on;
  if (on) loadDone(); else render();
}

export async function reopenTask(gid) {
  const name = (S.done?.tasks.find((x) => x.gid === gid) || S.taskDetail?.task)?.name || 'task';
  S.completing.add(gid); render();
  try {
    if (isJira(gid)) await transitionJira(gid, (x) => x.to?.statusCategory?.key !== 'done');
    else await api.asana(`/tasks/${gid}`, { method: 'PUT', body: JSON.stringify({ data: { completed: false } }) });
    if (S.done) S.done.tasks = S.done.tasks.filter((x) => x.gid !== gid);
    if (S.taskDetail?.task?.gid === gid) S.taskDetail.task.completed = false;
    toast(`Reopened "${name}"`);
    if (S.boardSrc !== 'my' && S.boardSrc !== 'jira') loadBoard(S.boardSrc); // back on the open board, in its section
    loadAll(); // and back in My Tasks, Jira, Focus and Priority
  } catch (e) { toast(`Couldn't reopen it: ${clean(e)}`); }
  S.completing.delete(gid); render();
}

export function setSection(pg, sec) {
  const t = S.taskDetail.task;
  const m = t.memberships.find((x) => x.project?.gid === pg), before = m.section;
  m.section = (Array.isArray(S.sections[pg]) ? S.sections[pg] : []).find((x) => x.gid === sec) || { gid: sec };
  if (S.boardSrc === pg) { moveTask(t.gid, sec); return; } // same as dragging the card
  render();
  api.asana(`/sections/${sec}/addTask`, { method: 'POST', body: JSON.stringify({ data: { task: t.gid } }) })
    .then(() => toast(`Moved to ${m.section.name}`))
    .catch((err) => { m.section = before; render(); toast(`Couldn't move it: ${clean(err)}`); });
}

export function setCustomField(fg, opt) {
  const t = S.taskDetail.task;
  const f = t.custom_fields.find((x) => x.gid === fg), before = f.enum_value;
  const setAll = (v) => boardCopies(t.gid).forEach((c) => {
    const cf = (c.custom_fields || []).find((x) => x.gid === fg);
    if (cf) cf.enum_value = v; else (c.custom_fields ||= []).push({ gid: fg, name: f.name, enum_value: v });
  });
  f.enum_value = opt ? f.enum_options.find((o) => o.gid === opt) : null;
  setAll(f.enum_value); render();
  api.asana(`/tasks/${t.gid}`, { method: 'PUT', body: JSON.stringify({ data: { custom_fields: { [fg]: opt } } }) })
    .then(() => toast(`${f.name}: ${f.enum_value?.name || 'None'}`))
    .catch((err) => { f.enum_value = before; setAll(before); render(); toast(`Couldn't change it: ${clean(err)}`); });
}

export async function postComment(text) {
  const gid = S.taskSel, files = [...S.files];
  text = text.trim();
  if (isJira(gid)) {
    if (!text) throw new Error('Write a comment first');
    const r = await api.jira(`/issue/${encodeURIComponent(gid.slice(5))}/comment?expand=renderedBody`, { method: 'POST', body: JSON.stringify({ body: Sources.adf(text) }) });
    if (S.taskDetail?.gid === gid) { S.taskDetail.comments.push({ ...r, plain: text }); render(); }
    toast('Comment posted to Jira');
    return;
  }
  if (!text && !files.length) throw new Error('Write a comment or attach a file first');
  for (const f of files) await api.upload(gid, { name: f.name, type: f.type, base64: f.base64 });
  if (files.length) { text += `${text ? '\n\n' : ''}📎 Attached: ${files.map((f) => f.name).join(', ')}`; S.files = []; loadAttachments(gid); }
  const r = await api.asana(`/tasks/${gid}/stories?opt_fields=type,text,created_at,created_by.name,is_edited`, {
    method: 'POST', body: JSON.stringify({ data: { text } }),
  });
  if (S.taskDetail?.gid === gid) { S.taskDetail.comments.push(r.data); render(); }
  toast('Comment posted to Asana');
}

export async function saveCommentEdit(c, text) {
  text = text.trim();
  if (!text) throw new Error("A comment can't be empty");
  if (text !== c.text) {
    await api.asana(`/stories/${c.gid}`, { method: 'PUT', body: JSON.stringify({ data: { text } }) });
    c.text = text; c.is_edited = true;
  }
  render(); toast('Comment updated in Asana');
}

// ---------- task attachments ----------
async function loadAttachments(gid) {
  S.att[gid] = 'loading';
  try { S.att[gid] = await api.attachments(gid); } catch { S.att[gid] = []; }
  render();
}
export function addFiles(list) {
  for (const file of list) {
    if (file.size > 25 * 1024 * 1024) { toast(`${file.name} is over 25 MB`); continue; }
    const d = new Date(), two = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`; // local time
    const name = !file.name || /^image\.(png|jpe?g)$/i.test(file.name) ? `screenshot-${stamp}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}` : file.name;
    const r = new FileReader();
    r.onload = () => {
      const url = r.result;
      S.files = [...S.files, { name, type: file.type, size: file.size, base64: url.slice(url.indexOf(',') + 1), preview: file.type.startsWith('image/') ? url : '' }];
      render();
    };
    r.readAsDataURL(file);
  }
}

// ---------- Jira (issues assigned to me, shown as tasks) ----------
const JIRA_FIELDS = ['summary', 'status', 'duedate', 'updated', 'project', 'assignee', 'priority'];
async function loadJira() {
  if (!S.cfg.jira.connected) { S.jira = []; return; }
  let out = [], nextPageToken;
  for (let i = 0; i < 5; i++) { // ponytail: first 500 open issues; raise if someone has more
    const r = await api.jira('/search/jql', { method: 'POST', body: JSON.stringify({ jql: 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC', fields: JIRA_FIELDS, maxResults: 100, nextPageToken }) });
    out = out.concat(r.issues || []);
    nextPageToken = r.nextPageToken;
    if (!nextPageToken || r.isLast) break;
  }
  S.jira = out.map((i) => Sources.jiraTask(S.cfg.jira.site, i));
  S.jiraLoaded = true;
}

// one column per status, in workflow order: to do, in progress, then done
const CAT_ORDER = { new: 0, indeterminate: 1, done: 2 };
export function jiraColumns() {
  const cols = new Map();
  for (const t of S.jira) {
    if (!cols.has(t.status)) cols.set(t.status, { gid: t.status, name: t.status, cat: CAT_ORDER[t.statusCat] ?? 1, tasks: [] });
    cols.get(t.status).tasks.push(t);
  }
  return [...cols.values()].sort((a, b) => a.cat - b.cat || a.name.localeCompare(b.name));
}

export async function openJira(gid) {
  S.taskSel = gid; S.files = []; S.taskDetail = { gid, loading: true };
  render();
  const k = gid.slice(5);
  try {
    const [issue, c, tr] = await Promise.all([
      api.jira(`/issue/${encodeURIComponent(k)}?fields=${JIRA_FIELDS},description,issuetype,reporter&expand=renderedFields`),
      api.jira(`/issue/${encodeURIComponent(k)}/comment?orderBy=-created&maxResults=50&expand=renderedBody`),
      api.jira(`/issue/${encodeURIComponent(k)}/transitions`),
    ]);
    if (S.taskSel === gid) S.taskDetail = { gid, jira: true, issue, task: Sources.jiraTask(S.cfg.jira.site, issue), comments: c.comments.reverse(), transitions: tr.transitions };
  } catch (e) { if (S.taskSel === gid) S.taskDetail = { gid, error: clean(e) }; }
  render();
}

// Jira renders rich text to HTML; show it as plain text with its line breaks
export function htmlLines(h) {
  const d = new DOMParser().parseFromString(h || '', 'text/html');
  d.querySelectorAll('br').forEach((b) => b.replaceWith('\n'));
  d.querySelectorAll('p,div,li,h1,h2,h3,h4,h5,h6,tr,pre,blockquote').forEach((b) => b.append('\n'));
  return d.body.textContent.replace(/\n{3,}/g, '\n\n').trim();
}

// drag to a column, or pick in the detail: Jira only allows the transitions its workflow offers
export async function transitionJira(gid, pick) {
  const k = gid.slice(5), t = S.jira.find((x) => x.gid === gid);
  const { transitions } = await api.jira(`/issue/${encodeURIComponent(k)}/transitions`);
  const tr = transitions.find(pick);
  if (!tr) throw new Error(`Jira's workflow has no move from ${t?.status || 'here'} to that status`);
  await api.jira(`/issue/${encodeURIComponent(k)}/transitions`, { method: 'POST', body: JSON.stringify({ transition: { id: tr.id } }) });
  if (tr.to?.statusCategory?.key === 'done') S.jira = S.jira.filter((x) => x.gid !== gid); // boards only show open issues
  else if (t) { t.status = tr.to?.name || t.status; t.statusCat = tr.to?.statusCategory?.key || t.statusCat; }
  return tr.to?.name || tr.name;
}

async function moveJira(gid, status) {
  const t = S.jira.find((x) => x.gid === gid);
  if (!t || t.status === status) return;
  try {
    toast(`Moved to ${await transitionJira(gid, (x) => x.to?.name === status)}`);
    if (S.taskSel === gid) openJira(gid);
  } catch (err) { toast(`Couldn't move it: ${clean(err)}`); }
  render();
}

export function pickJiraTransition(id) {
  const gid = S.taskDetail.gid;
  transitionJira(gid, (x) => x.id === id).then((name) => { toast(`Moved to ${name}`); openJira(gid); })
    .catch((err) => { toast(`Couldn't move it: ${clean(err)}`); render(); });
}

// ---------- Everhour timer ----------
// Asana tasks are known to Everhour as "as:<asana gid>"
export const timerGid = () => (S.timer?.task?.id?.startsWith('as:') ? S.timer.task.id.slice(3) : null);
// Everhour's clock = time already logged on the task today (`today`, excludes the running session)
// + the running session (`duration`), counting on from when we fetched it.
export const elapsed = () => (S.timer ? (S.timer.today || 0) + (S.timer.duration || 0) + Math.floor((Date.now() - S.timer.at) / 1000) : 0);
export const fmtClock = (s) => [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, '0')).join(':');
export const fmtDur = (s) => { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`; };
const ehError = (e) => (clean(e) === 'NOT_IN_EVERHOUR' ? "This task isn't in Everhour yet. Connect its Asana project in Everhour first." : clean(e));

async function loadTimer() {
  if (!S.cfg.everhour?.connected) { S.timer = null; return; }
  const t = await api.everhour('/timers/current');
  S.timer = t?.status === 'active' ? { ...t, at: Date.now() } : null;
}

async function loadTaskTime(gid) {
  if (!S.cfg.everhour?.connected) return;
  try { S.ehTime[gid] = (await api.everhour(`/tasks/as:${gid}`)).time?.total || 0; } catch { S.ehTime[gid] = null; }
  render();
}

export async function startTimer(gid) {
  try { S.timer = { ...(await api.everhour('/timers', { method: 'POST', body: JSON.stringify({ task: `as:${gid}` }) })), at: Date.now() }; }
  catch (e) { throw new Error(ehError(e)); }
  render();
}

export async function stopTimer() {
  const gid = timerGid();
  try { await api.everhour('/timers/current', { method: 'DELETE' }); } catch (err) { toast(ehError(err)); return; }
  S.timer = null; render();
  if (gid) loadTaskTime(gid);
  toast('Timer stopped, time saved to Everhour');
}

// every typed word must appear in the task name or its project names (any order, any case)
export function matchesQuery(t, q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hay = `${t.name} ${(t.projects || []).map((p) => p.name).join(' ')}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

// ---------- calendar ----------
export const evStart = (e) => new Date(e.start.dateTime || e.start.date + 'T00:00:00');
export const evEnd = (e) => new Date(e.end.dateTime || e.end.date + 'T00:00:00');
export const declined = (e) => e.attendees?.some((a) => a.self && a.responseStatus === 'declined');
// events hidden in Workmate Desk (by single event or whole recurring series); Google Calendar is never changed
export const isHiddenEv = (e) => S.hiddenEv.ids.includes(e.id) || (!!e.recurringEventId && S.hiddenEv.series.includes(e.recurringEventId));
export function setHidden(patch, msg) {
  S.hiddenEv = { ...S.hiddenEv, ...patch };
  store.set('hiddenEvents', S.hiddenEv);
  if (!S.showHidden) S.calItem = null;
  render(); toast(msg);
}

export function calGrid(month) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const lead = (first.getDay() + 6) % 7; // Monday first
  return Array.from({ length: 42 }, (_, i) => new Date(first.getFullYear(), first.getMonth(), 1 - lead + i));
}

function calRange() {
  const g = calGrid(S.calMonth);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const from = new Date(Math.min(g[0], today));
  const to = new Date(Math.max(+g[41] + DAY, +today + 3 * DAY));
  return [from, to];
}

async function loadEvents() {
  const g = primaryGoogle();
  if (!g) { S.events = []; return; }
  const [from, to] = calRange();
  const r = await api.mail(g.id, `${GCAL}?singleEvents=true&orderBy=startTime&maxResults=250&timeMin=${from.toISOString()}&timeMax=${to.toISOString()}`);
  S.events = (r.items || []).filter((e) => e.status !== 'cancelled');
}

export async function setCalMonth(month, day) {
  S.calMonth = month; if (day) S.calDay = day;
  render();
  await loadEvents().catch((e) => toast(clean(e)));
  render();
}

export function itemsByDay() {
  const map = new Map();
  const add = (k, it) => { if (!map.has(k)) map.set(k, []); map.get(k).push(it); };
  for (const e of S.events) {
    if (!S.showRoutine && e.recurringEventId) continue; // routine = instance of a recurring series
    if (!S.showHidden && isHiddenEv(e)) continue; // hidden by you in Workmate Desk only
    const allDay = !!e.start.date;
    if (allDay) for (let d = evStart(e); d < evEnd(e); d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) add(key(d), { kind: 'event', id: e.id, e, allDay, sort: -1 });
    else add(key(evStart(e)), { kind: 'event', id: e.id, e, allDay, sort: +evStart(e) });
  }
  for (const t of allTasks()) { const d = Urgency.dueDate(t); if (d) add(key(d), { kind: 'task', id: t.gid, t, sort: t.due_at ? +d : Infinity }); }
  map.forEach((v) => v.sort((a, b) => a.sort - b.sort));
  return map;
}

// ---------- urgency, linking, AI ----------
export const aiKey = (m) => `${m.key}:${m.id}`; // account + thread + newest message: a new reply means a fresh read
export const linkedTasks = (m) => (S.links[m.key] || []).map(taskById).filter(Boolean);

function relatedTasks(m) {
  const out = new Map();
  linkedTasks(m).forEach((t) => out.set(t.gid, t));
  (S.ai[aiKey(m)]?.suggestions || []).filter((s) => s.confidence === 'high').forEach((s) => { const t = taskById(s.task_gid); if (t) out.set(t.gid, t); });
  if (Urgency.isAsanaNotification(m.from)) Urgency.matchTasks(m, S.tasks).forEach((t) => out.set(t.gid, t));
  return [...out.values()];
}

// emails per task gid (linked or related), rebuilt by rescore: matching every task against every email per redraw is too slow
let mailsByTask = new Map();
export const threadsForTask = (gid) => mailsByTask.get(gid) || [];

// call after emails, links, AI reads, urgency rules or tasks change
export function rescore() {
  const now = new Date();
  const soon = new Set();
  for (const e of S.events) {
    const st = evStart(e);
    if (st > now && st - now < DAY) (e.attendees || []).forEach((a) => !a.self && soon.add(a.email.toLowerCase()));
  }
  const byTask = new Map();
  for (const m of S.emails) {
    const related = relatedTasks(m);
    const auto = Urgency.scoreEmail(m, { linkedTasks: related, meetingSoonWith: soon, ai: S.ai[aiKey(m)], now });
    m.u = Urgency.applyOverride(auto, S.urg.threads[m.key], S.urg.senders[m.fromAddr]);
    for (const gid of new Set([...(S.links[m.key] || []), ...related.map((t) => t.gid)])) byTask.set(gid, [...(byTask.get(gid) || []), m]);
  }
  mailsByTask = byTask;
}

const signalGids = () => new Set([...Object.values(S.links).flat(), ...mailsByTask.keys()]);

// tasks worth attention now (Focus pane, Priority tab, widget), most pressing first
export function rankedTasks(maxRank = 9) {
  const linked = signalGids(), now = new Date(), far = 8.64e15;
  return allTasks().map((t) => ({ t, s: Urgency.taskSignal(t, linked, now, S.urg.tasks?.[t.gid]), due: +(Urgency.dueDate(t) || far) }))
    .filter((x) => maxRank >= 9 || (x.s.signal && x.s.rank <= maxRank))
    .sort((a, b) => a.s.rank - b.s.rank || a.due - b.due);
}
export const attentionMail = () => heads(S.emails).filter((m) => m.u && m.u.level !== 'normal' && !isNoise(m)).sort((a, b) => b.u.score - a.u.score);

export async function setLinks(k, gids) {
  S.links = await api.setLinks(k, gids);
  rescore(); render();
}

export async function setUrgency(kind, k, level) {
  S.urg = await api.setUrgency(kind, k, level);
  rescore(); render();
}

export async function analyze(email, force) {
  const k = aiKey(email);
  if (!S.cfg.ai.connected || S.aiPending.has(k) || (!force && S.ai[k])) return;
  S.aiPending.add(k); delete S.aiErr[k];
  render();
  try {
    const body = await loadBody(email);
    // ponytail: AI sees the 150 most time-relevant tasks, not all of them, to keep each call small
    const far = 8.64e15;
    const aiTasks = allTasks().sort((a, b) => (Urgency.dueDate(a) || far) - (Urgency.dueDate(b) || far)).slice(0, 150);
    S.ai[k] = await api.analyze({
      email: { from: email.from, date: email.date.toString(), subject: email.subject, body: body.text },
      tasks: aiTasks, today: new Date().toDateString(), cacheKey: k, force: !!force,
    });
  } catch (e) { S.aiErr[k] = clean(e); }
  S.aiPending.delete(k);
  rescore(); render();
}

// AI pre-reads the newest unread emails so urgency is known before you open them.
function backgroundAnalyze() {
  if (!S.cfg.ai.connected) return;
  const todo = heads(S.emails).filter((m) => m.labelIds.includes('UNREAD') && !S.ai[aiKey(m)] && !isNoise(m)
    && !m.labelIds.some((l) => /CATEGORY_(PROMOTIONS|SOCIAL|FORUMS)/.test(l))).slice(0, 8);
  pool(todo, S.cfg.ai.cli ? 1 : 2, (m) => analyze(m)); // one local AI process at a time keeps the PC light
}

// leave Settings for the tab you opened it from (first-run setup lands on Mail)
export function leaveSetup() {
  S.view = S.backTo || 'mail'; S.fromSettings = false;
  render(); loadAll();
}

export async function setMuted(list) { S.muted = await api.setFilters(list); render(); }

// ---------- notices (Windows notifications) ----------
function notify(title, body, onClick) {
  if (store.get('notify') === false) return;
  const n = new Notification(title, { body });
  n.onclick = () => { api.showWindow(); onClick(); };
}

// After each refresh: tasks and Jira issues newly assigned to me, and urgent unread mail not announced before.
// The first run of each only records what exists, so you aren't flooded on day one.
function noticeNew(storeKey, list, label) {
  const prev = store.get(storeKey);
  if (prev) {
    const seen = new Set(prev), fresh = list.filter((t) => !seen.has(t.gid));
    if (fresh.length === 1) notify(`New ${label} for you`, fresh[0].name, () => gotoTask(fresh[0].gid));
    else if (fresh.length > 1) notify(`${fresh.length} new ${label}s for you`, fresh.slice(0, 3).map((t) => t.name).join('\n'), showTasks);
  }
  store.set(storeKey, list.map((t) => t.gid));
}
function checkNotices() {
  if (S.tasksLoaded) noticeNew('seenTasks', S.tasks, 'Asana task');
  if (S.jiraLoaded) noticeNew('seenJira', S.jira, 'Jira issue');
  const first = store.get('seenUrgent') === null;
  const told = new Set(store.get('seenUrgent') || []);
  const urgent = heads(S.emails).filter((m) => m.u?.level === 'urgent' && m.labelIds.includes('UNREAD') && !isNoise(m) && !told.has(m.key));
  if (!first) for (const m of urgent.slice(0, 3)) notify(`Urgent: ${m.fromName}`, m.subject, () => gotoMail(m.key));
  store.set('seenUrgent', [...told, ...urgent.map((m) => m.key)].slice(-500));
}

// ---------- load everything ----------
export async function loadAll() {
  if (S.loading) return;
  S.loading = true; S.lastLoad = Date.now(); render();
  const jobs = [loadEmails(), loadEvents(), loadTasks(), loadJira(), loadTimer(), S.cfg.salesforce.connected && S.cases.loaded ? loadCases() : null];
  (await Promise.allSettled(jobs)).forEach((r) => r.status === 'rejected' && toast(clean(r.reason)));
  S.loading = false;
  rescore(); render();
  // Tasks opened before boards loaded fell back to My Tasks: move to the real home board unless you picked one
  if (S.view === 'tasks' && S.boardSrc === 'my' && !S.pickedBoard && homeBoard() !== 'my') loadBoard(homeBoard());
  checkNotices();
  backgroundAnalyze();
}

// ---------- Salesforce Cases ----------
const sfq = (soql) => api.sf(`/query?q=${encodeURIComponent(soql)}`);
const CASE_FIELDS = 'Id, CaseNumber, Subject, Status, Priority, IsClosed, OwnerId, Owner.Name, Account.Name, Contact.Name, LastModifiedDate';
export const caseUrl = (id) => `${S.cfg.salesforce.instanceUrl}/lightning/r/Case/${id}/view`;
const later = (fn, ms = 350) => { let t; return () => { clearTimeout(t); t = setTimeout(fn, ms); }; };

export async function loadCases() {
  const c = S.cases, seq = (c.seq = (c.seq || 0) + 1);
  const where = [];
  if (c.scope === 'mine') where.push(`OwnerId = '${Sources.soql(S.cfg.salesforce.user?.id || '')}'`);
  if (c.scope !== 'all') where.push('IsClosed = false');
  const q = c.q.trim();
  if (q) where.push(`(Subject LIKE '%${Sources.soqlLike(q)}%' OR CaseNumber LIKE '%${Sources.soqlLike(q)}%')`);
  c.loading = true; render();
  try {
    const r = await sfq(`SELECT ${CASE_FIELDS} FROM Case${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY LastModifiedDate DESC LIMIT 200`);
    if (seq !== c.seq) return; // a newer search is on its way
    c.list = r.records; c.error = '';
  } catch (e) { if (seq !== c.seq) return; c.error = clean(e); }
  c.loading = false; c.loaded = true;
  render();
}
export const searchCasesSoon = later(loadCases);

// Status and Priority choices are set up per org, so read them from Salesforce once
export async function caseMeta() {
  if (!S.cases.meta) {
    const d = await api.sf('/sobjects/Case/describe');
    const values = (n) => d.fields.find((f) => f.name === n)?.picklistValues || [];
    const pick = (n) => values(n).filter((v) => v.active).map((v) => v.value);
    S.cases.meta = { status: pick('Status'), priority: pick('Priority'), defPriority: values('Priority').find((v) => v.defaultValue)?.value || '' };
  }
  return S.cases.meta;
}

export async function openCase(id) {
  if (!Sources.sfId(id)) return;
  const c = S.cases;
  c.sel = id; c.form = null; c.ownerQ = ''; c.owners = []; c.detail = { id, loading: true };
  render();
  try {
    const [rec, com] = await Promise.all([
      sfq(`SELECT ${CASE_FIELDS}, Description, Type, ContactEmail FROM Case WHERE Id = '${id}'`),
      sfq(`SELECT Id, CommentBody, CreatedDate, CreatedBy.Name, IsPublished FROM CaseComment WHERE ParentId = '${id}' ORDER BY CreatedDate ASC LIMIT 200`),
      caseMeta(),
    ]);
    if (!rec.records.length) throw new Error('This case no longer exists, or you lost access to it');
    if (c.sel === id) c.detail = { id, rec: rec.records[0], comments: com.records };
  } catch (e) { if (c.sel === id) c.detail = { id, error: clean(e) }; }
  render();
}

export async function patchCase(fields, msg) {
  const id = S.cases.detail.id;
  await api.sf(`/sobjects/Case/${id}`, { method: 'PATCH', body: JSON.stringify(fields) });
  toast(msg);
  openCase(id); loadCases();
}

async function searchOwners() {
  const c = S.cases, q = c.ownerQ.trim();
  const r = q ? await sfq(`SELECT Id, Name FROM User WHERE IsActive = true AND UserType = 'Standard' AND Name LIKE '%${Sources.soqlLike(q)}%' ORDER BY Name LIMIT 8`).catch((e) => { toast(clean(e)); return { records: [] }; }) : { records: [] };
  if (q !== c.ownerQ.trim()) return;
  c.owners = r.records;
  render();
}
export const searchOwnersSoon = later(searchOwners, 300);

export async function createCase() {
  const f = S.cases.form;
  if (!f.Subject.trim()) throw new Error('Give the case a subject');
  const r = await api.sf('/sobjects/Case', { method: 'POST', body: JSON.stringify({ Subject: f.Subject.trim(), Description: f.Description, Priority: f.Priority || undefined }) });
  S.cases.form = null;
  toast('Case created in Salesforce');
  loadCases(); openCase(r.id);
}

export async function commentCase(text) {
  const id = S.cases.detail.id;
  text = text.trim();
  if (!text) throw new Error('Write a comment first');
  await api.sf('/sobjects/CaseComment', { method: 'POST', body: JSON.stringify({ ParentId: id, CommentBody: text }) });
  toast('Comment posted to Salesforce');
  openCase(id);
}

export async function caseFromMail(m) {
  let meta;
  try { meta = await caseMeta(); } catch (e) { toast(clean(e)); return; }
  const urgent = m.u?.level === 'urgent' && meta.priority.find((p) => /critical|urgent|high/i.test(p));
  S.cases.form = {
    Subject: baseSubject(m), fromMail: m.subject, Priority: urgent || meta.defPriority,
    Description: mailNotes(m, `Received: ${m.date.toLocaleString()} in ${m.mailbox}`),
  };
  S.view = 'cases'; render();
  if (!S.cases.loaded) loadCases();
}

export function showCases() {
  S.view = 'cases';
  if (!S.cases.loaded && !S.cases.loading) loadCases();
  render();
}

// ---------- appearance ----------
export function applyTheme() {
  const t = S.ui.theme || { bg: 'aurora', dim: 35 };
  document.documentElement.dataset.bg = t.bg === 'picture' && !S.pic ? 'aurora' : t.bg;
  document.documentElement.style.setProperty('--dim', String((t.dim ?? 35) / 100));
  const wp = document.querySelector('.wallpaper');
  if (wp) wp.style.backgroundImage = t.bg === 'picture' && S.pic ? `url("${S.pic}")` : '';
}
export async function setTheme(patch) { S.ui = await api.setTheme(patch); applyTheme(); render(); }

// ---------- start-up ----------
export async function boot() {
  [S.cfg, S.links, S.urg, S.muted, S.pic] = await Promise.all([api.config(), api.links(), api.urgency(), api.filters(), api.wallpaper()]);
  S.ui = S.cfg.ui;
  S.mailDays = store.get('mailDays') ?? 14;
  S.mailMax = store.get('mailMax') ?? 100;
  S.teamView = store.get('teamView') === true;
  S.showRoutine = store.get('showRoutine') ?? true;
  S.hiddenEv = store.get('hiddenEvents') || { ids: [], series: [] };
  S.defaultBoard = store.get('defaultBoard') || null;
  S.acctFilter = store.get('acctFilter') || '';
  if (!acctOf(S.acctFilter)) S.acctFilter = '';
  // urgent-mail notices recorded before multi-account used bare Gmail thread ids
  const seen = store.get('seenUrgent'), g = primaryGoogle();
  if (g && seen?.some((k) => !k.includes('|'))) store.set('seenUrgent', seen.map((k) => (k.includes('|') ? k : Sources.mailKey(g.id, k))));
  applyTheme();
  document.documentElement.dataset.os = typeof api.platform === 'string' ? api.platform : 'win32';
  api.onUi((ui) => { S.ui = ui; render(); });
  api.onLinks((links) => { S.links = links; rescore(); render(); });
  api.onTimerChanged(() => loadTimer().then(render).catch(() => {}));
  // the Command Palette dock asked to open a task (or just Workmate Desk)
  api.onOpenTask((gid) => { if (gid) gotoTask(gid); });
  api.onCloseRequest(() => { S.closeAsk = true; render(); });
  S.view = S.cfg.accounts.length ? 'mail' : 'setup';
  render();
  if (S.cfg.accounts.length) loadAll();
  // refresh only while the window is visible; catch up when it comes back
  const due = () => S.cfg.accounts.length && S.view !== 'setup' && !document.hidden && Date.now() - S.lastLoad > 3 * 60 * 1000;
  setInterval(() => { if (due()) loadAll(); }, 60 * 1000);
  document.addEventListener('visibilitychange', () => {
    if (due()) loadAll();
    // timer changes made elsewhere (Everhour web, the dock, Claude Code): re-read when the window comes back
    if (!document.hidden && S.cfg?.everhour?.connected) loadTimer().then(render).catch(() => {});
  });
  for (const n of ['w-list', 'w-focus', 'w-task', 'w-cal']) { const v = store.get(`size--${n}`); if (v) document.documentElement.style.setProperty(`--${n}`, v); }
}

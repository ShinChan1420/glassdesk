// Gmail and Outlook, one class each: how a mailbox lists its threads, reads one conversation, marks it read and reads
// its calendar. Mail and calendar code ask mailboxFor(account) and never which provider an account is.
//
//   Mailbox            abstract
//     GmailMailbox     Gmail and Google Calendar (through the Gmail and Calendar APIs)
//     OutlookMailbox   Outlook mail and calendars (through Microsoft Graph)
import Sources from '../models/sources';
import { api, decodeEntities, pool, DAY } from '../models/core';
import { GMAIL, GRAPH, GCAL } from '../api/endpoints';

const base64UrlToBase64 = (base64Url) => base64Url.replace(/-/g, '+').replace(/_/g, '/');
export const base64ToBytes = (base64Text) => Uint8Array.from(atob(base64UrlToBase64(base64Text)), (character) => character.charCodeAt(0));
const decodePart = (base64Text) => new TextDecoder().decode(base64ToBytes(base64Text));
const partHeader = (part, headerName) => part?.headers?.find((header) => header.name.toLowerCase() === headerName.toLowerCase())?.value || '';
const stripAngleBrackets = (text) => (text || '').replace(/[<>]/g, '');

const PICTURE_TYPE_BY_EXTENSION = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' };
// some mailers label pictures application/octet-stream; the file name still says what they are
const pictureType = (contentType, fileName) => (/^image\/(png|jpe?g|gif|webp|bmp)$/i.test(contentType || '')
  ? contentType
  : PICTURE_TYPE_BY_EXTENSION[(fileName.match(/\.(\w+)$/) || [])[1]?.toLowerCase()] || '');

// Gmail answers {data}, Graph answers {contentBytes, contentId}
export const fetchAttachment = async (account, attachment) => {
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

// Each account fetches up to `want` threads not in `known` (mail keys), newest first. `cursor` '' = first page.
// next: where to resume ('' or a page token / Graph nextLink), or null when that inbox is exhausted.
// If we stop part-way through a page, we resume from that same page; `known` skips what we already have.
async function fetchGmail(account, { want, cursor, known, mailDays }) {
  const query = encodeURIComponent('in:inbox' + (mailDays ? ` newer_than:${mailDays}d` : ''));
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
  const meta = await pool(picked, 8, (message) => api.mail(account.id, `${GMAIL}/messages/${message.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=List-Unsubscribe`));
  return { emails: meta.map((message) => Sources.gmailEmail(account, message, decodeEntities)), next };
}

const OUTLOOK_FIELDS = 'id,conversationId,from,subject,receivedDateTime,bodyPreview,isRead,importance,flag,inferenceClassification,webLink';
async function fetchOutlook(account, { want, cursor, known, mailDays }) {
  const since = mailDays ? `&$filter=receivedDateTime ge ${new Date(Date.now() - mailDays * DAY).toISOString()}` : '';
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

async function googleEvents(account, from, to) {
  const response = await api.mail(account.id, `${GCAL}?singleEvents=true&orderBy=startTime&maxResults=250&timeMin=${from.toISOString()}&timeMax=${to.toISOString()}`);
  return (response.items || []).map((calendarEvent) => ({ ...calendarEvent, provider: 'google', accountId: account.id }));
}
// Graph expands recurring series in calendarView; times come back in UTC, as asked, and pages are followed to 500 events
async function outlookEvents(account, from, to) {
  const select = 'id,subject,bodyPreview,start,end,isAllDay,isCancelled,location,attendees,organizer,responseStatus,seriesMasterId,webLink,onlineMeeting';
  const options = { headers: { Prefer: 'outlook.timezone="UTC"' } };
  const events = [];
  for (let url = `${GRAPH}/calendarView?startDateTime=${from.toISOString()}&endDateTime=${to.toISOString()}&$top=250&$orderby=start/dateTime&$select=${select}`; url && events.length < 500;) {
    const page = await api.mail(account.id, url, options);
    events.push(...(page.value || []).map((event) => Sources.outlookEvent(account, event)));
    url = page['@odata.nextLink'] || null;
  }
  return events;
}

const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

class Mailbox {
  constructor() { if (new.target === Mailbox) throw new TypeError('Mailbox is abstract: extend it'); }
  get provider() { throw new Error(`${this.constructor.name}: provider isn't set`); }
  // up to `want` threads not in `known`, newest first, from `cursor` ('' = first page) -> { emails, next }
  async list() { throw new Error(`${this.constructor.name}: list() isn't implemented`); }
  // the whole conversation, oldest first
  async thread() { throw new Error(`${this.constructor.name}: thread() isn't implemented`); }
  // marks the whole conversation read in its own mailbox
  async markRead() { throw new Error(`${this.constructor.name}: markRead() isn't implemented`); }
  // the calendar's events between two dates
  async events() { throw new Error(`${this.constructor.name}: events() isn't implemented`); }
}

class GmailMailbox extends Mailbox {
  get provider() { return 'google'; }
  list(account, options) { return fetchGmail(account, options); }
  thread(email) { return gmailThread(email); }
  markRead(email) { return api.mail(email.accountId, `${GMAIL}/threads/${email.threadId}/modify`, json('POST', { removeLabelIds: ['UNREAD'] })); }
  events(account, from, to) { return googleEvents(account, from, to); }
}

class OutlookMailbox extends Mailbox {
  get provider() { return 'microsoft'; }
  list(account, options) { return fetchOutlook(account, options); }
  thread(email) { return outlookThread(email); }
  async markRead(email) {
    const response = await api.mail(email.accountId, `${GRAPH}/messages?$filter=conversationId eq ${odataString(email.threadId)} and isRead eq false&$select=id&$top=50`);
    await Promise.all((response.value || []).map((message) => api.mail(email.accountId, `${GRAPH}/messages/${encodeURIComponent(message.id)}`, json('PATCH', { isRead: true }))));
  }
  events(account, from, to) { return outlookEvents(account, from, to); }
}

const MAILBOXES = Object.fromEntries([new GmailMailbox(), new OutlookMailbox()].map((mailbox) => [mailbox.provider, mailbox]));
// the mailbox for an account or an email (both carry `provider`)
export const mailboxFor = (owner) => MAILBOXES[owner?.provider] || (() => { throw new Error(`Unknown mail provider ${owner?.provider}`); })();
export { Mailbox, GmailMailbox, OutlookMailbox };

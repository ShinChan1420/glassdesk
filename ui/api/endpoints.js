// API addresses shared by mail, calendar and the rest
export const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
export const GRAPH = 'https://graph.microsoft.com/v1.0/me';
export const GCAL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
export const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character])); // only for the email iframe document

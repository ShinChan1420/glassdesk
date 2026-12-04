// Salesforce Cases: lists, details, editing and new cases from email.
// Split out of data.js by feature; functions still change `state` and then call render() (see core.js).
/* eslint-disable no-unused-vars */
import Urgency from '../models/urgency';
import Sources from '../models/sources';
import { codeOn, loadCode } from './code';
import { loadMilestones } from '../models/milestones';
import { state, api, render, latest, toast, store, loadStore, errorText, decodeEntities, htmlToText, hue, initials, pool, DAY, key, allTasks, taskById, isJira, accountOf, primaryGoogle, providerName } from '../models/core';
import { GMAIL, GRAPH, GCAL, escapeHtml } from '../api/endpoints';
import { baseSubject, mailNotes } from './mail';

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
  const isNewest = latest('caseDetail'); // a newer open of any item, or this one again, wins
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
    if (isNewest()) cases.detail = { id, rec: caseResult.records[0], comments: commentsResult.records };
  } catch (error) { if (isNewest()) cases.detail = { id, error: errorText(error) }; }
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

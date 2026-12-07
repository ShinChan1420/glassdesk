// Every screen of the app, rendered with the sample data from ui/api/devApi.js. On each one, every element is
// checked (named for screen readers, no missing values shown, unique ids) and every control is used once
// (clicked, toggled, typed into or changed) to prove it runs without an error.
import { format } from 'node:util';
import { render, act, waitFor, fireEvent } from '@testing-library/react/pure'; // pure: the app stays mounted across tests
import { computeAccessibleName } from 'dom-accessibility-api';
import App from '../../ui/views/App';
import { SECTIONS } from '../../ui/views/Setup';
import { state, key } from '../../ui/models/core';
import { openMail, showTasks, gotoTask, visibleEmails } from '../../ui/controllers/data';
import { showCode, openCodeItem } from '../../ui/controllers/code';

jest.setTimeout(300000);

const CONTROLS = 'button, a[href], [role="button"], [role="tab"], [role="checkbox"], [role="switch"], input:not([type="hidden"]), select, textarea, summary';
const MISSING_VALUE = /\b(undefined|NaN)\b|\[object Object\]/;
const CODE_ERROR = /is not a function|Cannot (read|set) propert|is not iterable|is not defined|\bundefined\b|\bNaN\b|\[object Object\]/;
const TYPED = { number: '3', date: '2026-12-08', time: '09:30', 'datetime-local': '2026-12-08T09:30', range: '50', color: '#336699', email: 'sam@example.com', url: 'https://example.com' };

const SCREENS = [
  ['Priority', () => { state.view = 'priority'; }],
  ['Mail', () => { state.view = 'mail'; }],
  ['Mail with an email open', () => { state.view = 'mail'; openMail(visibleEmails().list[0].key); }],
  ['Calendar', () => { state.view = 'calendar'; }],
  ['Calendar with an event open', () => { state.view = 'calendar'; state.calendarDay = key(new Date()); state.calendarItem = { kind: 'event', id: 'e1' }; }],
  ['Tasks', () => showTasks()],
  ['Tasks with a task open', () => gotoTask('t1')],
  ['Code', () => showCode()],
  ['Code with a pull request open', () => { showCode(); return openCodeItem(state.code.items[0].id); }],
  ...SECTIONS.map(([tab, label]) => [`Settings: ${label}`, () => { state.view = 'setup'; state.fromSettings = true; state.setupTab = tab; }]),
  ['First-run setup', () => { state.view = 'setup'; state.fromSettings = false; }],
  ['Desktop widget', () => { state.view = 'mail'; state.ui = { ...state.ui, widget: true }; }],
  ['Close dialog', () => { state.view = 'mail'; state.closeAsk = true; }],
];

const errors = [];
const settle = async () => { for (let round = 0; round < 3; round++) await act(() => new Promise((resolve) => setTimeout(resolve, 0))); };
let baseline;

beforeAll(async () => {
  jest.spyOn(console, 'error').mockImplementation((...parts) => { const text = format(...parts); if (!text.includes('not wrapped in act')) errors.push(text.split('\n')[0]); });
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  process.on('unhandledRejection', (reason) => errors.push(`Unhandled error: ${reason?.message || reason}`));
  render(<App />);
  await waitFor(() => { if (!state.config || state.loading || !state.emails.length || !state.tasks.length) throw new Error('still loading'); }, { timeout: 15000 });
  await settle();
  baseline = { ...state };
});

// every visit starts from the state right after start-up, so one control's change can't break the next screen
async function show(go) {
  await act(async () => { Object.assign(state, baseline); await go(); });
  await settle();
}

const describeElement = (element) => {
  const text = (element.textContent || element.getAttribute('placeholder') || element.getAttribute('title') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  return `<${element.tagName.toLowerCase()}${typeof element.className === 'string' && element.className ? ` class="${element.className}"` : ''}> "${text}"`;
};

function checkElements() {
  const problems = [];
  const body = document.body;
  if (body.textContent.includes('Something went wrong on this screen')) problems.push(`the screen crashed: ${body.querySelector('.empty.big .muted')?.textContent}`);
  for (const control of body.querySelectorAll(CONTROLS)) if (!computeAccessibleName(control).trim()) problems.push(`${describeElement(control)} has no name a screen reader can say`);
  for (const image of body.querySelectorAll('img:not([alt])')) problems.push(`${describeElement(image)} has no alt text`);
  const ids = [...body.querySelectorAll('[id]')].map((element) => element.id);
  for (const id of new Set(ids.filter((id, index) => ids.indexOf(id) !== index))) problems.push(`id "${id}" is used more than once`);
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if (MISSING_VALUE.test(node.textContent)) problems.push(`shows a missing value: "${node.textContent.trim().slice(0, 60)}"`);
  for (const attribute of ['title', 'aria-label', 'placeholder', 'alt']) {
    for (const element of body.querySelectorAll(`[${attribute}]`)) if (MISSING_VALUE.test(element.getAttribute(attribute))) problems.push(`${describeElement(element)} ${attribute} shows a missing value: "${element.getAttribute(attribute)}"`);
  }
  return problems;
}

function use(control) {
  if (control.matches('select')) return fireEvent.change(control, { target: { value: control.options[control.options.length - 1]?.value ?? '' } });
  if (control.matches('textarea') || (control.matches('input') && !['checkbox', 'radio', 'file', 'button', 'submit'].includes(control.type))) {
    return fireEvent.change(control, { target: { value: TYPED[control.type] ?? 'Sample' } });
  }
  return fireEvent.click(control);
}

describe.each(SCREENS)('%s', (_name, go) => {
  test('every element is named, shows real values and has a unique id', async () => {
    errors.length = 0;
    await show(go);
    expect(document.body.querySelectorAll(CONTROLS).length).toBeGreaterThan(0);
    expect([...checkElements(), ...errors]).toEqual([]);
  });

  test('every control can be used without an error', async () => {
    await show(go);
    const count = document.body.querySelectorAll(CONTROLS).length;
    expect(count).toBeGreaterThan(0);
    const problems = [];
    for (let index = 0; index < count; index++) {
      await show(go);
      const control = document.body.querySelectorAll(CONTROLS)[index];
      if (!control || control.disabled) continue;
      const label = describeElement(control);
      errors.length = 0; state.toast = '';
      try {
        await act(async () => { use(control); });
        await settle();
      } catch (error) { problems.push(`${label}: ${error.message}`); continue; }
      if (document.body.textContent.includes('Something went wrong on this screen')) problems.push(`${label}: crashed the screen (${document.body.querySelector('.empty.big .muted')?.textContent})`);
      problems.push(...errors.map((error) => `${label}: ${error}`));
      if (CODE_ERROR.test(state.toast)) problems.push(`${label}: shows "${state.toast}"`);
    }
    expect(problems).toEqual([]);
  });
});

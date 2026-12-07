// The window's state lives in one Redux store (Redux Toolkit), split into slices by feature. Every change is an
// action: writing a field through `state` (core.js) dispatches `<slice>/set`, so Redux DevTools shows each change
// with its slice and value. Features talk through actions too: the listener middleware runs triage when mail
// changes, and reloads everything when asked (no feature imports another to call it).
//
// Two things are deliberately relaxed while the code moves over:
//   - state isn't frozen (Immer's auto-freeze is off), because some code still changes objects it read from the
//     store in place and then calls render(); new code changes state with update() (core.js) instead
//   - Redux Toolkit's dev-only serializable and mutation checks are off: the state holds Sets and Dates, and the
//     mutation check would throw on the in-place changes above
import { configureStore, createSlice, createAction, createListenerMiddleware, prepareAutoBatched } from '@reduxjs/toolkit';
import { enableMapSet, setAutoFreeze } from 'immer';

enableMapSet(); // update() drafts Sets (unread pull requests, completing tasks, pending AI reads)
setAutoFreeze(false);

const today = new Date();
const SLICES = {
  app: {
    config: null, ui: {}, view: 'mail', fromSettings: false, toast: '', toastOn: false, closeAsk: false, lightbox: null, loading: false, lastLoad: 0,
    version: 0, // bumped by render(): a redraw for changes made in place
  },
  mail: {
    emails: [], links: {}, urgencyOverrides: { threads: {}, senders: {} }, muted: [], mailNext: {}, accountFilter: '', mailDays: 14, mailMax: 100,
    selection: null, bodies: {}, ai: {}, aiPending: new Set(), aiErrors: {}, filter: 'all', query: '', showNoise: false,
    categories: null, category: '', categoryProposal: null, // your mail categories and rules; the one shown ('' = all); an AI proposal you haven't answered
  },
  tasks: {
    tasks: [], jira: [], monday: [], timer: null, everhourTime: {}, sections: {}, attachments: {}, files: [], drafts: {}, completing: new Set(), taskQuery: '',
    boardOpened: false, defaultBoard: null, userTaskList: null, mySections: [], boards: [], boardSource: 'my', board: null, taskSelection: null,
    taskDetail: null, teamView: false, doneView: false, done: null,
  },
  code: { code: { view: 'pr', items: [], sources: {}, unread: new Set(), selection: null, detail: null, query: '', loaded: false } },
  cases: { cases: { list: [], query: '', scope: 'mine', selection: null, detail: null, form: null, meta: null, ownerQuery: '', owners: [] } },
  calendar: {
    events: [], calendarMonth: new Date(today.getFullYear(), today.getMonth(), 1), calendarDay: null, calendarItem: null,
    showRoutine: true, showHidden: false, hiddenEvents: { ids: [], series: [] },
  },
  more: {}, // fields features add as they need them (context, handoffs, milestones, automations…)
};

// which slice a field lives in
export const sliceOf = Object.fromEntries(Object.entries(SLICES).flatMap(([slice, fields]) => Object.keys(fields).map((field) => [field, slice])));
const sliceFor = (field) => sliceOf[field] || 'more';

const slices = Object.fromEntries(Object.entries(SLICES).map(([name, initialState]) => [name, createSlice({
  name, initialState,
  reducers: {
    // fields of this slice, replaced (batched: many in one tick notify once)
    set: { reducer: (draft, action) => { Object.assign(draft, action.payload); }, prepare: prepareAutoBatched() },
    ...(name === 'app' ? { redraw: (draft) => { draft.version += 1; } } : {}),
  },
})]));

// what features say to each other
export const mailChanged = createAction('mail/changed'); // emails were added, removed or read: triage scores them again
export const analyzeRequested = createAction('mail/analyzeRequested'); // { email, force, mode }: triage reads it with AI
export const refreshRequested = createAction('app/refreshRequested'); // reload every source (boot.js says how)

export const listeners = createListenerMiddleware();

export const store = configureStore({
  reducer: Object.fromEntries(Object.entries(slices).map(([name, slice]) => [name, slice.reducer])),
  middleware: (getDefault) => getDefault({ serializableCheck: false, immutableCheck: false }).prepend(listeners.middleware),
  enhancers: (getDefault) => getDefault({ autoBatch: { type: 'tick' } }), // batched changes notify once, at the end of the tick
});

// one field's value, and a change to fields (one dispatch per slice)
export const readField = (field) => store.getState()[sliceFor(field)][field];
export function writeFields(changes) {
  const bySlice = {};
  for (const [field, value] of Object.entries(changes)) (bySlice[sliceFor(field)] ||= {})[field] = value;
  for (const [slice, payload] of Object.entries(bySlice)) store.dispatch(slices[slice].actions.set(payload));
}
export const redraw = () => store.dispatch(slices.app.actions.redraw());
export const fieldNames = () => Object.values(store.getState()).flatMap((slice) => Object.keys(slice)).filter((field) => field !== 'version');

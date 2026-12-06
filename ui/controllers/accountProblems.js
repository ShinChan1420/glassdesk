// What went wrong loading a mail account's mail or calendar, kept until that part loads again. It shows on the
// account itself (above the inbox or the calendar, and in Settings) with a way to fix it, instead of a toast that
// would vanish and come back on every refresh. A toast only says that a problem is new.
import { state, toast, errorText, shownAddress } from '../models/core';

// part: 'mail' | 'calendar'
export function accountFailed(account, part, error) {
  const message = errorText(error), current = state.accountProblems?.[account.id] || {};
  if (current[part] === message) return;
  state.accountProblems = { ...(state.accountProblems || {}), [account.id]: { ...current, [part]: message } };
  toast(`Couldn't load ${part} from ${shownAddress(account.email)}. ${part === 'mail' ? 'Mail' : 'Calendar'} shows why and how to fix it.`);
}
export function accountWorked(account, part) {
  const current = state.accountProblems?.[account.id];
  if (!current?.[part]) return;
  const { [part]: _fixed, ...rest } = current;
  state.accountProblems = { ...state.accountProblems, [account.id]: rest };
}
export const problemsOf = (accountId) => state.accountProblems?.[accountId] || {};
// [{ account, message }] for one part, for the accounts still connected
export const problemsWith = (part) => (state.config.accounts || []).filter((account) => problemsOf(account.id)[part]).map((account) => ({ account, message: problemsOf(account.id)[part] }));

// Hooks the views share, for the things several screens used to write out by hand.
import { useEffect, useRef, useState } from 'react';
import { toast, errorText } from './core';

// Loads something when shown (or once `when` turns true) and keeps it: [value, setValue]. A failure shows a toast
// and leaves `empty`; an answer arriving after the screen closed is dropped.
export function useLoad(load, { when = true, empty = null } = {}) {
  const [value, setValue] = useState(null);
  useEffect(() => {
    if (!when || value !== null) return undefined;
    let shown = true;
    load().then((loaded) => { if (shown) setValue(loaded); }).catch((error) => { toast(errorText(error)); if (shown) setValue(empty); });
    return () => { shown = false; };
  }, [when]); // only when it is first needed
  return [value, setValue];
}

// A copy of saved settings to edit before saving: [draft, setDraft, dirty]. When the saved value changes (a save,
// or a reload), the draft follows it.
export function useDraft(saved) {
  const savedText = JSON.stringify(saved);
  const [draft, setDraft] = useState(saved);
  useEffect(() => { setDraft(saved); }, [savedText]); // when the saved value changes, not on every redraw
  return [draft, setDraft, JSON.stringify(draft) !== savedText];
}

// Redraws every `milliseconds` while the window is visible (a running clock)
export function useTicker(milliseconds) {
  const [, tick] = useState(0);
  useEffect(() => {
    const intervalId = setInterval(() => { if (!document.hidden) tick((count) => count + 1); }, milliseconds);
    return () => clearInterval(intervalId);
  }, [milliseconds]);
}

// Listens to a window event while the component is on screen; the latest handler is always the one called
export function useWindowEvent(name, handler) {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    const listener = (windowEvent) => latest.current(windowEvent);
    window.addEventListener(name, listener);
    return () => window.removeEventListener(name, listener);
  }, [name]);
}

// Browser pieces jsdom doesn't have, as harmless stand-ins.
const noop = () => {};
window.matchMedia = (query) => ({ matches: false, media: query, addEventListener: noop, removeEventListener: noop, addListener: noop, removeListener: noop });
Object.assign(Element.prototype, { scrollIntoView: noop, scrollBy: noop, scrollTo: noop });
Object.assign(window, { open: noop, alert: noop, confirm: () => true, prompt: () => '', scrollTo: noop });
window.Notification = class { constructor() { this.onclick = null; } static requestPermission() { return Promise.resolve('granted'); } };
Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.resolve() }, configurable: true });

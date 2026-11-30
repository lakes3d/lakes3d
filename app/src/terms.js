// The safety notice: shown before first use, and again whenever its wording changes (bump
// VERSION). The app can't be used until it's accepted: Escape and clicks outside do nothing.

import { $ } from './ui.js';

const KEY = 'lakes-terms';
const VERSION = '1';

export function requireTerms() {
  if (localStorage.getItem(KEY) === VERSION) return;
  const dlg = $('terms');
  let accepted = false;
  dlg.addEventListener('cancel', (e) => e.preventDefault()); // no Escape...
  // ...but browsers let Escape through before the first tap, so if it closes any other way, it comes back
  dlg.addEventListener('close', () => {
    if (!accepted) dlg.showModal();
  });
  $('terms-ok').addEventListener('click', () => {
    accepted = true;
    try {
      localStorage.setItem(KEY, VERSION);
    } catch {
      // private browsing can refuse storage: accept for this visit anyway
    }
    dlg.close();
  });
  dlg.showModal();
}

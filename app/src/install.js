// "Install Lakes 3D": put the app on the home screen. It works offline in a browser tab too, but
// installed it opens like an app, and iPhones keep its offline map (Safari can clear a website's saved
// data if it isn't opened for about a week; installed apps are kept).
//
// Chrome, Edge and Samsung Internet offer a one-tap install prompt. iPhones and iPads have none, so they
// get step-by-step instructions instead.

import { $ } from './ui.js';

const ua = navigator.userAgent;
const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** Which set of steps fits this phone and browser. */
function how() {
  if (isIOS) return /CriOS|EdgiOS|FxiOS/.test(ua) ? 'ios-other' : 'ios';
  if (/Android/.test(ua)) {
    if (/SamsungBrowser/.test(ua)) return 'samsung';
    if (/Firefox/.test(ua)) return 'android-firefox';
    return 'android'; // Chrome, Edge, Brave, Opera
  }
  if (/Edg\//.test(ua) || /Chrome\//.test(ua)) return 'desktop-chrome';
  return 'other';
}
const SUGGEST = 'lakes-suggest-install';

export { isIOS };

export const installed = () =>
  matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches || navigator.standalone === true;

export function setupInstall() {
  let prompt = null; // the browser's own install prompt, where there is one
  const row = $('install-row');
  const show = () => {
    row.hidden = installed();
  };
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // we show our own button instead of the browser's mini bar
    prompt = e;
    show();
  });
  addEventListener('appinstalled', () => {
    prompt = null;
    row.hidden = true;
    $('install').close();
  });
  show();

  async function install() {
    if (prompt) {
      $('menu').close();
      prompt.prompt();
      await prompt.userChoice.catch(() => null);
      prompt = null;
      return;
    }
    // no one-tap prompt here: show how to do it in this browser
    const steps = $('install-steps');
    steps.dataset.how = how();
    $('menu').close();
    $('install').showModal();
  }
  $('install-btn').addEventListener('click', install);

  // straight after saving the map offline (the page reloads), suggest installing so it's kept.
  // Not on iPhone: there the home-screen app has its own storage, so the map must be saved inside it.
  if (sessionStorage.getItem(SUGGEST) && !installed() && !isIOS) {
    sessionStorage.removeItem(SUGGEST);
    $('install-why').hidden = false;
    setTimeout(() => (prompt ? $('install-offer').showModal() : install()), 800);
  }
  $('install-offer-yes').addEventListener('click', () => {
    $('install-offer').close();
    install();
  });

  // On iPhone in Safari, explain before downloading: a map saved in Safari isn't in the home-screen app.
  // Resolves true if the walker went to install instead (so the download should wait).
  function saveInAppFirst() {
    if (!isIOS || installed()) return Promise.resolve(false);
    return new Promise((resolve) => {
      $('install-steps').dataset.how = /CriOS|EdgiOS|FxiOS/.test(ua) ? 'ios-other' : 'ios';
      $('install-why').hidden = true;
      $('install-first').hidden = false;
      const dlg = $('install');
      const anyway = $('install-anyway');
      let chosen = false;
      anyway.onclick = () => {
        chosen = true;
        dlg.close();
        resolve(false);
      };
      dlg.addEventListener('close', () => {
        $('install-first').hidden = true;
        if (!chosen) resolve(true);
      }, { once: true });
      $('menu').close();
      dlg.showModal();
    });
  }

  return { suggestAfterDownload: () => sessionStorage.setItem(SUGGEST, '1'), saveInAppFirst };
}

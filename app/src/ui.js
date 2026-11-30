// Small shared UI pieces: toast, prompts, bottom sheets.

export const $ = (id) => document.getElementById(id);

let toastTimer;
export function toast(msg, ms = 3500) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), ms);
}

/**
 * Ask a short question in the app's own dialog.
 * ask({ title, value })            -> text prompt, resolves to the string or null
 * ask({ title, ok, danger: true }) -> confirm, resolves to true or null
 */
export function ask({ title, value, ok = 'OK', danger = false }) {
  const dlg = $('ask');
  const input = $('ask-input');
  $('ask-title').textContent = title;
  $('ask-ok').textContent = ok;
  dlg.classList.toggle('danger', danger);
  const isPrompt = value !== undefined;
  input.hidden = !isPrompt;
  input.value = isPrompt ? value : '';
  dlg.returnValue = 'cancel';
  dlg.showModal();
  if (isPrompt) input.select();
  return new Promise((resolve) => {
    dlg.addEventListener(
      'close',
      () => {
        if (dlg.returnValue !== 'ok') return resolve(null);
        resolve(isPrompt ? input.value.trim() : true);
      },
      { once: true },
    );
  });
}

/** Bottom sheets are <dialog>s: close on the X, on a tap outside, and on Escape (built in). */
export function setupSheets() {
  for (const dlg of document.querySelectorAll('dialog')) {
    dlg.addEventListener('click', (e) => {
      if (e.target.closest('[data-close]')) return dlg.close();
      if (e.target !== dlg) return;
      // the dialog element also receives taps on its own padding: only close for the backdrop
      const r = dlg.getBoundingClientRect();
      const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      if (!inside) dlg.close();
    });
  }
}

/** Keep MapLibre's scale and credits just above whatever is docked at the bottom. */
export function trackDock() {
  const set = () => {
    const el = [$('route'), $('bar')].find((x) => !x.hidden);
    document.documentElement.style.setProperty('--dock', `${el ? el.offsetHeight : 0}px`);
  };
  const ro = new ResizeObserver(set);
  ro.observe($('route'));
  ro.observe($('bar'));
  set();
  return set;
}

// Offline place search: fells, villages, tarns, crags, car parks... plus OS grid references.
// The index is a small JSON file built by pipeline/build_places.py and kept with the offline map.

import { buildIndex, findPlaces } from './places.js';
import { $ } from './ui.js';

// how far to zoom in for each kind of place
const ZOOM = { Town: 13.2, Village: 14, Lake: 12.2, Valley: 12.8, Fell: 14.3, Ridge: 14.6 };

export function setupSearch(map, { source, onPick }) {
  let index = null; // [{ name, key, kind, c, ele, rank }]
  let loading = null;
  let results = [];
  let active = -1;

  const load = () =>
    (loading ??= (async () => {
      const text = typeof source === 'string' ? await (await fetch(source)).text() : await source.text();
      index = buildIndex(JSON.parse(text));
    })().catch((e) => {
      loading = null; // allow another try
      throw e;
    }));

  const find = (q) => {
    const c = map.getCenter();
    return findPlaces(index, q, [c.lng, c.lat]);
  };

  const input = $('search-input');
  const list = $('search-results');

  function render() {
    list.innerHTML = '';
    const q = input.value.trim();
    if (!q) {
      list.append(note('Search for a fell, village, tarn, crag or car park, or type a grid reference like NY 342 151.'));
      return;
    }
    if (!results.length) {
      list.append(note(index ? `Nothing called “${q}” on this map. Check the spelling, or try part of the name.` : 'Loading place names…'));
      return;
    }
    // everything shown is a guess at what was meant: say so
    if (results.every((r) => r.guess)) {
      const li = note('Did you mean:');
      li.className = 'empty guess';
      list.append(li);
    }
    results.forEach((r, i) => {
      const li = document.createElement('li');
      li.setAttribute('role', 'option');
      li.id = `sr-${i}`;
      li.setAttribute('aria-selected', String(i === active));
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'row-open';
      b.tabIndex = -1;
      b.innerHTML = '<span class="t"><b></b><small></small></span><svg class="i"><use href="#i-chev"/></svg>';
      b.querySelector('b').textContent = r.name;
      b.querySelector('small').textContent = r.ele ? `${r.kind} · ${r.ele} m` : r.kind;
      b.addEventListener('click', () => pick(r));
      li.append(b);
      list.append(li);
    });
    input.setAttribute('aria-activedescendant', active >= 0 ? `sr-${active}` : '');
  }

  function note(text) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = text;
    return li;
  }

  function update() {
    results = find(input.value);
    active = results.length ? 0 : -1;
    render();
  }

  function pick(r) {
    $('search').close();
    const zoom = r.kind === 'Grid reference' ? 15 : ZOOM[r.kind] ?? 15;
    map.flyTo({ center: r.c, zoom: Math.max(zoom, Math.min(map.getZoom(), 15.5)), duration: 1600, essential: true });
    onPick?.(r);
  }

  input.addEventListener('input', update);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!results.length) return;
      active = (active + (e.key === 'ArrowDown' ? 1 : results.length - 1)) % results.length;
      render();
      document.getElementById(`sr-${active}`)?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (results[active]) pick(results[active]);
    }
  });
  $('search-clear').addEventListener('click', () => {
    input.value = '';
    update();
    input.focus();
  });

  $('search-btn').addEventListener('click', () => {
    $('search').showModal();
    input.select();
    update();
    if (!index && source) load().then(update, () => {
      list.innerHTML = '';
      list.append(note('Place names couldn’t be loaded. Grid references still work.'));
    });
  });
  if (!source) $('search-input').placeholder = 'Grid reference, e.g. NY 342 151';

  return {
    /** The place list if it has loaded, else an empty one (and start loading it). */
    places: () => {
      if (!index && source) load().catch(() => {});
      return index ?? [];
    },
    /** Resolves when the place list has loaded (null if there is none). */
    placesReady: () => (source ? load().then(() => index, () => null) : Promise.resolve(null)),
  };
}

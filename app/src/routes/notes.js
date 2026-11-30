// Route notes: small "i" markers on the map where a route needs extra care or information
// (steep ground, scrambles, rough or faint paths, fords, main roads, gaps with no path), using the
// same checks the AI connector runs. Tap one to read it. They can be switched off.

import maplibregl from 'maplibre-gl';
import { review } from './review.js';

const KEY = 'lakes-notes';

/**
 * map, router getter, places getter (index or []), and a callback when the notes change
 * (for the list in the route details).
 */
export function createNotes(map, { getRouter, getPlaces, onChange }) {
  let on = localStorage.getItem(KEY) !== '0';
  let markers = [];
  let pop = null;
  let findings = [];

  function closePop() {
    pop?.remove();
    pop = null;
  }

  function clear() {
    closePop();
    markers.forEach((m) => m.remove());
    markers = [];
  }

  function draw() {
    clear();
    if (!on) return;
    findings.filter((f) => f.at).forEach((f) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = `note-pin ${f.level}`;
      el.textContent = 'i';
      el.setAttribute('aria-label', `Route note: ${f.text}`);
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        show(f);
      });
      markers.push(new maplibregl.Marker({ element: el, opacityWhenCovered: '0.6' }).setLngLat(f.at).addTo(map));
    });
  }

  /** Open one note's text on the map. */
  function show(f) {
    closePop();
    const wrap = document.createElement('div');
    wrap.className = 'pt-wrap';
    const box = document.createElement('div');
    box.className = `note-pop p ${f.level}`;
    box.textContent = f.text;
    box.addEventListener('click', (ev) => {
      ev.stopPropagation();
      closePop();
    });
    wrap.append(box);
    const x = map.project(f.at).x;
    const anchor = x < 150 ? 'bottom-left' : x > map.getContainer().clientWidth - 150 ? 'bottom-right' : 'bottom';
    pop = new maplibregl.Marker({ element: wrap, anchor, offset: [0, -16], opacityWhenCovered: '1' }).setLngLat(f.at).addTo(map);
  }

  /**
   * Work out the notes for a route. legs: the app's legs ({ mode, coords }) with the points they
   * join (points[i] to points[i + 1]).
   */
  function update(route) {
    const router = getRouter();
    const legData = [];
    route.legs.forEach((leg, i) => {
      const a = route.points[i];
      const b = route.points[i + 1];
      const length = lengthOf(leg.coords);
      const base = { from: `point ${i + 1}`, to: `point ${i + 2}`, coords: leg.coords, info: { length } };
      if (leg.mode === 'line') return legData.push({ ...base, parts: [], straight: true });
      if (leg.mode !== 'path' || !router || !a || !b) return; // an imported track: its line isn't on the network
      // what the leg is made of, from the path network (quick: these legs were routed on it)
      const sa = router.snap(a.c, 5);
      const sb = router.snap(b.c, 5);
      const again = sa && sb ? router.route(sa, sb) : null;
      if (again?.parts) legData.push({ ...base, parts: again.parts, straight: false });
    });
    findings = legData.length && router ? review(router, getPlaces(), legData, {}).findings : [];
    draw();
    onChange?.(findings);
  }

  function reset() {
    findings = [];
    clear();
    onChange?.(findings);
  }

  function setOn(v) {
    on = v;
    localStorage.setItem(KEY, v ? '1' : '0');
    draw();
  }

  // a tap anywhere on the map puts an open note away
  map.on('click', closePop);

  return { update, reset, setOn, isOn: () => on, show, closePop };
}

function lengthOf(coords) {
  let d = 0;
  for (let i = 1; i < coords.length; i++) {
    const [ax, ay] = coords[i - 1];
    const [bx, by] = coords[i];
    d += Math.hypot((bx - ax) * 64600, (by - ay) * 111200);
  }
  return d;
}

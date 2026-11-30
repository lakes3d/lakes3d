// Routes: planning (tap to add points, snapped to paths), route details, saved routes, GPX.
//
// Three states for the bottom of the screen:
//   idle  the "Plan a route" bar
//   plan  drawing: live numbers, undo, follow paths, start again, Done
//   view  a finished or opened route: details, edit, share, delete

import maplibregl from 'maplibre-gl';
import { STEEP_BANDS, bandOf, climb, lineLength, naismith, nearestOnLine, resample, steepPieces } from './geo.js';
import { parseGpx, saveFile, toGpx } from './gpx.js';
import { gridRef } from '../gridref.js';
import { $, ask, toast } from '../ui.js';
import { createNotes } from './notes.js';
import { parkingNear } from './parking.js';

const STORE = 'lakes-routes';
const DRAFT = 'lakes-route-draft'; // the one route that is open or was last made, but hasn't been saved

const steepColour = ['step', ['get', 'grade'], STEEP_BANDS[0].colour,
  ...STEEP_BANDS.slice(0, -1).flatMap((b, i) => [b.max, STEEP_BANDS[i + 1].colour])];
/** A chevron pointing along the line (east = the way the line is drawn), for the direction arrows. */
function arrowImage() {
  const r = 2;
  const w = 14 * r;
  const h = 14 * r;
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const g = cv.getContext('2d');
  g.lineCap = 'round';
  g.lineJoin = 'round';
  const chevron = () => {
    g.beginPath();
    g.moveTo(4 * r, 2.5 * r);
    g.lineTo(10 * r, 7 * r);
    g.lineTo(4 * r, 11.5 * r);
  };
  chevron();
  g.strokeStyle = 'rgba(255,255,255,0.9)'; // a pale edge so it reads on every steepness colour
  g.lineWidth = 4.2 * r;
  g.stroke();
  chevron();
  g.strokeStyle = '#161a19';
  g.lineWidth = 2.2 * r;
  g.stroke();
  return g.getImageData(0, 0, w, h);
}

const lineWidth = (k) => ['interpolate', ['linear'], ['zoom'], 10, 3.5 * k, 15, 6 * k, 18, 9 * k];

export function setupRoutes(map, { elevation, routerReady, getPlaces = () => [], placesReady = () => Promise.resolve(null) }) {
  let router = null;
  let routerFailed = !routerReady;
  const routerDone = (routerReady ?? Promise.reject(new Error('no path network in this download')))
    .then((r) => (router = r))
    .catch((e) => {
      routerFailed = true;
      console.warn('path network unavailable', e);
    });
  /** Before adding or moving a point with Follow paths on, make sure the path network has loaded. */
  async function needRouter() {
    if (!snapOn || router || routerFailed) return;
    toast('Loading the path network…', 8000);
    await routerDone;
    toast(router ? 'Paths ready.' : 'Paths couldn’t be loaded, so routes are straight lines for now.', 2500);
  }

  // ---- state ----
  let mode = 'idle';
  let route = blank();
  let snapOn = localStorage.getItem('lakes-snap') !== '0';
  const history = [];
  let markers = [];
  let ptMenu = null;
  let samples = [];
  let heights = [];
  let stats = null;
  let statsToken = 0;

  function blank() {
    return { id: null, name: '', points: [], legs: [] };
  }
  const clone = (r) => JSON.parse(JSON.stringify(r));
  const pushHistory = () => {
    history.push(clone(route));
    if (history.length > 100) history.shift();
  };
  const empty = () => ({ type: 'FeatureCollection', features: [] });

  // ---- notes: an "i" on the map wherever the route needs extra care ----
  const notes = createNotes(map, {
    getRouter: () => router,
    getPlaces,
    onChange: (found) => {
      const box = $('rt-notes-list');
      const ul = box.querySelector('ul');
      ul.innerHTML = '';
      box.hidden = !found.length;
      for (const f of found) {
        const li = document.createElement('li');
        li.className = f.level;
        li.innerHTML = '<span class="dot-i" aria-hidden="true">i</span><button type="button"></button>';
        const b = li.querySelector('button');
        b.textContent = f.text;
        if (f.at) b.addEventListener('click', () => {
          map.easeTo({ center: f.at, zoom: Math.max(map.getZoom(), 14.5), duration: 700 });
          notes.show(f);
        });
        else b.disabled = true;
        ul.append(li);
      }
      $('rt-notes').hidden = !found.some((f) => f.at);
    },
  });
  function setNotes(v) {
    notes.setOn(v);
    $('rt-notes').setAttribute('aria-checked', String(v));
    $('rt-notes').querySelector('.state').textContent = v ? 'On' : 'Off';
  }
  $('rt-notes').addEventListener('click', () => {
    setNotes(!notes.isOn());
    toast(notes.isOn() ? 'Notes about the route are shown on the map.' : 'Notes hidden from the map.', 1800);
  });
  setNotes(notes.isOn());

  // ---- map layers: the route is the brightest ink on the map ----
  const addLayers = () => {
    map.addSource('route', { type: 'geojson', data: empty() });
    map.addSource('route-pos', { type: 'geojson', data: empty() });
    const round = { 'line-join': 'round', 'line-cap': 'round' };
    map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: round,
      paint: { 'line-color': '#161a19', 'line-width': lineWidth(1.75) } });
    map.addLayer({ id: 'route-line', type: 'line', source: 'route', filter: ['!=', ['get', 'mode'], 'line'], layout: round,
      paint: { 'line-color': steepColour, 'line-width': lineWidth(1) } });
    // straight, off-path sections are dashed so they can't be mistaken for a mapped path
    map.addLayer({ id: 'route-straight', type: 'line', source: 'route', filter: ['==', ['get', 'mode'], 'line'],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': steepColour, 'line-dasharray': [2, 1.4], 'line-width': lineWidth(1) } });
    // which way it goes: small chevrons along the line, pointing the way you walk
    map.addSource('route-dir', { type: 'geojson', data: empty() });
    if (!map.hasImage('route-arrow')) map.addImage('route-arrow', arrowImage(), { pixelRatio: 2 });
    map.addLayer({ id: 'route-dir', type: 'symbol', source: 'route-dir',
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': ['interpolate', ['linear'], ['zoom'], 10, 44, 16, 64],
        'icon-image': 'route-arrow',
        'icon-size': ['interpolate', ['linear'], ['zoom'], 10, 0.8, 15, 1.15, 18, 1.5],
        'icon-rotation-alignment': 'map',
        'icon-pitch-alignment': 'map',
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        'icon-padding': 0,
      } });
    // "Route me back": the way from where you are to the route, pale so the route itself stays the brightest line
    map.addSource('route-back', { type: 'geojson', data: empty() });
    map.addLayer({ id: 'route-back-casing', type: 'line', source: 'route-back', layout: round,
      paint: { 'line-color': '#161a19', 'line-width': lineWidth(1.5) } });
    map.addLayer({ id: 'route-back', type: 'line', source: 'route-back', filter: ['!=', ['get', 'mode'], 'line'], layout: round,
      paint: { 'line-color': '#f1f3ee', 'line-width': lineWidth(0.8) } });
    map.addLayer({ id: 'route-back-straight', type: 'line', source: 'route-back', filter: ['==', ['get', 'mode'], 'line'],
      paint: { 'line-color': '#f1f3ee', 'line-dasharray': [2, 1.4], 'line-width': lineWidth(0.8) } });
    map.addLayer({ id: 'route-pos', type: 'circle', source: 'route-pos',
      paint: { 'circle-radius': 7, 'circle-color': '#ffffff', 'circle-stroke-color': '#161a19', 'circle-stroke-width': 3,
        'circle-pitch-alignment': 'viewport' } });
  };
  if (map.loaded()) addLayers();
  else map.once('load', addLayers);

  // ---- geometry ----
  const coordsOf = (r) => {
    const out = [];
    r.legs.forEach((leg, i) => out.push(...(i ? leg.coords.slice(1) : leg.coords)));
    return out;
  };

  function metresPerPixel() {
    const lat = map.getCenter().lat;
    return (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom());
  }

  /** Snap a tapped position to the nearest path, within about a thumb's width on screen. */
  function snapTo(c) {
    if (!snapOn || !router) return null;
    return router.snap(c, Math.min(400, Math.max(60, metresPerPixel() * 56)));
  }

  function makeLeg(a, b) {
    if (a.snap && b.snap && router) {
      const sa = router.snap(a.c, 5);
      const sb = router.snap(b.c, 5);
      if (sa && sb) {
        const coords = router.route(sa, sb);
        if (coords) return { mode: 'path', coords };
        toast('No path joins those two points, so that part is a straight line.');
      }
    }
    return { mode: 'line', coords: [a.c, b.c] };
  }

  const pointAt = (lngLat) => {
    const c = [lngLat.lng, lngLat.lat];
    const s = snapTo(c);
    return { c: s ? s.point : c, snap: !!s };
  };

  async function addPoint(lngLat) {
    await needRouter();
    const p = pointAt(lngLat);
    pushHistory();
    const last = route.points[route.points.length - 1];
    route.points.push(p);
    if (last) route.legs.push(makeLeg(last, p));
    navigator.vibrate?.(8);
    refresh();
  }

  /** Put a new point into the middle of the route (tap on the line), so that part can be dragged elsewhere. */
  async function insertPoint(leg, lngLat) {
    if (!route.legs[leg] || route.legs[leg].mode === 'track') return;
    await needRouter();
    if (!route.legs[leg] || !route.points[leg + 1]) return;
    const p = pointAt(lngLat);
    pushHistory();
    const a = route.points[leg];
    const b = route.points[leg + 1];
    route.points.splice(leg + 1, 0, p);
    route.legs.splice(leg, 1, makeLeg(a, p), makeLeg(p, b));
    navigator.vibrate?.(8);
    refresh();
  }

  async function movePoint(i, lngLat) {
    await needRouter();
    const p = route.points[i];
    if (!p || p.locked) return;
    pushHistory();
    Object.assign(p, pointAt(lngLat));
    if (i > 0 && route.legs[i - 1].mode !== 'track') route.legs[i - 1] = makeLeg(route.points[i - 1], p);
    if (i < route.points.length - 1 && route.legs[i].mode !== 'track') route.legs[i] = makeLeg(p, route.points[i + 1]);
    refresh();
  }

  function removePoint(i) {
    const p = route.points[i];
    if (!p || p.locked) return;
    pushHistory();
    const n = route.points.length;
    route.points.splice(i, 1);
    if (n === 1) route.legs = [];
    else if (i === 0) route.legs.shift();
    else if (i === n - 1) route.legs.pop();
    else route.legs.splice(i - 1, 2, makeLeg(route.points[i - 1], route.points[i]));
    refresh();
  }

  /** Finish a round walk: carry on from the last point back to the start. */
  function closeLoop() {
    const first = route.points[0];
    pushHistory();
    const p = { c: first.c, snap: first.snap };
    route.legs.push(makeLeg(route.points[route.points.length - 1], p));
    route.points.push(p);
    refresh();
  }

  // ---- points on the map ----
  function closePtMenu() {
    ptMenu?.remove();
    ptMenu = null;
    markers.forEach((m) => m.getElement().classList.remove('sel'));
  }

  /** A small menu on the map at `at`: items = [[label, fn], ...]. */
  function openMenu(at, items) {
    closePtMenu();
    const wrap = document.createElement('div');
    wrap.className = 'pt-wrap';
    const el = document.createElement('div');
    el.className = 'pt-menu p';
    wrap.append(el);
    const add = (label, fn) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closePtMenu();
        fn();
      });
      el.append(b);
    };
    for (const [label, fn] of items) add(label, fn);
    // keep the little menu on screen when the point is near an edge
    const x = map.project(at).x;
    const anchor = x < 130 ? 'bottom-left' : x > map.getContainer().clientWidth - 130 ? 'bottom-right' : 'bottom';
    ptMenu = new maplibregl.Marker({ element: wrap, anchor, opacityWhenCovered: '1' }).setLngLat(at).addTo(map);
  }

  function openPtMenu(i) {
    const p = route.points[i];
    const n = route.points.length;
    const last = route.points[n - 1];
    const looped = n > 1 && last.c[0] === route.points[0].c[0] && last.c[1] === route.points[0].c[1];
    const items = [];
    if (i === 0 && n >= 3 && !looped) items.push(['Finish here', closeLoop]);
    items.push(['Remove point', () => removePoint(i)]);
    openMenu(p.c, items);
    markers[i].getElement().classList.add('sel');
  }

  function renderMarkers() {
    closePtMenu();
    markers.forEach((m) => m.remove());
    const planning = mode === 'plan';
    const n = route.points.length;
    markers = route.points.map((p, i) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = `rt-pt${i === 0 ? ' start' : i === n - 1 ? ' end' : ''}${p.locked || !planning ? ' locked' : ''}`;
      el.setAttribute('aria-label', i === 0 ? 'Start point' : i === n - 1 ? 'End point' : `Point ${i + 1}`);
      // while viewing, only the two ends are shown
      if (!planning && i > 0 && i < n - 1) el.hidden = true;
      const m = new maplibregl.Marker({ element: el, draggable: planning && !p.locked, opacityWhenCovered: '0.75' }).setLngLat(p.c).addTo(map);
      m.on('dragstart', closePtMenu);
      m.on('dragend', () => movePoint(i, m.getLngLat()));
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (!planning || p.locked) return;
        if (ptMenu && el.classList.contains('sel')) closePtMenu();
        else openPtMenu(i);
      });
      return m;
    });
  }

  // ---- numbers, line colours, profile ----
  function refresh() {
    const src = map.getSource('route');
    if (!src) return void map.once('load', refresh);
    renderMarkers();
    $('rt-undo').disabled = !history.length;
    $('rt-clear').disabled = !route.points.length;
    $('rt-done').textContent = route.points.length >= 2 ? 'Done' : 'Cancel';
    $('hint').textContent = !route.points.length ? 'Tap the map to add points'
      : route.points.length === 1 ? 'Tap where you want to go next' : 'Tap to add. Tap the line to bend it.';
    updateStats();
  }

  async function updateStats() {
    const token = ++statsToken;
    const all = coordsOf(route);
    const src = map.getSource('route');
    map.getSource('route-dir')?.setData(all.length < 2 ? empty() : { type: 'FeatureCollection', features: route.legs.map((l) => ({
      type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: l.coords } })) });
    if (all.length < 2) {
      src.setData(empty());
      samples = heights = [];
      stats = null;
      showStats();
      drawProfile();
      notes.reset();
      return;
    }
    // draw at once in a flat colour; steepness colours follow when the heights are read
    src.setData({ type: 'FeatureCollection', features: route.legs.map((l, leg) => ({
      type: 'Feature', properties: { grade: 0, mode: l.mode, leg }, geometry: { type: 'LineString', coordinates: l.coords } })) });

    const s = resample(all, 12);
    let h;
    try {
      h = await elevation.many(s.map((x) => x.c));
    } catch {
      h = s.map(() => null);
    }
    if (token !== statsToken) return;
    samples = s;
    heights = h;
    const feats = [];
    let offset = 0;
    let i0 = 0;
    route.legs.forEach((leg, li) => {
      const end = offset + lineLength(leg.coords);
      let i1 = i0;
      while (i1 < s.length - 1 && s[i1 + 1].d <= end + 0.01) i1++;
      const pieces = steepPieces(s.slice(i0, i1 + 1), h.slice(i0, i1 + 1));
      for (const f of pieces) Object.assign(f.properties, { mode: leg.mode, leg: li });
      feats.push(...pieces);
      offset = end;
      i0 = i1;
    });
    src.setData({ type: 'FeatureCollection', features: feats });

    const total = s[s.length - 1].d;
    const { up, down } = climb(h);
    const valid = h.filter((x) => x != null);
    // steepest sustained part: gradient over about 60 m
    let steep = 0;
    let steepAt = 0;
    for (let i = 0, j = 0; i < s.length; i++) {
      while (j < s.length - 1 && s[j].d - s[i].d < 60) j++;
      const run = s[j].d - s[i].d;
      if (run < 40 || h[i] == null || h[j] == null) continue;
      const g = (Math.abs(h[j] - h[i]) / run) * 100;
      if (g > steep) {
        steep = g;
        steepAt = Math.round((i + j) / 2);
      }
    }
    stats = { total, up, down, time: naismith(total, up), high: valid.length ? Math.max(...valid) : null, steep, steepAt };
    showStats();
    drawProfile();
    const noteRoute = () => {
      try {
        notes.update(route);
      } catch (e) {
        console.warn('route notes unavailable', e);
      }
    };
    noteRoute();
    // the notes say "near <fell>" once the place names have loaded
    if (!getPlaces().length) placesReady().then((p) => p && token === statsToken && (noteRoute(), showParking()));
    // fill in the saved numbers for routes stored without them
    if (mode === 'view' && route.id && !loadAll().find((r) => r.id === route.id)?.stats) persist();
    // an unsaved route keeps its numbers too, for its row in the list
    if (mode === 'view' && !route.id) storeDraft();
  }

  function showStats() {
    const st = stats;
    const km = st && st.total >= 1000;
    $('rt-dist').textContent = !st ? '0' : km ? (st.total / 1000).toFixed(st.total < 100000 ? 1 : 0) : String(Math.round(st.total));
    $('rt-dist-unit').textContent = !st || km ? 'km' : 'm';
    $('rt-up').textContent = st ? Math.round(st.up).toLocaleString('en-GB') : '0';
    const min = st ? Math.round(st.time / 5) * 5 : 0;
    $('rt-time').textContent = `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
    $('rt-down').textContent = st ? `${Math.round(st.down).toLocaleString('en-GB')} m` : '–';
    $('rt-high').textContent = st?.high != null ? `${Math.round(st.high)} m` : '–';
    const start = route.points[0]?.c;
    $('rt-start').textContent = start ? gridRef(start[0], start[1], 6) ?? '–' : '–';
    if (st && st.steep >= 1) {
      const near = nearestName(samples[st.steepAt]?.c);
      $('rt-steep').textContent = `${Math.round(st.steep)}%${near ? ` near ${near}` : ''}`;
    } else $('rt-steep').textContent = '–';
    showParking();
  }

  /** The nearest car park named on the map to the start, with directions to it in Google Maps. */
  function showParking() {
    const start = route.points[0]?.c;
    const [park] = route.points.length >= 2 ? parkingNear(getPlaces(), start) : [];
    $('rt-park-row').hidden = !park;
    if (!park) return;
    const m = park.metres;
    const far = m < 75 ? 'at the start' : `${m < 950 ? `${Math.round(m / 50) * 50} m` : `${(m / 1000).toFixed(1)} km`} from the start`;
    $('rt-park').textContent = `${park.name}, ${far}`;
    $('rt-park-link').href = park.link;
  }

  /** Name of a fell top within 400 m, if the map has one loaded. */
  function nearestName(c) {
    if (!c) return null;
    let best = null;
    try {
      for (const f of map.querySourceFeatures('map', { sourceLayer: 'peak' })) {
        const [x, y] = f.geometry.coordinates;
        const d = Math.hypot((x - c[0]) * 65000, (y - c[1]) * 111000);
        if (f.properties.name && d < 400 && (!best || d < best.d)) best = { d, name: f.properties.name };
      }
    } catch {
      /* layer not there */
    }
    return best?.name ?? null;
  }

  // ---- elevation profile ----
  const canvas = $('rt-profile');
  const PAD_L = 32;
  const PAD_R = 4;
  function drawProfile(pos = null) {
    if (!samples.length) canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
    if (!samples.length || !canvas.clientWidth) return;
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    const valid = heights.filter((x) => x != null);
    if (!valid.length) return;
    const min = Math.min(...valid);
    const max = Math.max(...valid);
    const pad = Math.max(15, (max - min) * 0.12);
    const lo = Math.max(0, min - pad);
    const hi = max + pad;
    const total = samples[samples.length - 1].d;
    const B = 16;
    const X = (d) => PAD_L + (d / total) * (W - PAD_L - PAD_R);
    const Y = (h) => 3 + (1 - (h - lo) / (hi - lo)) * (H - B - 3);
    const font = getComputedStyle(canvas).fontFamily;

    // ground
    ctx.beginPath();
    ctx.moveTo(X(0), H - B);
    samples.forEach((s, i) => heights[i] != null && ctx.lineTo(X(s.d), Y(heights[i])));
    ctx.lineTo(X(total), H - B);
    ctx.fillStyle = 'rgba(255,255,255,0.07)';
    ctx.fill();
    // the line itself, coloured by steepness over ~60 m
    ctx.lineWidth = 2.5;
    ctx.lineJoin = ctx.lineCap = 'round';
    for (let i = 1; i < samples.length; i++) {
      if (heights[i - 1] == null || heights[i] == null) continue;
      const j0 = Math.max(0, i - 3);
      const j1 = Math.min(samples.length - 1, i + 2);
      const g = heights[j0] != null && heights[j1] != null
        ? (Math.abs(heights[j1] - heights[j0]) / Math.max(1, samples[j1].d - samples[j0].d)) * 100 : 0;
      ctx.strokeStyle = STEEP_BANDS[bandOf(g)].colour;
      ctx.beginPath();
      ctx.moveTo(X(samples[i - 1].d), Y(heights[i - 1]));
      ctx.lineTo(X(samples[i].d), Y(heights[i]));
      ctx.stroke();
    }
    // quiet labels: highest and lowest height, total distance
    ctx.fillStyle = '#aab2ad';
    ctx.font = `600 11px ${font}`;
    ctx.textBaseline = 'middle';
    ctx.fillText(`${Math.round(max)}`, 0, Math.max(6, Y(max)));
    if (Y(min) - Y(max) > 16) ctx.fillText(`${Math.round(min)}`, 0, Math.min(H - B - 5, Y(min)));
    ctx.textBaseline = 'alphabetic';

    if (pos != null && heights[pos] != null) {
      const x = X(samples[pos].d);
      ctx.strokeStyle = '#f1f3ee';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H - B);
      ctx.stroke();
      const km = samples[pos].d / 1000;
      const lab = `${km.toFixed(1)} km · ${Math.round(heights[pos])} m`;
      ctx.font = `700 12px ${font}`;
      const tw = ctx.measureText(lab).width;
      const lx = Math.min(Math.max(PAD_L, x - tw / 2), W - tw - PAD_R);
      ctx.fillStyle = '#f1f3ee';
      ctx.fillText(lab, lx, H - 2);
    }
  }
  const scrub = (ev) => {
    if (!samples.length) return;
    const r = canvas.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (ev.clientX - r.left - PAD_L) / (r.width - PAD_L - PAD_R)));
    const d = f * samples[samples.length - 1].d;
    let i = samples.findIndex((s) => s.d >= d);
    if (i < 0) i = samples.length - 1;
    drawProfile(i);
    map.getSource('route-pos')?.setData({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: samples[i].c } });
  };
  const endScrub = () => {
    drawProfile();
    map.getSource('route-pos')?.setData(empty());
  };
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    scrub(e);
  });
  canvas.addEventListener('pointermove', (e) => (e.buttons || e.pointerType === 'mouse') && scrub(e));
  canvas.addEventListener('pointerup', (e) => e.pointerType !== 'mouse' && endScrub());
  canvas.addEventListener('pointerleave', endScrub);
  window.addEventListener('resize', () => drawProfile());

  $('rt-key').innerHTML = STEEP_BANDS.map((b) => `<li><i style="background:${b.colour}"></i>${b.label}</li>`).join('');

  // ---- saved routes (on this device) ----
  const loadAll = () => {
    try {
      return JSON.parse(localStorage.getItem(STORE)) || [];
    } catch {
      return [];
    }
  };
  const storeAll = (list) => {
    try {
      localStorage.setItem(STORE, JSON.stringify(list));
      showCount();
      return true;
    } catch {
      toast('Couldn’t save: this app’s storage on the phone is full. Delete a route and try again.');
      return false;
    }
  };
  const showCount = () => {
    const n = loadAll().length;
    $('routes-count').textContent = n ? `${n} saved` : '';
  };

  function defaultName() {
    const a = route.points[0]?.c;
    const near = nearestName(samples.length && stats ? samples[heights.indexOf(stats.high)]?.c : null);
    if (near) return near;
    return a ? `Route from ${gridRef(a[0], a[1], 6)}` : 'My route';
  }

  /** A compact copy of the current route, with its numbers, ready to store. */
  function packed() {
    const saved = clone(route);
    // 6 decimals is about 10 cm: plenty, and a third of the storage
    const r6 = (c) => [Math.round(c[0] * 1e6) / 1e6, Math.round(c[1] * 1e6) / 1e6];
    for (const leg of saved.legs) leg.coords = leg.coords.map(r6);
    if (stats) {
      // small copy of the numbers and profile shape for the list
      const step = Math.max(1, Math.floor(heights.length / 32));
      saved.stats = { total: stats.total, up: stats.up, time: stats.time, mini: heights.filter((_, i) => i % step === 0).map((h) => Math.round(h ?? 0)) };
    } else saved.stats = (route.id ? loadAll().find((r) => r.id === route.id) : loadDraft())?.stats;
    return saved;
  }

  /**
   * Put the current route in the saved list. A route only gets there when the walker taps Save;
   * after that (it has an id), later changes to it are stored as they are made.
   */
  function persist() {
    if (route.points.length < 2) return false;
    route.name ||= defaultName();
    const wasDraft = !route.id;
    route.id ??= `r${Date.now()}`;
    const ok = storeAll([packed(), ...loadAll().filter((r) => r.id !== route.id)]);
    if (!ok && wasDraft) route.id = null;
    else if (wasDraft) clearDraft();
    showSave();
    return ok;
  }

  // The one unsaved route. It is not in the saved list: it is remembered so that closing the app, an
  // app update or a slip of the thumb doesn't lose it, and the next unsaved route takes its place.
  const loadDraft = () => {
    try {
      return JSON.parse(localStorage.getItem(DRAFT));
    } catch {
      return null;
    }
  };
  const clearDraft = () => localStorage.removeItem(DRAFT);
  function storeDraft() {
    if (route.id || route.points.length < 2) return;
    route.name ||= defaultName();
    try {
      localStorage.setItem(DRAFT, JSON.stringify(packed()));
    } catch {
      /* storage full: the route is still on screen, and Save says so if it can't be kept */
    }
  }
  /** Keep what is on screen: update the saved copy if it has one, otherwise remember it as the unsaved route. */
  const keep = () => (route.id ? persist() : storeDraft());
  const showSave = () => ($('rt-save').hidden = mode !== 'view' || !!route.id || route.points.length < 2);

  const fmtMeta = (st) => {
    if (!st) return '';
    const min = Math.round(st.time / 5) * 5;
    return `${(st.total / 1000).toFixed(1)} km · ${Math.round(st.up).toLocaleString('en-GB')} m up · ${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
  };

  function miniProfile(cv, mini) {
    if (!mini?.length) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = 76 * dpr;
    cv.height = 28 * dpr;
    const ctx = cv.getContext('2d');
    ctx.scale(dpr, dpr);
    const lo = Math.min(...mini);
    const hi = Math.max(...mini, lo + 1);
    ctx.beginPath();
    mini.forEach((h, i) => ctx.lineTo(1 + (i / (mini.length - 1)) * 74, 26 - ((h - lo) / (hi - lo)) * 24));
    ctx.strokeStyle = '#c6f04f';
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  function openList() {
    const draft = loadDraft();
    const list = [...(draft ? [draft] : []), ...loadAll()];
    const ul = $('routes-list');
    ul.innerHTML = '';
    if (!list.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = 'No routes yet. Plan one on the map, or open a GPX file from a friend, a website or your watch.';
      ul.append(li);
    }
    for (const r of list) {
      const li = document.createElement('li');
      li.className = 'row';
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'row-open';
      open.innerHTML = '<span class="t"><b></b><small></small></span><canvas aria-hidden="true"></canvas><svg class="i"><use href="#i-chev"/></svg>';
      open.querySelector('b').textContent = r.name;
      open.querySelector('small').textContent = r.id ? fmtMeta(r.stats) : ['Not saved', fmtMeta(r.stats)].filter(Boolean).join(' · ');
      miniProfile(open.querySelector('canvas'), r.stats?.mini);
      open.addEventListener('click', () => {
        $('routes').close();
        show(r);
      });
      li.append(open);
      ul.append(li);
    }
    if (!$('routes').open) $('routes').showModal();
  }

  /** Open a route to look at. */
  function show(r, fit = true) {
    history.length = 0;
    route = clone(r);
    delete route.stats;
    setMode('view');
    refresh();
    if (fit) requestAnimationFrame(fitRoute);
  }

  function fitRoute() {
    const all = coordsOf(route);
    if (all.length < 2) return;
    const b = all.reduce((bb, c) => bb.extend(c), new maplibregl.LngLatBounds(all[0], all[0]));
    const bottom = window.innerWidth >= 720 ? 40 : $('route').offsetHeight + 40;
    map.fitBounds(b, { padding: { top: 80, left: 40, right: 76, bottom }, pitch: map.getPitch(), bearing: map.getBearing(), duration: 900, maxZoom: 15.5 });
  }

  // ---- GPX ----
  async function importFile(file) {
    try {
      const { name, coords } = parseGpx(await file.text());
      history.length = 0;
      route = { id: null, name,
        points: [{ c: coords[0], snap: false, locked: true }, { c: coords[coords.length - 1], snap: false, locked: true }],
        legs: [{ mode: 'track', coords }] };
      storeDraft();
      setMode('view');
      refresh();
      requestAnimationFrame(fitRoute);
      toast(`Opened “${route.name}”. Tap Save to keep it.`);
    } catch (e) {
      toast(e.message || 'That file couldn’t be read. Is it a GPX file?');
    }
  }

  async function exportGpx() {
    const all = coordsOf(route);
    if (all.length < 2) return;
    const h = await elevation.many(all).catch(() => null);
    const name = route.name || defaultName();
    await saveFile(`${name.replace(/[^\w -]+/g, '').trim() || 'route'}.gpx`, toGpx(name, all, h));
  }

  // ---- off the route ----
  // With GPS on and a route open: once you have been on the route, then more than about 60 m from it
  // for 30 seconds, offer the way back to it. The route itself is never changed.
  const OFF_M = 60;
  const OFF_MS = 30000;
  const off = { wasOn: false, since: null, ignored: false, progress: 0, pos: null, back: null };
  const fmtM = (m) => (m < 950 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`);
  function clearBack() {
    off.back = null;
    map.getSource('route-back')?.setData(empty());
  }
  function resetOff() {
    Object.assign(off, { wasOn: false, since: null, ignored: false, progress: 0 });
    $('off-route').hidden = true;
    clearBack();
  }
  /** Called with each GPS position ({ c, accuracy }), or null when GPS is turned off. */
  function onPosition(pos, now = Date.now()) {
    off.pos = pos;
    if (!pos || mode !== 'view' || !route.legs.length) return resetOff();
    if (pos.accuracy > 100) return; // too rough a position to judge by
    const near = nearestOnLine(coordsOf(route), pos.c);
    if (!near) return;
    const limit = Math.max(OFF_M, pos.accuracy * 1.5);
    if (near.d <= limit) {
      if (off.back) toast('Back on the route.', 2500);
      Object.assign(off, { wasOn: true, since: null, ignored: false, progress: near.along });
      $('off-route').hidden = true;
      clearBack();
      return;
    }
    if (!off.wasOn) return; // looking at a route from somewhere else isn't being off it
    // following the way back counts as being on course
    if (off.back && nearestOnLine(off.back, pos.c).d <= limit) {
      off.since = null;
      $('off-route').hidden = true;
      return;
    }
    off.since ??= now;
    if (off.ignored || now - off.since < OFF_MS) return;
    $('off-text').textContent = `You’re about ${fmtM(near.d)} off the route.`;
    $('off-route').hidden = false;
  }
  $('off-ignore').addEventListener('click', () => {
    off.ignored = true; // until you are back on the route
    $('off-route').hidden = true;
  });
  $('off-back').addEventListener('click', async () => {
    $('off-route').hidden = true;
    const pos = off.pos;
    if (!pos || mode !== 'view') return;
    const line = coordsOf(route);
    // the nearest spot on the part of the route you haven't walked yet
    const target = nearestOnLine(line, pos.c, off.progress) ?? nearestOnLine(line, pos.c);
    if (!router && !routerFailed) toast('Loading the path network…', 8000);
    await routerDone;
    if (off.pos !== pos && !off.pos) return; // GPS was turned off meanwhile
    const from = router?.snap(pos.c, 300);
    const to = router?.snap(target.point, 40);
    const path = from && to ? router.route(from, to) : null;
    const coords = path ? [pos.c, ...path] : [pos.c, target.point];
    off.back = coords;
    off.since = null;
    map.getSource('route-back')?.setData({ type: 'Feature', properties: { mode: path ? 'path' : 'line' }, geometry: { type: 'LineString', coordinates: coords } });
    const b = coords.reduce((bb, c) => bb.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0]));
    map.fitBounds(b, { padding: { top: 120, left: 50, right: 80, bottom: $('route').offsetHeight + 60 }, pitch: map.getPitch(), bearing: map.getBearing(), duration: 800, maxZoom: 16.5 });
    toast(path ? `The pale line is the way back to your route: ${fmtM(lineLength(coords))} on mapped paths.`
      : 'No mapped path joins you to the route, so the dashed line is straight. Check the ground before you follow it.', 7000);
  });

  // ---- states ----
  function setExpanded(open) {
    $('route').classList.toggle('open', open);
    $('rt-more-info').hidden = !open;
    $('rt-expand').setAttribute('aria-expanded', String(open));
    $('rt-expand').setAttribute('aria-label', open ? 'Hide route details' : 'Show route details');
    if (open) requestAnimationFrame(() => drawProfile());
  }

  function setMode(m) {
    mode = m;
    resetOff();
    $('bar').hidden = m !== 'idle';
    $('route').hidden = m === 'idle';
    $('status').hidden = m === 'plan';
    $('hint').hidden = m !== 'plan';
    $('acts-plan').hidden = m !== 'plan';
    $('acts-view').hidden = m !== 'view';
    $('acts-ai').hidden = m !== 'plan';
    $('rt-name').textContent = route.name || (m === 'plan' ? 'New route' : defaultName());
    map.getCanvas().style.cursor = m === 'plan' ? 'crosshair' : '';
    setExpanded(m === 'view');
    if (m === 'idle') {
      route = blank();
      history.length = 0;
      notes.reset();
      refresh();
    } else renderMarkers();
    showCount();
    showSave();
  }

  function finish() {
    if (route.points.length < 2) return setMode('idle');
    const isNew = !route.id;
    keep();
    history.length = 0;
    setMode('view');
    $('rt-name').textContent = route.name;
    requestAnimationFrame(fitRoute);
    if (isNew) toast('Not saved yet. Tap Save to keep this route.');
  }

  $('plan').addEventListener('click', () => {
    route = blank();
    setMode('plan');
    refresh();
  });
  $('open-routes').addEventListener('click', openList);
  $('routes-new').addEventListener('click', () => {
    $('routes').close();
    route = blank();
    setMode('plan');
    refresh();
  });
  $('routes-gpx').addEventListener('click', () => $('rt-file').click());
  // for a link copied from an AI chat or a message (on an iPhone, tapping it would open Safari instead)
  $('routes-link').addEventListener('click', async () => {
    $('routes').close();
    const text = await ask({ title: 'Paste a route link', value: '', ok: 'Open' });
    if (!text) return;
    const at = text.indexOf('?');
    const opened = at >= 0 && (await openLink(text.slice(at).split('#')[0].trim())) !== false;
    if (!opened) toast('That isn’t a Lakes 3D route link. Copy the whole link and try again.');
  });
  $('rt-file').addEventListener('change', (e) => {
    const f = e.target.files[0];
    if (f) {
      $('routes').close();
      importFile(f);
    }
    e.target.value = '';
  });

  $('rt-done').addEventListener('click', finish);
  $('rt-close').addEventListener('click', () => {
    if (mode === 'plan' && route.points.length >= 2) keep();
    setMode('idle');
  });
  $('rt-save').addEventListener('click', () => {
    if (persist()) toast('Saved to your routes.', 2200);
  });
  $('rt-expand').addEventListener('click', () => setExpanded($('rt-more-info').hidden));
  document.querySelector('#route .nums').addEventListener('click', () => setExpanded($('rt-more-info').hidden));
  $('rt-undo').addEventListener('click', () => {
    if (!history.length) return;
    const { id, name } = route; // undo changes the line, never which saved route this is
    route = { ...history.pop(), id, name };
    refresh();
  });
  $('rt-clear').addEventListener('click', () => {
    if (!route.points.length) return;
    pushHistory(); // Undo brings it back
    Object.assign(route, { points: [], legs: [] });
    refresh();
    toast('Cleared. Undo brings it back.');
  });
  $('rt-snap').addEventListener('click', () => setSnap(!snapOn));
  $('rt-edit').addEventListener('click', () => {
    setMode('plan');
    refresh();
  });
  $('rt-export').addEventListener('click', exportGpx);

  /** This route as a link: the points to pass through (the same form the AI connector sends). */
  function routeLink() {
    const pts = [];
    route.legs.forEach((leg, i) => {
      if (i === 0) pts.push(leg.coords[0]);
      // an imported track is one long leg: describe it by points along it, so it is redrawn as walked
      if (leg.mode === 'track') {
        const step = Math.max(1, Math.ceil(leg.coords.length / 120));
        for (let k = step; k < leg.coords.length - 1; k += step) pts.push(leg.coords[k]);
      }
      pts.push(leg.coords[leg.coords.length - 1]);
    });
    const p = pts.map((c) => `${c[0].toFixed(5)},${c[1].toFixed(5)}`).join(';');
    return `${location.origin}${location.pathname}?n=${encodeURIComponent(route.name || defaultName())}&p=${p}`;
  }

  // Hands the route to the walker's own AI assistant for a second opinion (needs the Lakes 3D connector).
  $('rt-check').addEventListener('click', async () => {
    if (route.points.length < 2) return;
    const text = `Check this Lakes 3D route for anything wrong or harder than it looks, and tell me what you find: ${routeLink()}`;
    try {
      if (matchMedia('(pointer: coarse)').matches && navigator.share) {
        await navigator.share({ text });
        return;
      }
      await navigator.clipboard.writeText(text);
      toast('Copied. Paste it into a chat with your AI assistant (it needs the Lakes 3D connector).', 5000);
    } catch (e) {
      if (e.name !== 'AbortError') toast('Couldn’t copy the route. Use Share as GPX instead.');
    }
  });
  // Plan with the walker's own AI assistant: it uses the Lakes 3D connector to plan on real paths.
  // Lakes 3D can't see which connectors someone's AI has, so the message asks the AI itself to check,
  // and to explain how to add the connector if it's missing.
  const connectorUrl = `${location.origin}/mcp`;
  $('ai-url').textContent = connectorUrl;
  function aiMessage() {
    const want = $('ai-ask').value.trim();
    const c = map.getCenter();
    const where = gridRef(c.lng, c.lat, 6);
    return [
      `Plan me a walk in the Lake District with Lakes 3D: ${want || `somewhere around ${where ?? 'where my map is looking'}, you choose something good`}.`,
      'Use the Lakes 3D tools (nearby_walks, search_places, plan_route) so the route follows real mapped paths, show me the route and its checks, and give me the link to open it in Lakes 3D.',
      'A good walk matters more than hitting any time or distance I gave exactly: treat those as a guide. Make it a round walk rather than there and back unless I ask otherwise, and tell me where to park, with a Google Maps link.',
      `If you don't have the Lakes 3D tools, don't plan the route from memory. Instead, tell me step by step how to add the Lakes 3D connector to this app (it's a remote MCP connector at ${connectorUrl}, no sign-in needed), and I'll ask again.`,
    ].join('\n\n');
  }
  $('rt-ai').addEventListener('click', () => {
    $('ai').showModal();
  });
  const openAi = (base) => {
    window.open(`${base}${encodeURIComponent(aiMessage())}`, '_blank', 'noopener');
    $('ai').close();
  };
  $('ai-claude').addEventListener('click', () => openAi('https://claude.ai/new?q='));
  $('ai-chatgpt').addEventListener('click', () => openAi('https://chatgpt.com/?q='));
  $('ai-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(aiMessage());
      toast('Copied. Paste it into a chat with your AI assistant.', 4000);
      $('ai').close();
    } catch {
      toast('Couldn’t copy. Try Open in Claude or ChatGPT instead.');
    }
  });

  $('rt-delete').addEventListener('click', async () => {
    const name = route.name || 'this route';
    if (!(await ask({ title: `Delete “${name}”?`, ok: 'Delete', danger: true }))) return;
    if (route.id) storeAll(loadAll().filter((r) => r.id !== route.id));
    else clearDraft();
    setMode('idle');
    toast('Route deleted.');
  });
  $('rt-name').addEventListener('click', async () => {
    const name = await ask({ title: 'Name this route', value: route.name || defaultName(), ok: 'Save' });
    if (!name) return;
    route.name = name;
    $('rt-name').textContent = name;
    if (route.points.length >= 2) keep();
  });

  function setSnap(on) {
    snapOn = on;
    localStorage.setItem('lakes-snap', on ? '1' : '0');
    $('rt-snap').setAttribute('aria-pressed', String(on));
    $('rt-snap').setAttribute('aria-label', on ? 'Follow paths: on' : 'Follow paths: off');
  }
  $('rt-snap').addEventListener('click', () => toast(snapOn ? 'Following paths.' : 'Straight lines: for ground with no path.', 2200));

  /**
   * The map's tap handler asks here first. Returns true when the tap belonged to route planning.
   */
  function handlesTap(e) {
    if (mode !== 'plan') return false;
    if (ptMenu) {
      closePtMenu();
      return true;
    }
    // a tap on the line itself bends the route there
    if (route.legs.length) {
      const r = 14;
      const hit = map.queryRenderedFeatures([[e.point.x - r, e.point.y - r], [e.point.x + r, e.point.y + r]], { layers: ['route-line', 'route-straight'] })[0];
      const leg = hit?.properties.leg;
      // on the line there are two things you could mean, so ask: bend this part, or walk on to here
      // (which is how you go back the way you came). An imported track can't be bent.
      if (hit && route.legs[leg] && route.legs[leg].mode !== 'track') {
        openMenu([e.lngLat.lng, e.lngLat.lat], [
          ['Bend route here', () => insertPoint(leg, e.lngLat)],
          ['Go here next', () => addPoint(e.lngLat)],
        ]);
        return true;
      }
    }
    addPoint(e.lngLat);
    return true;
  }

  /**
   * Open a route from a link: ?n=<name>&p=<lon,lat;lon,lat;...>
   * The link carries only the points to pass through; the line is drawn here, on this map's own
   * paths. That is how a route planned elsewhere (by an AI connector, say) gets into the app.
   */
  async function openLink(search = location.search) {
    const q = new URLSearchParams(search);
    const p = q.get('p');
    if (!p) return false;
    if (search === location.search) window.history.replaceState(null, '', location.pathname + location.hash); // don't reopen it on reload
    const pts = p.split(';').map((x) => x.split(',').map(Number)).filter((c) => c.length === 2 && c.every(Number.isFinite));
    if (pts.length < 2 || pts.length > 400) return toast('That route link is incomplete, so nothing was opened.');
    const again = loadAll().find((r) => r.link === p);
    if (again) return show(again); // opened before: show the saved copy rather than adding another
    toast('Opening the route…', 8000);
    await routerDone;
    const points = pts.map((c) => {
      const sn = router?.snap(c, 80);
      return { c: sn ? sn.point : c, snap: !!sn };
    });
    history.length = 0;
    route = { id: null, name: (q.get('n') || '').trim().slice(0, 60), link: p, points,
      legs: points.slice(1).map((b, i) => makeLeg(points[i], b)) };
    const straight = route.legs.filter((l) => l.mode === 'line').length;
    storeDraft();
    setMode('view');
    refresh();
    requestAnimationFrame(fitRoute);
    toast(straight ? `Opened, but ${straight} part${straight > 1 ? 's are' : ' is'} a straight line where no path joined up. Check it before you rely on it.`
      : `Opened “${route.name}”. Tap Save to keep it.`, 5000);
  }

  setSnap(snapOn);
  setMode('idle');
  openLink();

  // handy for testing
  window.routes = { onPosition, addPoint: (lng, lat) => addPoint({ lng, lat }), insertPoint, get route() { return route; }, get stats() { return stats; }, show, setMode, finish,
    importText: (t) => importFile(new File([t], 'x.gpx')), router: () => router };

  /** Don't lose a half-drawn route (called before the page reloads, or when the app is closed). */
  const saveNow = () => {
    if (mode === 'plan' && route.points.length >= 2) keep();
  };
  window.addEventListener('pagehide', saveNow);

  return { handlesTap, saveNow, onPosition };
}

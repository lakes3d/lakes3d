import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { PMTiles, Protocol, SharedPromiseCache } from 'pmtiles';
import '@fontsource-variable/bricolage-grotesque/opsz.css';
import './app.css';
import { gridRef } from './gridref.js';
import { MAP_ONLY_LAYERS, buildStyle } from './style.js';
import { setupDetail } from './detail.js';
import { createElevation } from './elevation.js';
import { loadRouter } from './routes/router.js';
import { setupRoutes } from './routes/ui.js';
import { setupSearch } from './search.js';
import { setupGps } from './gps.js';
import { requireTerms } from './terms.js';
import { installed, setupInstall } from './install.js';
import { $, setupSheets, toast, trackDock } from './ui.js';
import { downloadOffline, loadOffline, makeSources, note, offlineMeta, canSaveOffline, noteLost, partialOffline, recoverOffline, scopeAtOpen, storageReport } from './storage.js';

const ATTRIBUTION =
  '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors · ' +
  'LIDAR © Environment Agency (Open Government Licence)';

// ?test=a|b|c loads a bake-off variant (tiles/manifest-<x>.json) and skips the offline copy
const TEST = new URLSearchParams(location.search).get('test');

async function getManifest() {
  try {
    const res = await fetch(TEST ? `tiles/manifest-${TEST}.json` : 'tiles/manifest.json', { cache: 'no-cache' });
    if (res.ok) return await res.json();
  } catch {
    /* offline */
  }
  return null;
}

// the loading screen goes once the map has drawn, or as soon as there's a message to read instead
function hideSplash() {
  const s = $('splash');
  if (!s || s.classList.contains('gone')) return;
  s.classList.add('gone');
  setTimeout(() => s.remove(), 600);
}
setTimeout(hideSplash, 15000); // never stuck behind it

let installer = { suggestAfterDownload() {}, saveInAppFirst: async () => false };
let downloading = false; // a map download is running: don't reload the page for an app update
let pendingReload = false;

async function start() {
  if (!TEST) requireTerms(); // the map loads behind it, but can't be used until accepted
  installer = setupInstall();
  const scope = TEST ? null : await scopeAtOpen(); // what's left of this site's saved data, before reading it
  const [manifest, saved] = await Promise.all([getManifest(), TEST ? null : loadOffline()]);
  // a map was saved here before but can't be read now (the files went missing, or only half survived)
  const hadSaved = !saved && !!offlineMeta();
  const offline = saved ?? (TEST ? null : await recoverOffline(manifest));
  const lost = hadSaved && !offline;
  if (!TEST) {
    const how = saved ? 'saved map found' : offline ? 'record was missing, files found and used' : hadSaved ? 'saved map LOST' : 'no saved map';
    note(`open (${installed() ? 'installed' : 'tab'}${manifest ? '' : ', no signal'}): ${how}`);
    if (lost) noteLost(scope);
  }
  // no saved copy and no connection: a remembered manifest alone can't show a map
  if (!offline && (!manifest || navigator.onLine === false)) {
    $('status-text').textContent = 'No map yet. Go online once to get it.';
    hideSplash();
    return;
  }

  const sources = makeSources(offline, manifest);
  const protocol = new Protocol();
  maplibregl.addProtocol('pmtiles', protocol.tile);
  const pm = {};
  for (const [kind, src] of Object.entries(sources)) {
    pm[kind] = new PMTiles(src);
    protocol.add(pm[kind]);
  }
  const hasImagery = !!sources.imagery;
  // close-up detail generated on the device (needs the sharp texture and the ground-type map)
  let detailReady = null;
  if (hasImagery && pm.ground) {
    const baseUrl = `${location.origin}${location.pathname.replace(/[^/]*$/, '')}`;
    detailReady = setupDetail(maplibregl, { imagery: pm.imagery, ground: pm.ground, baseUrl }).catch((e) => {
      console.warn('close-up detail unavailable', e);
      return null;
    });
  }

  const bounds = (offline && offlineMeta()?.bounds) || manifest?.bounds || [-3.62, 54.13, -2.55, 54.79];
  const pad = 0.15;
  // Drawing cost grows with the number of screen pixels. Phones have very dense screens, so cap the
  // detail at 2 pixels per point (sharp to the eye) and at about 3.5 million pixels in all, and
  // skip edge smoothing on phones, where the dense screen hides jagged edges anyway.
  const phone = matchMedia('(pointer: coarse)').matches;
  const pixelRatio = Math.max(1, Math.min(devicePixelRatio || 1, 2, Math.sqrt(3.5e6 / (innerWidth * innerHeight))));
  const map = new maplibregl.Map({
    container: 'map',
    style: buildStyle({
      bounds,
      glyphs: `${location.origin}${location.pathname.replace(/[^/]*$/, '')}fonts/{fontstack}/{range}.pbf`,
      attribution: ATTRIBUTION,
      hasImagery,
      hasImageryBase: !!sources.imagerybase,
    }),
    pixelRatio,
    center: [-3.0186, 54.527],
    zoom: 13.6,
    pitch: 62,
    bearing: 255,
    maxPitch: 75, // past this, the far distance needs a great many tiles for very little
    minZoom: 8,
    maxZoom: 20,
    maxBounds: [bounds[0] - pad, bounds[1] - pad, bounds[2] + pad, bounds[3] + pad],
    attributionControl: { compact: true },
    hash: true,
    canvasContextAttributes: { antialias: !phone, preserveDrawingBuffer: !!TEST },
    fadeDuration: 200,
  });
  window.map = map; // handy for debugging
  // first full draw (tiles in), or 5 s after the style loads if tiles are slow on a weak signal
  map.once('idle', hideSplash);
  map.once('load', () => setTimeout(hideSplash, 5000));
  // the summit mark beside fell names: drawn here, not as a text character (a ▲ in the label
  // spoilt the first letter of the name)
  map.on('styleimagemissing', ({ id }) => {
    if (id !== 'summit' || map.hasImage('summit')) return;
    const r = 2;
    const s = 9 * r;
    const cv = document.createElement('canvas');
    cv.width = cv.height = s;
    const g = cv.getContext('2d');
    g.beginPath();
    g.moveTo(s / 2, 1.5 * r);
    g.lineTo(s - 1.5 * r, s - 2 * r);
    g.lineTo(1.5 * r, s - 2 * r);
    g.closePath();
    g.lineJoin = 'round';
    g.lineWidth = 1.6 * r;
    g.strokeStyle = 'rgba(250,248,240,0.95)';
    g.stroke();
    g.fillStyle = '#4a3a2a';
    g.fill();
    map.addImage('summit', g.getImageData(0, 0, s, s), { pixelRatio: r });
  });
  if (TEST) window.maplibregl = maplibregl;

  // A tile whose request fails (a dropped connection, a busy server) would stay as a blank or
  // wrong-looking square for as long as it is on screen. Try it again a few times, backing off.
  const retries = new Map();
  map.on('error', (e) => {
    const c = e.tile?.tileID?.canonical;
    if (!c || !e.sourceId) return console.warn('[map]', e.error?.message ?? e.error);
    const key = `${e.sourceId}/${c.z}/${c.x}/${c.y}`;
    const n = (retries.get(key) ?? 0) + 1;
    if (n > 4) return console.warn('[map] gave up on tile', key, e.error?.message);
    retries.set(key, n);
    // PMTiles remembers a failed index read; forget it so the retry really reads again
    const kind = /^pmtiles:\/\/(\w+)/.exec(map.getSource(e.sourceId)?.url ?? '')?.[1];
    if (kind && pm[kind]) pm[kind].cache = new SharedPromiseCache();
    setTimeout(() => {
      retried = true;
      try {
        map.refreshTiles(e.sourceId, [{ x: c.x, y: c.y, z: c.z }]);
      } catch {
        /* source removed meanwhile */
      }
    }, 300 * 2 ** n);
  });
  // In 3D the map is painted onto squares draped over the terrain. After a failed tile has been
  // fetched again, repaint just the drape (once), so the retried tile actually shows.
  let retried = false;
  map.on('sourcedata', (e) => {
    if (!retried || !e.tile || !map.terrain) return;
    retried = false;
    map.once('idle', () => {
      map.terrain?.tileManager?.freeRtt?.();
      map.triggerRepaint();
    });
  });

  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
  // credits start folded away behind the (i); they are also in the menu
  map.once('load', () => {
    const a = document.querySelector('.maplibregl-ctrl-attrib');
    a?.classList.remove('maplibregl-compact-show');
    a?.removeAttribute('open');
  });

  let is3d = true;
  const setTerrain = () => map.setTerrain(is3d ? { source: 'dem', exaggeration: 1 } : null);
  map.on('load', setTerrain);

  $('toggle3d').addEventListener('click', () => {
    if (!map.isStyleLoaded()) return; // not ready yet; the button would get out of step with the map
    is3d = !is3d;
    setTerrain();
    $('toggle3d').setAttribute('aria-pressed', String(is3d));
    map.easeTo({ pitch: is3d ? 60 : 0, duration: 600 });
  });
  // the north arrow only appears once the map is turned, and points to north
  const showNorth = () => {
    const b = map.getBearing();
    $('north').hidden = Math.abs(b) < 1;
    $('north-icon').style.transform = `rotate(${-b}deg)`;
  };
  map.on('rotate', showNorth);
  showNorth();
  $('north').addEventListener('click', () => map.easeTo({ bearing: 0, duration: 500 }));

  // Map / Photo switch
  const photoBtn = $('photo');
  if (!hasImagery) photoBtn.hidden = true;
  let photo = (TEST || localStorage.getItem('lakes-photo') === '1') && hasImagery;
  if (detailReady) {
    const addDetail = async () => {
      const ok = await detailReady;
      console.info('[detail] setup', ok === null ? 'failed' : 'ready');
      if (ok === null) return;
      const hdr = await pm.imagery.getHeader();
      map.addSource('detail', {
        type: 'raster',
        tiles: ['detail://{z}/{x}/{y}'],
        tileSize: 256,
        minzoom: hdr.maxZoom + 1,
        maxzoom: 19,
        bounds: [hdr.minLon, hdr.minLat, hdr.maxLon, hdr.maxLat],
      });
      map.addLayer(
        { id: 'imagery-detail', type: 'raster', source: 'detail', minzoom: hdr.maxZoom,
          layout: { visibility: photo ? 'visible' : 'none' },
          paint: { 'raster-fade-duration': 0, 'raster-resampling': 'linear' } },
        'hillshade',
      );
      console.info('[detail] layer added');
    };
    if (map.loaded()) addDetail();
    else map.once('load', addDetail);
  }

  let mapSky = null;
  // haze only towards the horizon: nothing over the ground near the viewer (no frosted look)
  const PHOTO_SKY = {
    'sky-color': '#7fa9d1',
    'horizon-color': '#d6e0e8',
    'fog-color': '#b9c8d4',
    'sky-horizon-blend': 0.5,
    'horizon-fog-blend': 0.4,
    'fog-ground-blend': 0.92,
    'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 9, 0.7, 13, 0.25, 15, 0],
  };
  const applyPhoto = () => {
    map.setLayoutProperty('imagery', 'visibility', photo ? 'visible' : 'none');
    if (map.getLayer('imagery-base')) map.setLayoutProperty('imagery-base', 'visibility', photo ? 'visible' : 'none');
    if (map.getLayer('imagery-detail')) map.setLayoutProperty('imagery-detail', 'visibility', photo ? 'visible' : 'none');
    for (const id of MAP_ONLY_LAYERS) map.setLayoutProperty(id, 'visibility', photo ? 'none' : 'visible');
    // the photo already has real shadows, so use lighter LIDAR shading on top
    // a sharp texture already has the LIDAR detail baked in, so only a touch of live shading
    const sharpTexture = (map.getSource('imagery')?.maxzoom ?? 0) >= 16;
    // the sharp texture has sun, cast shadows and soft hollow shading baked in: only a trace of live shading
    map.setPaintProperty('hillshade', 'hillshade-exaggeration', photo ? (sharpTexture ? 0 : 0.3) : 0.45);
    // photo mode: soft summer haze, so distant fells fade into blue-grey and the view has depth
    if (!mapSky) mapSky = map.getStyle().sky;
    map.setSky(photo ? PHOTO_SKY : mapSky);
    // the sharp texture is lit by an early-afternoon sun from the SSW, so match the live shading to it
    if (photo && sharpTexture) {
      map.setPaintProperty('hillshade', 'hillshade-method', 'standard');
      map.setPaintProperty('hillshade', 'hillshade-illumination-anchor', 'map');
      map.setPaintProperty('hillshade', 'hillshade-illumination-direction', 210);
      map.setPaintProperty('hillshade', 'hillshade-illumination-altitude', 40);
    } else if (sharpTexture) {
      // back to the map's own soft, all-round shading
      map.setPaintProperty('hillshade', 'hillshade-method', 'multidirectional');
      map.setPaintProperty('hillshade', 'hillshade-illumination-anchor', 'viewport');
      map.setPaintProperty('hillshade', 'hillshade-illumination-direction', [270, 315, 0, 330]);
      map.setPaintProperty('hillshade', 'hillshade-illumination-altitude', [30, 30, 30, 30]);
    }
    map.setPaintProperty('contour', 'line-opacity', ['case', ['==', ['get', 'index'], 1], photo ? 0.5 : 0.75, photo ? 0.25 : 0.45]);
    // labels need stronger halos over the photo (lakes come out very dark)
    map.setPaintProperty('water-label', 'text-color', photo ? '#e8f3fb' : '#2f6a99');
    map.setPaintProperty('water-label', 'text-halo-color', photo ? 'rgba(10,30,45,0.8)' : 'rgba(255,255,255,0.7)');
    map.setPaintProperty('path', 'line-width', ['interpolate', ['linear'], ['zoom'], 12, photo ? 1.2 : 0.9, 16, photo ? 2.8 : 2.2]);
    map.setPaintProperty('path', 'line-color', photo ? '#e0533a' : '#b23a28');
    map.setPaintProperty('path-scramble', 'line-color', photo ? '#d59cf5' : '#6a2a8a');
    photoBtn.setAttribute('aria-pressed', String(photo));
  };
  if (hasImagery) {
    map.on('load', applyPhoto);
    photoBtn.addEventListener('click', () => {
      photo = !photo;
      localStorage.setItem('lakes-photo', photo ? '1' : '0');
      if (map.isStyleLoaded()) applyPhoto();
      else map.once('idle', applyPhoto);
    });
  }

  // Route planning: heights from the terrain file, path network for snapping (if this download has one)
  const elevation = createElevation(pm.terrain);
  const pathsSrc = offline?.paths ?? (manifest?.files?.paths ? new URL(`tiles/${manifest.files.paths.name}`, location.href).href : null);
  const placesRef = { get: () => [], ready: () => Promise.resolve(null) }; // filled in once search is set up below
  const routes = setupRoutes(map, { elevation, routerReady: pathsSrc ? loadRouter(pathsSrc) : null, getPlaces: () => placesRef.get(), placesReady: () => placesRef.ready() });

  // A marker with a small label: the grid reference and height where you tapped, or a place you searched for
  let pin = null;
  const clearPin = () => {
    pin?.remove();
    pin = null;
  };
  async function showPin(c, title, detail = '') {
    clearPin();
    // the Lakes 3D mark is itself a map pin: its tip sits on the spot, the label beside its head
    const el = document.createElement('div');
    el.className = 'pin';
    el.innerHTML = '<img src="/brand/mark.svg" alt="" width="30" height="31" />';
    const tag = document.createElement('div');
    tag.className = 'tag';
    tag.innerHTML = '<div class="p"><span></span><small></small></div>';
    tag.querySelector('span').textContent = title;
    const opts = { opacity: '1', opacityWhenCovered: '1' };
    const parts = [
      new maplibregl.Marker({ element: el, anchor: 'bottom', offset: [0, 2], ...opts }).setLngLat(c).addTo(map),
      new maplibregl.Marker({ element: tag, anchor: 'left', offset: [20, -19], ...opts }).setLngLat(c).addTo(map),
    ];
    const mine = (pin = { remove: () => parts.forEach((m) => m.remove()) });
    const h = await elevation.at(c[0], c[1]);
    if (pin !== mine) return;
    tag.querySelector('small').textContent = [detail, h != null ? `${Math.round(h)} m` : ''].filter(Boolean).join(' · ');
  }
  // Tap the map for the grid reference and height at that spot; a second tap puts it away
  map.on('click', (e) => {
    if (routes.handlesTap(e)) return clearPin();
    if (pin) return clearPin();
    showPin([e.lngLat.lng, e.lngLat.lat], gridRef(e.lngLat.lng, e.lngLat.lat) ?? 'Off the grid');
  });

  // Search: place names from the offline index (if this download has one), and grid references
  const placesSrc = offline?.places ?? (manifest?.files?.places ? new URL(`tiles/${manifest.files.places.name}`, location.href).href : null);
  const search = setupSearch(map, {
    source: placesSrc,
    onPick: (r) => showPin(r.c, r.name, r.kind === 'Grid reference' ? '' : gridRef(r.c[0], r.c[1], 6) ?? ''),
  });

  placesRef.get = search.places;

  // GPS: your position on the map (works with no signal)
  setupGps(map, {
    bounds,
    onPosition: (p) => routes.onPosition(p),
    onTapPosition: (c, accuracy) => showPin(c, gridRef(c[0], c[1]) ?? 'Off the grid', `You are here${accuracy > 15 ? ` (±${Math.round(accuracy)} m)` : ''}`),
  });
  placesRef.ready = search.placesReady;

  setupSheets();
  trackDock();
  setupOffline(manifest, offline, routes, lost);
}

function setupOffline(manifest, offline, routes, lost) {
  const btn = $('offline');
  const mb = (n) => `${Math.round(n / 1e6)} MB`;
  const status = (cls, text) => {
    $('status-dot').className = `dot ${cls}`;
    $('status-text').textContent = text;
  };
  const date = (v) => {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(v || '');
    return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  };
  $('status').addEventListener('click', () => $('menu').showModal());
  $('menu-btn').addEventListener('click', () => $('menu').showModal());

  // Menu → Storage check: what the app can see of its saved map, to copy and send if it goes missing
  const diag = $('diag');
  $('diag-row').addEventListener('toggle', async (e) => {
    if (e.target.open) diag.textContent = await storageReport(manifest);
  });
  $('diag-copy').addEventListener('click', async () => {
    const text = await storageReport(manifest);
    diag.textContent = text;
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied. Paste it into a message.', 2500);
    } catch {
      getSelection().selectAllChildren(diag); // copy by hand if the clipboard is blocked
    }
  });

  const size = manifest ? Object.values(manifest.files).reduce((s, f) => s + f.size, 0) : 0;
  const update = manifest && offline && offline.version !== manifest.version;

  if (!canSaveOffline()) {
    status('stream', 'Streaming');
    $('offline-detail').textContent = 'This browser can’t save the map for offline use.';
    return;
  }
  if (offline && !update) {
    status('saved', 'Saved offline');
    $('offline-detail').textContent = `Saved on this phone · ${date(offline.version)}`;
    $('offline-ok').hidden = false;
    return;
  }
  if (!manifest) return;
  status(offline ? 'saved' : 'stream', offline ? 'Saved offline · update ready' : 'Streaming');
  $('offline-detail').textContent = offline
    ? `A newer map is ready · ${mb(size)}`
    : lost
      ? `Your saved map isn’t on this phone any more. Phones clear saved maps when their storage is nearly full: free up a few GB, then download it again (${mb(size)}).`
      : `Not saved yet. Download once (${mb(size)}) and it works with no signal. Keep a few GB free on your phone, or it may clear the map.`;
  btn.textContent = offline ? 'Update' : 'Download';
  btn.hidden = false;
  // a download that stopped part-way (the app was closed, or the signal went): offer to carry on
  if (!offline) {
    partialOffline(manifest).then((got) => {
      if (got <= 0 || got >= size || btn.hidden) return;
      btn.textContent = 'Carry on';
      status('stream', 'Not saved yet');
      $('offline-detail').textContent = `The download stopped at ${Math.round((got / size) * 100)}% (${mb(got)} of ${mb(size)}). Tap Carry on to finish it.`;
    });
  }
  if (lost) toast('Your saved offline map is missing, most likely because the phone was short of storage. Free up some space, then download it again from the menu before you head out.', 9000);

  btn.addEventListener('click', async () => {
    // iPhone: Safari and the home-screen app keep separate storage, so save the map inside the app
    if (!offline && (await installer.saveInAppFirst())) return;
    btn.hidden = true;
    $('offline-meter').hidden = false;
    downloading = true;
    note(`download: started (${installed() ? 'installed' : 'tab'})`);
    // keep the screen on: with the screen off, Android pauses the app and the download stops
    let wake = null;
    const lock = async () => {
      try {
        wake = await navigator.wakeLock?.request('screen');
      } catch {
        wake = null;
      }
    };
    await lock();
    const relock = () => document.visibilityState === 'visible' && downloading && lock();
    document.addEventListener('visibilitychange', relock);
    try {
      await downloadOffline(manifest, (f) => {
        $('offline-fill').style.width = `${(f * 100).toFixed(1)}%`;
        const pct = `${Math.round(f * 100)}%`;
        status('busy', `Downloading ${pct}`);
        $('offline-detail').textContent = `Downloading ${mb(size * f)} of ${mb(size)}. Keep Lakes 3D open on screen until it says Saved.`;
      });
      downloading = false;
      status('saved', 'Saved offline');
      $('offline-detail').textContent = 'Saved. Reloading…';
      toast('Map saved. It now works with no signal.', 3000);
      routes.saveNow(); // don't lose a half-drawn route to the reload
      installer.suggestAfterDownload(); // after the reload, suggest putting it on the home screen
      setTimeout(() => location.reload(), 700);
    } catch (err) {
      downloading = false;
      note(`download: stopped (${err.name}: ${err.message})`);
      $('offline-meter').hidden = true;
      btn.textContent = 'Carry on';
      btn.hidden = false;
      status(offline ? 'saved' : 'stream', offline ? 'Saved offline' : 'Not saved yet');
      $('offline-detail').textContent = `The download stopped before it finished (${err.message}), so the map isn’t saved yet. Tap Carry on: it picks up where it stopped.`;
      toast('The download stopped, so the map isn’t saved yet. Open the menu and tap Carry on.', 6000);
      if (pendingReload) location.reload();
    } finally {
      document.removeEventListener('visibilitychange', relock);
      wake?.release().catch(() => {});
    }
  });
}

// When a new version of the app has been downloaded in the background, switch to it straight away
// (otherwise a phone keeps showing the old version until the app is opened twice). A route being
// drawn is saved first, by the routes code, as the page unloads.
if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    if (downloading) {
      pendingReload = true; // after the download (a reload part-way would throw it away)
      return;
    }
    reloading = true;
    location.reload();
  });
}

start().catch((err) => {
  console.error(err);
  hideSplash();
  $('status-text').textContent = 'The map couldn’t start. Close and reopen the app.';
});

// GPS: where you are, on the map. Works with no signal (GPS comes from satellites, not the phone
// network), though the first fix can take a minute or two with no signal.
//
// The button cycles: off -> on and following you -> (once you move the map yourself) on, not
// following -> tap to follow again. Tap while following to turn it off.

import maplibregl from 'maplibre-gl';
import { $, toast } from './ui.js';

const EMPTY = { type: 'FeatureCollection', features: [] };

/** A circle of `r` metres around [lon, lat], as a polygon (for the accuracy ring). */
function circle([lon, lat], r) {
  const pts = [];
  const dLat = r / 111320;
  const dLon = r / (111320 * Math.cos((lat * Math.PI) / 180));
  for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * 2 * Math.PI;
    pts.push([lon + dLon * Math.cos(a), lat + dLat * Math.sin(a)]);
  }
  return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [pts] } };
}

export function setupGps(map, { bounds, onTapPosition, onPosition }) {
  const btn = $('locate');
  let watch = null;
  let following = false;
  let last = null; // { c: [lon, lat], accuracy, heading }
  let marker = null;
  let firstFix = true;

  const addLayers = () => {
    if (map.getSource('gps-accuracy')) return;
    map.addSource('gps-accuracy', { type: 'geojson', data: EMPTY });
    map.addLayer({ id: 'gps-accuracy', type: 'fill', source: 'gps-accuracy', paint: { 'fill-color': '#c6f04f', 'fill-opacity': 0.12 } });
    map.addLayer({ id: 'gps-accuracy-edge', type: 'line', source: 'gps-accuracy', paint: { 'line-color': '#c6f04f', 'line-width': 1.5, 'line-opacity': 0.6 } });
  };
  if (map.loaded()) addLayers();
  else map.once('load', addLayers);

  function setState() {
    const state = !watch ? 'off' : following ? 'follow' : 'on';
    $('back-to-me').hidden = state !== 'on' || !last;
    btn.dataset.state = state;
    btn.setAttribute('aria-pressed', String(state !== 'off'));
    btn.setAttribute('aria-label', state === 'off' ? 'Show where I am' : state === 'follow' ? 'Stop showing where I am' : 'Follow where I am');
  }

  function inside([lon, lat]) {
    return lon > bounds[0] && lon < bounds[2] && lat > bounds[1] && lat < bounds[3];
  }

  function show(pos) {
    const { longitude, latitude, accuracy, heading, speed } = pos.coords;
    const c = [longitude, latitude];
    // a direction only once you're actually moving (standing still, GPS headings are noise)
    const moving = speed != null && speed > 0.6 && heading != null && !Number.isNaN(heading);
    last = { c, accuracy, heading: moving ? heading : last?.heading ?? null };
    onPosition?.(last); // route following: have you left the route?
    if (!inside(c)) {
      // how far outside the mapped area you are
      const nx = Math.min(Math.max(longitude, bounds[0]), bounds[2]);
      const ny = Math.min(Math.max(latitude, bounds[1]), bounds[3]);
      const km = Math.round(Math.hypot((longitude - nx) * 65, (latitude - ny) * 111));
      const reachable = map.getMaxBounds()?.contains(c) ?? true;
      if (firstFix) {
        toast(reachable
          ? `GPS found you, about ${km} km outside the area this map covers, so there’s no map under your dot.`
          : `GPS found you, about ${km} km from the area this map covers (the Lake District), so there’s nothing to show yet.`, 6000);
      }
      if (!reachable) {
        firstFix = false;
        return setState();
      }
    }
    if (!marker) {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'me';
      el.setAttribute('aria-label', 'Your position');
      el.innerHTML = '<span class="me-arrow"></span><span class="me-dot"></span>';
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (last) onTapPosition?.(last.c, last.accuracy);
      });
      marker = new maplibregl.Marker({ element: el, pitchAlignment: 'map', rotationAlignment: 'map', opacityWhenCovered: '1' }).setLngLat(c).addTo(map);
    } else marker.setLngLat(c);
    const arrow = marker.getElement().querySelector('.me-arrow');
    arrow.hidden = last.heading == null;
    if (last.heading != null) marker.setRotation(last.heading);
    map.getSource('gps-accuracy')?.setData(accuracy > 8 ? circle(c, Math.min(accuracy, 2000)) : EMPTY);

    if (firstFix) {
      firstFix = false;
      following = true;
      map.flyTo({ center: c, zoom: Math.max(map.getZoom(), 14.5), duration: 1400, essential: true });
      if (accuracy > 100) toast(`Rough position (to about ${Math.round(accuracy / 10) * 10} m). It gets better with a clear view of the sky.`, 4500);
    } else if (following) {
      map.easeTo({ center: c, duration: 700, essential: true });
    }
    setState();
  }

  function failed(err) {
    const msg = err.code === 1
      ? 'Location is turned off for this app. Allow it in your browser or phone settings, then try again.'
      : err.code === 3
        ? 'Still looking for a GPS signal. Find a clear view of the sky; it keeps trying.'
        : 'Your position isn’t available right now. It keeps trying.';
    toast(msg, 5000);
    if (err.code === 1) stop();
  }

  function start() {
    if (!('geolocation' in navigator)) return toast('This browser can’t use GPS.');
    firstFix = true;
    following = true;
    watch = navigator.geolocation.watchPosition(show, failed, { enableHighAccuracy: true, maximumAge: 5000, timeout: 60000 });
    toast('Finding your position…', 2500);
    setState();
  }

  function stop() {
    if (watch != null) navigator.geolocation.clearWatch(watch);
    watch = null;
    following = false;
    marker?.remove();
    marker = null;
    last = null;
    onPosition?.(null);
    map.getSource('gps-accuracy')?.setData(EMPTY);
    setState();
  }

  function backToMe() {
    following = true;
    if (last) map.easeTo({ center: last.c, zoom: Math.max(map.getZoom(), 14), duration: 700, essential: true });
    setState();
  }
  $('back-to-me').addEventListener('click', backToMe);

  btn.addEventListener('click', () => {
    if (!watch) return start();
    if (!following) return backToMe();
    stop();
    toast('GPS off.', 1500);
  });

  // moving the map yourself stops it following you (the dot stays)
  const unfollow = (e) => {
    if (e.originalEvent && following) {
      following = false;
      setState();
    }
  };
  map.on('dragstart', unfollow);
  map.on('rotatestart', unfollow);

  setState();
  return { position: () => last };
}

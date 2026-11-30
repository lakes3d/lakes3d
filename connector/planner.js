// Route planning for the AI connector. No AI in here: this is the same path network, router and
// place search the app uses, wrapped so an assistant can ask "join these places up" and get back
// a real route on real paths, with measured numbers and a link that opens it in Lakes 3D.

import { gridRef } from '../app/src/gridref.js';
import { buildIndex, findPlaces } from '../app/src/places.js';
import { walkMinutes } from '../app/src/routes/geo.js';
import { parkingNear } from '../app/src/routes/parking.js';
import { loadRouter } from '../app/src/routes/router.js';
import { NOT_CHECKED, preview, review } from '../app/src/routes/review.js';
import { describeWalk, walkDistance, walkLink, osmLink, walksNear } from './walks.js';

const SAC = ['', 'walking path', 'mountain path', 'rough mountain path needing sure feet', 'scrambling', 'hard scrambling', 'climbing'];
const AVOID_RADIUS = 250; // metres round a place to steer clear of
const AVOID_COST = 25; // an avoided path counts as 25 times its length, so it is only used if there is no other way
// A round walk is better than there and back. When more than half of the way back to the start is
// path already walked (a short shared stretch out of the village doesn't count), walked path counts
// as 3 times its length, so another way is taken where there is one. The way you came is used after
// all if the other way is more than 1.6 times as long, or adds road walking of more than 15% of its
// length. Safety first: it is also dropped if it is harder ground than the walk so far, or has a
// section more than 8 points steeper than anything so far (unless it is still under 35%).
const REUSE_COST = 3;
const LOOP_MIN_SHARED = 0.5;
const LOOP_MAX_EXTRA = 1.6;
const LOOP_MAX_ROAD = 0.15;
const LOOP_STEEPER = 8;
const LOOP_STEEP_OK = 35;

// Where the map data comes from is up to whoever runs this: files on disk, or a hosted file store.
// loadData() must resolve to { paths: Blob (the gzipped .lkp), places: object (the parsed places file) }.
let loadData = null;
let loaded = null;
export function configure(options) {
  loadData = options.loadData;
  loaded = null;
}
export const load = () =>
  (loaded ??= (async () => {
    const { paths, places, walks } = await loadData();
    return { router: await loadRouter(paths), index: buildIndex(places), walks: walks ?? [] };
  })().catch((err) => {
    loaded = null; // let the next request try again
    throw err;
  }));

const km = (a, b) => Math.hypot((a[0] - b[0]) * 65, (a[1] - b[1]) * 111);
const round = (n, d = 0) => Math.round(n * 10 ** d) / 10 ** d;
const describe = (p) => ({
  name: p.name,
  kind: p.kind,
  ...(p.ele ? { height_m: p.ele } : {}),
  grid_ref: gridRef(p.c[0], p.c[1], 6),
  lat: round(p.c[1], 5),
  lon: round(p.c[0], 5),
});

/** Places matching a name or grid reference, best first. `near` is an optional place name to prefer results close to. */
export async function searchPlaces({ query, near, limit = 8 }) {
  const { index } = await load();
  const nearC = near ? findPlaces(index, near, null, 1)[0]?.c : null;
  let found = findPlaces(index, query, nearC, nearC ? 60 : Math.min(20, limit));
  // with "near", closeness matters more than fame: the car park by the fell, not the best-known one
  if (nearC) found = found.sort((a, b) => b.score - km(b.c, nearC) * 6 - (a.score - km(a.c, nearC) * 6)).slice(0, Math.min(20, limit));
  return {
    query,
    results: found.map((p) => ({ ...describe(p), ...(p.guess ? { spelling_guess: true } : {}), ...(nearC ? { km_from_near: round(km(p.c, nearC), 1) } : {}) })),
  };
}

/** Turn "Helvellyn", "NY 342 151" or { lat, lon } into a position. */
function resolveStop(index, stop, near) {
  if (stop && typeof stop === 'object') {
    const c = [Number(stop.lon), Number(stop.lat)];
    if (!c.every(Number.isFinite)) return { error: 'needs lat and lon numbers' };
    return { name: stop.name ?? gridRef(c[0], c[1], 6) ?? 'point', kind: 'Point', c, ele: 0 };
  }
  const found = findPlaces(index, String(stop), near, 5);
  if (!found.length) return { error: `no place called "${stop}" on the Lakes 3D map` };
  const best = found[0];
  return {
    ...best,
    asked: String(stop),
    // other places with the same name, somewhere else (not the same village's pier or valley)
    others: found.slice(1).filter((p) => p.name === best.name && km(p.c, best.c) > 3).slice(0, 3)
      .map((p) => `${p.name} (${p.kind}, ${gridRef(p.c[0], p.c[1], 6)})`),
  };
}

function nearestName(index, c, kinds = ['Fell', 'Fellside', 'Crag', 'Ridge', 'Pass', 'Tarn', 'Waterfall']) {
  let best = null;
  for (const p of index) {
    if (!kinds.includes(p.kind)) continue;
    const d = km(p.c, c);
    if (d < 0.5 && (!best || d < best.d)) best = { d, name: p.name };
  }
  return best?.name ?? null;
}

/** Points every `gap` metres along a line, so the app redraws exactly this line rather than its own choice. */
function viaPoints(coords, gap) {
  const out = [];
  let since = 0;
  for (let i = 1; i < coords.length - 1; i++) {
    since += km(coords[i - 1], coords[i]) * 1000;
    if (since >= gap) {
      out.push(coords[i]);
      since = 0;
    }
  }
  return out;
}

/** All the scramble sections joined to edge e through other scramble sections: one named scramble, such as Striding Edge. */
function scrambleGroup(router, e0) {
  const seen = new Set([e0]);
  const todo = [e0];
  while (todo.length) {
    const e = todo.pop();
    for (const n of [router.ea[e], router.eb[e]]) {
      for (let i = router.adjStart[n]; i < router.adjStart[n + 1]; i++) {
        const f = Math.abs(router.adj[i]) - 1;
        if (!seen.has(f) && router.isScramble(f)) {
          seen.add(f);
          todo.push(f);
        }
      }
    }
  }
  return seen;
}

/** Known walks near a place (a name, grid reference or { lat, lon }), nearest first. */
export async function nearbyWalks({ near, radius_km = 5, limit = 6 }, { appUrl = 'http://127.0.0.1:5180/' } = {}) {
  const { index, walks } = await load();
  const at = resolveStop(index, near, null);
  if (at.error) throw new Error(`"${typeof near === 'string' ? near : JSON.stringify(near)}": ${at.error}. Use search_places to find the right name.`);
  const found = walksNear(walks, at.c, Math.min(radius_km, 25), Math.min(limit, 12));
  return {
    near: describe(at),
    walks: found.map((w) => describeWalk(w, appUrl, at.c)),
    ...(found.length ? {} : { note: `No mapped walks within ${radius_km} km. Plan one with plan_route instead.` }),
    source: 'Walks mapped by OpenStreetMap contributors (many are National Trust trails). Check the walk\'s own page for access, closures and conditions.',
  };
}

/**
 * Plan a walking route through the stops, in order, along mapped paths.
 * stops: place names, grid references or { lat, lon }. avoid: place names to steer clear of.
 */
export async function planRoute({ name, stops, round_trip = false, same_way_back = false, avoid = [], avoid_scrambles, date, start_time }, { appUrl = 'http://127.0.0.1:5180/', maxStops = 25 } = {}) {
  const { router, index, walks } = await load();
  const warnings = [];
  if (!Array.isArray(stops) || stops.length < (round_trip ? 1 : 2)) throw new Error('Give at least two stops (or one stop with round_trip).');
  if (stops.length > maxStops) throw new Error(`Too many stops: ${maxStops} at most. Leave out places the path passes anyway.`);
  if (round_trip && stops.length < 2) throw new Error('A round walk needs at least one place to go to as well as the start, for example ["Tarn Hows car park", "Tarn Hows"]. Use nearby_walks to find a known round walk.');

  // 1. find each stop, preferring places near the previous one (there are two Red Tarns)
  const found = [];
  for (const s of stops) {
    const r = resolveStop(index, s, found.at(-1)?.c ?? null);
    if (r.error) throw new Error(`Stop "${typeof s === 'string' ? s : JSON.stringify(s)}": ${r.error}. Use search_places to find the right name.`);
    if (r.guess && found.length && km(r.c, found.at(-1).c) > 12) {
      throw new Error(`Stop "${r.asked}" isn't on the Lakes 3D map, and the closest spelling (${r.name}) is ${round(km(r.c, found.at(-1).c))} km from ${found.at(-1).name}, so it is probably not what was meant. Use search_places with near: "${found.at(-1).name}" to find a place that is on the map, or leave this stop out.`);
    }
    if (r.guess) warnings.push(`"${r.asked}" isn't on the map; used the closest spelling, ${r.name} (${r.kind}). Check that is what was meant.`);
    // after the first stop the nearest one to the previous stop is used, which is nearly always right
    else if (r.others?.length && !found.length) warnings.push(`More than one "${r.name}": used the ${r.kind.toLowerCase()} at ${gridRef(r.c[0], r.c[1], 6)}. Others: ${r.others.join('; ')}.`);
    found.push(r);
  }
  if (round_trip) found.push({ ...found[0] });

  // 2. put each stop on the path network
  for (const f of found) {
    f.snap = router.snap(f.c, 600);
    if (!f.snap) warnings.push(`No mapped path within 600 m of ${f.name}, so the route reaches it by a straight line across open ground.`);
    else if (f.snap.dist > 150) warnings.push(`The nearest mapped path is ${round(f.snap.dist, -1)} m from ${f.name}; the route uses that point.`);
  }

  // 3. places to steer clear of
  const centre = [found.reduce((s, f) => s + f.c[0], 0) / found.length, found.reduce((s, f) => s + f.c[1], 0) / found.length];
  const avoided = [];
  const avoidEdges = new Set();
  for (const a of avoid) {
    const r = resolveStop(index, a, centre);
    if (r.error) {
      warnings.push(`Couldn't avoid "${a}": ${r.error}.`);
      continue;
    }
    avoided.push(r.name);
    for (const e of router.edgesNear(r.c, AVOID_RADIUS)) avoidEdges.add(e);
  }
  // Scrambles: kept off by default (safety first). A scramble one of the stops is on (Striding Edge, Sharp
  // Edge) is allowed, as a whole; avoid_scrambles true keeps off all of them, false allows all of them.
  const allowed = new Set();
  if (avoid_scrambles === undefined) {
    for (const f of found) if (f.snap && router.isScramble(f.snap.e)) for (const e of scrambleGroup(router, f.snap.e)) allowed.add(e);
  }
  const keepOff = avoid_scrambles === false ? () => false : (e) => router.isScramble(e) && !allowed.has(e);
  const steering = avoidEdges.size > 0 || avoid_scrambles !== false;
  const penalty = steering ? (e) => (avoidEdges.has(e) || keepOff(e) ? AVOID_COST : 1) : undefined;

  // 4. join them up
  const legs = [];
  const legData = []; // what each leg is made of, for the review and the picture
  const linkPts = [];
  const total = { length: 0, up: 0, down: 0, road: 0, sac: 0, scramble: 0, rough: 0, steepest: null, straight: 0 };
  const walked = new Set(); // path sections used so far
  let otherWayBack = false;
  for (let i = 1; i < found.length; i++) {
    const a = found[i - 1];
    const b = found[i];
    const from = a.snap?.point ?? a.c;
    const to = b.snap?.point ?? b.c;
    let coords = a.snap && b.snap ? router.route(a.snap, b.snap, { penalty }) : null;
    // the last leg of a round walk: look for a way back that isn't the way out
    const closing = round_trip && !same_way_back && i === found.length - 1 && walked.size > 0;
    const shared = closing && coords ? (coords.parts ?? []).reduce((s, [e, , f]) => s + (walked.has(e) ? f * router.elen[e] : 0), 0) : 0;
    if (shared > coords?.info.length * LOOP_MIN_SHARED) {
      const loop = router.route(a.snap, b.snap, { penalty: (e) => (penalty?.(e) ?? 1) * (walked.has(e) ? REUSE_COST : 1) });
      const noHarder = loop && loop.info.sac <= total.sac && (loop.info.scramble ?? 0) <= (total.scramble > 0 ? Infinity : 0)
        && (loop.info.steepest?.grade ?? 0) <= Math.max(LOOP_STEEP_OK, (total.steepest?.grade ?? 0) + LOOP_STEEPER);
      const moreRoad = loop ? (loop.info.road ?? 0) - (coords.info.road ?? 0) : 0;
      if (noHarder && moreRoad <= loop.info.length * LOOP_MAX_ROAD && loop.info.length <= coords.info.length * LOOP_MAX_EXTRA && Math.abs(loop.info.length - coords.info.length) > 5) {
        coords = loop;
        otherWayBack = true;
      }
    }
    for (const [e] of coords?.parts ?? []) walked.add(e);
    let info = coords?.info;
    if (!coords) {
      if (a.snap && b.snap) warnings.push(`No mapped path joins ${a.name} and ${b.name}, so that part is a straight line. Do not present it as a path.`);
      const d = km(from, to) * 1000;
      coords = [from, to];
      info = { length: d, up: 0, down: 0, road: 0, sac: 0, scramble: 0, rough: 0, steepest: null };
      total.straight += d;
      legData.push({ from: a.name, to: b.name, coords, parts: [], info, straight: true });
    } else legData.push({ from: a.name, to: b.name, coords, parts: coords.parts ?? [], info, straight: false });
    if (i === 1) linkPts.push(from);
    // if we steered round something, pin the line down so the app draws this route, not its own shortest one
    if ((steering || (closing && otherWayBack)) && a.snap && b.snap) {
      const plain = router.route(a.snap, b.snap);
      if (!plain || Math.abs(plain.info.length - info.length) > 5) linkPts.push(...viaPoints(coords, 250));
    }
    linkPts.push(to);
    for (const k of ['length', 'up', 'down', 'road', 'scramble', 'rough']) total[k] += info[k] ?? 0;
    total.sac = Math.max(total.sac, info.sac);
    if (info.steepest && (!total.steepest || info.steepest.grade > total.steepest.grade)) total.steepest = info.steepest;
    legs.push({
      from: a.name,
      to: b.name,
      km: round(info.length / 1000, 1),
      ascent_m: round(info.up),
      descent_m: round(info.down),
      minutes: round(walkMinutes(info) / 5) * 5,
    });
    // did it have to cross somewhere we were asked to avoid?
    if (avoidEdges.size && coords.length > 2) {
      const hit = avoided.find((n) => {
        const p = resolveStop(index, n, centre);
        return coords.some((c) => km(c, p.c) * 1000 < AVOID_RADIUS * 0.6);
      });
      if (hit) warnings.push(`${a.name} to ${b.name} still passes ${hit}: there is no other mapped way between them. Change the stops to go a different way.`);
    }
  }
  if (avoid_scrambles === true && total.scramble > 0) warnings.push('Part of this route is still tagged as a scramble: there is no mapped way round it between these stops.');
  else if (avoid_scrambles === undefined && total.scramble > 0 && !allowed.size) warnings.push('Part of this route is still tagged as a scramble although none was asked for: there is no mapped way round it between these stops.');

  // 5. what the assistant should tell the walker
  const minutes = round(walkMinutes(total) / 5) * 5;
  if (total.scramble > 0) warnings.push(`About ${round(total.scramble, -1)} m is tagged as a scramble on the map (hands needed).`);
  else if (total.sac >= 3) warnings.push(`The hardest ground is tagged "${SAC[total.sac]}".`);
  if (linkPts.length > 300) throw new Error('This route is too long to send as one link. Split it into shorter routes.');

  const title = (name ?? '').trim() || (round_trip ? `${found[0].name} round` : `${found[0].name} to ${found.at(-1).name}`);
  const url = `${appUrl.replace(/\/?$/, '/')}?n=${encodeURIComponent(title.slice(0, 60))}&p=${linkPts.map((c) => `${round(c[0], 5)},${round(c[1], 5)}`).join(';')}`;
  const steep = total.steepest;
  const checked = review(router, index, legData, { date, start_time, minutes });

  // the shape of the walk: a loop, there and back, or one way (same sums as the review's "walked twice")
  const used = new Map();
  for (const l of legData) for (const [e, , f] of l.parts) used.set(e, (used.get(e) ?? 0) + f);
  let twice = 0;
  for (const [e, n] of used) if (n > 1.2) twice += Math.min(n - 1, 1) * router.elen[e];
  const apart = km(found[0].snap?.point ?? found[0].c, found.at(-1).snap?.point ?? found.at(-1).c);
  const shape = apart > 0.4 ? `one way: it finishes ${round(apart, 1)} km from the start, so the walker needs a way back`
    : twice > total.length * 0.42 ? `there and back: about ${round(twice / 1000, 1)} km is walked in both directions`
      : twice > 300 ? `round walk, with about ${round(twice / 1000, 1)} km of path walked twice`
        : 'round walk';
  const parking = parkingNear(index, found[0].snap?.point ?? found[0].c, 2000, 3);
  const result = {
    name: title,
    km: round(total.length / 1000, 1),
    ascent_m: round(total.up),
    descent_m: round(total.down),
    walking_time: `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`,
    walking_minutes: minutes,
    time_basis: "Naismith's rule (5 km/h plus 1 hour per 600 m of climb), with scrambling counted at about 1.5 km/h and rough mountain path at about 3 km/h; no stops, and slower in bad weather or with children",
    on_roads_km: round(total.road / 1000, 1),
    hardest_ground: total.sac ? SAC[total.sac] : 'not graded on the map',
    ...(steep ? { steepest_section: `${round(steep.grade)}% ${steep.uphill ? 'uphill' : 'downhill'}${nearestName(index, steep.c) ? ` near ${nearestName(index, steep.c)}` : ''}` } : {}),
    walk_shape: shape,
    ...(otherWayBack ? { way_back: 'The way back to the start was chosen to avoid the paths already walked, to make a round walk. Pass same_way_back: true to return the way you came.' } : {}),
    stops: found.map((f) => describe(f)),
    legs,
    // where to leave the car: car parks named on the map near the start
    ...(parking.length ? {
      parking_near_start: parking.map((p) => ({ name: p.name, grid_ref: gridRef(p.c[0], p.c[1], 6), metres_from_start: round(p.metres, -1), google_maps_directions: p.link })),
      parking_note: 'These are car parks named on OpenStreetMap, nearest first. The map does not record whether they are public, what they cost or how early they fill, so say so and suggest the walker checks.',
    } : { parking_note: 'No car park is named on the map within 2 km of the start. Use search_places with "car park" and near to look further, or say none was found.' }),
    ...(avoided.length ? { avoided } : {}),
    warnings,
    // the review: fixed checks on what the map records about this line
    checks: checked.findings.map(({ level, check, text }) => ({ level, check, text })),
    map_data_coverage: checked.coverage,
    ...(checked.daylight ? { daylight: checked.daylight } : {}),
    not_checked: NOT_CHECKED,
    // known walks close to this route, for ideas, comparison and their own pages
    ...(() => {
      const near = walks
        .map((w) => ({ w, d: Math.min(...found.map((f) => walkDistance(w, f.c))) }))
        .filter((x) => x.d <= 2.5 && x.w.km <= 40)
        .sort((a, b) => a.d - b.d)
        .slice(0, 3)
        .map((x) => describeWalk(x.w, appUrl, found[0].c));
      return near.length ? { walks_nearby: near.map(({ stops_for_plan_route, ...rest }) => rest) } : {};
    })(),
    open_in_lakes_3d: url,
    note: 'The line follows paths mapped in OpenStreetMap, which can be missing, wrong or out of date. Not every scramble or exposed section is tagged, and a route with no warnings is not thereby safe. Carry a paper map and compass.',
  };
  // the picture for the chat goes alongside the report, not inside it (the assistant doesn't need the coordinates)
  Object.defineProperty(result, 'preview', { enumerable: false, value: { name: title, km: result.km, ascent_m: result.ascent_m, walking_time: result.walking_time, url,
    walks: (result.walks_nearby ?? []).map((w) => ({ name: w.name, km: w.km, kind: w.kind, app: w.open_in_lakes_3d ?? null, page: w.website ?? w.map_page })),
    warnings: checked.findings.filter((f) => f.level === 'warning').map((f) => f.text), ...preview(router, index, legData, found, checked.findings) } });
  return result;
}

/**
 * Review a route: either one already planned (its open_in_lakes_3d link, or a link from the app's
 * "Check with AI") or a list of stops. Same report as planRoute, for a line that already exists.
 */
export async function checkRoute({ link, stops, date, start_time, ...rest }, ctx) {
  if (link) {
    const q = new URL(link.trim(), 'https://x/').searchParams;
    const pts = (q.get('p') ?? '').split(';').map((x) => x.split(',').map(Number)).filter((c) => c.length === 2 && c.every(Number.isFinite));
    if (pts.length < 2) throw new Error('That is not a Lakes 3D route link. It should contain "?n=...&p=..." with at least two points.');
    if (pts.length > 300) throw new Error('That link has too many points to check in one go.');
    const { index } = await load();
    // name the points where we can, so the report reads "Glenridding to Helvellyn", not coordinates
    const named = pts.map(([lon, lat]) => ({ lon, lat, name: nearestName(index, [lon, lat], ['Fell', 'Village', 'Hamlet', 'Town', 'Tarn', 'Pass', 'Car park', 'Ridge']) ?? gridRef(lon, lat, 6) ?? 'point' }));
    return planRoute({ name: q.get('n') ?? undefined, stops: named, date, start_time }, { ...ctx, maxStops: 300 });
  }
  if (!stops) throw new Error('Give either a route link or a list of stops.');
  return planRoute({ stops, date, start_time, same_way_back: true, ...rest }, ctx); // checking, not planning: keep the line as given
}


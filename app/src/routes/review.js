// Route review: fixed checks on a planned route, from what the path network records.
// These are measurements, not judgement. Where the map has no information the report says
// "not recorded": silence must never be read as "safe".

const km = (a, b) => Math.hypot((a[0] - b[0]) * 65, (a[1] - b[1]) * 111);
const round = (n, d = 0) => Math.round(n * 10 ** d) / 10 ** d;
const fmtKm = (m) => (m >= 950 ? `${round(m / 1000, 1)} km` : `${round(m, -1)} m`);
const BANDS = [8, 18, 30, 50]; // gentle, moderate, steep, very steep, extreme (the app's steepness colours)
export const bandOf = (grade) => BANDS.findIndex((b) => grade < b) + (grade >= 50 ? 5 : 0);

export const NOT_CHECKED = [
  'Steep drops beside the path (exposure)',
  'Weather, snow, ice, flooding and ground conditions on the day',
  'Whether each path still exists on the ground, and closures or diversions',
  'Stream crossings that the map marks only as a point',
  'Livestock, stiles, gates and access restrictions',
];

function nearest(index, c, kinds = ['Fell', 'Crag', 'Ridge', 'Pass', 'Tarn', 'Waterfall', 'Valley', 'Hamlet', 'Village']) {
  let best = null;
  for (const p of index) {
    if (!kinds.includes(p.kind)) continue;
    const d = km(p.c, c);
    if (d < 0.6 && (!best || d < best.d)) best = { d, name: p.name };
  }
  return best?.name ?? null;
}

/** "near A, B and C" from a list of positions (at most three different names). */
function where(index, points) {
  const names = [];
  for (const c of points) {
    const n = nearest(index, c);
    if (n && !names.includes(n)) names.push(n);
    if (names.length === 3) break;
  }
  if (!names.length) return '';
  return ` near ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]}`;
}

/**
 * legs: [{ from, to, coords, parts: [[edge, forwards, fraction]], info, straight }]
 * Returns { findings: [{ level: 'warning' | 'note', check, text, at? }], coverage: {...} }
 */
export function review(router, index, legs, { date, start_time, minutes } = {}) {
  const findings = [];
  const add = (level, check, text, at) => findings.push({ level, check, text, ...(at ? { at: [round(at[0], 5), round(at[1], 5)] } : {}) });
  const mid = (e) => {
    const c = router.edgeCoords(e);
    return c[Math.floor(c.length / 2)];
  };
  const total = legs.reduce((s, l) => s + l.info.length, 0) || 1;

  // 1. parts that are not on a mapped path at all
  for (const l of legs.filter((x) => x.straight)) {
    add('warning', 'off_path', `${l.from} to ${l.to} (${fmtKm(l.info.length)}) is a straight line, not a mapped path. There may be no way through on the ground.`, l.coords[0]);
  }

  // 2. walked twice
  const used = new Map();
  for (const l of legs) for (const [e, , f] of l.parts) used.set(e, (used.get(e) ?? 0) + f);
  let twice = 0;
  for (const [e, n] of used) if (n > 1.2) twice += Math.min(n - 1, 1) * router.elen[e];
  if (twice > 300) {
    add('note', 'walked_twice', twice > total * 0.42
      ? `This is a there-and-back walk: about ${fmtKm(twice)} is walked in both directions.`
      : `About ${fmtKm(twice)} of path is walked twice.`);
  }

  // 3. a leg that goes a long way round
  for (const l of legs) {
    const direct = km(l.coords[0], l.coords.at(-1)) * 1000;
    if (!l.straight && l.info.length > 2000 && direct > 300 && l.info.length / direct > 2.5) {
      add('warning', 'long_way_round', `${l.from} to ${l.to} is ${fmtKm(l.info.length)} on paths for ${fmtKm(direct)} in a straight line. Either the ground forces it, or the direct path isn't on the map. Check it looks right.`, l.coords[Math.floor(l.coords.length / 2)]);
    }
  }

  // 4 to 8: read every section of path used
  const steep = [];
  const lens = { path: 0, graded: 0, visKnown: 0, rough: 0, scramble: 0, faint: 0, minor: 0, main: 0 };
  const spots = { rough: [], scramble: [], faint: [], ford: [], main: [] };
  let fords = 0;
  const seen = new Set();
  for (const l of legs) {
    for (const [e, fwd, f] of l.parts) {
      const len = router.elen[e] * f;
      const cls = router.ec[e];
      const kind = cls & 3;
      const sac = (cls >> 2) & 7;
      const vis = (cls >> 6) & 3;
      if (kind === 0) {
        lens.path += len;
        if (sac) lens.graded += len;
        if (vis) lens.visKnown += len;
        if (cls & 32) (lens.scramble += len), spots.scramble.push(mid(e));
        else if (sac >= 3) (lens.rough += len), spots.rough.push(mid(e));
        if (vis === 3) (lens.faint += len), spots.faint.push(mid(e));
      } else if (kind === 1) lens.minor += len;
      else (lens.main += len), spots.main.push(mid(e));
      if (cls & 256 && !seen.has(e)) (fords += 1), spots.ford.push(mid(e));
      if (!seen.has(`${e}${fwd}`)) {
        const st = router.steepness(e, fwd);
        // the stored figure is the steepest ~80 m of the section, so say "a short stretch" for long sections
        if (st && st.grade >= 25) steep.push({ grade: st.grade, downhill: !st.uphill, len: Math.min(router.elen[e], 80), short: router.elen[e] > 120, at: mid(e) });
      }
      seen.add(e);
      seen.add(`${e}${fwd}`);
    }
  }

  steep.sort((a, b) => b.grade - a.grade);
  for (const s of steep.slice(0, 3)) {
    // steep going down is harder on the legs and where most slips happen
    add(s.grade >= 40 || (s.downhill && s.grade >= 30) ? 'warning' : 'note', 'steep',
      s.short
        ? `A steep stretch, about ${round(s.grade)}% ${s.downhill ? 'downhill' : 'uphill'}${where(index, [s.at])}.`
        : `${round(s.grade)}% ${s.downhill ? 'downhill' : 'uphill'} for about ${fmtKm(s.len)}${where(index, [s.at])}.`, s.at);
  }
  if (steep.length > 3) add('note', 'steep', `${steep.length - 3} more section${steep.length > 4 ? 's' : ''} steeper than 25%.`);

  if (lens.scramble > 0) add('warning', 'scramble', `About ${fmtKm(lens.scramble)} is tagged as a scramble (hands needed)${where(index, spots.scramble)}.`, spots.scramble[0]);
  if (lens.rough > 0) add(lens.rough >= 80 ? 'warning' : 'note', 'rough_ground', `About ${fmtKm(lens.rough)} is tagged as rough mountain path needing sure feet, or harder${where(index, spots.rough)}.`, spots.rough[0]);
  if (lens.faint > 0) add('warning', 'faint_path', `About ${fmtKm(lens.faint)} is tagged as a faint or invisible path${where(index, spots.faint)}. Expect to navigate by map and compass there.`, spots.faint[0]);
  if (fords) add('warning', 'ford', `${fords} stream crossing${fords > 1 ? 's' : ''} with no bridge (ford or stepping stones)${where(index, spots.ford)}. These can be impassable after rain.`, spots.ford[0]);
  if (lens.main > 200) add('warning', 'main_road', `About ${fmtKm(lens.main)} is along a main road${where(index, spots.main)}. The map does not say whether there is a pavement.`, spots.main[0]);
  if (lens.minor + lens.main > total * 0.3) add('note', 'roads', `${round(((lens.minor + lens.main) / total) * 100)}% of the route is on roads and lanes.`);

  // how much the map actually knows: missing data is reported, never passed over
  const pct = (a, b) => (b > 0 ? round((a / b) * 100) : 0);
  const coverage = {
    difficulty_recorded_pct: pct(lens.graded, lens.path),
    path_visibility_recorded_pct: pct(lens.visKnown, lens.path),
  };
  const lowDiff = lens.path > 500 && coverage.difficulty_recorded_pct < 60;
  const lowVis = lens.path > 500 && coverage.path_visibility_recorded_pct < 60;
  if (lowDiff && lowVis) {
    add('note', 'not_recorded', `The map records path difficulty for only ${coverage.difficulty_recorded_pct}% of the paths used, and how clear the path is for ${coverage.path_visibility_recorded_pct}%. Rough, scrambling or faint ground on the rest would not show up here.`);
  } else if (lowDiff) {
    add('note', 'not_recorded', `Path difficulty is recorded for only ${coverage.difficulty_recorded_pct}% of the paths used. Rough or scrambling ground on the rest would not show up here.`);
  } else if (lowVis) {
    add('note', 'not_recorded', `How clear the path is on the ground is recorded for only ${coverage.path_visibility_recorded_pct}% of the paths used.`);
  }

  // 9. daylight
  let daylight = null;
  if (date) {
    const sun = sunTimes(date);
    if (!sun) add('note', 'daylight', `Couldn't read the date "${date}". Use the form 2026-12-21.`);
    else {
      const withStops = minutes * 1.25; // a quarter added for stops, photos and slower ground
      daylight = { date, sunrise: clock(sun.rise), sunset: clock(sun.set), daylight_hours: round((sun.set - sun.rise) / 60, 1) };
      const startMin = parseClock(start_time);
      if (startMin != null) {
        const finish = startMin + withStops;
        daylight.start = clock(startMin);
        daylight.finish_with_stops = clock(finish);
        if (startMin < sun.rise - 20) add('note', 'daylight', `A ${clock(startMin)} start is before sunrise (${clock(sun.rise)}).`);
        if (finish > sun.set) add('warning', 'daylight', `Starting at ${clock(startMin)}, this finishes around ${clock(finish)} allowing for stops, after sunset (${clock(sun.set)}). Start earlier, shorten it, or carry head torches and expect to use them.`);
        else if (finish > sun.set - 60) add('warning', 'daylight', `Starting at ${clock(startMin)}, this finishes around ${clock(finish)} allowing for stops: less than an hour before sunset (${clock(sun.set)}). There is little margin.`);
      } else {
        const latest = sun.set - 60 - withStops;
        daylight.latest_start = latest > sun.rise ? clock(latest) : 'not possible in daylight';
        if (latest <= sun.rise) add('warning', 'daylight', `There are ${daylight.daylight_hours} hours of daylight on ${date} (sunset ${clock(sun.set)}). This route, allowing for stops, doesn't fit with an hour to spare.`);
        else add('note', 'daylight', `Sunset on ${date} is ${clock(sun.set)}. To finish an hour before it, allowing for stops, start by ${clock(latest)}.`);
      }
    }
  }

  return { findings, coverage, daylight };
}

const clock = (min) => {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
function parseClock(s) {
  const m = /^\s*(\d{1,2})[:.](\d{2})\s*$/.exec(s ?? '');
  return m && +m[1] < 24 && +m[2] < 60 ? +m[1] * 60 + +m[2] : null;
}

/** Sunrise and sunset in the central Lakes for a date, in minutes after midnight, UK clock time. */
function sunTimes(dateStr, lat = 54.5, lon = -3.0) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr ?? '');
  if (!m) return null;
  const date = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (Number.isNaN(date.getTime())) return null;
  const rad = Math.PI / 180;
  const day = Math.floor((date - Date.UTC(+m[1], 0, 0)) / 86400000);
  const g = ((2 * Math.PI) / 365) * (day - 1 + 0.5); // fractional year, at midday
  const eqTime = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const ha = Math.acos(Math.cos(90.833 * rad) / (Math.cos(lat * rad) * Math.cos(decl)) - Math.tan(lat * rad) * Math.tan(decl)) / rad;
  // British Summer Time: last Sunday of March to last Sunday of October
  const lastSunday = (month) => {
    const d = new Date(Date.UTC(+m[1], month + 1, 0));
    return d.getUTCDate() - d.getUTCDay();
  };
  const md = (+m[2] - 1) * 100 + +m[3];
  const bst = md >= 200 + lastSunday(2) && md < 900 + lastSunday(9) ? 60 : 0;
  const noon = 720 - 4 * lon - eqTime + bst;
  return { rise: noon - 4 * ha, set: noon + 4 * ha };
}

/**
 * Data for the picture in the chat: the line with a steepness band per point, a height profile
 * relative to the start, the stops, a few place names for context, and where each finding is.
 */
export function preview(router, index, legs, stops, findings) {
  const line = []; // [lon, lat, band of the section ending here]
  const profile = [[0, 0]]; // [km along, metres above the start]
  let along = 0;
  let height = 0;
  for (const l of legs) {
    // steepness of each stretch of this leg, by distance along it
    const spans = [];
    let d = 0;
    for (const [e, fwd, f] of l.parts) {
      const len = router.elen[e] * f;
      const up = (fwd ? router.eup[e] : router.edown[e]) * f;
      const down = (fwd ? router.edown[e] : router.eup[e]) * f;
      d += len;
      spans.push({ end: d, band: bandOf(len > 0 ? (Math.max(up, down) / len) * 100 : 0) });
      along += len;
      height += up - down;
      profile.push([round(along / 1000, 2), round(height)]);
    }
    if (l.straight) {
      along += l.info.length;
      profile.push([round(along / 1000, 2), round(height)]);
    }
    const flat = l.coords.reduce((s, c, i) => s + (i ? km(l.coords[i - 1], c) * 1000 : 0), 0) || 1;
    const scale = (d || flat) / flat;
    let walked = 0;
    let si = 0;
    l.coords.forEach((c, i) => {
      if (i) walked += km(l.coords[i - 1], c) * 1000 * scale;
      while (si < spans.length - 1 && walked > spans[si].end + 0.5) si++;
      line.push([c[0], c[1], l.straight ? -1 : spans[si]?.band ?? 0]);
    });
  }
  // thin to a few hundred points; keep the steepest band of what is merged
  const keep = Math.ceil(line.length / 220);
  const thin = [];
  for (let i = 0; i < line.length; i += keep) {
    const chunk = line.slice(i, i + keep);
    const last = chunk.at(-1);
    thin.push([round(last[0], 5), round(last[1], 5), chunk.some((p) => p[2] < 0) ? -1 : Math.max(...chunk.map((p) => p[2]))]);
  }
  const pk = Math.ceil(profile.length / 90);
  const prof = profile.filter((_, i) => i % pk === 0 || i === profile.length - 1);

  const xs = thin.map((p) => p[0]);
  const ys = thin.map((p) => p[1]);
  const padX = Math.max(0.004, (Math.max(...xs) - Math.min(...xs)) * 0.18);
  const padY = Math.max(0.0025, (Math.max(...ys) - Math.min(...ys)) * 0.18);
  const box = [Math.min(...xs) - padX, Math.min(...ys) - padY, Math.max(...xs) + padX, Math.max(...ys) + padY];
  const stopNames = new Set(stops.map((s) => s.name));
  const context = index
    .filter((p) => ['Fell', 'Lake', 'Tarn', 'Town', 'Village'].includes(p.kind) && !stopNames.has(p.name) && p.c[0] > box[0] && p.c[0] < box[2] && p.c[1] > box[1] && p.c[1] < box[3])
    .sort((a, b) => b.rank - a.rank)
    .slice(0, 10)
    .map((p) => ({ name: p.name, kind: p.kind, c: p.c, ...(p.ele ? { ele: p.ele } : {}) }));

  return {
    box: box.map((v) => round(v, 5)),
    line: thin,
    profile: prof,
    stops: stops.map((s) => ({ name: s.name, c: [round(s.c[0], 5), round(s.c[1], 5)] })),
    context,
    flags: findings.filter((f) => f.at && f.level === 'warning').map((f) => ({ check: f.check, at: f.at })),
  };
}

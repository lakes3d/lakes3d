// Route maths: distances, resampling, ascent, walking time, steepness. Coordinates are [lon, lat].

const R = 6371008.8;
const RAD = Math.PI / 180;

export function dist(a, b) {
  const la1 = a[1] * RAD;
  const la2 = b[1] * RAD;
  const dla = la2 - la1;
  const dlo = (b[0] - a[0]) * RAD;
  const h = Math.sin(dla / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dlo / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function lineLength(coords) {
  let d = 0;
  for (let i = 1; i < coords.length; i++) d += dist(coords[i - 1], coords[i]);
  return d;
}

/**
 * The spot on a line closest to c: { d: metres from c, along: metres from the start of the line, point }.
 * `from` only looks at the line from that many metres along (the part still ahead of a walker).
 */
export function nearestOnLine(coords, c, from = 0) {
  const kx = Math.cos(c[1] * RAD) * 111320;
  const ky = 111320;
  let best = null;
  let along = 0;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1];
    const b = coords[i];
    const ax = (a[0] - c[0]) * kx;
    const ay = (a[1] - c[1]) * ky;
    const dx = (b[0] - a[0]) * kx;
    const dy = (b[1] - a[1]) * ky;
    const len2 = dx * dx + dy * dy;
    const seg = Math.sqrt(len2);
    let t = len2 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2)) : 0;
    if (along + seg * t < from) t = seg ? Math.min(1, (from - along) / seg) : 1;
    if (along + seg >= from) {
      const d = Math.hypot(ax + dx * t, ay + dy * t);
      if (!best || d < best.d) best = { d, along: along + seg * t, point: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] };
    }
    along += seg;
  }
  return best;
}

/**
 * Points along the line for height sampling: every original bend, plus extra points so that
 * no gap is longer than `step` metres. Returns [{c, d}] with d = distance along.
 * Keeping the real bends means the coloured line follows the path exactly.
 */
export function resample(coords, step = 12) {
  const out = [];
  if (!coords.length) return out;
  out.push({ c: coords[0], d: 0 });
  let along = 0;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1];
    const b = coords[i];
    const seg = dist(a, b);
    if (seg <= 0) continue;
    const n = Math.ceil(seg / step);
    for (let k = 1; k < n; k++) {
      const t = k / n;
      out.push({ c: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], d: along + seg * t });
    }
    along += seg;
    out.push({ c: b, d: along });
  }
  return out;
}

/**
 * Total ascent and descent. Heights are smoothed with a hysteresis band so small ups and downs
 * (and terrain noise) don't add up into a big false total.
 */
export function climb(heights, band = 3) {
  let up = 0;
  let down = 0;
  let ref = null;
  for (const h of heights) {
    if (h == null) continue;
    if (ref == null) {
      ref = h;
      continue;
    }
    if (h - ref >= band) {
      up += h - ref;
      ref = h;
    } else if (ref - h >= band) {
      down += ref - h;
      ref = h;
    }
  }
  return { up, down };
}

/** Naismith's rule: 5 km/h, plus 1 hour per 600 m of ascent. Returns minutes. */
export function naismith(metres, ascent) {
  return (metres / 5000) * 60 + (ascent / 600) * 60;
}

/**
 * Walking time for a route, in minutes: Naismith, plus the extra that rough ground and scrambling
 * take. Scrambling goes at about 1.5 km/h and rough mountain path at about 3 km/h, not 5.
 * `info` is what the router measured: { length, up, scramble, rough } in metres.
 */
export function walkMinutes({ length, up, scramble = 0, rough = 0 }) {
  return naismith(length, up) + scramble * (60 / 1500 - 60 / 5000) + rough * (60 / 3000 - 60 / 5000);
}

export function formatTime(min) {
  const m = Math.round(min / 5) * 5;
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (!h) return `${r} min`;
  return r ? `${h} h ${r} min` : `${h} h`;
}

export function formatDist(m) {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10000 ? 2 : 1)} km`;
}

/** Steepness bands (gradient in %): gentle, moderate, steep, very steep, scramble-steep. */
export const STEEP_BANDS = [
  { max: 8, colour: '#c6f04f', label: 'Gentle' },
  { max: 18, colour: '#f2cf4a', label: 'Moderate' },
  { max: 30, colour: '#ff9a3d', label: 'Steep' },
  { max: 50, colour: '#ff5a4a', label: 'Very steep' },
  { max: Infinity, colour: '#e86bff', label: 'Extreme' },
];
export const bandOf = (grade) => STEEP_BANDS.findIndex((b) => grade < b.max);

/**
 * Split the resampled line into short pieces coloured by steepness.
 * Gradient is measured over ~`window` metres so a single noisy sample doesn't spike it.
 */
export function steepPieces(samples, heights, window = 36) {
  const feats = [];
  const n = samples.length;
  if (n < 2) return feats;
  let j0 = 0;
  let j1 = 0;
  for (let i = 0; i < n - 1; i++) {
    const mid = (samples[i].d + samples[i + 1].d) / 2;
    while (j0 < n - 1 && samples[j0].d < mid - window / 2) j0++;
    while (j1 < n - 1 && samples[j1].d < mid + window / 2) j1++;
    const ha = heights[j0];
    const hb = heights[j1];
    const run = samples[j1].d - samples[j0].d;
    const grade = ha != null && hb != null && run > 0 ? (Math.abs(hb - ha) / run) * 100 : 0;
    feats.push({
      type: 'Feature',
      properties: { grade },
      geometry: { type: 'LineString', coordinates: [samples[i].c, samples[i + 1].c] },
    });
  }
  // merge neighbours in the same band to keep the feature count down
  const band = bandOf;
  const merged = [];
  for (const f of feats) {
    const last = merged[merged.length - 1];
    if (last && band(last.properties.grade) === band(f.properties.grade)) {
      last.geometry.coordinates.push(f.geometry.coordinates[1]);
      last.properties.grade = Math.max(last.properties.grade, f.properties.grade);
    } else merged.push(f);
  }
  return merged;
}

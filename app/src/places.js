// Place search on its own, with no screen attached: used by the app's search box and by the AI connector.
// The index is the JSON written by pipeline/build_places.py.

import { parseGridRef } from './gridref.js';

const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * How many single-letter slips (a wrong, missing, extra or swapped letter) turn a into b.
 * Gives up early and returns max + 1 once it is clearly more than max.
 */
function slips(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2 = null;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      if (v < best) best = v;
    }
    if (best > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length];
}

/** Sounds people mix up when spelling fell names by ear. */
const soundKey = (s) => s.replace(/ph/g, 'f').replace(/ck|c(?=[aou])|q/g, 'k').replace(/y/g, 'i').replace(/ght/g, 't').replace(/(.)\1+/g, '$1');

/** Turn the place file into a searchable list. */
export function buildIndex({ kinds, places }) {
  return places.map(([name, k, lon, lat, ele, rank]) => {
    const key = norm(name);
    return { name, key, sound: soundKey(key), kind: kinds[k], c: [lon, lat], ele, rank };
  });
}

/**
 * Best matches for what was typed: grid references, exact and partial names, and, when little
 * matches, the closest spellings (marked guess: true). `near` is [lon, lat]; nearer places win ties.
 */
export function findPlaces(index, q, near, limit = 12) {
  const out = [];
  const grid = parseGridRef(q);
  if (grid) out.push({ name: grid.label, kind: 'Grid reference', c: grid.c, ele: 0, score: 1e9 });
  const n = norm(q);
  if (!n || !index) return out;
  const km = (p) => (near ? Math.hypot((p.c[0] - near[0]) * 65, (p.c[1] - near[1]) * 111) : 0);
  for (const p of index) {
    const at = p.key.indexOf(n);
    if (at < 0) continue;
    // best: the whole name; then the start of the name; then the start of a word; then anywhere
    const match = p.key === n ? 400 : at === 0 ? 300 : p.key[at - 1] === ' ' ? 200 : 100;
    // nearer places win ties, gently (about 1 point per km)
    out.push({ ...p, score: match + p.rank - Math.min(40, km(p)) });
  }
  // Not much found: assume a spelling slip and offer the closest names instead.
  const exact = out.length - (grid ? 1 : 0);
  if (exact < 4 && n.length >= 4) {
    const have = new Set(out.map((r) => r.name + r.c));
    const qs = soundKey(n);
    const max = qs.length <= 5 ? 1 : qs.length <= 9 ? 2 : 3;
    for (const p of index) {
      if (have.has(p.name + p.c)) continue;
      // against the start of the name (you may still be typing it), the whole name, and each word
      let d = Math.min(slips(qs, p.sound.slice(0, qs.length), max), slips(qs, p.sound, max));
      if (d > 0 && p.sound.includes(' ')) for (const w of p.sound.split(' ')) if (w.length > 3) d = Math.min(d, slips(qs, w, max));
      if (d > max) continue;
      out.push({ ...p, guess: true, score: 60 - d * 25 + p.rank - Math.min(40, km(p)) });
    }
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

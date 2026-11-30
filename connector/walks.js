// Known walks: the walking routes people have mapped in OpenStreetMap (built by
// pipeline/build_walks.py). The assistant can look them up, base a plan on one, and point the
// walker to the walk's own page.

const km = (a, b) => Math.hypot((a[0] - b[0]) * 65, (a[1] - b[1]) * 111);
const round = (n, d = 0) => Math.round(n * 10 ** d) / 10 ** d;

/** Every nth point, so a long list fits in a link (always keeps the last point). */
function thin(pts, max) {
  if (pts.length <= max) return pts;
  const step = (pts.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => pts[Math.round(i * step)]);
}

/** Closest approach of a walk to a point, in km. */
export function walkDistance(walk, c) {
  const pts = walk.pts?.length ? walk.pts : walk.trace;
  if (pts?.length) return Math.min(...pts.map((p) => km(p, c)));
  const [w, s, e, n] = walk.bbox;
  return km([Math.min(Math.max(c[0], w), e), Math.min(Math.max(c[1], s), n)], c);
}

/** A link that opens the walk in the Lakes 3D app, drawn on the app's own paths. */
export function walkLink(walk, appUrl) {
  if (!walk.pts?.length) return null;
  const p = thin(walk.pts, 60).map((c) => `${c[0]},${c[1]}`).join(';');
  return `${appUrl.replace(/\/?$/, '/')}?n=${encodeURIComponent(walk.name.slice(0, 60))}&p=${p}`;
}

export const osmLink = (walk) => `https://www.openstreetmap.org/relation/${walk.id}`;

/** What the assistant (and the preview card) are told about one walk. */
export function describeWalk(walk, appUrl, from) {
  const out = {
    name: walk.name,
    kind: walk.kind,
    km: walk.km,
    round_walk: walk.round,
    ...(from ? { km_away: round(walkDistance(walk, from), 1) } : {}),
    ...(walk.from && walk.to && !walk.round ? { from: walk.from, to: walk.to } : {}),
    ...(walk.duration ? { duration_given: walk.duration } : {}),
    ...(walk.description ? { description: walk.description.length > 240 ? `${walk.description.slice(0, 237)}…` : walk.description } : {}),
    ...(walk.website ? { website: walk.website } : {}),
    map_page: osmLink(walk),
  };
  const link = walkLink(walk, appUrl);
  if (link) {
    out.open_in_lakes_3d = link;
    // to follow this walk (or change part of it), give these as stops to plan_route
    out.stops_for_plan_route = thin(walk.pts, 12).map(([lon, lat]) => ({ lat, lon }));
  }
  return out;
}

/** Walks within radius_km of a position, nearest first. */
export function walksNear(walks, c, radiusKm = 5, limit = 6) {
  return walks
    .map((w) => ({ w, d: walkDistance(w, c) }))
    .filter((x) => x.d <= radiusKm)
    .sort((a, b) => a.d - b.d || a.w.km - b.w.km)
    .slice(0, limit)
    .map((x) => x.w);
}

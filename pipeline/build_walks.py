"""Build the list of known walks: the walking routes people have mapped in OpenStreetMap
(National Trust trails, local walks, the long-distance paths).

Usage: python pipeline/build_walks.py lakes

Output (walks-<area>.json): a list of walks, each with
  id (OSM relation), name, kind (local walk / regional trail / national trail), km, round (bool),
  from, to, description, duration, website, bbox [w, s, e, n],
  pts: points in walking order, about every 300 m, for drawing it on the path network (walks up to 40 km)
  trace: for longer walks, points about every 1.5 km (not in order), to tell how near the walk passes
"""
import json
import re
import sys

import numpy as np
import pyogrio
import shapely
from pyproj import Geod, Transformer

import config

TAG = re.compile(r'"([^"]+)"=>"([^"]*)"')
KIND = {"lwn": "Local walk", "rwn": "Regional trail", "nwn": "National trail", "iwn": "International trail"}
GEOD = Geod(ellps="WGS84")


def tags(s):
    return dict(TAG.findall(s)) if s else {}


def metres(line):
    x, y = line.xy
    return GEOD.line_length(x, y)


def chain(parts):
    """Put a walk's pieces in walking order: start from an outer end, then keep joining the nearest piece."""
    parts = [np.asarray(p.coords)[:, :2] for p in parts if len(p.coords) >= 2]
    if not parts:
        return None
    allpts = np.concatenate(parts)
    centre = allpts.mean(axis=0)
    # start at the piece end furthest from the middle (a round walk has no true start: any end will do)
    ends = [(np.hypot(*(p[k] - centre)), i, k) for i, p in enumerate(parts) for k in (0, -1)]
    _, i, k = max(ends)
    out = parts.pop(i)
    if k == 0:
        out = out[::-1]
    while parts:
        tip = out[-1]
        best = None
        for j, p in enumerate(parts):
            for rev, end in ((False, p[0]), (True, p[-1])):
                d = np.hypot(*(end - tip))
                if best is None or d < best[0]:
                    best = (d, j, rev)
        _, j, rev = best
        p = parts.pop(j)
        out = np.concatenate([out, p[::-1] if rev else p])
    return out


def every(coords, step_m):
    """Points about every step_m along the line (first and last kept)."""
    seg = np.array([GEOD.line_length([a[0], b[0]], [a[1], b[1]]) for a, b in zip(coords[:-1], coords[1:])])
    along = np.concatenate([[0], np.cumsum(seg)])
    keep = [coords[0]]
    nxt = step_m
    for i in range(1, len(coords)):
        if along[i] >= nxt:
            keep.append(coords[i])
            nxt = along[i] + step_m
    if not np.array_equal(keep[-1], coords[-1]):
        keep.append(coords[-1])
    return [[round(float(x), 5), round(float(y), 5)] for x, y in keep]


def main():
    area_name = sys.argv[1] if len(sys.argv) > 1 else "lakes"
    min_e, min_n, max_e, max_n = config.area(area_name)
    to_ll = Transformer.from_crs(27700, 4326, always_xy=True)
    lons, lats = to_ll.transform([min_e, max_e, min_e, max_e], [min_n, min_n, max_n, max_n])
    bbox = (min(lons), min(lats), max(lons), max(lats))
    meta, _, geom, fields = pyogrio.raw.read(str(config.OSM_PBF), layer="multilinestrings", bbox=bbox)
    col = {n: f for n, f in zip(meta["fields"], fields)}
    walks = []
    for i, g in enumerate(shapely.from_wkb(geom)):
        t = tags(col["other_tags"][i])
        name = col["name"][i]
        if col["type"][i] != "route" or t.get("route") not in ("hiking", "foot", "walking") or not name or g is None:
            continue
        merged = shapely.line_merge(g)
        parts = list(merged.geoms) if merged.geom_type == "MultiLineString" else [merged]
        km = sum(metres(p) for p in parts) / 1000
        w, s, e, n = g.bounds
        walk = {
            "id": int(col["osm_id"][i]),
            "name": name,
            "kind": KIND.get(t.get("network"), "Walk"),
            "km": round(km, 1),
            "round": t.get("roundtrip") == "yes",
            "bbox": [round(w, 5), round(s, 5), round(e, 5), round(n, 5)],
        }
        for k in ("from", "to", "description", "duration", "website", "url"):
            if t.get(k):
                walk["website" if k == "url" else k] = t[k]
        if km <= 40:
            line = chain(parts)
            if line is not None:
                walk["pts"] = every(line, 300)
        else:
            # long-distance paths: too long to open as one route, but keep a rough trace for "how near is it"
            walk["trace"] = [pt for p in parts if len(p.coords) >= 2 for pt in every(np.asarray(p.coords)[:, :2], 1500)]
        walks.append(walk)
    walks.sort(key=lambda w: w["name"])
    dest = config.BUILD / f"walks-{area_name}.json"
    dest.write_text(json.dumps(walks, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {dest.name}: {len(walks)} walks, {sum('pts' in w for w in walks)} drawable, {dest.stat().st_size / 1e3:.0f} kB")


if __name__ == "__main__":
    main()

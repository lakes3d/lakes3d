"""Build the place index the app searches, offline: fells, villages, tarns, passes, car parks and more.

Reads named features from the OpenStreetMap extract and writes one small JSON file.

Usage: python pipeline/build_places.py lakes

Output: {"kinds": [...], "places": [[name, kind index, lon, lat, height m or 0, rank], ...]}
rank orders results of equal text match: bigger is more important.
"""
import json
import re
import sys

import numpy as np
import pyogrio
import rasterio
import shapely
from pyproj import Transformer

import config

# named paths walkers know by name (Loughrigg Terrace, the Corridor Route, the Coffin Route), but not
# town alleys and yards
PATHS = ("path", "footway", "track", "bridleway", "steps")
NOT_A_WALK = re.compile(r"(yard|court|street|close|mews|avenue|drive|gardens|car park|lane)", re.I)

TAG = re.compile(r'"([^"]+)"=>"([^"]*)"')
KINDS = ["Fell", "Town", "Village", "Hamlet", "Place", "Lake", "Tarn", "Pass", "Waterfall", "Car park",
         "Pub", "Hut or hostel", "Campsite", "Viewpoint", "Crag", "Valley", "Wood", "Station", "Café", "Pier", "Ridge",
         "Fellside", "Path", "Sight"]
K = {k: i for i, k in enumerate(KINDS)}
PLACE = {"city": ("Town", 90), "town": ("Town", 90), "village": ("Village", 70), "hamlet": ("Hamlet", 50),
         "suburb": ("Place", 40), "locality": ("Place", 30), "isolated_dwelling": ("Place", 20), "farm": ("Place", 15)}


def tags(s):
    return dict(TAG.findall(s)) if s else {}


def num(s):
    m = re.match(r"\s*(-?\d+(?:\.\d+)?)", s or "")
    return float(m.group(1)) if m else 0.0


def classify(t, area_m2=0.0):
    """Return (kind, rank) for a tagged, named feature, or None to leave it out."""
    nat, place = t.get("natural"), t.get("place")
    if nat in ("peak", "hill"):
        return "Fell", 40 + min(55, num(t.get("ele")) / 18)  # higher fells first
    if place in PLACE:
        return PLACE[place]
    if nat == "water" or t.get("landuse") == "reservoir":
        if area_m2 < 4000:
            return None
        return ("Lake", 85) if area_m2 > 600_000 else ("Tarn", 45 + min(25, area_m2 / 12000))
    if nat == "saddle" or t.get("mountain_pass") == "yes":
        return "Pass", 55
    if t.get("waterway") == "waterfall" or nat == "waterfall":
        return "Waterfall", 45
    if nat in ("ridge", "arete"):
        return "Ridge", 60
    if nat == "fell":  # a named fellside or shoulder, like Scales Fell on Blencathra: walkers' guides use these
        return "Fellside", 45
    if nat in ("cliff", "rock", "crag"):
        return "Crag", 30
    if nat == "valley":
        return "Valley", 50
    if nat == "wood" or t.get("landuse") == "forest":
        return ("Wood", 20) if area_m2 > 20000 else None
    amenity, tourism = t.get("amenity"), t.get("tourism")
    if amenity == "parking":
        return "Car park", 35
    if amenity == "pub":
        return "Pub", 30
    if amenity == "cafe":
        return "Café", 22
    if tourism in ("alpine_hut", "wilderness_hut", "hostel"):
        return "Hut or hostel", 35
    if tourism in ("camp_site", "caravan_site"):
        return "Campsite", 28
    if tourism == "viewpoint":
        return "Viewpoint", 30
    if tourism == "attraction" or t.get("historic") in ("monument", "stone_circle", "castle", "ruins"):
        return "Sight", 30  # Rydal Cave, Castlerigg Stone Circle, Bowder Stone
    if t.get("railway") in ("station", "halt"):
        return "Station", 45
    if amenity == "ferry_terminal" or t.get("man_made") == "pier":
        return "Pier", 30
    return None


def main():
    area_name = sys.argv[1] if len(sys.argv) > 1 else "lakes"
    min_e, min_n, max_e, max_n = config.area(area_name)
    to_ll = Transformer.from_crs(27700, 4326, always_xy=True)
    to_bng = Transformer.from_crs(4326, 27700, always_xy=True)
    lons, lats = to_ll.transform([min_e, max_e, min_e, max_e], [min_n, min_n, max_n, max_n])
    bbox = (min(lons), min(lats), max(lons), max(lats))
    pbf = str(config.OSM_PBF)
    out = {}

    def add(name, kind_rank, lon, lat, ele):
        if not kind_rank or not name or not (bbox[0] <= lon <= bbox[2] and bbox[1] <= lat <= bbox[3]):
            return
        kind, rank = kind_rank
        d = 1 if kind == "Path" else 2  # a long path is mapped in many pieces: one entry per ~7 km is plenty
        key = (name.lower(), kind, round(lon, d), round(lat, d))  # same thing mapped twice nearby
        if key not in out or out[key][5] < rank:
            out[key] = [name, K[kind], round(lon, 5), round(lat, 5), int(round(ele)), int(round(rank))]

    for layer in ("points", "lines", "multipolygons"):
        meta, _, geom, fields = pyogrio.raw.read(pbf, layer=layer, bbox=bbox)
        col = {n: f for n, f in zip(meta["fields"], fields)}
        names = col["name"]
        for i, g in enumerate(shapely.from_wkb(geom)):
            name = names[i]
            if not name or g is None:
                continue
            t = tags(col["other_tags"][i])
            # some tags are their own columns in the OSM driver
            for c in ("place", "natural", "amenity", "tourism", "landuse", "man_made", "historic"):
                if c in col and col[c][i]:
                    t[c] = col[c][i]
            area = 0.0
            p = g
            if layer == "multipolygons":
                p = g.representative_point()
                gm = shapely.transform(g, lambda c: np.column_stack(to_bng.transform(c[:, 0], c[:, 1])))
                area = gm.area
            elif layer == "lines":
                # named ridges, edges, crags and valleys drawn as lines, and named walkers' paths; becks are left out
                p = g.interpolate(0.5, normalized=True)
                hw = col["highway"][i] if "highway" in col else None
                if t.get("natural") not in ("ridge", "arete", "cliff", "valley"):
                    if hw in PATHS and not NOT_A_WALK.search(name):
                        add(name, ("Path", 25), p.x, p.y, 0)
                    continue
            add(name, classify(t, area), p.x, p.y, num(t.get("ele")))

    # Heights come from our own LIDAR terrain (the OSM extract doesn't carry them), for the kinds
    # where height means something. Higher fells rank first.
    high = [r for r in out.values() if KINDS[r[1]] in ("Fell", "Pass", "Tarn", "Ridge", "Crag", "Fellside")]
    to_m = Transformer.from_crs(4326, 3857, always_xy=True)
    with rasterio.open(config.BUILD / f"dem-{area_name}.tif") as ds:
        xs, ys = to_m.transform([r[2] for r in high], [r[3] for r in high])
        for r, v in zip(high, ds.sample(list(zip(xs, ys)), indexes=1)):
            h = float(v[0])
            if np.isfinite(h) and h > 0:
                r[4] = int(round(h))
                if KINDS[r[1]] == "Fell":
                    r[5] = int(round(40 + min(55, h / 18)))
    places = sorted(out.values(), key=lambda r: (-r[5], r[0]))
    dest = config.BUILD / f"places-{area_name}.json"
    dest.write_text(json.dumps({"kinds": KINDS, "places": places}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    from collections import Counter
    print(Counter(KINDS[p[1]] for p in places).most_common())
    print(f"wrote {dest.name}: {len(places)} places, {dest.stat().st_size / 1e3:.0f} kB")


if __name__ == "__main__":
    main()

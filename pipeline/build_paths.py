"""Build the walking network the app uses to snap routes to paths, offline.

Reads paths, tracks and roads from the OpenStreetMap extract, splits them into edges at every
junction, measures each edge's length and its climb in both directions from the LIDAR terrain,
and writes one small gzipped binary file the phone loads.

Usage: python pipeline/build_paths.py lakes

File layout (little-endian, then gzipped), all coordinates in 1e-6 degrees:
  magic "LKP1", u32 nodes, u32 edges, u32 points
  nodes:  i32 lon, i32 lat                      (junctions and dead ends)
  edges:  u32 a, u32 b, u32 first point, u16 point count, u16 class,
          f32 length m, u16 climb a->b (dm), u16 climb b->a (dm)
  points: i32 lon, i32 lat                      (the bends between a and b, in order a->b)
class bits: 0-1 kind (0 path, 1 minor road, 2 main road), 2-4 sac_scale (0-6), 5 scramble,
            9-14 steepest sustained gradient in % (0-63, over about 80 m), 15 set if that stretch climbs going a->b,
            6-7 trail_visibility (0 not recorded, 1 clear, 2 intermediate, 3 faint or none), 8 ford
"""
import gzip
import math
import re
import struct
import sys
import time

import numpy as np
import pyogrio
import rasterio
import shapely
from pyproj import Transformer

import config

PATHS = {"path", "footway", "bridleway", "track", "steps", "cycleway", "pedestrian"}
MINOR = {"service", "residential", "unclassified", "living_street", "road"}
MAIN = {"tertiary", "secondary", "primary", "trunk", "tertiary_link", "secondary_link", "primary_link", "trunk_link"}
SAC = {"hiking": 1, "mountain_hiking": 2, "demanding_mountain_hiking": 3, "alpine_hiking": 4,
       "demanding_alpine_hiking": 5, "difficult_alpine_hiking": 6}
VISIBILITY = {"excellent": 1, "good": 1, "intermediate": 2, "bad": 3, "horrible": 3, "no": 3}
TAG = re.compile(r'"([^"]+)"=>"([^"]*)"')


def tags(s):
    return dict(TAG.findall(s)) if s else {}


FOOT_OK = ("yes", "designated", "permissive")


def walkable(hw, t):
    """Whether a walker may and should be routed along this way. Safety first: when in doubt, leave it out."""
    if hw not in PATHS and hw not in MINOR and hw not in MAIN:
        return False
    foot = t.get("foot")
    # no right to walk here: banned, private, or "use the path beside it"
    if foot in ("no", "private", "use_sidepath"):
        return False
    if t.get("access") in ("no", "private", "agricultural", "forestry", "permit", "military") and foot not in FOOT_OK:
        return False
    # tidal crossings (the Duddon Sands): quicksand and fast tides, only with a local guide
    if t.get("tidal") == "yes":
        return False
    # dual carriageways and roads closed to walkers in practice
    if t.get("motorroad") == "yes":
        return False
    # A one-way trunk road is half of a dual carriageway, unless it's a town one-way system (slow, with
    # pavements, like the A591 through Ambleside)
    if hw in ("trunk", "trunk_link") and (t.get("oneway") == "yes" or t.get("dual_carriageway") == "yes") and foot not in FOOT_OK:
        m = re.match(r"\s*(\d+)", t.get("maxspeed", ""))
        slow = bool(m) and int(m.group(1)) <= 40
        pavement = t.get("sidewalk") in ("both", "left", "right", "yes", "separate") or t.get("sidewalk:both") in ("yes", "separate")
        if not (slow or pavement):
            return False
    return True


def no_go_areas(bbox):
    """Places a route must never go through, whatever the paths say: firing ranges and military land,
    and nuclear sites (Sellafield)."""
    meta, _, geom, fields = pyogrio.raw.read(str(config.OSM_PBF), layer="multipolygons", bbox=bbox,
                                             columns=["name", "landuse", "other_tags"])
    col = {n: f for n, f in zip(meta["fields"], fields)}
    out = []
    for g, lu, ot, nm in zip(shapely.from_wkb(geom), col["landuse"], col["other_tags"], col["name"]):
        if g is None:
            continue
        t = tags(ot)
        military = lu == "military" or t.get("military") in ("danger_area", "range", "training_area", "base")
        nuclear = t.get("industrial") == "nuclear" or t.get("plant:source") == "nuclear" or (
            lu == "industrial" and nm and "sellafield" in nm.lower())
        if military or nuclear:
            out.append(g)
    return shapely.union_all(out) if out else None


def main():
    area_name = sys.argv[1] if len(sys.argv) > 1 else "lakes"
    t0 = time.time()
    min_e, min_n, max_e, max_n = config.area(area_name)
    to_ll = Transformer.from_crs(27700, 4326, always_xy=True)
    lons, lats = to_ll.transform([min_e, max_e, min_e, max_e], [min_n, min_n, max_n, max_n])
    bbox = (min(lons), min(lats), max(lons), max(lats))

    meta, _, geom, fields = pyogrio.raw.read(str(config.OSM_PBF), layer="lines", bbox=bbox,
                                             columns=["highway", "other_tags"])
    col = {n: f for n, f in zip(meta["fields"], fields)}
    no_go = no_go_areas(bbox)
    if no_go is not None:
        shapely.prepare(no_go)
    no_go_tree_hit = lambda g: shapely.intersects(no_go, g)  # noqa: E731
    ways = []  # (coords int array (n,2), class)
    for g, hw, ot in zip(shapely.from_wkb(geom), col["highway"], col["other_tags"]):
        if g is None or not hw:
            continue
        t = tags(ot)
        if not walkable(hw, t):
            continue
        kind = 0 if hw in PATHS else (1 if hw in MINOR else 2)
        cls = (kind | (SAC.get(t.get("sac_scale"), 0) << 2) | ((t.get("scramble") == "yes") << 5)
               | (VISIBILITY.get(t.get("trail_visibility"), 0) << 6) | ((t.get("ford") in ("yes", "stepping_stones")) << 8))
        if no_go is not None and no_go_tree_hit(g):
            g = shapely.difference(g, no_go)  # keep only the parts outside
            if g.is_empty:
                continue
            g = shapely.line_merge(g) if g.geom_type != "LineString" else g
        parts = g.geoms if g.geom_type in ("MultiLineString", "GeometryCollection") else [g]
        for p in parts:
            if p.geom_type != "LineString":
                continue
            c = np.round(np.asarray(p.coords)[:, :2] * 1e6).astype(np.int64)
            if len(c) >= 2:
                ways.append((c, cls))
    print(f"{len(ways)} walkable ways")

    # A vertex is a graph node if it's a way end or is used more than once (a junction).
    allc = np.concatenate([w[0] for w in ways])
    keys = allc[:, 0] * 1_000_000_000 + allc[:, 1]
    uniq, inv, counts = np.unique(keys, return_inverse=True, return_counts=True)
    is_node = counts > 1
    offs = np.cumsum([0] + [len(w[0]) for w in ways])
    for i in range(len(ways)):
        is_node[inv[offs[i]]] = True
        is_node[inv[offs[i + 1] - 1]] = True
    node_id = np.full(len(uniq), -1, np.int64)
    node_id[is_node] = np.arange(is_node.sum())
    node_xy = np.zeros((is_node.sum(), 2), np.int64)
    node_xy[node_id[is_node]] = np.column_stack([uniq[is_node] // 1_000_000_000, uniq[is_node] % 1_000_000_000])
    print(f"{len(node_xy)} nodes")

    edges = []  # (a, b, coords (k,2) incl. ends, cls)
    for i, (c, cls) in enumerate(ways):
        ids = node_id[inv[offs[i]:offs[i + 1]]]
        start = 0
        for j in range(1, len(c)):
            if ids[j] >= 0:
                if ids[start] != ids[j] or j - start > 1:
                    edges.append((ids[start], ids[j], c[start:j + 1], cls))
                start = j
    print(f"{len(edges)} edges")

    # Climb along each edge from the LIDAR terrain (sampled about every 10 m).
    to_m = Transformer.from_crs(4326, 3857, always_xy=True)
    with rasterio.open(config.BUILD / f"dem-{area_name}.tif") as ds:
        f = 2
        dem = ds.read(1, out_shape=(ds.height // f, ds.width // f)).astype(np.float32)
        tr = ds.transform * ds.transform.scale(ds.width / dem.shape[1], ds.height / dem.shape[0])
    inv_tr = ~tr

    lengths = np.zeros(len(edges), np.float32)
    up = np.zeros(len(edges), np.float32)
    down = np.zeros(len(edges), np.float32)
    # densify all edges at once
    dense_xy, dense_edge = [], []
    for k, (_, _, c, _) in enumerate(edges):
        ll = c / 1e6
        x, y = to_m.transform(ll[:, 0], ll[:, 1])
        xy = np.column_stack([x, y])
        seg = np.hypot(*np.diff(xy, axis=0).T)
        cos = math.cos(math.radians(ll[0, 1]))
        lengths[k] = seg.sum() * cos  # web mercator metres -> ground metres
        n = max(2, int(lengths[k] / 10) + 1)
        along = np.concatenate([[0], np.cumsum(seg)])
        s = np.linspace(0, along[-1], n)
        dense_xy.append(np.column_stack([np.interp(s, along, xy[:, 0]), np.interp(s, along, xy[:, 1])]))
        dense_edge.append(np.full(n, k))
    dxy = np.concatenate(dense_xy)
    dk = np.concatenate(dense_edge)
    col_f, row_f = inv_tr * (dxy[:, 0], dxy[:, 1])
    # bilinear between the four nearest heights (the nearest single one gives a staircase that reads as climb)
    fx = np.clip(col_f - 0.5, 0, dem.shape[1] - 1.001)
    fy = np.clip(row_f - 0.5, 0, dem.shape[0] - 1.001)
    x0 = fx.astype(int)
    y0 = fy.astype(int)
    tx = (fx - x0).astype(np.float32)
    ty = (fy - y0).astype(np.float32)
    h = (dem[y0, x0] * (1 - tx) * (1 - ty) + dem[y0, x0 + 1] * tx * (1 - ty)
         + dem[y0 + 1, x0] * (1 - tx) * ty + dem[y0 + 1, x0 + 1] * tx * ty)
    # Count climb the way the app does: ups and downs smaller than 3 m are terrain noise, not climb.
    # Whatever is left over at the end of an edge is still counted, so short edges add up correctly.
    BAND = 3.0
    WINDOW = 80.0  # steepness is the rise over about 80 m: what a walker feels, not every small wobble
    steep = np.zeros(len(edges), np.uint8)
    steep_up = np.zeros(len(edges), bool)
    starts = np.concatenate([[0], np.flatnonzero(dk[1:] != dk[:-1]) + 1, [len(dk)]])
    for k in range(len(edges)):
        a, b = starts[k], starts[k + 1]
        raw = h[a:b].astype(np.float64)
        n = len(raw)
        # Smooth along the path first. Where a path runs along the foot of a steep slope, a few metres
        # of error in its mapped position puts samples up the slope and back down again; added up,
        # that jitter looked like hundreds of metres of climb on a level lakeside path.
        if n >= 3:
            # a light 3-point smooth (about 25 m): enough to remove the jitter, without shaving tops
            hs = np.convolve(np.pad(raw, 1, mode="edge"), np.ones(3) / 3, mode="valid")
        else:
            hs = raw
        ref = hs[0]
        u = d = 0.0
        for v in hs[1:]:
            if v - ref >= BAND:
                u += v - ref
                ref = v
            elif ref - v >= BAND:
                d += ref - v
                ref = v
        end = hs[-1] - ref  # the net rise or fall since the last counted step
        if end > 0:
            u += end
        else:
            d -= end
        up[k], down[k] = u, d
        # steepest sustained stretch: samples are evenly spaced along the edge
        step = lengths[k] / max(1, n - 1)
        if lengths[k] >= 40 and n >= 2:
            w = max(1, min(n - 1, int(round(WINDOW / max(step, 1e-6)))))
            dh = hs[w:] - hs[:-w]
            run = w * step
            i = int(np.argmax(np.abs(dh)))
            steep[k] = min(63, int(round(abs(dh[i]) / run * 100)))
            steep_up[k] = dh[i] > 0
    print(f"climb sampled at {len(dxy)} points")

    out = bytearray()
    n_pts = sum(len(e[2]) - 2 for e in edges)
    out += b"LKP1" + struct.pack("<III", len(node_xy), len(edges), n_pts)
    out += node_xy.astype("<i4").tobytes()
    ebuf = np.zeros(len(edges), dtype=[("a", "<u4"), ("b", "<u4"), ("p", "<u4"), ("n", "<u2"), ("cls", "<u2"),
                                       ("len", "<f4"), ("up", "<u2"), ("down", "<u2")])
    pts = []
    p = 0
    for k, (a, b, c, cls) in enumerate(edges):
        mid = c[1:-1]
        cls = cls | (int(steep[k]) << 9) | (int(steep_up[k]) << 15)
        ebuf[k] = (a, b, p, len(mid), cls, lengths[k],
                   min(65535, round(up[k] * 10)), min(65535, round(down[k] * 10)))
        pts.append(mid)
        p += len(mid)
    out += ebuf.tobytes()
    out += np.concatenate(pts).astype("<i4").tobytes()
    dest = config.BUILD / f"paths-{area_name}.lkp"
    dest.write_bytes(gzip.compress(bytes(out), 9))
    print(f"wrote {dest.name}: {len(out) / 1e6:.1f} MB raw, {dest.stat().st_size / 1e6:.1f} MB gzipped "
          f"in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()

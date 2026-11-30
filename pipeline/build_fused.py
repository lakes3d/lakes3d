"""Bake-off arm "LIDAR-true texture": a sharp photo-style texture made only from real data.

- Colour (broad tones): Sentinel-2 10m composite, upsampled and softened.
- Detail (fine light and shade): hillshade of the 1m LIDAR *surface* model, high-pass filtered, so
  walls, boulders, crags and tree crowns appear where they really are.
- Ground types from LIDAR: trees (tall canopy), walls/boulders (low objects), steep rock (slope).
- Worn path scars from OpenStreetMap paths (themselves traced from real aerial photos).

Usage: python pipeline/build_fused.py patch [maxzoom]
Writes data/build/fused-<area>.tif and imagery-<area>-fused-z<maxzoom>.pmtiles, and prints sizes.
"""
import io
import math
import sys
import time

import numpy as np
import pyogrio
import rasterio
import shapely
from PIL import Image
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.features import rasterize
from rasterio.transform import from_origin
from rasterio.warp import reproject

import config
from build_imagery import composite, grade

WORLD = 20037508.342789244


def box(a, r):
    """Fast box blur of radius r (pixels) using cumulative sums, edges padded."""
    if r < 1:
        return a
    p = np.pad(a, r, mode="edge").astype(np.float64)
    c = p.cumsum(0)
    c = np.vstack([np.zeros((1, c.shape[1])), c])
    p = (c[2 * r + 1:] - c[:-2 * r - 1]) / (2 * r + 1)
    c = p.cumsum(1)
    c = np.hstack([np.zeros((c.shape[0], 1)), c])
    return ((c[:, 2 * r + 1:] - c[:, :-2 * r - 1]) / (2 * r + 1)).astype(np.float32)


def blur(a, r):
    for _ in range(3):
        a = box(a, r)
    return a


def hillshade(z, cell, dirs=(315, 270, 0, 225), alt=40):
    gy, gx = np.gradient(z, cell)
    slope = np.arctan(np.hypot(gx, gy))
    aspect = np.arctan2(-gx, gy)
    out = np.zeros_like(z, dtype=np.float32)
    a = math.radians(alt)
    for d in dirs:
        az = math.radians(360 - d + 90)
        out += np.sin(a) * np.cos(slope) + np.cos(a) * np.sin(slope) * np.cos(az - aspect)
    return np.clip(out / len(dirs), 0, 1), np.degrees(slope)


def sunlit(dsm, cell, az, alt, max_m=500):
    """1 where the sun is visible, 0 in cast shadow, soft-edged. Horizon sweep toward the sun on a
    half-resolution copy (fast), then enlarged with a slight penumbra."""
    f = 2
    H, W = (dsm.shape[0] // f) * f, (dsm.shape[1] // f) * f
    d = dsm[:H, :W].reshape(H // f, f, W // f, f).max(axis=(1, 3))
    step = cell * f
    dx, dy = math.sin(math.radians(az)), -math.cos(math.radians(az))  # image direction toward the sun
    tan_a = math.tan(math.radians(alt))
    horizon = np.full(d.shape, -1e9, dtype=np.float32)
    h, w = d.shape
    for s in range(1, int(max_m / step)):
        sy, sx = int(round(s * dy)), int(round(s * dx))
        if abs(sy) >= h or abs(sx) >= w:
            break
        src = d[max(0, sy):h + min(0, sy), max(0, sx):w + min(0, sx)]
        dst = horizon[max(0, -sy):h + min(0, -sy), max(0, -sx):w + min(0, -sx)]
        np.maximum(dst, src - s * step * tan_a, out=dst)
    lit_half = (horizon < d + 0.3).astype(np.float32)
    lit = np.repeat(np.repeat(lit_half, f, axis=0), f, axis=1)
    out = np.ones_like(dsm, dtype=np.float32)
    out[:H, :W] = lit
    return blur(out, 1)


def occlusion(dsm, cell):
    """Approximate ambient occlusion: how much lower a spot is than its surroundings at 3, 10 and 30m."""
    occ = np.zeros_like(dsm, dtype=np.float32)
    for r_m, wgt in ((3, 0.35), (10, 0.35), (30, 0.3)):
        r = max(1, int(round(r_m / cell)))
        diff = blur(dsm, r) - dsm
        occ += wgt * np.clip(diff / (r_m * 0.35), 0, 1)
    return 1 - 0.6 * occ


def grid(area_name, z):
    min_e, min_n, max_e, max_n = config.area(area_name)
    t = Transformer.from_crs(27700, 3857, always_xy=True)
    xs, ys = t.transform([min_e, max_e, min_e, max_e], [min_n, min_n, max_n, max_n])
    n = 2 ** z
    tx0 = math.ceil((min(xs) + WORLD) / (2 * WORLD) * n)  # inside the data, no edge
    tx1 = math.floor((max(xs) + WORLD) / (2 * WORLD) * n)
    ty0 = math.ceil((WORLD - max(ys)) / (2 * WORLD) * n)
    ty1 = math.floor((WORLD - min(ys)) / (2 * WORLD) * n)
    res = 2 * WORLD / (256 * n)
    tr = from_origin(-WORLD + tx0 * 256 * res, WORLD - ty0 * 256 * res, res, res)
    return tr, (tx1 - tx0) * 256, (ty1 - ty0) * 256, tx0, ty0, res


def warp(src_path, tr, W, H, resampling=Resampling.bilinear):
    dst = np.zeros((H, W), dtype=np.float32)
    with rasterio.open(src_path) as s:
        reproject(rasterio.band(s, 1), dst, dst_transform=tr, dst_crs="EPSG:3857", resampling=resampling)
    return dst


def osm_layers(tr, W, H):
    """Rasterize OSM paths (as worn-ground strength) and water."""
    left, top = tr.c, tr.f
    right, bottom = left + W * tr.a, top + H * tr.e
    to_ll = Transformer.from_crs(3857, 4326, always_xy=True)
    lo, la = to_ll.transform([left, right], [bottom, top])
    bbox = (lo[0], la[0], lo[1], la[1])
    pbf = str(config.OSM_PBF)
    # the raw read needs no geopandas
    meta, _, geom, fields = pyogrio.raw.read(pbf, layer="lines", bbox=bbox, columns=["highway"])
    hw = fields[0]
    geoms = shapely.from_wkb(geom)
    to_m = Transformer.from_crs(4326, 3857, always_xy=True)
    cos = math.cos(math.radians((la[0] + la[1]) / 2))
    shapes = []
    width = {"path": 0.8, "footway": 0.8, "bridleway": 1.2, "track": 1.8, "steps": 0.8}
    for g, h in zip(geoms, hw):
        if h in width and g is not None:
            gm = shapely.transform(g, lambda c: np.column_stack(to_m.transform(c[:, 0], c[:, 1])))
            shapes.append((gm.buffer(width[h] / cos), 1))
    paths = rasterize(shapes, out_shape=(H, W), transform=tr, fill=0, dtype="uint8") if shapes else np.zeros((H, W), "uint8")

    # becks and streams (narrow dark channels)
    meta, _, geom, fields = pyogrio.raw.read(pbf, layer="lines", bbox=bbox, columns=["waterway"])
    sw = {"stream": 0.7, "drain": 0.5, "ditch": 0.5, "river": 3.0}
    shapes = []
    for g, w in zip(shapely.from_wkb(geom), fields[0]):
        if w in sw and g is not None:
            gm = shapely.transform(g, lambda c: np.column_stack(to_m.transform(c[:, 0], c[:, 1])))
            shapes.append((gm.buffer(sw[w] / cos), 1))
    streams = rasterize(shapes, out_shape=(H, W), transform=tr, fill=0, dtype="uint8") if shapes else np.zeros((H, W), "uint8")

    meta, _, geom, fields = pyogrio.raw.read(pbf, layer="multipolygons", bbox=bbox, columns=["natural", "landuse"])
    col = {n: f for n, f in zip(meta["fields"], fields)}  # fields come back in file order, not request order
    shapes = []
    for g, nat, lu in zip(shapely.from_wkb(geom), col["natural"], col["landuse"]):
        if (nat == "water" or lu == "reservoir") and g is not None:
            gm = shapely.transform(g, lambda c: np.column_stack(to_m.transform(c[:, 0], c[:, 1])))
            shapes.append((gm, 1))
    water = rasterize(shapes, out_shape=(H, W), transform=tr, fill=0, dtype="uint8") if shapes else np.zeros((H, W), "uint8")
    return paths.astype(bool), water.astype(bool), streams.astype(bool)


def intensity_detail(tr, W, H, cell):
    """Fine mottling from the LIDAR laser intensity (2021, 1m), as a ratio to its local average.
    Returns None where no intensity files have been downloaded."""
    import glob
    files = glob.glob(str(config.RAW / "aerial" / "tif" / "Intensity*.tif"))
    if not files:
        return None
    acc = np.zeros((H, W), dtype=np.float32)
    for p in files:
        tmp = np.zeros((H, W), dtype=np.float32)
        with rasterio.open(p) as s:
            reproject(rasterio.band(s, 1), tmp, dst_transform=tr, dst_crs="EPSG:3857",
                      resampling=Resampling.bilinear, src_nodata=s.nodata, dst_nodata=0)
        acc = np.where(tmp > 0, tmp, acc)
    have = acc > 0
    if have.mean() < 0.05:
        return None
    # fill gaps with the local mean so they become neutral (ratio 1)
    k = max(1, int(round(5 / cell)))
    num, den = blur(acc, k), blur(have.astype(np.float32), k)
    local = np.where(den > 0.01, num / np.maximum(den, 1e-3), 1)
    acc = np.where(have, acc, local)
    ratio = np.clip((acc + 1) / (local + 1), 0.55, 1.6)
    ratio = blur(ratio, 1)  # soften scan-line striping
    return np.where(have, ratio, 1.0).astype(np.float32)


def main():
    area_name = sys.argv[1] if len(sys.argv) > 1 else "patch"
    maxz = int(sys.argv[2]) if len(sys.argv) > 2 else 17
    t0 = time.time()
    tr, W, H, tx0, ty0, res = grid(area_name, maxz)
    lat = Transformer.from_crs(3857, 4326, always_xy=True).transform(tr.c, tr.f - H * res / 2)[1]
    cell = res * math.cos(math.radians(lat))  # ground metres per pixel
    print(f"grid {W}x{H} at {cell:.2f} m ground/px", flush=True)

    dtm = warp(config.RAW / "lidar" / f"{area_name}.tif", tr, W, H)
    dsm = warp(config.RAW / "lidar-dsm" / f"{area_name}.tif", tr, W, H)
    ch = np.clip(dsm - dtm, 0, 40)

    # colour from Sentinel-2
    rgb10, utm_t = composite(area_name)
    rgb10 = grade(rgb10)
    S = np.zeros((3, H, W), dtype=np.float32)
    for b in range(3):
        reproject(rgb10[b].astype(np.float32), S[b], src_transform=utm_t, src_crs="EPSG:32630",
                  dst_transform=tr, dst_crs="EPSG:3857", resampling=Resampling.cubic)
    paths, water, streams = osm_layers(tr, W, H)

    # Lakes look far too big and blurry at 10m. Around and under the water, replace the satellite
    # colour with the colour of the nearby land, so the shoreline comes only from the sharp map outline.
    near_water = blur(water.astype(np.float32), max(1, int(round(15 / cell)))) > 0.002
    land_w = (~near_water).astype(np.float32)
    big = max(1, int(round(25 / cell)))
    den = blur(land_w, big)
    for b in range(3):
        fill = blur(S[b] * land_w, big) / np.maximum(den, 1e-3)
        S[b] = np.where(near_water, fill, S[b])

    soft = max(1, int(round(3 / cell)))
    S = np.stack([blur(S[b], soft) for b in range(3)]) / 255.0
    # everyday mid-summer fell colours: less vivid than the satellite, toward olive, straw and grey-brown
    g = S.mean(axis=0, keepdims=True)
    S = g + (S - g) * 0.52
    S = np.clip(S * np.array([1.10, 1.03, 0.86])[:, None, None] * 1.04, 0, 1)

    # ---- lighting: one consistent early-afternoon sun from the SSW (fitted to the real 2016 photo) ----
    import os
    az, alt = (float(v) for v in os.environ.get("FUSED_SUN", "210,40").split(","))
    _, slope = hillshade(blur(dtm, max(1, int(2 / cell))), cell)

    # 1. take out the satellite's own shading (its pictures were taken late morning, sun from the SSE),
    #    so the colour is just the colour of the ground
    r10 = max(1, int(round(10 / cell)))
    sat_light, _ = hillshade(blur(dtm, r10), cell, dirs=(155,), alt=50)
    sat_light = blur(sat_light, r10)
    S = np.clip(S / (0.45 + 0.55 * sat_light / max(sat_light.mean(), 1e-3))[None], 0, 1)

    # 2. direct sun on every surface (LIDAR surface model: crags, boulders, walls, tree crowns)
    sun_hs, _ = hillshade(dsm, cell, dirs=(az,), alt=alt)
    # 3. cast shadows: is the sun hidden behind higher ground?
    lit = sunlit(dsm, cell, az, alt)
    # 4. soft shadow in hollows: gullies, coves and the foot of crags get less sky light
    ao = occlusion(dsm, cell)
    sky = 0.5
    flat = sky + math.sin(math.radians(alt))  # brightness of open flat ground, used to normalise
    L = np.clip((sky * ao + sun_hs * lit) / flat, 0.2, 1.35)
    detail = L  # shading used for trees, walls and paths below
    print(f"  lighting: {(1 - lit).mean() * 100:.0f}% of ground in cast shadow", flush=True)

    # warm direct sun, cool blue-grey sky light in the shade (as in real mountain photos)
    sun_tint = np.array([1.04, 1.0, 0.93])[:, None, None]
    sky_tint = np.array([0.90, 0.97, 1.12])[:, None, None]
    Lc = (sky * ao * sky_tint + (sun_hs * lit) * sun_tint) / flat
    col = S * np.clip(Lc, 0.2, 1.4)
    lum = col.mean(axis=0, keepdims=True)

    # fine ground mottling from the laser intensity (tussocks, rushes, wet ground, rock, path wear)
    inten = intensity_detail(tr, W, H, cell)
    if inten is not None:
        col = col * (inten ** 0.4)[None]
        print("  added laser-intensity detail", flush=True)

    # steep rock and crag: greyer and a touch lighter
    rock = np.clip((slope - 32) / 15, 0, 1)[None]
    col = col * (1 - 0.45 * rock) + (lum * 1.05) * np.array([1.0, 0.98, 0.93])[:, None, None] * 0.45 * rock

    # trees: tall canopy -> dark green with crown texture
    tree = blur((ch > 2.5).astype(np.float32), 1) > 0.5
    treef = blur(tree.astype(np.float32), 1)[None]
    tree_col = np.array([0.16, 0.24, 0.13])[:, None, None] * detail * 1.1
    col = col * (1 - 0.7 * treef) + tree_col * 0.7 * treef

    # walls and boulders: low objects (0.5-2.5m) that aren't trees -> stone grey
    low = ((ch > 0.45) & (ch < 2.5) & ~tree).astype(np.float32)
    lowf = blur(low, 1)[None] * 0.8
    stone = np.array([0.55, 0.53, 0.49])[:, None, None] * detail
    col = col * (1 - lowf) + stone * lowf

    # becks: narrow dark channels
    sf = (blur(streams.astype(np.float32), 1) * 0.55)[None]
    col = col * (1 - sf) + np.array([0.17, 0.19, 0.16])[:, None, None] * sf

    # worn path scars with ragged edges
    rng = np.random.default_rng(1)
    noise = blur(rng.random((H, W)).astype(np.float32), 1)
    pathf = (blur(paths.astype(np.float32), 1) * (0.55 + 0.6 * (noise - 0.5)))[None]
    earth = np.array([0.62, 0.56, 0.45])[:, None, None] * np.clip(detail, 0.8, 1.2)
    col = col * (1 - np.clip(pathf, 0, 0.7)) + earth * np.clip(pathf, 0, 0.7)

    # water: crisp shoreline, deep blue-grey with a gentle lighter band in the shallows
    wf = blur(water.astype(np.float32), 1)[None]
    depth = np.clip(blur(water.astype(np.float32), max(1, int(round(8 / cell)))), 0, 1)[None]
    deep = np.array([0.13, 0.22, 0.30])[:, None, None]
    shallow = np.array([0.26, 0.33, 0.33])[:, None, None]
    wcol = shallow * (1 - depth) + deep * depth
    wcol = wcol * (0.96 + 0.08 * (noise[None] - 0.5))
    col = col * (1 - wf) + wcol * wf

    out = (np.clip(col, 0, 1) * 255 + 0.5).astype(np.uint8)
    tif = config.BUILD / f"fused-{area_name}.tif"
    with rasterio.open(tif, "w", driver="GTiff", width=W, height=H, count=3, dtype="uint8", crs="EPSG:3857",
                       transform=tr, compress="deflate", tiled=True) as d:
        d.write(out)
    print(f"fused texture done ({time.time() - t0:.0f}s)", flush=True)
    write_tiles(out, tx0, ty0, maxz, area_name, cell)


def write_tiles(img, tx0, ty0, maxz, area_name, cell, minz=12, quality=75, tag="fused"):
    from pmtiles.tile import Compression, TileType, zxy_to_tileid
    from pmtiles.writer import Writer

    tiles, per_zoom = {}, {}
    n = 2 ** maxz
    lon = lambda x: x / n * 360 - 180  # noqa: E731
    lat = lambda y: math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n))))  # noqa: E731
    bounds_e7 = dict(min_lon_e7=int(lon(tx0) * 1e7), max_lon_e7=int(lon(tx0 + img.shape[2] // 256) * 1e7),
                     max_lat_e7=int(lat(ty0) * 1e7), min_lat_e7=int(lat(ty0 + img.shape[1] // 256) * 1e7))
    z, x0, y0, cur = maxz, tx0, ty0, img
    while z >= minz:
        ny, nx = cur.shape[1] // 256, cur.shape[2] // 256
        tot = 0
        for j in range(ny):
            for i in range(nx):
                t = cur[:, j * 256:(j + 1) * 256, i * 256:(i + 1) * 256]
                buf = io.BytesIO()
                Image.fromarray(np.moveaxis(t, 0, -1), "RGB").save(buf, "WEBP", quality=quality, method=5)
                tiles[zxy_to_tileid(z, x0 + i, y0 + j)] = buf.getvalue()
                tot += buf.tell()
        km2 = nx * ny * (256 * cell * 2 ** (maxz - z) / 1000) ** 2
        per_zoom[z] = (tot, km2)
        if nx < 2 or ny < 2:
            break
        px0, py0 = x0 % 2, y0 % 2
        # crop to even tile alignment (edges of a test patch can be dropped)
        cur = cur[:, py0 * 256:, px0 * 256:]
        hh, ww = (cur.shape[1] // 512) * 512, (cur.shape[2] // 512) * 512
        cur = cur[:, :hh, :ww].reshape(3, hh // 2, 2, ww // 2, 2).mean(axis=(2, 4)).round().astype(np.uint8)
        x0, y0, z = (x0 + px0) // 2, (y0 + py0) // 2, z - 1
    out = config.BUILD / f"imagery-{area_name}-{tag}-z{maxz}.pmtiles"
    with open(out, "wb") as f:
        w = Writer(f)
        for tid in sorted(tiles):
            w.write_tile(tid, tiles[tid])
        w.finalize({"tile_type": TileType.WEBP, "tile_compression": Compression.NONE, "min_zoom": z, "max_zoom": maxz,
                    **bounds_e7, "center_zoom": maxz - 2,
                    "center_lon_e7": (bounds_e7["min_lon_e7"] + bounds_e7["max_lon_e7"]) // 2,
                    "center_lat_e7": (bounds_e7["min_lat_e7"] + bounds_e7["max_lat_e7"]) // 2},
                   {"name": f"Lakes texture ({tag})"})
    print(f"wrote {out.name}: {out.stat().st_size / 1e6:.1f} MB")
    PARK = 2362  # km2, Lake District National Park
    for zz in sorted(per_zoom):
        b, km2 = per_zoom[zz]
        print(f"  z{zz} (~{cell * 2 ** (maxz - zz):.2f} m/px): {b / km2 / 1e6:.2f} MB/km2 -> whole park ~{b / km2 * PARK / 1e6:.0f} MB")


if __name__ == "__main__":
    main()

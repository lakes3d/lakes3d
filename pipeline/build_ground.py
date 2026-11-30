"""Ground-type map + real-photo detail swatches, for generating close-up detail in the app.

1. Ground-type fractions (0-1) at ~0.7m, from data that exists everywhere in the park:
     rock  - steep and rough LIDAR ground, OSM bare rock / scree / cliff
     wet   - flat ground and OSM wetland (bog)
     bare  - worn paths (OSM)
     tree  - LIDAR canopy taller than 2.5m
   grass/heath is "whatever is left".
   Saved as data/build/ground-<area>.tif and as z16 PNG tiles (R=rock, G=wet, B=bare, A=tree) in
   data/build/ground-<area>.pmtiles.

2. Swatches: small squares cut from the real 20cm Environment Agency photos where the ground type is
   pure, sunlit and snow-free. Each keeps only its fine detail (divided by its own local average, so it
   carries texture, not colour), and is made seamless. Saved as app/public/ground/<type>.png.

Usage: python pipeline/build_ground.py patch
"""
import glob
import io
import math
import sys

import numpy as np
import pyogrio
import rasterio
import shapely
from PIL import Image
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.features import rasterize
from rasterio.warp import reproject

import config
from build_fused import blur, grid, hillshade, osm_layers, warp
from compare_truth import AERIAL, mosaic_to

SWATCH_PX = 512        # swatch size in photo pixels (20cm) -> ~100m of ground
SWATCH_M = 0.2         # metres per swatch pixel
APP_GROUND = config.ROOT / "app" / "public" / "ground"


def osm_ground(tr, W, H):
    left, top = tr.c, tr.f
    right, bottom = left + W * tr.a, top + H * tr.e
    lo, la = Transformer.from_crs(3857, 4326, always_xy=True).transform([left, right], [bottom, top])
    bbox = (lo[0], la[0], lo[1], la[1])
    to_m = Transformer.from_crs(4326, 3857, always_xy=True)
    tm = lambda g: shapely.transform(g, lambda c: np.column_stack(to_m.transform(c[:, 0], c[:, 1])))  # noqa: E731
    pbf = str(config.OSM_PBF)
    meta, _, geom, fields = pyogrio.raw.read(pbf, layer="multipolygons", bbox=bbox, columns=["natural"])
    nat = dict(zip(meta["fields"], fields))["natural"]
    rock, wet = [], []
    for g, n in zip(shapely.from_wkb(geom), nat):
        if g is None:
            continue
        if n in ("bare_rock", "scree", "cliff", "shingle"):
            rock.append((tm(g), 1))
        elif n in ("wetland",):
            wet.append((tm(g), 1))
    # on the "lines" layer, natural=* lives in the other_tags text, e.g. "natural"=>"cliff"
    meta, _, geom, fields = pyogrio.raw.read(pbf, layer="lines", bbox=bbox, columns=["other_tags"])
    for g, ot in zip(shapely.from_wkb(geom), dict(zip(meta["fields"], fields))["other_tags"]):
        n = None
        if ot and '"natural"=>"' in ot:
            n = ot.split('"natural"=>"')[1].split('"')[0]
        if g is not None and n in ("cliff", "arete"):
            rock.append((tm(g).buffer(4), 1))
    r = lambda s: rasterize(s, out_shape=(H, W), transform=tr, fill=0, dtype="uint8") if s else np.zeros((H, W), "uint8")  # noqa: E731
    return r(rock).astype(np.float32), r(wet).astype(np.float32)


def fractions(area_name, tr, W, H, cell):
    dtm = warp(config.RAW / "lidar" / f"{area_name}.tif", tr, W, H)
    dsm = warp(config.RAW / "lidar-dsm" / f"{area_name}.tif", tr, W, H)
    ch = np.clip(dsm - dtm, 0, 40)
    _, slope = hillshade(blur(dtm, max(1, int(2 / cell))), cell)
    # roughness: how bumpy the ground is at 1-4m (crag, boulders, scree) vs smooth turf
    k = max(1, int(round(4 / cell)))
    hp = dsm - blur(dsm, k)
    rough = np.sqrt(blur(hp * hp, k))
    osm_rock, osm_wet = osm_ground(tr, W, H)
    paths, water, _ = osm_layers(tr, W, H)

    sig = lambda x, a, b: np.clip((x - a) / (b - a), 0, 1)  # noqa: E731
    rock = np.maximum(sig(slope, 30, 50) * sig(rough, 0.10, 0.35), sig(rough, 0.25, 0.6) * sig(slope, 15, 30))
    rock = np.maximum(rock, blur(osm_rock, 2) * 0.85)
    wet = np.maximum(sig(-slope, -6, -2) * 0.7, blur(osm_wet, 3) * 0.9) * (1 - rock)
    bare = blur(paths.astype(np.float32), 2)
    tree = blur((ch > 2.5).astype(np.float32), 1)
    land = 1 - water.astype(np.float32)
    f = np.stack([rock, wet, bare, tree]) * land
    return np.clip(blur_stack(f, 1), 0, 1), slope


def blur_stack(a, r):
    return np.stack([blur(x, r) for x in a])


def seamless(img):
    """Make a square texture tile seamlessly by cross-fading with itself shifted half a tile (no rotation)."""
    n = img.shape[0]
    sh = np.roll(np.roll(img, n // 2, axis=0), n // 2, axis=1)
    y, x = np.mgrid[0:n, 0:n] / (n - 1)
    w = np.minimum(np.minimum(x, 1 - x), np.minimum(y, 1 - y)) * 2  # 0 at edges, 1 at centre
    w = np.clip(w * 2.5, 0, 1)[..., None]
    return img * w + sh * (1 - w)


def cut_swatches(area_name, frac, slope, tr, W, H):
    photos = sorted(glob.glob(str(AERIAL / "*Ortho*RGB*.tif")))
    if not photos:
        print("no aerial photos: skipping swatches")
        return
    # fused grid -> photo resolution windows: read the photo directly in BNG at 20cm
    to_bng = Transformer.from_crs(3857, 27700, always_xy=True)
    rock, wet, bare, tree = frac
    win = int(round(SWATCH_PX * SWATCH_M / (tr.a * math.cos(math.radians(54.53)))))  # swatch size in grid px
    grass_pure = (rock < 0.05) & (wet < 0.1) & (bare < 0.05) & (tree < 0.05) & (slope > 8) & (slope < 25)
    picks = {"rock": rock > 0.75, "grass": grass_pure, "wet": (wet > 0.5) & (rock < 0.1) & (bare < 0.05)}
    APP_GROUND.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(7)
    for name, mask in picks.items():
        # purity of the ground type over the whole swatch window
        score = blur(mask.astype(np.float32), win // 2)
        cand = np.flatnonzero(score[win:H - win, win:W - win] > 0.5)
        best = None
        if cand.size:
            for idx in rng.choice(cand, size=min(300, cand.size), replace=False):
                j, i = np.unravel_index(idx, (H - 2 * win, W - 2 * win))
                j, i = j + win, i + win
                e, n = to_bng.transform(tr.c + i * tr.a, tr.f + j * tr.e)
                sw = read_photo(photos, e, n)
                if sw is None:
                    continue
                lum = sw.mean(axis=2)
                snow = (lum > 200).mean()
                dark = (lum < 40).mean()
                if snow > 0.01 or dark > 0.05:  # must be snow-free and sunlit
                    continue
                q = score[j, i] - 2 * dark
                if best is None or q > best[0]:
                    best = (q, sw, e, n, snow, dark)
        if best is None:
            print(f"{name}: no clean swatch found")
            continue
        q, sw, e, n, snow, dark = best
        # keep only the fine detail: divide by a ~3m local average, then re-centre on 1
        det = np.stack([sw[..., c] / np.maximum(blur(sw[..., c], 7), 1) for c in range(3)], axis=-1)
        det = det / det.reshape(-1, 3).mean(axis=0)
        det = seamless(det)
        enc = np.clip(det * 128, 0, 255).astype(np.uint8)  # 128 = no change
        Image.fromarray(enc).save(APP_GROUND / f"{name}.png", optimize=True)
        Image.fromarray(sw.astype(np.uint8)).save(config.ROOT / "data" / "shots" / f"swatch-{name}-source.jpg", quality=90)
        print(f"{name}: swatch at E{e:.0f} N{n:.0f} purity {q:.2f} snow {snow:.0%} dark {dark:.0%}")


def read_photo(photos, e, n):
    half = SWATCH_PX * SWATCH_M / 2
    for p in photos:
        with rasterio.open(p) as s:
            l, b, r, t = s.bounds
            if l <= e - half and r >= e + half and b <= n - half and t >= n + half:
                w = rasterio.windows.from_bounds(e - half, n - half, e + half, n + half, s.transform)
                a = s.read([1, 2, 3], window=w, out_shape=(3, SWATCH_PX, SWATCH_PX)).astype(np.float32)
                if (a.sum(axis=0) == 0).mean() > 0.01:
                    return None
                return np.moveaxis(a, 0, -1)
    return None


def write_ground_tiles(frac, tr, W, H, tx0, ty0, maxz, area_name, out_zoom=15):
    """Fractions as RGBA PNG tiles at out_zoom (~2.8m; R=rock, G=wet, B=bare, A=tree), stored in 16 steps.
    The app adds natural patchy edges itself, so the stored map can be smooth and coarse (small file)."""
    from pmtiles.tile import Compression, TileType, zxy_to_tileid
    from pmtiles.writer import Writer

    step = 2 ** (maxz - out_zoom)
    h, w = (H // (256 * step)) * 256 * step, (W // (256 * step)) * 256 * step
    f = frac[:, :h, :w].reshape(4, h // step, step, w // step, step).mean(axis=(2, 4))
    f = np.stack([blur(x, 1) for x in f])
    f = (np.round(np.clip(f, 0, 1) * 15) * 17).astype(np.uint8)  # 16 levels: compresses far better
    x0, y0 = tx0 // step, ty0 // step
    if tx0 % step or ty0 % step:  # grid must align to out_zoom tiles; crop the partial edge
        ox, oy = (-tx0) % step, (-ty0) % step
        f = f[:, oy * 256 // step:, ox * 256 // step:]
        x0, y0 = (tx0 + ox) // step, (ty0 + oy) // step
    tiles = {}
    for j in range(f.shape[1] // 256):
        for i in range(f.shape[2] // 256):
            t = np.moveaxis(f[:, j * 256:(j + 1) * 256, i * 256:(i + 1) * 256], 0, -1)
            buf = io.BytesIO()
            Image.fromarray(t, "RGBA").save(buf, "PNG", optimize=True)
            tiles[zxy_to_tileid(out_zoom, x0 + i, y0 + j)] = buf.getvalue()
    n = 2 ** out_zoom
    lon = lambda x: x / n * 360 - 180  # noqa: E731
    lat = lambda y: math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n))))  # noqa: E731
    nx, ny = f.shape[2] // 256, f.shape[1] // 256
    out = config.BUILD / f"ground-{area_name}.pmtiles"
    with open(out, "wb") as fh:
        wr = Writer(fh)
        for tid in sorted(tiles):
            wr.write_tile(tid, tiles[tid])
        wr.finalize({"tile_type": TileType.PNG, "tile_compression": Compression.NONE,
                     "min_zoom": out_zoom, "max_zoom": out_zoom,
                     "min_lon_e7": int(lon(x0) * 1e7), "max_lon_e7": int(lon(x0 + nx) * 1e7),
                     "max_lat_e7": int(lat(y0) * 1e7), "min_lat_e7": int(lat(y0 + ny) * 1e7),
                     "center_zoom": out_zoom, "center_lon_e7": int(lon(x0 + nx / 2) * 1e7),
                     "center_lat_e7": int(lat(y0 + ny / 2) * 1e7)},
                    {"name": "Lakes ground types", "bands": "R=rock G=wet B=bare A=tree"})
    km2 = nx * ny * (256 * tr.a * step * math.cos(math.radians(54.53)) / 1000) ** 2
    print(f"wrote {out.name}: {out.stat().st_size / 1e6:.2f} MB for {km2:.1f} km2 "
          f"-> whole park ~{out.stat().st_size / km2 * 2362 / 1e6:.0f} MB")


def main():
    area_name = sys.argv[1] if len(sys.argv) > 1 else "patch"
    maxz = 17
    tr, W, H, tx0, ty0, res = grid(area_name, maxz)
    lat = Transformer.from_crs(3857, 4326, always_xy=True).transform(tr.c, tr.f - H * res / 2)[1]
    cell = res * math.cos(math.radians(lat))
    frac, slope = fractions(area_name, tr, W, H, cell)
    with rasterio.open(config.BUILD / f"ground-{area_name}.tif", "w", driver="GTiff", width=W, height=H, count=4,
                       dtype="uint8", crs="EPSG:3857", transform=tr, compress="deflate") as d:
        d.write((frac * 255).astype(np.uint8))
    rgb = np.stack([frac[0], frac[3], frac[1]])  # preview: red rock, green trees, blue wet
    prev = (np.clip(rgb * 0.9 + frac[2][None] * 0.6, 0, 1) * 255).astype(np.uint8)
    Image.fromarray(np.moveaxis(prev, 0, -1)).resize((1024, 1024)).save(config.ROOT / "data" / "shots" / f"ground-{area_name}.jpg")
    print({k: f"{v:.0%}" for k, v in zip(["rock", "wet", "bare", "tree"], frac.reshape(4, -1).mean(axis=1))})
    write_ground_tiles(frac, tr, W, H, tx0, ty0, maxz, area_name)
    cut_swatches(area_name, frac, slope, tr, W, H)


if __name__ == "__main__":
    main()

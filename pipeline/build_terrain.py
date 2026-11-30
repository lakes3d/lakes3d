"""Turn downloaded 1m LIDAR into 3D terrain tiles (terrain-RGB, lossless WebP) in one PMTiles file.

Steps:
  1. Reproject the 1m British National Grid LIDAR into Web Mercator at zoom-15 pixel size
     (~2.8m on the ground), averaging the 1m pixels. Uses the OSTN15 grid for accuracy.
  2. Fill holes (missing LIDAR) from neighbours; areas with no data at all (sea) become 0m.
  3. Build lower zooms by averaging heights (never by resampling encoded RGB).
  4. Encode each 256px tile as Mapbox terrain-RGB at 0.1m precision, lossless WebP.

Usage: python pipeline/build_terrain.py pilot|lakes
"""
import io
import math
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor

os.environ.setdefault("PROJ_NETWORK", "ON")  # fetch the OSTN15 grid for exact 27700 -> 3857

import numpy as np
import rasterio
from PIL import Image
from pyproj import Transformer
from rasterio.fill import fillnodata
from rasterio.merge import merge
from rasterio.transform import from_origin
from rasterio.warp import Resampling, reproject

import config

NODATA = -9999.0
WORLD = 20037508.342789244  # half the Web Mercator world width (m)


def tile_res(z):
    return 2 * WORLD / (config.TILE_SIZE * 2 ** z)


def merc_to_tile(x, y, z):
    n = 2 ** z
    tx = (x + WORLD) / (2 * WORLD) * n
    ty = (WORLD - y) / (2 * WORLD) * n
    return tx, ty


def lidar_squares():
    out = {}
    for p in config.LIDAR_DIR.glob("E*_N*.tif"):
        e, n = p.stem.split("_")
        out[(int(e[1:]), int(n[1:]))] = p
    return out


def build_z15(area_name):
    """Return (heights float32 array at max zoom, tile x0, tile y0)."""
    z = config.DEM_MAXZOOM
    min_e, min_n, max_e, max_n = config.area(area_name)
    t = Transformer.from_crs(27700, 3857, always_xy=True)
    xs, ys = t.transform([min_e, max_e, min_e, max_e], [min_n, min_n, max_n, max_n])
    tx0, ty0 = merc_to_tile(min(xs), max(ys), z)
    tx1, ty1 = merc_to_tile(max(xs), min(ys), z)
    tx0, ty0, tx1, ty1 = math.floor(tx0), math.floor(ty0), math.ceil(tx1), math.ceil(ty1)
    ts = config.TILE_SIZE
    res = tile_res(z)
    H, W = (ty1 - ty0) * ts, (tx1 - tx0) * ts
    print(f"z{z} grid: {tx1 - tx0}x{ty1 - ty0} tiles, {W}x{H} px, {res:.3f} merc m/px", flush=True)
    heights = np.full((H, W), np.nan, dtype=np.float32)
    squares = lidar_squares()
    size = config.LIDAR_TILE_KM * 1000
    inv = Transformer.from_crs(3857, 27700, always_xy=True)

    block = 8 * ts  # process 2048px blocks
    for by in range(0, H, block):
        for bx in range(0, W, block):
            ox = -WORLD + (tx0 * ts + bx) * res
            oy = WORLD - (ty0 * ts + by) * res
            bw, bh = min(block, W - bx), min(block, H - by)
            # BNG footprint of this block (+200m margin)
            cx = [ox, ox + bw * res, ox, ox + bw * res]
            cy = [oy, oy, oy - bh * res, oy - bh * res]
            be, bn = inv.transform(cx, cy)
            e0 = (int(min(be)) - 200) // size * size
            n0 = (int(min(bn)) - 200) // size * size
            e1, n1 = int(max(be)) + 200, int(max(bn)) + 200
            srcs = [squares[(e, n)] for e in range(e0, e1, size) for n in range(n0, n1, size) if (e, n) in squares]
            if not srcs:
                continue
            ds = [rasterio.open(p) for p in srcs]
            mosaic, mtrans = merge(ds, nodata=NODATA)
            crs = ds[0].crs
            for d in ds:
                d.close()
            dst = np.full((bh, bw), NODATA, dtype=np.float32)
            reproject(
                mosaic[0], dst,
                src_transform=mtrans, src_crs=crs, src_nodata=NODATA,
                dst_transform=from_origin(ox, oy, res, res), dst_crs="EPSG:3857", dst_nodata=NODATA,
                resampling=Resampling.average,
            )
            dst[dst == NODATA] = np.nan
            heights[by:by + bh, bx:bx + bw] = dst
        print(f"  rows {by + bh}/{H}", flush=True)
    return heights, tx0, ty0


def fill_holes(h):
    missing = np.isnan(h)
    print(f"missing pixels: {missing.mean() * 100:.2f}%", flush=True)
    if not missing.any():
        return h
    # Small holes: fill from nearby pixels.
    mask = (~missing).astype("uint8")
    h = fillnodata(np.where(missing, 0, h).astype("float32"), mask=mask, max_search_distance=64, smoothing_iterations=0)
    still = missing & (fillnodata(mask.astype("float32"), mask=mask, max_search_distance=64) == 0)
    if still.any():
        # Big empty areas (sea, edge of the data): fill from a 16x coarser copy so there are no
        # cliffs down to 0m. Over the sea this gives roughly shore level.
        f = 16
        H, W = h.shape
        hp = np.pad(np.where(still, np.nan, h), ((0, -H % f), (0, -W % f)), constant_values=np.nan)
        coarse = np.nanmean(hp.reshape(hp.shape[0] // f, f, hp.shape[1] // f, f), axis=(1, 3))
        cm = (~np.isnan(coarse)).astype("uint8")
        coarse = fillnodata(np.nan_to_num(coarse).astype("float32"), mask=cm, max_search_distance=2000, smoothing_iterations=0)
        up = np.repeat(np.repeat(coarse, f, axis=0), f, axis=1)[:H, :W]
        h = np.where(still, up, h)
    return h


def downsample(h):
    H, W = h.shape
    return h.reshape(H // 2, 2, W // 2, 2).mean(axis=(1, 3), dtype=np.float32)


def encode(h):
    v = np.round((h.astype(np.float64) + 10000.0) / config.DEM_PRECISION_M).astype(np.int64)
    v = np.clip(v, 0, 2 ** 24 - 1)
    rgb = np.dstack([(v >> 16) & 255, (v >> 8) & 255, v & 255]).astype(np.uint8)
    buf = io.BytesIO()
    Image.fromarray(rgb, "RGB").save(buf, "WEBP", lossless=True, quality=100, method=4)
    return buf.getvalue()


def encode_job(args):
    z, x, y, h = args
    return z, x, y, encode(h)


def main():
    from pmtiles.tile import Compression, TileType, zxy_to_tileid
    from pmtiles.writer import Writer

    area_name = sys.argv[1] if len(sys.argv) > 1 else "pilot"
    suffix = ""
    if len(sys.argv) > 2:  # optional max zoom override, e.g. 17 for ~0.7m test tiles
        config.DEM_MAXZOOM = int(sys.argv[2])
        config.DEM_MINZOOM = config.DEM_MAXZOOM - 5
        suffix = f"-z{config.DEM_MAXZOOM}"
    t0 = time.time()
    h, tx0, ty0 = build_z15(area_name)
    real = ~np.isnan(h)  # where there is actual LIDAR (before filling)
    h = fill_holes(h)
    print(f"height range {h.min():.1f} .. {h.max():.1f} m ({time.time() - t0:.0f}s)", flush=True)

    ts = config.TILE_SIZE
    # Keep the max-zoom heights as a GeoTIFF too (used for contours and route heights).
    config.BUILD.mkdir(parents=True, exist_ok=True)
    res = tile_res(config.DEM_MAXZOOM)
    with rasterio.open(
        config.BUILD / f"dem-{area_name}{suffix}.tif", "w", driver="GTiff", width=h.shape[1], height=h.shape[0],
        count=2, dtype="float32", crs="EPSG:3857", compress="deflate", predictor=2, tiled=True,
        transform=from_origin(-WORLD + tx0 * ts * res, WORLD - ty0 * ts * res, res, res),
    ) as dst:
        dst.write(h, 1)
        dst.write(real.astype("float32"), 2)  # band 2: 1 = real LIDAR, 0 = filled
    jobs = []
    z, x0, y0, cur = config.DEM_MAXZOOM, tx0, ty0, h
    while z >= config.DEM_MINZOOM:
        ny, nx = cur.shape[0] // ts, cur.shape[1] // ts
        for j in range(ny):
            for i in range(nx):
                jobs.append((z, x0 + i, y0 + j, cur[j * ts:(j + 1) * ts, i * ts:(i + 1) * ts].copy()))
        # pad to even tile alignment before halving
        px0, py0 = x0 % 2, y0 % 2
        pW = (nx + px0 + ((nx + px0) % 2)) * ts
        pH = (ny + py0 + ((ny + py0) % 2)) * ts
        padded = np.zeros((pH, pW), dtype=np.float32)
        padded[py0 * ts:py0 * ts + cur.shape[0], px0 * ts:px0 * ts + cur.shape[1]] = cur
        cur = downsample(padded)
        x0, y0, z = (x0 - px0) // 2, (y0 - py0) // 2, z - 1

    print(f"encoding {len(jobs)} tiles", flush=True)
    tiles = {}
    with ProcessPoolExecutor(max(1, os.cpu_count() - 2)) as ex:
        for z, x, y, data in ex.map(encode_job, jobs, chunksize=16):
            tiles[zxy_to_tileid(z, x, y)] = data

    config.BUILD.mkdir(parents=True, exist_ok=True)
    out = config.BUILD / f"terrain-{area_name}{suffix}.pmtiles"
    t = Transformer.from_crs(27700, 4326, always_xy=True)
    min_e, min_n, max_e, max_n = config.area(area_name)
    lons, lats = t.transform([min_e, max_e], [min_n, max_n])
    with open(out, "wb") as f:
        w = Writer(f)
        for tid in sorted(tiles):
            w.write_tile(tid, tiles[tid])
        w.finalize(
            {
                "tile_type": TileType.WEBP,
                "tile_compression": Compression.NONE,
                "min_zoom": config.DEM_MINZOOM,
                "max_zoom": config.DEM_MAXZOOM,
                "min_lon_e7": int(lons[0] * 1e7), "min_lat_e7": int(lats[0] * 1e7),
                "max_lon_e7": int(lons[1] * 1e7), "max_lat_e7": int(lats[1] * 1e7),
                "center_zoom": 12,
                "center_lon_e7": int((lons[0] + lons[1]) / 2 * 1e7),
                "center_lat_e7": int((lats[0] + lats[1]) / 2 * 1e7),
            },
            {
                "name": "Lakes terrain",
                "encoding": "mapbox",
                "attribution": "Environment Agency LIDAR, Open Government Licence",
            },
        )
    mb = out.stat().st_size / 1e6
    print(f"wrote {out} ({mb:.1f} MB, {len(tiles)} tiles) in {time.time() - t0:.0f}s", flush=True)


if __name__ == "__main__":
    main()

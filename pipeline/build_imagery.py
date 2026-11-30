"""Build a cloud-free satellite photo layer from Copernicus Sentinel-2 (10m), as WebP raster tiles.

Reads only the needed window of each scene straight from the AWS open data archive (no account),
masks clouds and shadows with the scene classification layer, takes the per-pixel median of several
clear summer passes, then tiles it in Web Mercator up to zoom 14. In the app, the LIDAR hillshade is
drawn over it to bring back the fine detail.

Usage: python pipeline/build_imagery.py pilot|lakes
"""
import io
import math
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor

os.environ.setdefault("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
os.environ.setdefault("GDAL_HTTP_MULTIRANGE", "YES")
os.environ.setdefault("GDAL_HTTP_MERGE_CONSECUTIVE_RANGES", "YES")
os.environ.setdefault("PROJ_NETWORK", "ON")

import numpy as np
import rasterio
from PIL import Image
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.transform import from_origin
from rasterio.warp import reproject
from rasterio.windows import from_bounds

import config
from find_scenes import search

MAXZOOM = 14
MINZOOM = 6
WORLD = 20037508.342789244
# Clear passes used for the median (dates with near-zero cloud across the Lakes).
DATES = {"2022-08-10", "2022-08-12", "2023-09-06", "2025-07-12", "2026-07-12", "2025-05-16"}
BAD_SCL = {0, 1, 3, 8, 9, 10, 11}  # no data, saturated, cloud shadow, cloud (med/high), cirrus, snow


def utm_grid(area_name, res=10):
    min_e, min_n, max_e, max_n = config.area(area_name)
    t = Transformer.from_crs(27700, 32630, always_xy=True)
    xs, ys = t.transform([min_e, max_e, min_e, max_e], [min_n, min_n, max_n, max_n])
    x0, y0 = math.floor(min(xs) / res) * res - 500, math.ceil(max(ys) / res) * res + 500
    x1, y1 = math.ceil(max(xs) / res) * res + 500, math.floor(min(ys) / res) * res - 500
    W, H = int((x1 - x0) / res), int((y0 - y1) / res)
    return from_origin(x0, y0, res, res), W, H


def read_item(item, transform, W, H):
    vis = item["assets"]["visual"]["href"]
    scl = item["assets"]["scl"]["href"]
    left, top = transform.c, transform.f
    right, bottom = left + W * transform.a, top + H * transform.e
    rgb = np.zeros((3, H, W), dtype=np.uint8)
    with rasterio.open(vis) as src:
        if str(src.crs) != "EPSG:32630":
            return None
        win = from_bounds(left, bottom, right, top, src.transform)
        rgb = src.read(window=win, out_shape=(3, H, W), boundless=True, fill_value=0, resampling=Resampling.nearest)
    with rasterio.open(scl) as src:
        win = from_bounds(left, bottom, right, top, src.transform)
        s = src.read(1, window=win, out_shape=(H, W), boundless=True, fill_value=0, resampling=Resampling.nearest)
    bad = np.isin(s, list(BAD_SCL)) | (rgb.sum(axis=0) == 0)
    return item["id"], rgb, bad


def composite(area_name):
    transform, W, H = utm_grid(area_name)
    items = [i for i in search(area_name, max_cloud=5) if i["properties"]["datetime"][:10] in DATES]
    # one item per tile+date (Earth Search sometimes has reprocessed duplicates)
    seen, uniq = set(), []
    for it in items:
        key = (it["properties"].get("s2:mgrs_tile", it["id"].split("_")[1]), it["properties"]["datetime"][:10])
        if key not in seen:
            seen.add(key)
            uniq.append(it)
    print(f"{len(uniq)} scenes, grid {W}x{H} @10m", flush=True)
    stack = np.zeros((len(uniq), 3, H, W), dtype=np.uint8)
    valid = np.zeros((len(uniq), H, W), dtype=bool)
    with ThreadPoolExecutor(6) as ex:
        for k, res in enumerate(ex.map(lambda it: read_item(it, transform, W, H), uniq)):
            if res is None:
                continue
            iid, rgb, bad = res
            stack[k], valid[k] = rgb, ~bad
            print(f"  read {iid}: {(~bad).mean() * 100:.0f}% clear", flush=True)
    # per-pixel median of the clear observations
    out = np.zeros((3, H, W), dtype=np.uint8)
    empty = 0
    step = 256  # work in strips of rows to keep memory low
    import warnings
    for r in range(0, H, step):
        data = np.where(valid[:, None, r:r + step], stack[:, :, r:r + step].astype(np.float32), np.nan)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)
            med = np.nanmedian(data, axis=0)
        empty += int(np.isnan(med[0]).sum())
        out[:, r:r + step] = np.clip(np.nan_to_num(med, nan=0), 0, 255).astype(np.uint8)
    print(f"pixels with no clear pass: {empty / (H * W) * 100:.2f}%", flush=True)
    return out, transform


def grade(rgb):
    """Gentle colour correction: lift the hazy satellite look a little."""
    a = rgb.astype(np.float32) / 255.0
    a = np.clip((a - 0.02) / 0.9, 0, 1) ** 0.85
    grey = a.mean(axis=0, keepdims=True)
    a = np.clip(grey + (a - grey) * 1.15, 0, 1)
    return (a * 255 + 0.5).astype(np.uint8)


def tile_res(z):
    return 2 * WORLD / (256 * 2 ** z)


def encode(args):
    z, x, y, tile = args
    if tile.max() == 0:
        return z, x, y, None
    buf = io.BytesIO()
    Image.fromarray(np.moveaxis(tile, 0, -1), "RGB").save(buf, "WEBP", quality=80, method=4)
    return z, x, y, buf.getvalue()


def main():
    from pmtiles.tile import Compression, TileType, zxy_to_tileid
    from pmtiles.writer import Writer

    area_name = sys.argv[1] if len(sys.argv) > 1 else "pilot"
    t0 = time.time()
    rgb, utm_t = composite(area_name)
    rgb = grade(rgb)

    # target grid in Web Mercator, aligned to zoom-14 tiles, matching the terrain area
    min_e, min_n, max_e, max_n = config.area(area_name)
    t = Transformer.from_crs(27700, 3857, always_xy=True)
    xs, ys = t.transform([min_e, max_e, min_e, max_e], [min_n, min_n, max_n, max_n])
    n = 2 ** MAXZOOM
    tx0 = math.floor((min(xs) + WORLD) / (2 * WORLD) * n)
    tx1 = math.ceil((max(xs) + WORLD) / (2 * WORLD) * n)
    ty0 = math.floor((WORLD - max(ys)) / (2 * WORLD) * n)
    ty1 = math.ceil((WORLD - min(ys)) / (2 * WORLD) * n)
    res = tile_res(MAXZOOM)
    W, H = (tx1 - tx0) * 256, (ty1 - ty0) * 256
    merc = np.zeros((3, H, W), dtype=np.uint8)
    reproject(rgb, merc, src_transform=utm_t, src_crs="EPSG:32630", src_nodata=0,
              dst_transform=from_origin(-WORLD + tx0 * 256 * res, WORLD - ty0 * 256 * res, res, res),
              dst_crs="EPSG:3857", dst_nodata=0, resampling=Resampling.cubic)
    print(f"reprojected to z{MAXZOOM}: {W}x{H} ({time.time() - t0:.0f}s)", flush=True)

    jobs = []
    z, x0, y0, cur = MAXZOOM, tx0, ty0, merc
    while z >= MINZOOM:
        ny, nx = cur.shape[1] // 256, cur.shape[2] // 256
        for j in range(ny):
            for i in range(nx):
                jobs.append((z, x0 + i, y0 + j, cur[:, j * 256:(j + 1) * 256, i * 256:(i + 1) * 256].copy()))
        px0, py0 = x0 % 2, y0 % 2
        pW, pH = (nx + px0 + (nx + px0) % 2) * 256, (ny + py0 + (ny + py0) % 2) * 256
        padded = np.zeros((3, pH, pW), dtype=np.float32)
        padded[:, py0 * 256:py0 * 256 + cur.shape[1], px0 * 256:px0 * 256 + cur.shape[2]] = cur
        cur = padded.reshape(3, pH // 2, 2, pW // 2, 2).mean(axis=(2, 4)).round().astype(np.uint8)
        x0, y0, z = (x0 - px0) // 2, (y0 - py0) // 2, z - 1

    tiles = {}
    with ProcessPoolExecutor(max(1, os.cpu_count() - 2)) as ex:
        for z, x, y, data in ex.map(encode, jobs, chunksize=16):
            if data:
                tiles[zxy_to_tileid(z, x, y)] = data

    out = config.BUILD / f"imagery-{area_name}.pmtiles"
    tl = Transformer.from_crs(27700, 4326, always_xy=True)
    lons, lats = tl.transform([min_e, max_e], [min_n, max_n])
    with open(out, "wb") as f:
        w = Writer(f)
        for tid in sorted(tiles):
            w.write_tile(tid, tiles[tid])
        w.finalize(
            {
                "tile_type": TileType.WEBP, "tile_compression": Compression.NONE,
                "min_zoom": MINZOOM, "max_zoom": MAXZOOM,
                "min_lon_e7": int(lons[0] * 1e7), "min_lat_e7": int(lats[0] * 1e7),
                "max_lon_e7": int(lons[1] * 1e7), "max_lat_e7": int(lats[1] * 1e7),
                "center_zoom": 12,
                "center_lon_e7": int((lons[0] + lons[1]) / 2 * 1e7),
                "center_lat_e7": int((lats[0] + lats[1]) / 2 * 1e7),
            },
            {"name": "Lakes imagery", "attribution": "Contains modified Copernicus Sentinel data 2022, 2023, 2025 and 2026"},
        )
    print(f"wrote {out} ({out.stat().st_size / 1e6:.1f} MB, {len(tiles)} tiles) in {time.time() - t0:.0f}s", flush=True)


if __name__ == "__main__":
    main()

"""Diagnostic: vegetation index (NDVI) from the 20cm RGBN aerial photos, on the fused-texture grid.
Writes data/shots/photo-ndvi-<area>.jpg and prints its histogram.

Usage: python pipeline/inspect_ndvi.py patch
"""
import glob
import sys

import numpy as np
import rasterio
from PIL import Image

import config
from compare_truth import AERIAL, mosaic_to


def photo_ndvi(area_name):
    with rasterio.open(config.BUILD / f"fused-{area_name}.tif") as d:
        tr, crs, H, W = d.transform, d.crs, d.height, d.width
    photos = sorted(glob.glob(str(AERIAL / "*Ortho*RGB*.tif")))
    rgbn, seen = mosaic_to(photos, tr, crs, H, W, bands=[1, 2, 3, 4])
    r, g, b, n = rgbn
    ndvi = (n - r) / np.maximum(n + r, 1)
    bright = (r + g + b) / 3
    return ndvi, bright, seen


def main():
    area_name = sys.argv[1] if len(sys.argv) > 1 else "patch"
    ndvi, bright, seen = photo_ndvi(area_name)
    ok = seen & (bright < np.percentile(bright[seen], 99))
    h, edges = np.histogram(ndvi[ok], bins=20, range=(-0.4, 0.6))
    for c, e in zip(h, edges):
        print(f"{e:+.2f} {'#' * int(60 * c / h.max())}")
    print("brightness percentiles 1/50/99:", np.percentile(bright[seen], [1, 50, 99]).round(1))
    img = (np.clip((ndvi + 0.2) / 0.7, 0, 1) * 255).astype(np.uint8)
    Image.fromarray(img).resize((1024, 1024)).save(config.ROOT / "data" / "shots" / f"photo-ndvi-{area_name}.jpg")
    np.save(config.BUILD / f"photo-ndvi-{area_name}.npy", np.stack([ndvi, bright, seen.astype(np.float32)]).astype(np.float32))


if __name__ == "__main__":
    main()

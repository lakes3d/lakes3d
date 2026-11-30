"""Flat (top-down) comparison of the satellite texture vs the LIDAR-true texture, same crop, no browser.

Usage: python pipeline/compare_flat.py patch
"""
import sys

import numpy as np
import rasterio
from PIL import Image, ImageDraw, ImageFont
from rasterio.enums import Resampling
from rasterio.warp import reproject

import config
from build_imagery import composite, grade

CROPS = {  # (row, col, size) in fused-patch.tif pixels (0.69m each)
    "red-tarn-and-swirral-edge": (1500, 2000, 1100),
    "striding-edge": (2300, 1500, 1100),
}


def main():
    area_name = sys.argv[1] if len(sys.argv) > 1 else "patch"
    with rasterio.open(config.BUILD / f"fused-{area_name}.tif") as d:
        fused = d.read()
        tr, crs, H, W = d.transform, d.crs, d.height, d.width
    rgb10, utm_t = composite(area_name)
    rgb10 = grade(rgb10)
    sat = np.zeros((3, H, W), dtype=np.uint8)
    for b in range(3):
        reproject(rgb10[b], sat[b], src_transform=utm_t, src_crs="EPSG:32630", dst_transform=tr, dst_crs=crs,
                  resampling=Resampling.bilinear)
    try:
        font = ImageFont.truetype("segoeui.ttf", 26)
    except OSError:
        font = None
    out_dir = config.ROOT / "data" / "shots"
    out_dir.mkdir(parents=True, exist_ok=True)
    for name, (r, c, s) in CROPS.items():
        a = Image.fromarray(np.moveaxis(sat[:, r:r + s, c:c + s], 0, -1)).resize((900, 900))
        b = Image.fromarray(np.moveaxis(fused[:, r:r + s, c:c + s], 0, -1)).resize((900, 900))
        sheet = Image.new("RGB", (1810, 950), "white")
        sheet.paste(a, (0, 50))
        sheet.paste(b, (910, 50))
        dr = ImageDraw.Draw(sheet)
        dr.text((8, 10), "Now: satellite only (10m)", fill="black", font=font)
        dr.text((918, 10), "LIDAR-true texture (0.7m), same 760m square", fill="black", font=font)
        p = out_dir / f"flat-{name}.jpg"
        sheet.save(p, quality=90)
        print(p)


if __name__ == "__main__":
    main()

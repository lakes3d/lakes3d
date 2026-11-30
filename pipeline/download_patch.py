"""Download one LIDAR product (dtm or dsm) for an area as a single 1m GeoTIFF.

Meant for small areas (a few km). Usage: python pipeline/download_patch.py patch dsm
"""
import sys
import urllib.request

import numpy as np
import rasterio
from rasterio.io import MemoryFile

import config


def main():
    area_name, product = sys.argv[1], sys.argv[2]
    url, cov, folder = config.PRODUCTS[product]
    e0, n0, e1, n1 = config.area(area_name)
    out = config.RAW / folder / f"{area_name}.tif"
    out.parent.mkdir(parents=True, exist_ok=True)
    q = (f"{url}?service=WCS&version=2.0.1&request=GetCoverage&coverageId={cov}&format=image/tiff"
         f"&subset=E({e0},{e1})&subset=N({n0},{n1})")
    with urllib.request.urlopen(q, timeout=300) as r:
        data = r.read()
    with MemoryFile(data) as mf, mf.open() as src:
        a = src.read(1)
        a = np.where((a < -1000) | ~np.isfinite(a), -9999, a).astype("float32")
        prof = src.profile
    prof.update(driver="GTiff", compress="deflate", predictor=3, tiled=True, nodata=-9999, dtype="float32")
    with rasterio.open(out, "w", **prof) as dst:
        dst.write(a, 1)
    print(f"wrote {out}: {a.shape[1]}x{a.shape[0]}, {(a == -9999).mean() * 100:.2f}% missing")


if __name__ == "__main__":
    main()

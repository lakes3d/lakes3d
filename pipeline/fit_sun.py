"""Find the sun direction that best explains the shading in the real aerial photo (diagnostic).

Usage: python pipeline/fit_sun.py patch
"""
import math
import sys

import numpy as np
import rasterio
from pyproj import Transformer

import config
from build_fused import blur, grid, hillshade, warp


def band(a):
    h, w = (a.shape[0] // 2) * 2, (a.shape[1] // 2) * 2
    a = a[:h, :w].reshape(h // 2, 2, w // 2, 2).mean(axis=(1, 3))
    return a - blur(a, 7)


def main():
    area_name = sys.argv[1] if len(sys.argv) > 1 else "patch"
    tr, W, H, *_ , res = grid(area_name, 17)
    lat = Transformer.from_crs(3857, 4326, always_xy=True).transform(tr.c, tr.f - H * res / 2)[1]
    cell = res * math.cos(math.radians(lat))
    dsm = warp(config.RAW / "lidar-dsm" / f"{area_name}.tif", tr, W, H)
    photo = np.load(config.BUILD / f"photo-{area_name}.npy").astype(np.float32).mean(axis=0)
    p = band(photo)
    pl = photo[: p.shape[0] * 2, : p.shape[1] * 2].reshape(p.shape[0], 2, p.shape[1], 2).mean(axis=(1, 3))
    ok = (pl > 25) & (pl < 200)
    best = None
    for alt in (30, 40, 50):
        row = []
        for az in range(90, 271, 15):
            hs, _ = hillshade(dsm, cell, dirs=(az,), alt=alt)
            r = np.corrcoef(p[ok], band(hs)[ok])[0, 1]
            row.append(f"{az}:{r:+.2f}")
            if best is None or r > best[0]:
                best = (r, az, alt)
        print(f"alt {alt}: " + " ".join(row))
    hs, _ = hillshade(dsm, cell)
    print(f"map lighting (NW, multi-direction): {np.corrcoef(p[ok], band(hs)[ok])[0, 1]:+.2f}")
    print(f"best: azimuth {best[1]}, altitude {best[2]} -> {best[0]:+.2f}")


if __name__ == "__main__":
    main()

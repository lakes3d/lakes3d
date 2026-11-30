"""Make contour lines from the LIDAR heights (written by build_terrain.py).

10m contours, with every 50m marked as an index contour. The heights are smoothed first,
so LIDAR noise (walls, boulders) doesn't make the lines jagged.

Usage: python pipeline/build_contours.py pilot|lakes
"""
import sys

import contourpy
import numpy as np
import pyogrio.raw
import rasterio
import shapely

import config

INTERVAL = 10
INDEX = 50


def blur(a, passes=3):
    # repeated 3x3 box blur ~ gaussian
    for _ in range(passes):
        p = np.pad(a, 1, mode="edge")
        a = (p[:-2, :-2] + p[:-2, 1:-1] + p[:-2, 2:] + p[1:-1, :-2] + p[1:-1, 1:-1] + p[1:-1, 2:]
             + p[2:, :-2] + p[2:, 1:-1] + p[2:, 2:]) / 9.0
    return a


def main():
    area_name = sys.argv[1] if len(sys.argv) > 1 else "pilot"
    with rasterio.open(config.BUILD / f"dem-{area_name}.tif") as d:
        h = d.read(1).astype(np.float64)
        real = d.read(2) if d.count > 1 else np.ones_like(h)
        t = d.transform
    # work at half resolution (~5.5m ground), then smooth
    H, W = (h.shape[0] // 2) * 2, (h.shape[1] // 2) * 2
    h = h[:H, :W].reshape(H // 2, 2, W // 2, 2).mean(axis=(1, 3))
    real = real[:H, :W].reshape(H // 2, 2, W // 2, 2).min(axis=(1, 3)) > 0
    h = blur(h, 3)
    # no contours where heights were filled in rather than measured
    h = np.ma.masked_array(h, mask=~real)
    res = t.a * 2
    xs = t.c + (np.arange(h.shape[1]) + 0.5) * res
    ys = t.f - (np.arange(h.shape[0]) + 0.5) * res
    gen = contourpy.contour_generator(xs, ys, h, line_type=contourpy.LineType.Separate)
    levels = range(int(np.ceil(max(h.min(), 1) / INTERVAL)) * INTERVAL, int(h.max()) + 1, INTERVAL)
    geoms, eles, idx = [], [], []
    for lv in levels:
        for line in gen.lines(lv):
            if len(line) < 4:
                continue
            g = shapely.simplify(shapely.LineString(line), res * 0.3)
            geoms.append(g)
            eles.append(lv)
            idx.append(1 if lv % INDEX == 0 else 0)
    out = config.BUILD / f"contours-{area_name}.gpkg"
    out.unlink(missing_ok=True)
    pyogrio.raw.write(
        str(out), geometry=shapely.to_wkb(np.array(geoms, dtype=object)),
        field_data=[np.array(eles, dtype=np.int32), np.array(idx, dtype=np.int32)],
        fields=["ele", "index"], crs="EPSG:3857", geometry_type="LineString", driver="GPKG", layer="contours",
    )
    print(f"wrote {out}: {len(geoms)} lines, {levels.start}..{levels.stop - 1}m")


if __name__ == "__main__":
    main()

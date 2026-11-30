"""'Realistic illustrated' texture: a painted-relief look in the tradition of the best hand-drawn
mountain relief maps. Natural colours chosen by ground type and height, soft believable light with
crisp crags, gentle shadows, no satellite noise or photo grain.

Inputs (all real data): 1m LIDAR ground + surface models, ground-type fractions (build_ground),
OpenStreetMap water/paths/streams, and the Sentinel-2 colour only as a very soft hint of where
bracken, heather and greener grass are.

Usage: python pipeline/build_painted.py patch
Writes data/build/painted-<area>.tif and imagery-<area>-painted-z17.pmtiles.
"""
import math
import sys
import time

import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.warp import reproject

import config
from build_fused import blur, grid, hillshade, occlusion, osm_layers, sunlit, warp, write_tiles
from build_ground import fractions
from build_imagery import composite, grade

C = lambda *rgb: np.array(rgb, dtype=np.float32)[:, None, None] / 255.0  # noqa: E731

# palette (sRGB)
VALLEY = C(96, 142, 76)      # fresh pasture green
FELL_LOW = C(100, 138, 80)   # green fellside
FELL_HIGH = C(138, 146, 100) # olive green with a little straw (mat-grass tops)
ROCK = C(190, 184, 172)      # warm light grey crag
SCREE = C(201, 194, 180)
WOOD = C(62, 88, 52)
WATER_DEEP = C(34, 50, 60)     # dark, peaty slate: how tarns and lakes really look from above
WATER_SHORE = C(72, 88, 84)    # shallows: a little lighter and greener
PATH = C(214, 199, 160)
STREAM = C(92, 120, 120)
WALL = C(118, 112, 100)
SUN_TINT = C(255, 249, 236)
SHADE_TINT = C(196, 203, 218)  # slightly cool shade (not frosty blue)


def mix(a, b, t):
    return a * (1 - t) + b * t


def main():
    area_name = sys.argv[1] if len(sys.argv) > 1 else "patch"
    maxz = 17
    t0 = time.time()
    tr, W, H, tx0, ty0, res = grid(area_name, maxz)
    lat = Transformer.from_crs(3857, 4326, always_xy=True).transform(tr.c, tr.f - H * res / 2)[1]
    cell = res * math.cos(math.radians(lat))

    dtm = warp(config.RAW / "lidar" / f"{area_name}.tif", tr, W, H)
    dsm = warp(config.RAW / "lidar-dsm" / f"{area_name}.tif", tr, W, H)
    frac, slope = fractions(area_name, tr, W, H, cell)
    rock, wet, worn, tree = frac
    paths, water, streams = osm_layers(tr, W, H)
    water = water.astype(np.float32)

    # ---- base colour: by height, with a soft natural hint from the satellite ----
    elev = blur(dtm, max(1, int(30 / cell)))
    t_h = np.clip((elev - 250) / 550, 0, 1)[None]            # 250m valley -> 800m tops
    fell = mix(FELL_LOW, FELL_HIGH, t_h ** 0.8)
    t_v = np.clip((250 - elev) / 150, 0, 1)[None]
    col = mix(fell, VALLEY, t_v)
    rgb10, utm_t = composite(area_name)
    rgb10 = grade(rgb10)
    S = np.zeros((3, H, W), dtype=np.float32)
    for b in range(3):
        reproject(rgb10[b].astype(np.float32), S[b], src_transform=utm_t, src_crs="EPSG:32630",
                  dst_transform=tr, dst_crs="EPSG:3857", resampling=Resampling.bilinear)
    S = np.stack([blur(S[b], max(1, int(25 / cell))) for b in range(3)]) / 255.0
    # only the *relative* colour variation (greener / browner patches), gently
    S_rel = S / np.maximum(S.mean(axis=(1, 2), keepdims=True), 1e-3)
    S_rel = S_rel.mean(axis=0, keepdims=True) * 0.6 + S_rel * 0.4  # mostly brightness, little hue
    col = col * (1 + 0.25 * (S_rel - 1))

    # ground types
    rng = np.random.default_rng(3)
    def field(scale_m, seed):  # smooth random field, 0..1, features about scale_m across
        r = max(1, int(scale_m / cell / 2))
        f = blur(np.random.default_rng(seed).random((H, W)).astype(np.float32), r)
        return np.clip((f - f.mean()) / (f.std() * 4 + 1e-6) + 0.5, 0, 1)

    # grass by shape: greener and darker in hollows, paler straw on ridges and knolls
    curv = blur(dtm, max(1, int(4 / cell))) - dtm            # + hollow, - convex
    hollow = np.clip(curv / 1.2, -1, 1)[None]
    col = col * (1 - 0.10 * hollow) + C(-6, 8, -6) * hollow * 0.5
    col = mix(col, col * C(275, 262, 225) / 1.0, np.clip(-hollow, 0, 1) * 0.15)
    patch = field(25, 11)[None]
    col = col * (0.93 + 0.14 * patch)                         # gentle patchiness

    # rock only where clearly rough AND steep, so crags are outcrops among vegetation, not grey sheets
    rk = np.clip((rock - 0.45) / 0.35, 0, 1) * np.clip((slope - 22) / 14, 0, 1)
    rk = blur(rk * rk * (3 - 2 * rk), max(1, int(1.5 / cell)))[None]  # soft natural edges
    tone = field(8, 21)[None]
    lich = field(14, 31)[None]
    # Lakes crag is dark-ish volcanic rock, heavily broken up by grass, heather and moss ledges
    rock_col = mix(C(138, 134, 124), C(120, 112, 98), tone)   # grey <-> brownish grey
    rock_col = mix(rock_col, C(118, 126, 100), lich * 0.5)    # lichen / moss green-grey
    # break bare rock into outcrops: ledges of vegetation wherever a mid-scale field is low
    ledges = np.clip((field(5, 41) - 0.35) / 0.3, 0, 1)[None]
    rk = rk * (0.35 + 0.65 * ledges)
    crag_veg = mix(C(92, 98, 58), C(112, 112, 70), field(10, 51)[None])  # heather / bilberry / moss
    steep = np.clip((slope - 20) / 12, 0, 1)  # crag vegetation only on steep ground, not stony flat tops
    vegmix = blur(np.clip(rock * 1.5 - rk[0], 0, 1) * steep, max(1, int(2 / cell)))[None] * 0.6
    col = mix(col, crag_veg, vegmix)
    col = mix(col, rock_col, rk)
    # gullies and runnels on crag faces: darker, damper streaks
    gully = np.clip(curv / 0.8, 0, 1)[None] * np.clip(rk + vegmix, 0, 1)
    col = col * (1 - 0.25 * gully)
    scree_like = (np.clip((slope - 25) / 12, 0, 1) * np.clip(rock - 0.3, 0, 1))[None] * (1 - rk)
    col = mix(col, SCREE * (0.9 + 0.2 * tone), scree_like * 0.6)
    wet_soft = blur(np.clip(wet * 1.2, 0, 1), max(1, int(8 / cell)))[None]
    col = mix(col, col * 0.93 + C(10, 18, 6) * 0.07, wet_soft * 0.6)  # bog: only slightly darker
    col = mix(col, WOOD * (0.85 + 0.3 * patch), np.clip(tree * 1.3, 0, 1)[None])

    # ---- light: smooth forms + crisp crags, gentle shadows ----
    az, alt = 210, 42
    ground_soft = blur(dtm, max(1, int(1.5 / cell)))
    form, _ = hillshade(ground_soft, cell, dirs=(az,), alt=alt)          # main sunlit forms
    fill, _ = hillshade(blur(dtm, max(1, int(6 / cell))), cell)          # soft multi-direction fill
    crag, _ = hillshade(dsm, cell, dirs=(az,), alt=alt)                  # crisp detail, used on rock
    crisp = np.clip(rk[0] * 1.3 + vegmix[0] + tree * 0.8, 0, 1)
    direct = mix(form, crag, crisp)
    lit = sunlit(dsm, cell, az, alt)
    lit = 0.55 + 0.45 * blur(lit, 2)                                     # real shade, soft edges
    ao = occlusion(dtm, cell) ** 0.8
    # small cracks and crevices in rock: local pits in the surface model at ~1.5m
    k = max(1, int(1.5 / cell))
    crev = np.clip((blur(dsm, k) - dsm) / 0.6, 0, 1) * np.clip(rk[0] + vegmix[0], 0, 1)
    sun = direct * lit
    sky = 0.65 * ao * (0.7 + 0.3 * fill)
    norm = 0.65 + math.sin(math.radians(alt))
    light = (sky[None] * SHADE_TINT + sun[None] * SUN_TINT) / norm
    light = light * (1 - 0.35 * crev)[None]
    # rock doesn't glare: cap sunlit brightness lower on crag than on grass
    cap = 1.3 - 0.15 * rk
    col = col * np.clip(light, 0.38, cap)

    # ---- clean line work ----
    pf = blur(paths.astype(np.float32), 1)[None] * 0.75
    col = mix(col, PATH * np.clip(light, 0.6, 1.2), pf)
    sf = blur(streams.astype(np.float32), 1)[None] * 0.7
    col = mix(col, STREAM, sf)
    ch = np.clip(dsm - dtm, 0, 40)
    wall = ((ch > 0.5) & (ch < 2.2) & (tree < 0.3)).astype(np.float32)
    wall = blur(wall, 1)[None] * 0.45 * (1 - rk)
    col = mix(col, WALL, wall)

    # ---- grade the land: richer colour and more contrast (water is added after, ungraded) ----
    col = np.clip(col, 0, 1)
    g = col.mean(axis=0, keepdims=True)
    col = np.clip(g + (col - g) * 1.22, 0, 1)                # saturation
    col = col + 0.3 * (col - 0.5) * (1 - np.abs(2 * col - 1))  # gentle S-curve contrast
    col = np.clip((col - 0.03) * 1.05, 0, 1)

    # ---- water: dark natural slate, a little lighter in the shallows ----
    depth = np.clip(blur(water, max(1, int(10 / cell))) * 1.6 - 0.4, 0, 1)[None]
    wcol = mix(WATER_SHORE, WATER_DEEP, depth)
    wf = blur(water, 1)[None]
    col = mix(col, wcol, wf)
    shore = np.clip(blur(water, max(1, int(2 / cell))) - water, 0, 1)[None] * 0.5  # light shoreline edge
    col = mix(col, C(150, 146, 128), shore * 0.6)  # subtle stony shoreline

    out =(np.clip(col, 0, 1) * 255 + 0.5).astype(np.uint8)
    with rasterio.open(config.BUILD / f"painted-{area_name}.tif", "w", driver="GTiff", width=W, height=H, count=3,
                       dtype="uint8", crs="EPSG:3857", transform=tr, compress="deflate", tiled=True) as d:
        d.write(out)
    print(f"painted texture done ({time.time() - t0:.0f}s)", flush=True)
    write_tiles(out, tx0, ty0, maxz, area_name, cell, tag="painted", quality=82)


if __name__ == "__main__":
    main()

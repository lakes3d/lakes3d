"""Compare our textures against reality for the test patch, same crops, top-down:
satellite only | LIDAR-true texture | real 2016 20cm aerial photo (if downloaded) | LIDAR intensity.

Inputs: data/build/fused-<area>.tif, data/raw/aerial/tif/*.tif (Ortho_* photos, Intensity_* rasters).
Usage: python pipeline/compare_truth.py patch
"""
import glob
import sys

import numpy as np
import rasterio
from PIL import Image, ImageDraw, ImageFont
from rasterio.enums import Resampling
from rasterio.warp import reproject

import config
from build_imagery import composite, grade
from compare_flat import CROPS

AERIAL = config.RAW / "aerial" / "tif"


def mosaic_to(paths, dst_tr, dst_crs, H, W, bands):
    out = np.zeros((len(bands), H, W), dtype=np.float32)
    seen = np.zeros((H, W), dtype=bool)
    for p in paths:
        with rasterio.open(p) as s:
            # the EA photos have no proper CRS tag; they are British National Grid
            src_crs = s.crs if (s.crs and s.crs.to_epsg()) else "EPSG:27700"
            for i, b in enumerate(bands):
                tmp = np.zeros((H, W), dtype=np.float32)
                reproject(s.read(b), tmp, src_transform=s.transform, src_crs=src_crs, dst_transform=dst_tr,
                          dst_crs=dst_crs, resampling=Resampling.average, src_nodata=s.nodata, dst_nodata=0)
                m = tmp != 0
                out[i][m] = tmp[m]
                if i == 0:
                    seen |= m
    return out, seen


def stretch(a, lo=1, hi=99):
    v = a[a > 0]
    if v.size == 0:
        return np.zeros_like(a, dtype=np.uint8)
    p0, p1 = np.percentile(v, [lo, hi])
    return (np.clip((a - p0) / (p1 - p0), 0, 1) * 255).astype(np.uint8)


def score_against_photo(panels, photo, area_name):
    """How well does each texture's fine detail (light/dark pattern, ~1.4-20m scale) match the real photo?
    Pearson correlation of band-passed brightness; 1 = identical pattern, 0 = unrelated.
    Snow and water are left out (the photo is from April)."""
    from build_fused import blur

    def band(img):
        lum = img.astype(np.float32).mean(axis=0)
        h, w = (lum.shape[0] // 2) * 2, (lum.shape[1] // 2) * 2
        lum = lum[:h, :w].reshape(h // 2, 2, w // 2, 2).mean(axis=(1, 3))  # ~1.4m
        return lum - blur(lum, 7)  # keep detail finer than ~20m

    p = band(photo)
    plum = photo.astype(np.float32).mean(axis=0)
    h, w = p.shape
    plum = plum[:h * 2, :w * 2].reshape(h, 2, w, 2).mean(axis=(1, 3))
    ok = (plum > 25) & (plum < 200)  # drop water (dark) and snow (bright)
    extra = []
    v1 = config.BUILD / f"fused-{area_name}-v1.tif"
    if v1.exists():
        with rasterio.open(v1) as d:
            extra.append(("LIDAR-true texture, first version", d.read()))
    for label, img in extra + panels[:2]:
        q = band(img)
        r = np.corrcoef(p[ok], q[ok])[0, 1]
        print(f"  detail match with real photo: {r:+.2f}  ({label})")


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

    panels = [("Satellite only (10m)", sat), ("LIDAR-true texture (0.7m)", fused)]

    photos = sorted(glob.glob(str(AERIAL / "*Ortho*RGB*.tif")) + glob.glob(str(AERIAL / "*rgbn*.tif")))
    if photos:
        ph, seen = mosaic_to(photos, tr, crs, H, W, bands=[1, 2, 3])
        photo = np.stack([stretch(ph[i], 0.5, 99.5) for i in range(3)])
        print(f"aerial photo covers {seen.mean() * 100:.0f}% of the patch")
        panels.append(("Real aerial photo, Apr 2016 (20cm)", photo))
        np.save(config.BUILD / f"photo-{area_name}.npy", photo)

    if photos:
        score_against_photo(panels, photo, area_name)

    inten = sorted(glob.glob(str(AERIAL / "Intensity*.tif")))
    if inten:
        it, _ = mosaic_to(inten, tr, crs, H, W, bands=[1])
        g = stretch(it[0], 2, 98)
        panels.append(("LIDAR intensity, 2021 (1m)", np.stack([g, g, g])))

    try:
        font = ImageFont.truetype("segoeui.ttf", 24)
    except OSError:
        font = None
    size = 700
    for name, (r, c, s) in CROPS.items():
        sheet = Image.new("RGB", (len(panels) * (size + 10) - 10, size + 46), "white")
        dr = ImageDraw.Draw(sheet)
        for i, (label, img) in enumerate(panels):
            tile = Image.fromarray(np.moveaxis(img[:, r:r + s, c:c + s], 0, -1)).resize((size, size))
            sheet.paste(tile, (i * (size + 10), 46))
            dr.text((i * (size + 10) + 6, 10), label, fill="black", font=font)
        p = config.ROOT / "data" / "shots" / f"truth-{name}.jpg"
        sheet.save(p, quality=90)
        print(p)


if __name__ == "__main__":
    main()

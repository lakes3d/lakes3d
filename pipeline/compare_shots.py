"""Put bake-off screenshots (data/shots/<variant>-<view>.png) side by side."""
import sys

from PIL import Image, ImageDraw, ImageFont

import config

SHOTS = config.ROOT / "data" / "shots"
LABELS = {
    "a": "A  Now: satellite 10m + 3m terrain",
    "b": "B  LIDAR-true texture + 3m terrain",
    "c": "C  LIDAR-true texture + 1m terrain",
    "d": "D  Real 20cm aerial photo (reference)",
}


def main():
    variants = sys.argv[1] if len(sys.argv) > 1 else "abc"
    try:
        font = ImageFont.truetype("segoeui.ttf", 22)
    except OSError:
        font = None
    for view in ("bowl", "edge", "top"):
        ims = [Image.open(SHOTS / f"{v}-{view}.png").convert("RGB") for v in variants]
        w, h = ims[0].size
        sheet = Image.new("RGB", (w * len(ims) + 10 * (len(ims) - 1), h + 44), "white")
        d = ImageDraw.Draw(sheet)
        for i, (v, im) in enumerate(zip(variants, ims)):
            sheet.paste(im, (i * (w + 10), 44))
            d.text((i * (w + 10) + 8, 10), LABELS[v], fill="black", font=font)
        out = SHOTS / f"compare-{view}.jpg"
        sheet.save(out, quality=88)
        print(out, sheet.size)


if __name__ == "__main__":
    main()

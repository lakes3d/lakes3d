"""Copy built tiles into the web app and write the manifest it reads.

Usage: python pipeline/publish.py pilot|lakes
"""
import hashlib
import json
import shutil
import sys
import time

from pyproj import Transformer

import config

APP_TILES = config.ROOT / "app" / "public" / "tiles"


def digest(path):
    h = hashlib.sha1()
    with open(path, "rb") as f:
        while chunk := f.read(1 << 22):
            h.update(chunk)
    return h.hexdigest()


def main():
    area_name = sys.argv[1] if len(sys.argv) > 1 else "pilot"
    APP_TILES.mkdir(parents=True, exist_ok=True)
    version = time.strftime("%Y%m%d-%H%M%S")
    files = {}
    changed = []
    # paths = the walking network for snapping routes (gzipped binary, not tiles)
    for kind, ext in (("terrain", "pmtiles"), ("map", "pmtiles"), ("imagery", "pmtiles"), ("paths", "lkp"),
                      ("places", "json"), ("walks", "json")):
        src = config.BUILD / f"{kind}-{area_name}.{ext}"
        if not src.exists():
            if kind in ("imagery", "paths", "places", "walks"):
                continue
            # stop before touching what is already published
            sys.exit(f"missing {src.name}: build it first (nothing was changed)")
        name = f"{kind}-{area_name}-{version}.{ext}"
        old = sorted(APP_TILES.glob(f"{kind}-{area_name}-*.{ext}"))
        same = next((o for o in old if o.stat().st_size == src.stat().st_size and digest(o) == digest(src)), None)
        if same:
            name = same.name  # unchanged since it was last published
        for o in old:
            if o != same:
                o.unlink()
        if not same:
            shutil.copy2(src, APP_TILES / name)
            changed.append(name)
        files[kind] = {"name": name, "size": src.stat().st_size}
    min_e, min_n, max_e, max_n = config.area(area_name)
    t = Transformer.from_crs(27700, 4326, always_xy=True)
    lons, lats = t.transform([min_e, max_e, min_e, max_e], [min_n, min_n, max_n, max_n])
    manifest = {
        "area": area_name,
        "version": version,
        "files": files,
        "bounds": [min(lons), min(lats), max(lons), max(lats)],
    }
    (APP_TILES / "manifest.json").write_text(json.dumps(manifest, indent=2))
    total = sum(f["size"] for f in files.values()) / 1e6
    print(f"published {area_name} v{version}: {total:.1f} MB; changed: {', '.join(changed) or 'nothing'}")


if __name__ == "__main__":
    main()

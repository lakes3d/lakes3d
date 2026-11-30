"""Build the map-features tiles (paths, walls, crags, water, labels, contours) with Planetiler.

Usage: python pipeline/build_map.py pilot|lakes
"""
import glob
import subprocess
import sys

from pyproj import Transformer

import config


def java():
    found = glob.glob(r"C:\Program Files\Eclipse Adoptium\*\bin\java.exe")
    return found[0] if found else "java"


def main():
    area_name = sys.argv[1] if len(sys.argv) > 1 else "pilot"
    min_e, min_n, max_e, max_n = config.area(area_name)
    t = Transformer.from_crs(27700, 4326, always_xy=True)
    lons, lats = t.transform([min_e, max_e, min_e, max_e], [min_n, min_n, max_n, max_n])
    bounds = f"{min(lons):.4f},{min(lats):.4f},{max(lons):.4f},{max(lats):.4f}"
    cmd = [
        java(), "-Xmx8g", "-jar", str(config.ROOT / "tools" / "planetiler.jar"), "generate-custom",
        f"--schema={config.ROOT / 'pipeline' / 'lakes-schema.yml'}",
        f"--area={area_name}", f"--bounds={bounds}",
        f"--output={config.BUILD / f'map-{area_name}.pmtiles'}", "--force",
    ]
    subprocess.run(cmd, check=True, cwd=config.ROOT)


if __name__ == "__main__":
    main()

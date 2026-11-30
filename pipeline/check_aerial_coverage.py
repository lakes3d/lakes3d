"""Count how much of an area has Environment Agency vertical aerial photography, using the
published survey index (OGC API Features). Prints 1km squares covered, by year and resolution.

Usage: python pipeline/check_aerial_coverage.py lakes
"""
import json
import sys
import urllib.parse
import urllib.request
from collections import Counter, defaultdict

from pyproj import Transformer

import config

BASE = "https://environment.data.gov.uk/spatialdata/survey-index-files/ogc/features/v1"


def fetch_all(collection, bbox):
    url = f"{BASE}/collections/{collection}/items?" + urllib.parse.urlencode(
        {"f": "json", "limit": 1000, "bbox": ",".join(f"{v:.5f}" for v in bbox)})
    while url:
        with urllib.request.urlopen(url, timeout=120) as r:
            page = json.load(r)
        yield from page.get("features", [])
        url = next((l["href"] for l in page.get("links", []) if l.get("rel") == "next"), None)


def main():
    area_name = sys.argv[1] if len(sys.argv) > 1 else "lakes"
    min_e, min_n, max_e, max_n = config.area(area_name)
    t = Transformer.from_crs(27700, 4326, always_xy=True)
    lons, lats = t.transform([min_e, max_e, min_e, max_e], [min_n, min_n, max_n, max_n])
    bbox = (min(lons), min(lats), max(lons), max(lats))
    squares = defaultdict(set)  # 1km square -> {(year, res, type)}
    n = 0
    for f in fetch_all("Vertical_photography_index_catalogue", bbox):
        p = f["properties"]
        n += 1
        if p.get("type") not in ("RGB", "RGBN"):
            continue
        squares[p["os_ref"]].add((p.get("year"), p.get("resolution"), p.get("type")))
    total_km2 = (max_e - min_e) * (max_n - min_n) / 1e6
    print(f"{n} index records; {len(squares)} of ~{total_km2:.0f} km2 squares have colour aerial photos")
    best = Counter()
    for sq, opts in squares.items():
        y, res, _ = max(opts, key=lambda o: (o[0] or 0))
        best[(y, res)] += 1
    for (y, res), c in sorted(best.items(), key=lambda kv: -kv[1])[:15]:
        print(f"  newest = {y} at {res}m: {c} km2")
    # where are the squares? 10km-square summary
    tens = Counter(sq[:3] + sq[4] for sq in squares)
    print("covered km2 per 10km square:", dict(sorted(tens.items())))


if __name__ == "__main__":
    main()

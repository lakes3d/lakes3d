"""List low-cloud summer Sentinel-2 scenes over an area (Element 84 Earth Search, AWS open data)."""
import json
import sys
import urllib.request

from pyproj import Transformer

import config

STAC = "https://earth-search.aws.element84.com/v1/search"


def area_lonlat(area_name):
    min_e, min_n, max_e, max_n = config.area(area_name)
    t = Transformer.from_crs(27700, 4326, always_xy=True)
    lons, lats = t.transform([min_e, max_e, min_e, max_e], [min_n, min_n, max_n, max_n])
    return [min(lons), min(lats), max(lons), max(lats)]


def search(area_name, max_cloud=25, years=(2022, 2023, 2024, 2025, 2026)):
    items = []
    for y in years:
        body = {
            "collections": ["sentinel-2-l2a"],
            "bbox": area_lonlat(area_name),
            "datetime": f"{y}-05-01T00:00:00Z/{y}-09-15T23:59:59Z",
            "query": {"eo:cloud_cover": {"lt": max_cloud}},
            "limit": 100,
        }
        req = urllib.request.Request(STAC, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=60) as r:
            items += json.load(r)["features"]
    return items


if __name__ == "__main__":
    area_name = sys.argv[1] if len(sys.argv) > 1 else "pilot"
    for it in sorted(search(area_name), key=lambda i: i["properties"]["eo:cloud_cover"]):
        p = it["properties"]
        print(f'{p["datetime"][:10]}  {p.get("s2:mgrs_tile", p.get("grid:code"))}  cloud {p["eo:cloud_cover"]:5.1f}%  {it["id"]}')

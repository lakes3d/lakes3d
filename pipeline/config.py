"""Shared settings for the data pipeline."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
BUILD = ROOT / "data" / "build"
LIDAR_DIR = RAW / "lidar"
OSM_PBF = RAW / "osm" / "cumbria-latest.osm.pbf"

# Areas in British National Grid metres (EPSG:27700): (min_e, min_n, max_e, max_n).
AREAS = {
    # 12km square around Helvellyn, Striding Edge and Fairfield, for testing.
    "pilot": (328000, 508000, 340000, 520000),
    # 3km patch: Helvellyn summit, Red Tarn, Striding and Swirral Edges, Catstycam (texture bake-off).
    "patch": (333000, 514000, 336000, 517000),
    # Lake District National Park plus a margin (roughly lon -3.45..-2.65, lat 54.15..54.75).
    "lakes": (296000, 472000, 364000, 544000),
}

# Size of each LIDAR download request (km). 2km at 1m = 2000x2000 px, ~16MB.
LIDAR_TILE_KM = 2

WCS_URL = "https://environment.data.gov.uk/spatialdata/lidar-composite-digital-terrain-model-dtm-1m/wcs"
WCS_COVERAGE = "13787b9a-26a4-4775-8523-806d13af58fc__Lidar_Composite_Elevation_DTM_1m"

# Other LIDAR products on the same kind of service: (wcs url, coverage id, folder)
PRODUCTS = {
    "dtm": (WCS_URL, WCS_COVERAGE, "lidar"),
    # first-return surface model: tops of trees, walls, buildings, boulders
    "dsm": (
        "https://environment.data.gov.uk/spatialdata/lidar-composite-digital-surface-model-first-return-dsm-1m/wcs",
        "df4e3ec3-315e-48aa-aaaf-b5ae74d7b2bb__Lidar_Composite_Elevation_FZ_DSM_1m",
        "lidar-dsm",
    ),
}

# Terrain tiles for the phone: max zoom 15 = ~2.8m per pixel at the Lakes' latitude.
DEM_MAXZOOM = 15
DEM_MINZOOM = 6
TILE_SIZE = 256
# Height precision stored in the tiles.
DEM_PRECISION_M = 0.1


def area(name: str):
    return AREAS[name]

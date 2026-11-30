<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/logo/lockup-dark.svg">
  <img src="brand/logo/lockup-light.svg" alt="Lakes 3D" width="300">
</picture>

# Lakes 3D

A free, offline 3D map of the Lake District for fell walking. No account, no adverts, no tracking.

**Open it at [lakes3d.uk](https://lakes3d.uk)**

![Lakes 3D](brand/logo/social-preview.png)

## What it does

- **3D terrain** built from the Environment Agency's 1 m LIDAR survey, with 10 m contours.
- **Paths, crags, walls, water and place names** from OpenStreetMap.
- **Works with no signal.** Download the map once (about 325 MB) and it runs offline. It installs to the home screen like an app.
- **Route planning.** Tap points and the route follows mapped paths, with distance, ascent, walking time, steepness, and warnings for scrambles and rough ground.
- **Search** by name or OS grid reference, GPX import, and your position on the map.
- **Plan with an AI assistant.** A connector lets Claude, ChatGPT and other MCP apps plan routes on the same path network, suggest known walks nearby, and open them in the app. See [connector/README.md](connector/README.md).

Lakes 3D is not a replacement for a paper map and compass. Paths can be missing, wrong or out of date.

## What's in this repo

| Folder | What it is |
|---|---|
| `app/` | The web app (MapLibre GL, PMTiles, Vite). |
| `connector/` | The AI connector: an MCP server that plans and checks routes. |
| `hosting/` | The Cloudflare Worker that serves the app, the map files and the connector. |
| `pipeline/` | Python scripts that build the map data from open sources. |
| `brand/logo/` | Logo files. |

The map data itself is not in git: it is built by the pipeline and is several hundred megabytes.

## Run the app

```powershell
cd app
npm install
npm run dev
```

Open the address it prints. The app needs map files in `app/public/tiles`, which the pipeline below produces.

## Rebuild the map data

All data and tools live in `data/` and `tools/` (not in git). Use `pilot` (12km around Helvellyn) for quick tests, or `lakes` for the whole area.

You need Python 3 with `numpy`, `rasterio`, `pyproj`, `pyogrio`, `shapely`, `contourpy`, `Pillow` and `pmtiles` installed in a `.venv` folder, Java 21 or later, and [Planetiler](https://github.com/onthegomap/planetiler) saved as `tools/planetiler.jar`. OpenStreetMap data for Cumbria comes from [Geofabrik](https://download.geofabrik.de/europe/united-kingdom/england/cumbria.html), saved as `data/raw/osm/cumbria-latest.osm.pbf`.

```powershell
.\.venv\Scripts\python.exe pipeline\download_lidar.py lakes   # Environment Agency 1m LIDAR, resumable
.\.venv\Scripts\python.exe pipeline\build_terrain.py lakes    # 3D terrain tiles (~2.8m detail)
.\.venv\Scripts\python.exe pipeline\build_contours.py lakes   # 10m contours from the LIDAR
.\.venv\Scripts\python.exe pipeline\build_map.py lakes        # paths, walls, crags, water, labels (Planetiler)
.\.venv\Scripts\python.exe pipeline\build_paths.py lakes      # the walking network used for route-finding
.\.venv\Scripts\python.exe pipeline\build_places.py lakes     # the place index used for search
.\.venv\Scripts\python.exe pipeline\build_walks.py lakes      # known walks, for the AI connector
.\.venv\Scripts\python.exe pipeline\build_imagery.py lakes    # photo view, from Sentinel-2
.\.venv\Scripts\python.exe pipeline\publish.py lakes          # copy into app/public/tiles
```

To update OpenStreetMap, download the Cumbria file again, then rerun `build_map.py`, `build_paths.py`, `build_places.py`, `build_walks.py` and `publish.py`.

The other scripts in `pipeline/` (`compare_*.py`, `check_*.py`, `fit_sun.py`, `inspect_ndvi.py`, `build_fused.py`, `build_painted.py`, `build_ground.py`) are experiments with ground textures and are not needed to build the map.

## Aerial photos (for the texture experiments)

Environment Agency 20cm aerial photos come as ECW files from https://environment.data.gov.uk/survey (manual download). Reading ECW needs GDAL from OSGeo4W with the ECW plugin, installed to `C:\OSGeo4W`. Save the downloaded zips in `data/raw/aerial/`, then:

```powershell
powershell -ExecutionPolicy Bypass -File pipeline\convert_aerial.ps1
```

## Data and credits

- Terrain: Environment Agency LIDAR Composite DTM 1m, Open Government Licence v3.0
- Map features, paths, places and known walks: © OpenStreetMap contributors (ODbL)
- Photo view: contains modified Copernicus Sentinel data
- Close-up ground textures: Environment Agency Vertical Aerial Photography, Open Government Licence v3.0
- Fonts: Noto Sans (SIL Open Font License), glyphs from Protomaps basemaps-assets

Full details are in [DATA-LICENCE.md](DATA-LICENCE.md).

## Licence

The code is released under the [MIT Licence](LICENSE). The map data has its own licences and credits: see [DATA-LICENCE.md](DATA-LICENCE.md).

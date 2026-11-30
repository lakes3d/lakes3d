# Data licences

The code in this repository is under the MIT Licence (see `LICENSE`). The data the app uses is licensed separately, and this file covers the data.

## What the data is built from

| Data | Source | Licence | Credit to show |
|---|---|---|---|
| Paths, places, known walks, map features | OpenStreetMap | [Open Database Licence (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/) | © OpenStreetMap contributors |
| Terrain heights, hill shading, climb figures | Environment Agency LIDAR Composite DTM, 1 m | [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/) | Contains public sector information licensed under the Open Government Licence v3.0. © Environment Agency copyright and/or database right. |
| Close-up ground textures (`app/public/ground/`) | Environment Agency Vertical Aerial Photography, 20 cm, 2016 | [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/) | Contains public sector information licensed under the Open Government Licence v3.0. © Environment Agency copyright and/or database right 2016. |
| Photo view | Copernicus Sentinel-2 | [Copernicus Sentinel data legal notice](https://sentinels.copernicus.eu/documents/247904/690755/Sentinel_Data_Legal_Notice) (free, full and open) | Contains modified Copernicus Sentinel data 2022, 2023, 2025 and 2026 |

## Files derived from OpenStreetMap

These files, built by the scripts in `pipeline/`, are databases derived from OpenStreetMap. Under the ODbL's share-alike condition they are offered under the **ODbL 1.0**:

- `map-<area>.pmtiles`: the vector map
- `paths-<area>.lkp`: the walking network used for route-finding (its climb figures come from the Environment Agency terrain)
- `places-<area>.json`: the place index used for search
- `walks-<area>.json`: the known walks (OpenStreetMap walking route relations) used by the AI connector

The published copies are listed in `/tiles/manifest.json` on the app's site and can be downloaded from `/tiles/<file name>`. If you use them, credit OpenStreetMap contributors and keep them under the ODbL.

The terrain and imagery files are not derived from OpenStreetMap and carry their own credits above.

## Not used

No Ordnance Survey mapping data, no route data from commercial walking apps, and no text or drawings from Wainwright's guides. Lakes 3D is not affiliated with or endorsed by Ordnance Survey, OpenStreetMap or the Environment Agency.

See also `app/public/licences.txt` (generated at build time) for the fonts and code libraries shipped in the app.

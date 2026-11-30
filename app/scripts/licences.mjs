// Writes public/licences.txt: the data credits and the licences of the fonts and code libraries
// that ship inside the app. Run automatically before each build (see package.json "prebuild").
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(resolve(app, 'node_modules', p), 'utf8').trim();
const version = (pkg) => JSON.parse(read(`${pkg}/package.json`)).version;
const rule = '\n\n' + '='.repeat(78) + '\n';

// the PMTiles package doesn't ship its licence file, so its text is kept here
const PMTILES_LICENCE = `BSD 3-Clause License

Copyright (c) 2021, Protomaps LLC
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`;

const libraries = [
  ['MapLibre GL JS', 'maplibre-gl', 'LICENSE.txt'],
  ['PMTiles', 'pmtiles', null, PMTILES_LICENCE],
  ['proj4js', 'proj4', 'LICENSE.md'],
  ['mgrs (used by proj4js)', 'mgrs', 'license.md'],
  ['wkt-parser (used by proj4js)', 'wkt-parser', 'LICENSE.md'],
  ['Workbox (the offline service worker)', 'workbox-core', 'LICENSE'],
  ['fflate', 'fflate', 'LICENSE'],
  ['Bricolage Grotesque (font), packaged by Fontsource', '@fontsource-variable/bricolage-grotesque', 'LICENSE'],
];

let out = `LAKES 3D: CREDITS AND LICENCES

MAP DATA

Paths, place names, known walks and map features
  © OpenStreetMap contributors. Open Database Licence (ODbL) 1.0.
  https://www.openstreetmap.org/copyright
  The map, path-network, place and walk files in this app are databases derived from OpenStreetMap.
  They are offered to you under the same licence, the ODbL 1.0
  (https://opendatacommons.org/licenses/odbl/1-0/). The current files are listed in
  /tiles/manifest.json and can be downloaded from /tiles/<file name>.

Terrain heights and hill shading
  Contains public sector information licensed under the Open Government Licence v3.0.
  © Environment Agency copyright and/or database right. LIDAR Composite DTM, 1 m.
  https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/
  Climb figures in the path network are measured from this terrain.

Close-up ground textures
  Cut from Environment Agency Vertical Aerial Photography (20 cm, 2016).
  Contains public sector information licensed under the Open Government Licence v3.0.
  © Environment Agency copyright and/or database right 2016.

Photo view
  Contains modified Copernicus Sentinel data 2022, 2023, 2025 and 2026, processed for this app.
  https://sentinels.copernicus.eu/documents/247904/690755/Sentinel_Data_Legal_Notice

Map lettering
  Noto Sans. Copyright the Noto Project Authors. SIL Open Font Licence 1.1.
  https://openfontlicense.org

Lakes 3D is not affiliated with or endorsed by Ordnance Survey, OpenStreetMap or the Environment Agency.

SAFETY

Paths come from OpenStreetMap and can be missing, wrong or out of date. Walking times and steepness
are estimates. This app is not a replacement for a paper map and compass and the skill to use them.

FONTS AND CODE LIBRARIES INCLUDED IN THE APP`;

out += `${rule}Noto Sans (map lettering; glyph files built by Protomaps basemaps-assets)

${readFileSync(resolve(app, 'public/fonts/OFL.txt'), 'utf8').trim()}`;

for (const [name, pkg, file, text] of libraries) {
  out += `${rule}${name} ${version(pkg)}\n\n${file ? read(`${pkg}/${file}`) : text}`;
}
writeFileSync(resolve(app, 'public/licences.txt'), out + '\n');
console.log(`licences.txt: ${libraries.length} libraries, ${Math.round(out.length / 1000)} kB`);

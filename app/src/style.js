// Map style: our own fell-walking look (not a copy of any published map).

const C = {
  land: '#f4f2eb',
  fell: '#eeece0',
  heath: '#ebe6dc',
  farmland: '#eaf0d8',
  wood: '#bcd5a6',
  woodConifer: '#a9c897',
  scrub: '#d3dfbd',
  scree: '#dcd8cf',
  rock: '#d2cdc4',
  bog: '#dbe5dc',
  sand: '#efe6c8',
  town: '#e4ddd2',
  water: '#a8cfe6',
  waterLine: '#6fa6cc',
  stream: '#5d9bc8',
  contour: '#b38a62',
  crag: '#3f3a34',
  wall: '#8a7f70',
  path: '#b23a28',
  scramble: '#6a2a8a',
  track: '#8b6b4a',
  road: '#ffffff',
  roadCase: '#a59f92',
  roadMajor: '#f5d27c',
  building: '#9b918a',
  label: '#2b302c',
  halo: 'rgba(250,248,240,0.9)',
};

const FONT = ['Noto Sans Regular'];
const FONT_MED = ['Noto Sans Medium'];
const FONT_IT = ['Noto Sans Italic'];

// Layers hidden in photo mode (the photo shows the ground itself).
export const MAP_ONLY_LAYERS = [
  'lc-farmland', 'lc-fell', 'lc-heath', 'lc-bog', 'lc-sand', 'lc-scree', 'lc-rock', 'lc-town', 'lc-scrub', 'lc-wood',
  'water', 'building',
];

export function buildStyle({ glyphs, attribution, hasImagery, hasImageryBase, bounds }) {
  return {
    version: 8,
    glyphs,
    sources: {
      ...(hasImageryBase
        ? { imagerybase: { type: 'raster', url: 'pmtiles://imagerybase', tileSize: 256 } }
        : {}),
      ...(hasImagery
        ? { imagery: { type: 'raster', url: 'pmtiles://imagery', tileSize: 256, attribution: 'Contains modified Copernicus Sentinel data 2022, 2023, 2025 and 2026' } }
        : {}),
      // terrain and hillshade use separate sources (MapLibre recommendation)
      dem: { type: 'raster-dem', url: 'pmtiles://terrain', encoding: 'mapbox', tileSize: 256 },
      hillshadeDem: { type: 'raster-dem', url: 'pmtiles://terrain', encoding: 'mapbox', tileSize: 256 },
      map: { type: 'vector', url: 'pmtiles://map', attribution },
      ...(bounds ? { edge: { type: 'geojson', data: edgeFade(bounds) } } : {}),
    },
    sky: {
      'sky-color': '#bcd3e3',
      'horizon-color': '#eef0ea',
      'fog-color': '#eef0ea',
      'sky-horizon-blend': 0.6,
      'horizon-fog-blend': 0.7,
      'fog-ground-blend': 0.85,
      'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 10, 0.6, 14, 0.2],
    },
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': C.land } },

      landcover('lc-farmland', ['farmland', 'park'], C.farmland),
      landcover('lc-fell', ['fell'], C.fell),
      landcover('lc-heath', ['heath'], C.heath),
      landcover('lc-bog', ['bog'], C.bog),
      landcover('lc-sand', ['sand'], C.sand),
      landcover('lc-scree', ['scree'], C.scree),
      landcover('lc-rock', ['rock', 'quarry'], C.rock),
      landcover('lc-town', ['town'], C.town),
      landcover('lc-scrub', ['scrub'], C.scrub),
      {
        id: 'lc-wood',
        type: 'fill',
        source: 'map',
        'source-layer': 'landcover',
        filter: ['==', ['get', 'kind'], 'wood'],
        paint: {
          'fill-color': ['match', ['get', 'leaf'], 'needleleaved', C.woodConifer, C.wood],
          'fill-opacity': 0.9,
        },
      },

      // wide satellite layer under a sharper local texture (where the sharp one has no tiles)
      ...(hasImageryBase
        ? [{
            id: 'imagery-base',
            type: 'raster',
            source: 'imagerybase',
            layout: { visibility: 'none' },
            paint: { 'raster-resampling': 'linear', 'raster-fade-duration': 0 },
          }]
        : []),
      ...(hasImagery
        ? [{
            id: 'imagery',
            type: 'raster',
            source: 'imagery',
            layout: { visibility: 'none' },
            paint: { 'raster-resampling': 'linear', 'raster-fade-duration': 0 },
          }]
        : []),

      {
        id: 'hillshade',
        type: 'hillshade',
        source: 'hillshadeDem',
        paint: {
          'hillshade-method': 'multidirectional',
          'hillshade-illumination-direction': [270, 315, 0, 360 - 30],
          'hillshade-illumination-altitude': [30, 30, 30, 30],
          'hillshade-highlight-color': ['rgba(255,255,255,0.6)', 'rgba(255,255,255,0.4)', 'rgba(255,255,255,0.6)', 'rgba(255,255,255,0.4)'],
          'hillshade-shadow-color': ['rgba(64,72,68,0.75)', 'rgba(64,72,68,0.6)', 'rgba(64,72,68,0.75)', 'rgba(64,72,68,0.6)'],
          'hillshade-exaggeration': 0.32,
          'hillshade-accent-color': 'rgba(64,72,68,0.5)',
        },
      },

      {
        id: 'water',
        type: 'fill',
        source: 'map',
        'source-layer': 'water',
        paint: { 'fill-color': C.water },
      },
      {
        id: 'water-edge',
        type: 'line',
        source: 'map',
        'source-layer': 'water',
        minzoom: 11,
        paint: { 'line-color': C.waterLine, 'line-width': 0.6 },
      },
      {
        id: 'waterway',
        type: 'line',
        source: 'map',
        'source-layer': 'waterway',
        paint: {
          'line-color': C.stream,
          'line-width': ['interpolate', ['linear'], ['zoom'], 11, ['match', ['get', 'kind'], 'river', 1.2, 0.4], 16, ['match', ['get', 'kind'], 'river', 4, 1.4]],
        },
      },

      {
        id: 'contour',
        type: 'line',
        source: 'map',
        'source-layer': 'contour',
        paint: {
          'line-color': C.contour,
          'line-opacity': ['case', ['==', ['get', 'index'], 1], 0.55, 0.28],
          'line-width': [
            'interpolate', ['linear'], ['zoom'],
            11, ['case', ['==', ['get', 'index'], 1], 0.5, 0.25],
            16, ['case', ['==', ['get', 'index'], 1], 1.2, 0.7],
          ],
        },
      },

      {
        id: 'building',
        type: 'fill',
        source: 'map',
        'source-layer': 'building',
        paint: { 'fill-color': C.building },
      },

      {
        id: 'wall',
        type: 'line',
        source: 'map',
        'source-layer': 'barrier',
        minzoom: 14,
        paint: {
          'line-color': C.wall,
          'line-width': ['interpolate', ['linear'], ['zoom'], 14, 0.5, 17, 1.4],
          'line-dasharray': ['match', ['get', 'kind'], 'fence', ['literal', [3, 2]], ['literal', [1, 0]]],
        },
      },

      {
        id: 'crag',
        type: 'line',
        source: 'map',
        'source-layer': 'rock',
        paint: {
          'line-color': C.crag,
          'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.6, 16, 2],
          'line-opacity': ['interpolate', ['linear'], ['zoom'], 11, 0.35, 15, 0.7],
        },
      },

      // roads
      {
        id: 'road-case',
        type: 'line',
        source: 'map',
        'source-layer': 'road',
        filter: ['!', ['in', ['get', 'kind'], ['literal', ['service']]]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': C.roadCase, 'line-width': roadWidth(1.6) },
      },
      {
        id: 'road',
        type: 'line',
        source: 'map',
        'source-layer': 'road',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['match', ['get', 'kind'], ['motorway', 'trunk', 'primary'], C.roadMajor, C.road],
          'line-width': roadWidth(0),
        },
      },
      {
        id: 'rail',
        type: 'line',
        source: 'map',
        'source-layer': 'rail',
        filter: ['!=', ['get', 'kind'], 'ferry'],
        paint: { 'line-color': '#55524c', 'line-width': 1.2 },
      },
      {
        id: 'ferry',
        type: 'line',
        source: 'map',
        'source-layer': 'rail',
        filter: ['==', ['get', 'kind'], 'ferry'],
        paint: { 'line-color': '#3f78a8', 'line-width': 1, 'line-dasharray': [4, 3] },
      },

      // paths: tracks, then footpaths/bridleways, with scrambles and faint paths shown differently
      {
        id: 'track',
        type: 'line',
        source: 'map',
        'source-layer': 'path',
        filter: ['==', ['get', 'kind'], 'track'],
        paint: { 'line-color': C.track, 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.8, 16, 2], 'line-dasharray': [5, 1.5] },
      },
      {
        id: 'path',
        type: 'line',
        source: 'map',
        'source-layer': 'path',
        filter: ['all', ['!=', ['get', 'kind'], 'track'], ['!', isScramble()], ['!', isFaint()]],
        paint: {
          'line-color': C.path,
          'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.9, 16, 2.2],
          'line-dasharray': ['match', ['get', 'kind'], 'bridleway', ['literal', [5, 2]], ['literal', [2.5, 1.5]]],
        },
      },
      {
        id: 'path-faint',
        type: 'line',
        source: 'map',
        'source-layer': 'path',
        filter: ['all', ['!=', ['get', 'kind'], 'track'], ['!', isScramble()], isFaint()],
        paint: {
          'line-color': C.path,
          'line-opacity': 0.75,
          'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.8, 16, 1.8],
          'line-dasharray': [0.6, 2],
        },
        layout: { 'line-cap': 'round' },
      },
      {
        id: 'path-scramble',
        type: 'line',
        source: 'map',
        'source-layer': 'path',
        filter: isScramble(),
        layout: { 'line-cap': 'round' },
        paint: {
          'line-color': C.scramble,
          'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1.2, 16, 2.8],
          'line-dasharray': [0.5, 1.6],
        },
      },

      // labels
      {
        id: 'contour-label',
        type: 'symbol',
        source: 'map',
        'source-layer': 'contour',
        minzoom: 13,
        filter: ['==', ['get', 'index'], 1],
        layout: {
          'symbol-placement': 'line',
          'text-field': ['to-string', ['get', 'ele']],
          'text-font': FONT,
          'text-size': 10,
          'text-max-angle': 30,
          'symbol-spacing': 400,
        },
        paint: { 'text-color': '#8f6438', 'text-halo-color': C.halo, 'text-halo-width': 1.2 },
      },
      {
        id: 'waterway-label',
        type: 'symbol',
        source: 'map',
        'source-layer': 'waterway',
        minzoom: 13,
        layout: { 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-font': FONT_IT, 'text-size': 11 },
        paint: { 'text-color': '#3b6f98', 'text-halo-color': C.halo, 'text-halo-width': 1 },
      },
      {
        id: 'path-label',
        type: 'symbol',
        source: 'map',
        'source-layer': 'path',
        minzoom: 15,
        layout: { 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-font': FONT, 'text-size': 11 },
        paint: { 'text-color': '#7c2a1c', 'text-halo-color': C.halo, 'text-halo-width': 1.2 },
      },
      {
        id: 'water-label',
        type: 'symbol',
        source: 'map',
        'source-layer': 'water_name',
        layout: {
          'text-field': ['get', 'name'],
          'text-font': FONT_IT,
          'text-size': ['interpolate', ['linear'], ['zoom'], 10, 11, 15, 15],
          'symbol-sort-key': ['-', 0, ['get', 'area']],
        },
        paint: { 'text-color': '#2f6a99', 'text-halo-color': 'rgba(255,255,255,0.7)', 'text-halo-width': 1 },
      },
      {
        id: 'place-label',
        type: 'symbol',
        source: 'map',
        'source-layer': 'place',
        layout: {
          'text-field': ['get', 'name'],
          'text-font': ['match', ['get', 'kind'], ['town', 'village'], ['literal', FONT_MED], ['literal', FONT]],
          'text-size': ['match', ['get', 'kind'], 'town', 16, 'village', 13, 11],
          'symbol-sort-key': ['match', ['get', 'kind'], 'town', 0, 'village', 1, 2],
        },
        paint: { 'text-color': C.label, 'text-halo-color': C.halo, 'text-halo-width': 1.5 },
      },
      {
        id: 'peak',
        type: 'symbol',
        source: 'map',
        'source-layer': 'peak',
        filter: ['has', 'name'],
        layout: {
          'icon-image': 'summit',
          'icon-anchor': 'bottom',
          'icon-allow-overlap': false,
          'text-field': [
            'format',
            ['get', 'name'], {},
            ['case', ['has', 'ele'], ['concat', '\n', ['to-string', ['round', ['get', 'ele']]], 'm'], ''], { 'font-scale': 0.82, 'text-font': ['literal', FONT] },
          ],
          'text-font': FONT_MED,
          'text-size': ['interpolate', ['linear'], ['zoom'], 10, 11, 15, 14],
          'symbol-sort-key': ['-', 0, ['coalesce', ['get', 'ele'], 0]],
          'text-anchor': 'top',
          'text-offset': [0, 0.1],
        },
        paint: { 'text-color': '#33291f', 'text-halo-color': C.halo, 'text-halo-width': 1.6 },
      },

      // over everything: the map fades into the background towards the edge of its data,
      // instead of stopping at a hard straight line
      ...(bounds
        ? [{ id: 'edge-fade', type: 'fill', source: 'edge', paint: { 'fill-color': C.land, 'fill-opacity': ['get', 'o'], 'fill-antialias': false } }]
        : []),
    ],
  };
}

function landcover(id, kinds, color) {
  return {
    id,
    type: 'fill',
    source: 'map',
    'source-layer': 'landcover',
    filter: ['in', ['get', 'kind'], ['literal', kinds]],
    paint: { 'fill-color': color },
  };
}

function roadWidth(extra) {
  return [
    'interpolate', ['exponential', 1.6], ['zoom'],
    10, ['+', extra * 0.5, ['match', ['get', 'kind'], ['motorway', 'trunk', 'primary'], 1.6, ['secondary', 'tertiary'], 1.1, 0.5]],
    16, ['+', extra, ['match', ['get', 'kind'], ['motorway', 'trunk', 'primary'], 9, ['secondary', 'tertiary'], 7, 'service', 2.5, 5]],
  ];
}

function isScramble() {
  return ['in', ['coalesce', ['get', 'sac'], ''], ['literal', ['demanding_mountain_hiking', 'alpine_hiking', 'demanding_alpine_hiking', 'difficult_alpine_hiking']]];
}

function isFaint() {
  return ['in', ['coalesce', ['get', 'vis'], ''], ['literal', ['bad', 'horrible', 'no']]];
}

/**
 * Rings of growing opacity just inside the data's edge, and solid colour beyond it.
 * bounds: [west, south, east, north] of the map data.
 */
function edgeFade([w, s, e, n]) {
  const BANDS = 24;
  const dLat = 0.07; // about 8 km of fade
  const dLon = dLat / Math.cos((((s + n) / 2) * Math.PI) / 180);
  const rect = (k) => {
    const x0 = w + dLon * k, x1 = e - dLon * k, y0 = s + dLat * k, y1 = n - dLat * k;
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
  };
  const ease = (t) => t * t * (3 - 2 * t); // smooth start and finish
  const features = [];
  for (let i = 0; i < BANDS; i++) {
    // band 0 is at the data's edge (most solid); each next one is further in and fainter
    const outer = rect(i / BANDS);
    const inner = rect((i + 1) / BANDS);
    features.push({ type: 'Feature', properties: { o: ease(1 - (i + 0.5) / BANDS) }, geometry: { type: 'Polygon', coordinates: [outer, inner.slice().reverse()] } });
  }
  // everything beyond the data, solid
  const far = [[w - 20, s - 10], [e + 20, s - 10], [e + 20, n + 10], [w - 20, n + 10], [w - 20, s - 10]];
  features.push({ type: 'Feature', properties: { o: 1 }, geometry: { type: 'Polygon', coordinates: [far, rect(0).slice().reverse()] } });
  return { type: 'FeatureCollection', features };
}

import proj4 from 'proj4';

// British National Grid (OSGB36). The Helmert shift is good to a few metres, fine for a grid reference.
proj4.defs(
  'EPSG:27700',
  '+proj=tmerc +lat_0=49 +lon_0=-2 +k=0.9996012717 +x_0=400000 +y_0=-100000 +ellps=airy ' +
    '+towgs84=446.448,-125.157,542.06,0.15,0.247,0.842,-20.489 +units=m +no_defs',
);

const LETTERS = 'ABCDEFGHJKLMNOPQRSTUVWXYZ'; // no I

/** Convert lon/lat to an OS grid reference like "NY 34151 15163" (10 figures = 1m). */
export function gridRef(lon, lat, digits = 10) {
  const [e, n] = proj4('EPSG:4326', 'EPSG:27700', [lon, lat]);
  if (!(e >= 0 && e < 700000 && n >= 0 && n < 1300000)) return null;
  const e100k = Math.floor(e / 100000);
  const n100k = Math.floor(n / 100000);
  let l1 = 19 - n100k - ((19 - n100k) % 5) + Math.floor((e100k + 10) / 5);
  let l2 = (((19 - n100k) * 5) % 25) + (e100k % 5);
  const letters = LETTERS[l1] + LETTERS[l2];
  const half = digits / 2;
  const div = 10 ** (5 - half);
  const pad = (v) => String(Math.floor((v % 100000) / div)).padStart(half, '0');
  return `${letters} ${pad(e)} ${pad(n)}`;
}

/**
 * Read an OS grid reference such as "NY 342 151", "NY342151" or "NY 34151 15163".
 * Returns { c: [lon, lat], label } for the centre of that square, or null if it isn't one.
 */
export function parseGridRef(text) {
  const m = /^\s*([A-HJ-Z])\s*([A-HJ-Z])\s*((?:\d\s*){4,10})$/i.exec(text ?? '');
  if (!m) return null;
  const digits = m[3].replace(/\s+/g, '');
  if (digits.length % 2) return null;
  const half = digits.length / 2;
  const l1 = LETTERS.indexOf(m[1].toUpperCase());
  const l2 = LETTERS.indexOf(m[2].toUpperCase());
  // the reverse of the lettering in gridRef(): 500 km squares, then 100 km squares
  const e100k = ((l1 - 2 + 25) % 5) * 5 + (l2 % 5);
  const n100k = 19 - Math.floor(l1 / 5) * 5 - Math.floor(l2 / 5);
  const unit = 10 ** (5 - half);
  const e = e100k * 100000 + (parseInt(digits.slice(0, half), 10) + 0.5) * unit;
  const n = n100k * 100000 + (parseInt(digits.slice(half), 10) + 0.5) * unit;
  if (!(e >= 0 && e < 700000 && n >= 0 && n < 1300000)) return null;
  const [lon, lat] = proj4('EPSG:27700', 'EPSG:4326', [e, n]);
  return { c: [lon, lat], label: `${m[1]}${m[2]} ${digits.slice(0, half)} ${digits.slice(half)}`.toUpperCase() };
}

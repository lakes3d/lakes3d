// Heights anywhere in the Lakes, read straight from the terrain file (works offline, and for
// places that aren't on screen, unlike map.queryTerrainElevation).
//
// Terrain tiles are Mapbox terrain-RGB: height = -10000 + (R*65536 + G*256 + B) * 0.1

const TILE = 256;

export function createElevation(pmTerrain) {
  let zoom = null;
  const cache = new Map(); // key -> Promise<Float32Array|null>
  let readyP = null;
  const ready = () =>
    (readyP ??= pmTerrain.getHeader().then(
      (h) => {
        zoom = Math.min(h.maxZoom, 15);
      },
      (err) => {
        readyP = null; // try again next time
        throw err;
      },
    ));

  async function decode(z, x, y) {
    const res = await pmTerrain.getZxy(z, x, y);
    if (!res || !res.data) return null;
    const bmp = await createImageBitmap(new Blob([res.data], { type: 'image/webp' }), {
      premultiplyAlpha: 'none',
      colorSpaceConversion: 'none',
    });
    const canvas = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0);
    const px = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
    const out = new Float32Array(bmp.width * bmp.height);
    for (let i = 0, j = 0; i < out.length; i++, j += 4) {
      out[i] = -10000 + (px[j] * 65536 + px[j + 1] * 256 + px[j + 2]) * 0.1;
    }
    return out;
  }

  function tile(z, x, y) {
    const key = `${z}/${x}/${y}`;
    let p = cache.get(key);
    if (!p) {
      // a failed read isn't remembered, so the next request tries again
      p = decode(z, x, y).catch(() => {
        cache.delete(key);
        return null;
      });
      cache.set(key, p);
      if (cache.size > 400) cache.delete(cache.keys().next().value);
    }
    return p;
  }

  /** Fractional pixel position of lon/lat in the world at zoom z. */
  function worldPx(lon, lat, z) {
    const n = TILE * 2 ** z;
    const x = ((lon + 180) / 360) * n;
    const s = Math.sin((lat * Math.PI) / 180);
    const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n;
    return [x, y];
  }

  async function px(z, X, Y) {
    const tx = Math.floor(X / TILE);
    const ty = Math.floor(Y / TILE);
    const t = await tile(z, tx, ty);
    if (!t) return null;
    return t[(Y - ty * TILE) * TILE + (X - tx * TILE)];
  }

  /** Height in metres at [lon, lat], or null where there's no terrain (sea, off the map). */
  async function at(lon, lat) {
    try {
      await ready();
    } catch {
      return null;
    }
    const [fx, fy] = worldPx(lon, lat, zoom);
    // pixel centres sit at +0.5
    const x0 = Math.floor(fx - 0.5);
    const y0 = Math.floor(fy - 0.5);
    const dx = fx - 0.5 - x0;
    const dy = fy - 0.5 - y0;
    const [a, b, c, d] = await Promise.all([px(zoom, x0, y0), px(zoom, x0 + 1, y0), px(zoom, x0, y0 + 1), px(zoom, x0 + 1, y0 + 1)]);
    if (a == null || b == null || c == null || d == null) return a ?? b ?? c ?? d ?? null;
    return a * (1 - dx) * (1 - dy) + b * dx * (1 - dy) + c * (1 - dx) * dy + d * dx * dy;
  }

  /** Heights for many points (array of [lon, lat]). */
  function many(coords) {
    return Promise.all(coords.map(([lon, lat]) => at(lon, lat)));
  }

  return { at, many };
}

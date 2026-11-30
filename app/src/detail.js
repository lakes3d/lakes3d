// Close-up ground detail, generated on the device.
//
// Past the sharpest stored texture (zoom 17, ~0.7m per pixel) the app makes its own zoom 18-19 tiles:
//   colour      <- the stored texture (zoom 17), smoothly enlarged
//   ground type <- stored fractions of rock / wet / worn ground / trees (zoom 15), from LIDAR + OSM
//   fine detail <- small seamless swatches cut from real 20cm Environment Agency aerial photos,
//                  carrying only light/dark pattern (no colour), so the colour stays the map's own.
// The detail is "zero-mean": it adds crispness without changing the overall brightness, so there is no
// jump where the stored texture hands over to generated tiles.

const SWATCH_M = 0.2; // metres per swatch pixel
const WORLD = 20037508.342789244;
const KINDS = ['grass', 'rock', 'wet'];
const N = 256;

/** Seamless value-noise texture (size x size, values 0-255), built once. */
function makeNoise(size, cells, seed) {
  const grid = new Float32Array((cells + 1) * (cells + 1));
  let s = seed >>> 0;
  const rnd = () => ((s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9) >>> 0) / 4294967296);
  for (let i = 0; i < grid.length; i++) grid[i] = rnd();
  for (let i = 0; i <= cells; i++) grid[cells * (cells + 1) + i] = grid[i]; // wrap rows
  for (let j = 0; j <= cells; j++) grid[j * (cells + 1) + cells] = grid[j * (cells + 1)]; // wrap cols
  const out = new Uint8Array(size * size);
  const step = size / cells;
  for (let y = 0; y < size; y++) {
    const gy = Math.floor(y / step), ty0 = (y % step) / step, ty = ty0 * ty0 * (3 - 2 * ty0);
    for (let x = 0; x < size; x++) {
      const gx = Math.floor(x / step), tx0 = (x % step) / step, tx = tx0 * tx0 * (3 - 2 * tx0);
      const a = grid[gy * (cells + 1) + gx], b = grid[gy * (cells + 1) + gx + 1];
      const c = grid[(gy + 1) * (cells + 1) + gx], d = grid[(gy + 1) * (cells + 1) + gx + 1];
      out[y * size + x] = 255 * (a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty);
    }
  }
  return { data: out, size };
}

const NOISE = makeNoise(256, 16, 1234); // one cell = 16 noise px

/** Halve a square RGBA texture repeatedly (box filter) -> mip levels, each {data Float32 RGB, size}. */
export function makeMips(rgba, size) {
  let cur = new Float32Array(size * size * 3);
  for (let i = 0; i < size * size; i++) for (let c = 0; c < 3; c++) cur[i * 3 + c] = rgba[i * 4 + c] / 128;
  const mips = [{ data: cur, size }];
  let s = size;
  while (s > 32) {
    const h = s / 2, nxt = new Float32Array(h * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < h; x++) for (let c = 0; c < 3; c++) {
      const a = (y * 2 * s + x * 2) * 3 + c;
      nxt[(y * h + x) * 3 + c] = 0.25 * (cur[a] + cur[a + 3] + cur[a + s * 3] + cur[a + s * 3 + 3]);
    }
    mips.push({ data: nxt, size: h });
    cur = nxt;
    s = h;
  }
  return mips;
}

// overall strength of the generated detail (1 = full contrast of the real photo samples)
const GAIN = 0.6;

/**
 * Pure core: build one RGBA tile from already-enlarged inputs. Runs in browsers and Node.
 * base, ground: Uint8ClampedArray RGBA 256x256 covering exactly this tile (ground may be null).
 * swatches: {grass, rock, wet}: {mips: [...]} from makeMips (1.0 = "no change").
 */
export function makeDetailTile({ z, x, y, base, ground, swatches, gain = GAIN }) {
  const out = new Uint8ClampedArray(N * N * 4);
  const pxM = (2 * WORLD) / 2 ** z / N; // mercator metres per pixel
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / 2 ** z)));
  const k = Math.cos(lat);
  const groundPx = pxM * k; // ground metres per output pixel
  const strength = gain * Math.min(1, 0.7 + 0.3 * (z - 18));
  const x0 = (-WORLD + x * N * pxM) * k, y0 = (WORLD - y * N * pxM) * k; // tile origin, ground metres

  // pick the swatch mip level matching the output pixel size, so fine specks average out
  // instead of flickering into grain
  const swStep0 = groundPx / SWATCH_M;
  const pick = (s) => {
    const lv = Math.max(0, Math.min(s.mips.length - 1, Math.round(Math.log2(Math.max(1, swStep0)))));
    return { m: s.mips[lv], step: swStep0 / 2 ** lv, scale: 2 ** lv };
  };
  const G = pick(swatches.grass), R = pick(swatches.rock), W = pick(swatches.wet);

  // bilinear sample of a seamless mip at swatch-pixel coords (u, v); writes into tmp[o..o+2]
  const tmp = new Float32Array(12);
  const bil = (m, u, v, o) => {
    const n = m.size, d = m.data;
    u -= 0.5;
    v -= 0.5;
    const fu = Math.floor(u), fv = Math.floor(v), tu = u - fu, tv = v - fv;
    const u0 = ((fu % n) + n) % n, v0 = ((fv % n) + n) % n, u1 = (u0 + 1) % n, v1 = (v0 + 1) % n;
    const a = (v0 * n + u0) * 3, b = (v0 * n + u1) * 3, c = (v1 * n + u0) * 3, e = (v1 * n + u1) * 3;
    for (let ch = 0; ch < 3; ch++) {
      tmp[o + ch] = (d[a + ch] * (1 - tu) + d[b + ch] * tu) * (1 - tv) + (d[c + ch] * (1 - tu) + d[e + ch] * tu) * tv;
    }
  };

  const nz = NOISE.data, ns = NOISE.size;
  const noiseAt = (xm, ym, cell, off) => {
    const u = (xm / cell) * 16 + off, v = (-ym / cell) * 16 + off * 0.61;
    const fu = Math.floor(u), fv = Math.floor(v), tu = u - fu, tv = v - fv;
    const u0 = ((fu % ns) + ns) % ns, v0 = ((fv % ns) + ns) % ns, u1 = (u0 + 1) % ns, v1 = (v0 + 1) % ns;
    return ((nz[v0 * ns + u0] * (1 - tu) + nz[v0 * ns + u1] * tu) * (1 - tv) +
      (nz[v1 * ns + u0] * (1 - tu) + nz[v1 * ns + u1] * tu) * tv) / 255;
  };

  for (let j = 0; j < N; j++) {
    const ym = y0 - (j + 0.5) * groundPx;
    for (let i = 0; i < N; i++) {
      const p = (j * N + i) * 4;
      const xm = x0 + (i + 0.5) * groundPx;
      let rock = 0, wet = 0, worn = 0, tree = 0;
      if (ground) {
        rock = ground[p] / 255;
        wet = ground[p + 1] / 255;
        worn = ground[p + 2] / 255;
        tree = ground[p + 3] / 255;
      }
      // patchy natural boundaries between ground types (3m wobble, a little 1.5m)
      const wob = 0.45 * (noiseAt(xm, ym, 3, 0) - 0.5) + 0.12 * (noiseAt(xm, ym, 1.5, 53) - 0.5);
      let wr = Math.min(1, Math.max(0, (rock + wob - 0.3) / 0.4));
      wr = wr * wr * (3 - 2 * wr);
      let ww = Math.min(1, Math.max(0, (wet + wob * 0.8 - 0.3) / 0.4));
      ww = ww * ww * (3 - 2 * ww) * (1 - wr);
      const wg = Math.max(0, 1 - wr - ww);
      const t = noiseAt(xm, ym, 37, 17); // slow blend between two grass offsets hides the repeat

      const su = xm / SWATCH_M, sv = -ym / SWATCH_M;
      bil(G.m, su / G.scale, sv / G.scale, 0);
      bil(G.m, (su + 1053) / G.scale, (sv + 741) / G.scale, 3);
      bil(R.m, (su + 97) / R.scale, (sv + 68) / R.scale, 6);
      bil(W.m, (su + 53) / W.scale, (sv + 37) / W.scale, 9);

      const treeK = 1 + tree * 0.6;
      // no ground pattern on water (dark, blue-dominant pixels in the stored texture)
      const br = base[p], bb = base[p + 2];
      const water = Math.min(1, Math.max(0, (bb - br - 8) / 20)) * (br + base[p + 1] + bb < 330 ? 1 : 0);
      const amt = strength * (1 - water) * treeK;
      for (let ch = 0; ch < 3; ch++) {
        const gv = tmp[ch] * (1 - t) + tmp[3 + ch] * t;
        const rv = tmp[6 + ch], wv = tmp[9 + ch];
        let d = gv * wg + rv * wr + wv * ww;
        d = d * (1 - worn * 0.5) + (rv * 0.6 + 0.45) * worn * 0.5; // worn paths: grittier, lighter
        out[p + ch] = base[p + ch] * (1 + (d - 1) * amt);
      }
      out[p + 3] = 255;
    }
  }
  return out;
}

// ---------------- browser glue ----------------

async function toBitmap(bytes) {
  return createImageBitmap(new Blob([bytes]));
}

function pixels(bmp, w = bmp.width, h = bmp.height) {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0);
  return g.getImageData(0, 0, w, h).data;
}

async function loadSwatches(baseUrl) {
  const out = {};
  for (const k of KINDS) {
    let res = await fetch(`${baseUrl}ground/${k}.png`);
    // missing swatch (e.g. no clean bog sample yet): servers may answer with an HTML page, so check the type
    if (!res.ok || !(res.headers.get('content-type') || '').startsWith('image/')) {
      res = await fetch(`${baseUrl}ground/grass.png`);
    }
    const bmp = await toBitmap(await res.arrayBuffer());
    out[k] = { mips: makeMips(pixels(bmp), bmp.width) };
  }
  return out;
}

/**
 * Register the "detail://{z}/{x}/{y}" tile protocol.
 * imagery, ground: PMTiles instances (ground may be null).
 */
export async function setupDetail(maplibregl, { imagery, ground, baseUrl }) {
  const swatches = await loadSwatches(baseUrl);
  const imgMax = (await imagery.getHeader()).maxZoom;
  const groundMax = ground ? (await ground.getHeader()).maxZoom : null;
  const cache = new Map(); // decoded ancestor tiles as ImageBitmaps
  const getBitmap = (pm, z, x, y) => {
    const key = `${pm === imagery ? 'i' : 'g'}/${z}/${x}/${y}`;
    if (!cache.has(key)) {
      cache.set(key, pm.getZxy(z, x, y).then((r) => (r?.data ? toBitmap(r.data) : null)));
      if (cache.size > 200) cache.delete(cache.keys().next().value);
    }
    return cache.get(key);
  };
  // enlarge the part of an ancestor tile that covers (z,x,y) to 256x256, using the GPU's smoothing
  const canvas = new OffscreenCanvas(N, N);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const enlarge = async (pm, maxZ, z, x, y) => {
    const az = Math.min(maxZ, z), s = 2 ** (z - az);
    const bmp = await getBitmap(pm, az, Math.floor(x / s), Math.floor(y / s));
    if (!bmp) return null;
    const sub = N / s, sx = (x % s) * sub, sy = (y % s) * sub;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, N, N);
    ctx.drawImage(bmp, sx, sy, sub, sub, 0, 0, N, N);
    return ctx.getImageData(0, 0, N, N).data;
  };
  const out = new OffscreenCanvas(N, N);
  const octx = out.getContext('2d');
  const stats = { n: 0, ms: 0 };
  window.detailStats = stats;

  maplibregl.addProtocol('detail', async (params) => {
    const [z, x, y] = params.url.replace('detail://', '').split('/').map(Number);
    const base = await enlarge(imagery, imgMax, z, x, y);
    if (!base) throw new Error('no base tile');
    const g = ground ? await enlarge(ground, groundMax, z, x, y) : null;
    const t0 = performance.now();
    // ?detail=0.4 .. 1.0 in the address overrides the strength (for trying it out)
    const q = parseFloat(new URLSearchParams(location.search).get('detail'));
    const rgba = makeDetailTile({ z, x, y, base, ground: g, swatches, gain: Number.isFinite(q) ? q : GAIN });
    octx.putImageData(new ImageData(rgba, N, N), 0, 0);
    stats.n++;
    stats.ms += performance.now() - t0;
    const blob = await out.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
    return { data: await blob.arrayBuffer() };
  });
}

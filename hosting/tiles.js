// Single map tiles by address: /tile/<kind>/<z>/<x>/<y>
//
// The app reads the big map files directly, in byte ranges. Anything simpler, such as the route
// preview card in an AI chat, just wants "the picture for this square", so this pulls one tile
// out of the same file in R2.

import { PMTiles } from '../app/node_modules/pmtiles/dist/esm/index.js';

const TYPES = { imagery: 'image/webp', terrain: 'image/webp' };
const archives = new Map(); // file name -> PMTiles (kept while this worker instance lives)
let manifest = null;
let manifestAt = 0;

/** The current map files, re-read at most once a minute so a new publish is picked up. */
async function currentFiles(bucket) {
  if (!manifest || Date.now() - manifestAt > 60_000) {
    manifest = await (await bucket.get('tiles/manifest.json')).json();
    manifestAt = Date.now();
  }
  return manifest.files;
}

/** Lets the PMTiles reader fetch byte ranges of a file in R2. */
class R2Source {
  constructor(bucket, key) {
    this.bucket = bucket;
    this.key = key;
  }
  getKey() {
    return this.key;
  }
  async getBytes(offset, length) {
    const obj = await this.bucket.get(this.key, { range: { offset, length } });
    if (!obj) throw new Error(`missing ${this.key}`);
    return { data: await obj.arrayBuffer(), etag: obj.etag };
  }
}

/** One tile's bytes, or null where nothing is mapped. kind is "imagery" (photo) or "terrain". */
export async function readTile(bucket, kind, z, x, y) {
  if (!TYPES[kind]) return null;
  const file = (await currentFiles(bucket))[kind];
  if (!file) return null;
  let archive = archives.get(file.name);
  if (!archive) archives.set(file.name, (archive = new PMTiles(new R2Source(bucket, `tiles/${file.name}`))));
  const tile = await archive.getZxy(z, x, y);
  return tile ? new Uint8Array(tile.data) : null;
}

export async function handleTile(request, bucket, url) {
  const m = /^\/tile\/(\w+)\/(\d+)\/(\d+)\/(\d+)$/.exec(url.pathname);
  if (!m || !TYPES[m[1]]) return new Response('Not found', { status: 404 });
  const data = await readTile(bucket, m[1], +m[2], +m[3], +m[4]);
  const headers = {
    'access-control-allow-origin': '*', // the card runs inside the chat app's own frame
    'cache-control': 'public, max-age=86400',
  };
  if (!data) return new Response(null, { status: 204, headers }); // nothing mapped there (sea, off the edge)
  return new Response(data, { headers: { ...headers, 'content-type': TYPES[m[1]] } });
}

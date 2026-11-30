// Hosting for Lakes 3D on Cloudflare.
// The app itself (HTML, JS, fonts) is served as static files. The big map files live in an R2
// bucket, because they are far over the size limit for static files; this worker serves them
// from /tiles/ and answers byte-range requests, which is how the map reads small parts of them.

import { handleMcp } from '../connector/http.js';
import { handleTile } from './tiles.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/tiles/')) return tile(request, env, url);
    if (url.pathname.startsWith('/tile/')) return handleTile(request, env.MAP, url); // one map tile, for the preview card
    if (url.pathname === '/mcp') return handleMcp(request, env.MAP); // the AI connector
    return env.ASSETS.fetch(request);
  },
};

async function tile(request, env, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
  const key = decodeURIComponent(url.pathname.slice(1)); // "tiles/<file>"
  const object = await env.MAP.get(key, { range: request.headers, onlyIf: request.headers });
  if (!object) return new Response('Not found', { status: 404 });

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('etag', object.httpEtag);
  headers.set('accept-ranges', 'bytes');
  headers.set('access-control-allow-origin', '*');
  // map files have their version in the name, so they never change; the manifest says which are current
  headers.set('cache-control', key.endsWith('manifest.json') ? 'no-cache' : 'public, max-age=31536000, immutable');

  if (!('body' in object)) return new Response(null, { status: 304, headers }); // not modified
  let status = 200;
  let length = object.size;
  if (object.range && request.headers.has('range')) {
    const offset = object.range.offset ?? object.size - object.range.suffix;
    length = object.range.length ?? object.size - offset;
    headers.set('content-range', `bytes ${offset}-${offset + length - 1}/${object.size}`);
    status = 206;
  }
  headers.set('content-length', String(length));
  return new Response(request.method === 'HEAD' ? null : object.body, { status, headers });
}

// Lakes 3D connector, hosted: the same tools as server.js, answered over the web (MCP "streamable
// HTTP") from a Cloudflare Worker. Any AI app that accepts a connector address can use it.
// Each request stands alone: nothing about the person or the conversation is kept.

import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { configure } from './planner.js';
import { readTile } from '../hosting/tiles.js';
import { buildServer } from './tools.js';

let configured = false;

/** Handle a request to /mcp. bucket is the R2 store holding tiles/manifest.json and the files it lists. */
export async function handleMcp(request, bucket) {
  const origin = new URL(request.url).origin;
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors() });
  if (request.method === 'GET') {
    // a person opening the address in a browser, not an AI app
    return new Response('This is the Lakes 3D connector for AI assistants. Add this address as a custom connector in your AI app.\n', { headers: { 'content-type': 'text/plain; charset=utf-8', ...cors() } });
  }
  if (!configured) {
    configure({
      loadData: async () => {
        const manifest = await (await bucket.get('tiles/manifest.json')).json();
        const [paths, places, walks] = await Promise.all([
          bucket.get(`tiles/${manifest.files.paths.name}`),
          bucket.get(`tiles/${manifest.files.places.name}`),
          manifest.files.walks ? bucket.get(`tiles/${manifest.files.walks.name}`) : null,
        ]);
        return { paths: await paths.blob(), places: await places.json(), walks: walks ? await walks.json() : [] };
      },
    });
    configured = true;
  }
  const server = buildServer({ appUrl: `${origin}/`, readTile: (kind, z, x, y) => readTile(bucket, kind, z, x, y) });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  const response = await transport.handleRequest(request);
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(cors())) headers.set(k, v);
  return new Response(response.body, { status: response.status, headers });
}

const cors = () => ({
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type, accept, mcp-session-id, mcp-protocol-version, authorization',
});

// Talks to the hosted connector over the web, as an AI app would. Run: node try-remote.js [address]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const address = process.argv[2] ?? 'https://lakes3d.uk/mcp';
const client = new Client({ name: 'try-remote', version: '1' });
await client.connect(new StreamableHTTPClientTransport(new URL(address)));

const timed = async (label, fn) => {
  const t0 = Date.now();
  try {
    const r = await fn();
    console.log(`${label}: ${Date.now() - t0} ms${r.isError ? ' (tool error)' : ''}`);
    return r;
  } catch (err) {
    console.log(`${label}: FAILED after ${Date.now() - t0} ms: ${err.message}`);
    return null;
  }
};

const tools = await timed('list tools', () => client.listTools());
console.log('  tools:', tools?.tools.map((t) => `${t.name}${t._meta?.ui?.resourceUri ? ' (has preview)' : ''}`).join(', '));

// the preview card page that AI apps fetch and show in the chat
const card = await timed('read preview card', () => client.readResource({ uri: tools.tools.find((t) => t.name === 'plan_route')._meta.ui.resourceUri }));
console.log(`  card: ${card?.contents[0].mimeType}, ${Math.round((card?.contents[0].text.length ?? 0) / 1000)} kB`);

let link = null;
const calls = [
  ['search "helvelin"', 'search_places', { query: 'helvelin', limit: 3 }],
  ['plan Helvellyn by the edges, 21 Dec, 11:00', 'plan_route', { stops: ['Glenridding', 'Hole-in-the-Wall', 'Striding Edge', 'Helvellyn', 'Swirral Edge'], round_trip: true, date: '2026-12-21', start_time: '11:00' }],
  ['plan Fairfield Horseshoe', 'plan_route', { stops: ['Ambleside', 'Nab Scar', 'Heron Pike', 'Great Rigg', 'Fairfield', 'Hart Crag', 'Dove Crag', 'High Pike', 'Low Pike'], round_trip: true }],
  ['check that route from its link', 'check_route', () => ({ link, date: '2026-11-28', start_time: '13:30' })],
  ['plan with a wrong name', 'plan_route', { stops: ['Wasdale Head', 'Burnthwaite'] }],
];
for (const [label, name, args] of calls) {
  const r = await timed(label, () => client.callTool({ name, arguments: typeof args === 'function' ? args() : args }));
  if (!r) continue;
  const data = r.isError ? r.content[0].text : JSON.parse(r.content[0].text);
  if (data.km) {
    link = data.open_in_lakes_3d;
    const p = r.structuredContent?.preview;
    console.log(`  ${data.name}: ${data.km} km, ${data.ascent_m} m up, ${data.walking_time}; preview data: ${p ? `${p.line.length} points` : 'MISSING'}`);
    for (const c of data.checks) console.log(`    [${c.level}] ${c.text}`);
  } else if (data.results) console.log('  ', data.results.map((p) => `${p.name} (${p.kind})`).join(', '));
  else console.log('  ', String(data).slice(0, 220));
}
await client.close();

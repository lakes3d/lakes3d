// Talks to the connector the way an AI app would (over MCP), to check it end to end. Run: node try.js
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const client = new Client({ name: 'try', version: '1' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: ['server.js'] }));

const tools = await client.listTools();
console.log('tools:', tools.tools.map((t) => t.name).join(', '));

const found = await client.callTool({ name: 'search_places', arguments: { query: 'car park', near: 'Glenridding', limit: 3 } });
console.log(found.content[0].text.slice(0, 400));

const route = await client.callTool({
  name: 'plan_route',
  arguments: { stops: ['Glenridding', 'Helvellyn', 'Dollywaggon Pike', 'Grisedale Tarn'], round_trip: true, avoid: ['Striding Edge'], name: 'Helvellyn without the edge' },
});
console.log(route.content[0].text);

const bad = await client.callTool({ name: 'plan_route', arguments: { stops: ['Glenridding', 'Atlantis'] } });
console.log('error case:', bad.isError, bad.content[0].text);
await client.close();

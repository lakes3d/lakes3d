// The connector's tools, defined once and used by both ways of running it:
// server.js (on this computer, over stdin/stdout) and http.js (hosted, over the web).

import { RESOURCE_MIME_TYPE, registerAppResource, registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { checkRoute, nearbyWalks, planRoute, searchPlaces } from './planner.js';
import { PREVIEW_HTML, PREVIEW_URI } from './preview.js';

/** Build an MCP server. appUrl is where the Lakes 3D app lives, used for the links it hands back. */
export function buildServer({ appUrl, readTile }) {
  const server = new McpServer(
    { name: 'lakes-3d', version: '0.2.0' },
    {
      instructions: [
        'Lakes 3D plans and checks walking routes in the English Lake District on real mapped paths.',
        'You decide where the walk goes (start, fells, the order, what to avoid) from what the person asked for.',
        'plan_route then joins those places along mapped paths, measures the result and checks it. Never make up coordinates or describe a line yourself.',
        'Workflow: use search_places when unsure of a name or which of two same-named places is meant; call plan_route with the stops in walking order;',
        'read the distance, ascent, time, walk_shape, warnings and checks; compare them with what the person asked for (how hard, how experienced they are, roughly how long).',
        'A good walk comes first. Aim for the route a local walker would recommend: the best tops, ridges, tarns and views in reach, on paths rather than roads, with a natural line.',
        'Treat a time or distance the person gives as a guide, not a limit: a clearly better walk that is up to about a third longer or shorter is the right choice. Say how it differs from what they asked and why it is worth it, and offer the shorter option too.',
        'Never cut a walk short, or turn it into there and back, only to hit a time. Hold to a time strictly only when the person says it is fixed (a bus, a booking, getting down before dark).',
        'Prefer a round walk. Unless the person asks for there and back or a one-way walk, plan a loop that returns to the start by a different way: list stops along a different ridge, valley or path for the way back, and set round_trip.',
        'Check walk_shape in the result: if it says there and back, look for another way down (search_places, nearby_walks) and plan again, and only settle for there and back when no sensible loop exists, saying so.',
        'If the route is much too long, too steep, or includes scrambling or rough ground they did not want, change the stops or use avoid / avoid_scrambles and plan again.',
        'Parking: plan_route returns parking_near_start. Tell the person where to park and give the google_maps_directions link, with the caution in parking_note. Where it suits the walk, start from a car park (search_places "car park" with near).',
        'Before planning, call nearby_walks for the area: where a known walk fits what the person wants, base the plan on it (its stops_for_plan_route), adapt it if needed, and mention it with its link.',
        'plan_route also returns walks_nearby; offer them as alternatives where useful.',
        'Give a date (and start time if known) so daylight is checked, especially in autumn and winter.',
        'Use check_route to review a route the person already has: a Lakes 3D link they paste, including one from the app\'s "Check with AI".',
        'When you report: give the numbers as measured, pass on every warning in plain words, say what the map does not record (map_data_coverage and not_checked),',
        'never describe a route as safe, and finish with the parking link and the open_in_lakes_3d link. A route with no warnings only means nothing was found in the data.',
        'The map covers the Lake District National Park and a small margin only.',
      ].join(' '),
    },
  );

  const asText = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 1) }] });
  const failed = (err) => ({ isError: true, content: [{ type: 'text', text: err.message }] });
  // a route result: the report as text for the assistant, and the drawing data for the preview card
  const mapOrigin = new URL(appUrl).origin;
  const asRoute = (route) => ({ ...asText(route), structuredContent: { preview: { ...route.preview, tiles: `${mapOrigin}/tile` } } });
  // marks a tool as having a picture: AI apps that support it show the preview card under the answer
  const withPreview = { ui: { resourceUri: PREVIEW_URI } };

  // the card itself: one self-contained page, registered the way the MCP Apps toolkit expects.
  // It draws the real map behind the route, so it may load pictures from the app's own site (and nowhere else).
  const card = (uri) => ({
    contents: [{ uri: String(uri), mimeType: RESOURCE_MIME_TYPE, text: PREVIEW_HTML, _meta: { ui: { csp: { resourceDomains: [mapOrigin], connectDomains: [mapOrigin] } } } }],
  });
  registerAppResource(
    server,
    'Lakes 3D route preview',
    PREVIEW_URI,
    { description: 'A picture of a planned route: the line coloured by steepness, a climb profile, the numbers and any warnings.' },
    async () => card(PREVIEW_URI),
  );
  // Chats remember the card's address from when they started. Any older address still gets the
  // current card, so an old chat shows the new card instead of "unable to reach".
  server.registerResource(
    'Lakes 3D route preview (earlier address)',
    new ResourceTemplate('ui://lakes-3d/{file}', { list: undefined }),
    { mimeType: RESOURCE_MIME_TYPE },
    async (uri) => card(uri),
  );

  server.registerTool(
    'search_places',
    {
      title: 'Find places in the Lake District',
      description:
        'Look up fells, villages, tarns, lakes, crags, ridges, passes, waterfalls, car parks, pubs, hostels and campsites by name, or read an OS grid reference. ' +
        'Copes with misspellings (results marked spelling_guess). Returns each place with its kind, height, grid reference and position. ' +
        'Use it to check a name exists, to choose between places with the same name, or to find a start such as a car park near a fell. ' +
        'It matches names only: searching "cafe" finds places with cafe in their name, not every café.',
      inputSchema: {
        query: z.string().min(1).describe('A place name, part of one, or an OS grid reference such as "NY 342 151". Example: "Helvellyn", "car park", "Red Tarn".'),
        near: z.string().optional().describe('Optional place name to prefer results close to, for example "Glenridding" when looking for a car park.'),
        limit: z.number().int().min(1).max(20).optional().describe('How many results to return (default 8).'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        return asText(await searchPlaces(args));
      } catch (err) {
        return failed(err);
      }
    },
  );

  server.registerTool(
    'nearby_walks',
    {
      title: 'Find known walks nearby',
      description:
        'List walking routes that people have mapped in OpenStreetMap near a place: National Trust trails, local waymarked walks and long-distance paths. ' +
        'Each has its length, whether it is a round walk, a description and duration where given, its own web page, a link that opens it in Lakes 3D, ' +
        'and stops_for_plan_route: pass those to plan_route to follow the walk (or change part of it) and get the full measured report. ' +
        'Use it before planning, so the plan can build on a walk that already exists.',
      inputSchema: {
        near: z.union([z.string().min(1), z.object({ lat: z.number(), lon: z.number() })]).describe('A place name ("Glenridding"), grid reference, or { lat, lon }.'),
        radius_km: z.number().min(0.5).max(25).optional().describe('How far to look, in km (default 5).'),
        limit: z.number().int().min(1).max(12).optional().describe('How many walks to return (default 6).'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        return asText(await nearbyWalks(args, { appUrl }));
      } catch (err) {
        return failed(err);
      }
    },
  );

  const stop = z.union([
    z.string().min(1).describe('A place name ("Glenridding", "Helvellyn") or OS grid reference ("NY 342 151").'),
    z.object({ lat: z.number(), lon: z.number(), name: z.string().optional() }).describe('An exact position, only when it came from search_places or the person. Never invent one.'),
  ]);
  const when = {
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('The day of the walk, as 2026-12-21. Adds sunrise, sunset and a daylight check.'),
    start_time: z.string().regex(/^\d{1,2}[:.]\d{2}$/).optional().describe('Planned start, 24-hour clock, UK time, for example "09:30". Needs date. Checks the finish against sunset.'),
  };
  const reportText =
    'The report has: distance, ascent, descent, walking time, how much is on roads, the hardest ground and the steepest section; walk_shape (round walk, there and back, or one way); ' +
    'parking_near_start (car parks named on the map near the start, each with a Google Maps directions link); warnings from planning; ' +
    'checks (off-path gaps, path walked twice, long detours, steep sections and whether they are downhill, scrambles, rough ground, faint paths, fords, main roads, daylight), each marked warning or note; ' +
    'map_data_coverage (how much of the path has difficulty and visibility recorded at all); not_checked (what this cannot tell you); and a link that opens the route in the Lakes 3D app.';

  registerAppTool(
    server,
    'plan_route',
    {
      title: 'Plan a walking route on mapped paths',
      description:
        'Join places, in walking order, along mapped footpaths, tracks and lanes, then measure and check the route. ' + reportText + ' ' +
        'Give the start, the places to pass through and the finish; add more stops to force a particular way up or down (for example "Swirral Edge"). ' +
        'The router chooses the easiest path between consecutive stops, so a ridge walk needs its summits listed in order. ' +
        'Shows a picture of the route in apps that support it.',
      inputSchema: {
        stops: z.array(stop).min(1).max(25).describe('Places in the order walked. First is the start, last is the finish. Example: ["Glenridding", "Helvellyn", "Dollywaggon Pike", "Grisedale Tarn"].'),
        round_trip: z.boolean().optional().describe('True to finish back at the first stop. Default false. The way back from the last stop avoids paths already walked where a different path exists that is not much longer, harder, steeper or more on roads, but for a proper round walk list stops on the way back too (another ridge, valley or tarn). Check walk_shape in the result.'),
        same_way_back: z.boolean().optional().describe('With round_trip: true to return from the last stop the way you came (there and back). Only when the person asks for that. Default false.'),
        avoid: z.array(z.string()).max(8).optional().describe('Place names to keep away from, for example ["Striding Edge"]. The route goes round them if any other mapped way exists.'),
        avoid_scrambles: z.boolean().optional().describe('Leave out (the default) to keep off scrambles except one that a stop is on, such as "Striding Edge". True keeps off every scramble; false allows any scramble the route finds shortest. Not every scramble is tagged on the map.'),
        name: z.string().max(60).optional().describe('A short name for the route, shown in the app. Example: "Helvellyn by Swirral Edge".'),
        ...when,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: withPreview,
    },
    async (args) => {
      try {
        return asRoute(await planRoute(args, { appUrl }));
      } catch (err) {
        return failed(err);
      }
    },
  );

  registerAppTool(
    server,
    'check_route',
    {
      title: 'Check a route for problems',
      description:
        'Review a walking route that already exists and report anything that looks wrong or hard. Give either a Lakes 3D route link (from plan_route, or pasted by the person from the app) or a list of stops. ' +
        reportText + ' Use it when someone asks "is this route OK?", "check my route", or pastes a Lakes 3D link. ' +
        'It reports what the map data shows; it cannot see the ground or the weather, so never tell the person the route is safe.',
      inputSchema: {
        link: z.string().optional().describe('A Lakes 3D route link, containing "?n=...&p=...". Use this for a route the person already has.'),
        stops: z.array(stop).min(1).max(25).optional().describe('Or the places in walking order, as for plan_route.'),
        round_trip: z.boolean().optional().describe('With stops: true to finish back at the first stop.'),
        ...when,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: withPreview,
    },
    async (args) => {
      try {
        return asRoute(await checkRoute(args, { appUrl }));
      } catch (err) {
        return failed(err);
      }
    },
  );

  if (readTile) {
    registerAppTool(
      server,
      'map_tiles',
      {
        title: 'Map pictures for the route preview',
        description: 'Used by the route preview card to draw the map. Not for the assistant.',
        inputSchema: { tiles: z.array(z.string().regex(/^\d{1,2}\/\d{1,6}\/\d{1,6}$/)).min(1).max(8).describe('Tiles as "z/x/y".') },
        annotations: { readOnlyHint: true, openWorldHint: false },
        _meta: { ui: { resourceUri: PREVIEW_URI, visibility: ['app'] } },
      },
      async ({ tiles }) => {
        try {
          const out = {};
          await Promise.all(tiles.map(async (key) => {
            const [tz, tx, ty] = key.split('/').map(Number);
            const data = await readTile('imagery', tz, tx, ty);
            if (data) out[key] = Buffer.from(data).toString('base64');
          }));
          return { content: [{ type: 'text', text: `${Object.keys(out).length} map tiles` }], structuredContent: { tiles: out } };
        } catch (err) {
          return failed(err);
        }
      },
    );
  }

  return server;
}

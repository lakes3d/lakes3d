# Lakes 3D connector

Lets an AI assistant plan walking routes on Lakes 3D's own path network. It is an MCP server: the standard way AI apps plug into tools.

The assistant decides where the walk goes. The connector joins those places along real mapped paths, measures the result, and returns a link that opens the route in the app. The assistant never draws the line itself.

## Use it

The hosted connector is at `https://lakes3d.uk/mcp`. Add that address as a custom connector in an AI app that supports MCP (for example Claude or ChatGPT). No sign-in is needed.

## Tools

| Tool | What it does |
|---|---|
| `search_places` | Finds fells, villages, tarns, crags, car parks and more by name (misspellings allowed), or reads an OS grid reference. Options: `near`, `limit`. |
| `nearby_walks` | Lists known walks (OpenStreetMap walking routes) near a place. Options: `radius_km`, `limit`. |
| `plan_route` | Joins stops in walking order along mapped paths. Returns distance, ascent, descent, walking time, hardest ground, steepest section, parking near the start, checks, warnings and an `open_in_lakes_3d` link. Options: `round_trip`, `same_way_back`, `avoid` (place names), `avoid_scrambles`, `date`, `start_time`, `name`. |
| `check_route` | Runs the same checks on a route the person already has, given as a Lakes 3D route link or a list of stops. |

`plan_route` and `check_route` also return a small map card that AI apps supporting MCP Apps draw in the chat. The hosted connector has one more tool, `map_tiles`, which only that card uses.

By default routes keep off scrambles, except one that a stop is on (such as "Striding Edge"). `avoid_scrambles: true` keeps off all of them; `false` allows any.

## Run it locally

It needs the data the pipeline builds, in `data/build`: `paths-lakes.lkp`, `places-lakes.json` and, for `nearby_walks`, `walks-lakes.json` (see `pipeline/build_paths.py`, `build_places.py` and `build_walks.py`).

```
cd app
npm install     # the connector shares some of the app's code
cd ../connector
npm install
npm test        # checks the planner against known walks
node try.js     # talks to the server over MCP, as an AI app would
```

For a local MCP app, point it at `node connector/server.js`. `node try-remote.js` talks to the hosted connector instead.

Settings (environment variables):

- `LAKES_APP_URL`: where the app is served, used to build the link. Default `http://127.0.0.1:5180/`, so start the app with `npm run dev -- --port 5180` or set this to the address it prints.
- `LAKES_DATA`: folder holding the data files. Default `../data/build`.
- `LAKES_AREA`: which area's files to load. Default `lakes`.

The map card is built from `preview/` into `preview-html.js`. After changing anything in `preview/`, run `node preview/build.mjs`.

## Route links

The link is `<app>/?n=<name>&p=<lon,lat;lon,lat;...>`. It carries only the points to pass through. The app draws the line on its own copy of the paths, saves the route, and removes the query from the address.

When a route was steered round a place, extra points are added along the line so the app draws that same route and not its own shortest one.

## Limits

- Paths come from OpenStreetMap and can be missing, wrong or out of date. Not every scramble is tagged.
- Walking time starts from Naismith's rule and adds time for scrambling and rough mountain paths. It has no stops and no allowance for weather.
- It is no replacement for a paper map and compass.

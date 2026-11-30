#!/usr/bin/env node
// Lakes 3D connector, run on this computer: an MCP server that lets an AI assistant plan walking
// routes in the Lake District on Lakes 3D's own path network. The assistant chooses where to go;
// this draws the line on real mapped paths, measures it, and returns a link that opens it in the app.
//
// Run: node server.js   (speaks MCP over stdin/stdout)
// Settings (environment): LAKES_APP_URL = where the app is served (default http://127.0.0.1:5180/)
//                         LAKES_DATA    = folder with paths-lakes.lkp, places-lakes.json and walks-lakes.json

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { fromDisk } from './node-data.js';
import { configure, load } from './planner.js';
import { buildServer } from './tools.js';

configure({ loadData: fromDisk });
// read the map data up front, so the first question isn't slow and a missing file is reported at once
load().catch((err) => console.error(`[lakes-3d] couldn't read the map data: ${err.message}. Run the pipeline (build_paths.py, build_places.py) or set LAKES_DATA.`));

const server = buildServer({ appUrl: process.env.LAKES_APP_URL ?? 'http://127.0.0.1:5180/' });
await server.connect(new StdioServerTransport());

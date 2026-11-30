// The route preview card an AI app shows in the chat (an "MCP App": a small self-contained page
// the app displays under the answer). It draws the planned line, coloured by steepness, over the
// map, with the stops, a climb profile, the headline numbers, any warnings and a button to open
// it in Lakes 3D.
//
// The card's source is in preview/ (card.js, render.js, card.css). preview/build.mjs bundles it,
// with the official MCP Apps toolkit, into the single page exported from preview-html.js.

import { PREVIEW_VERSION } from './preview-html.js';

export { PREVIEW_HTML } from './preview-html.js';
// a new address for every version of the card, so apps that keep a copy fetch the new one
export const PREVIEW_URI = `ui://lakes-3d/route-preview-${PREVIEW_VERSION}.html`;

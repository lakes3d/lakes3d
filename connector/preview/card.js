// The route preview card, as it runs inside an AI chat. It connects to the chat app with the
// official MCP Apps toolkit (which works out how each app wants to talk), waits for the tool
// result, and draws it. Built into one self-contained page by build.mjs.

import { App } from '@modelcontextprotocol/ext-apps';
import { makeRenderer } from './render.js';
import markSvg from '../../brand/logo/mark.svg'; // the Lakes 3D mark, drawn inline

const app = new App({ name: 'Lakes 3D route preview', version: '1.1.0' }, {}, { autoResize: true });

const render = makeRenderer(
  (url) => {
    // ask the chat app to open the link; fall back to a normal new tab if it can't
    app.openLink({ url }).then(
      (r) => r?.isError && window.open(url, '_blank', 'noopener'),
      () => window.open(url, '_blank', 'noopener'),
    );
  },
  // map pictures through the chat app, for apps that block the card from loading them itself
  async (tiles) => {
    const r = await app.callServerTool({ name: 'map_tiles', arguments: { tiles } });
    return r?.structuredContent?.tiles ?? {};
  },
  markSvg,
);

// handlers must be in place before connecting, or an early result is missed
app.ontoolresult = (result) => render(result);
app.onerror = (err) => console.error('[Lakes 3D card]', err);

app.connect().catch((err) => {
  console.error('[Lakes 3D card] could not connect to the chat app', err);
  document.getElementById('card').textContent = '';
});

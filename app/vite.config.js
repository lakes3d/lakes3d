import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// Dev only: POST /__shot?name=x with a PNG data URL saves a map screenshot to data/shots (for comparisons).
const shots = {
  name: 'save-shots',
  apply: 'serve',
  configureServer(server) {
    server.middlewares.use('/__shot', (req, res) => {
      const name = new URL(req.url, 'http://x').searchParams.get('name').replace(/[^\w-]/g, '');
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const dir = resolve(__dirname, '../data/shots');
        mkdirSync(dir, { recursive: true });
        writeFileSync(resolve(dir, `${name}.png`), Buffer.from(body.split(',')[1], 'base64'));
        res.end('ok');
      });
    });
  },
};

export default defineConfig({
  plugins: [
    shots,
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      includeAssets: ['icon.svg', 'icons/*.png', 'brand/*.svg', 'fonts/**/*.pbf'],
      manifest: {
        name: 'Lakes 3D',
        short_name: 'Lakes 3D',
        description: 'Free offline 3D map of the Lake District fells',
        theme_color: '#161a19',
        background_color: '#161a19',
        display: 'standalone',
        // Sources for these are in brand/logo. The maskable icon has a smaller mark so Android can crop it.
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
        ],
      },
      workbox: {
        // The app shell (code, fonts, style) is cached by the service worker.
        // The big map files are stored separately in the browser's file storage (OPFS).
        // includes the ground swatches (png) used to generate close-up detail offline
        globPatterns: ['**/*.{js,css,html,pbf,svg,png,woff2,txt}'],
        globIgnores: ['tiles/**'],
        navigateFallback: 'index.html',
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.endsWith('/tiles/manifest.json'),
            handler: 'NetworkFirst',
            options: { cacheName: 'manifest', networkTimeoutSeconds: 3 },
          },
        ],
      },
    }),
  ],
});

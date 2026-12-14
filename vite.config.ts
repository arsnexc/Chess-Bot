import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// The preview runs behind a proxy host, so allow any Host header and skip the
// strict origin check for the dev server.
// In dev the reader is not part of the Vite graph (it is a separate IIFE build),
// but the app still hands out a `/reader.js` URL for the console snippet. Serve
// the built file, building it on demand the first time it is asked for.
function serveBuiltReader(): Plugin {
  return {
    name: 'serve-built-reader',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/reader.js', async (_req, res, next) => {
        const { readFile, stat } = await import('node:fs/promises');
        const { execFile } = await import('node:child_process');
        const { promisify } = await import('node:util');
        const file = 'dist/reader.js';
        const read = () => readFile(file);
        try {
          await stat(file);
        } catch {
          try {
            await promisify(execFile)(process.execPath, ['scripts/build-reader.mjs']);
          } catch (error) {
            server.config.logger.warn(`could not build dist/reader.js: ${String(error)}`);
            next();
            return;
          }
        }
        try {
          res.setHeader('content-type', 'text/javascript; charset=utf-8');
          res.setHeader('cache-control', 'no-store');
          res.end(await read());
        } catch {
          next();
        }
      });
    },
  };
}

/**
 * The built extension lives in dist/ after `vite build` (public/ only covers the
 * icon/manifest sources). Serve the downloadable zip from the app as well.
 */
function serveExtensionZip(): Plugin {
  return {
    name: 'serve-extension-zip',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/chess-coach-extension.zip', async (_req, res, next) => {
        const { readFile } = await import('node:fs/promises');
        try {
          const body = await readFile('dist/chess-coach-extension.zip');
          res.setHeader('content-type', 'application/zip');
          res.setHeader(
            'content-disposition',
            'attachment; filename="chess-coach-extension.zip"'
          );
          res.end(body);
        } catch {
          next();
        }
      });
    },
  };
}

export default defineConfig({
  // relative asset URLs so the same build works at a domain root, in a
  // subdirectory, or behind a preview proxy
  base: './',
  plugins: [react(), serveBuiltReader(), serveExtensionZip()],
  build: {
    rollupOptions: {
      // the reader is a second, independent entry that gets injected into the
      // game page; it must not pull in React
      input: { main: 'index.html' },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    allowedHosts: true,
    hmr: { clientPort: 443 },
    proxy: {
      // dev: the relay process owns /bridge, the page talks to it over WebSocket
      '/bridge': {
        target: 'ws://127.0.0.1:8787',
        ws: true,
        rewrite: (path) => path.replace(/^\/bridge/, '/ws'),
      },
    },
  },
  preview: { host: '0.0.0.0', port: 4173, allowedHosts: true },
  worker: { format: 'es' },
});

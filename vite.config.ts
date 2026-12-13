import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// The preview runs behind a proxy host, so allow any Host header and skip the
// strict origin check for the dev server.
// The reader is injected into a foreign page as a classic script, so it must be
// one self-contained file. Vite splits shared modules into chunks, and
// `preserveModules: false` alone does not stop that, so the reader is built as
// its own program with the library-mode style single-file output.
function readerSingleFile(): Plugin {
  return {
    name: 'reader-single-file',
    apply: 'build',
    async closeBundle() {
      const { build } = await import('vite');
      const { rename, readdir, rm, mkdir, copyFile } = await import('node:fs/promises');
      await build({
        configFile: false,
        publicDir: false,
        logLevel: 'warn',
        build: {
          outDir: 'dist-reader',
          emptyOutDir: true,
          minify: 'esbuild',
          lib: {
            entry: 'src/live/reader-main.ts',
            formats: ['iife'],
            name: 'ChessCoachReader',
            fileName: () => 'reader.js',
          },
        },
      });
      await rename('dist-reader/reader.js', 'dist/reader.js');
      // the unpacked extension lives alongside the reader it injects
      await mkdir('dist/extension', { recursive: true });
      await copyFile('dist/reader.js', 'dist/extension/reader.js');
      await copyFile('public/manifest.json', 'dist/extension/manifest.json');
      await copyFile('public/background.js', 'dist/extension/background.js');
      for (const icon of ['icon-16.png', 'icon-48.png', 'icon-128.png']) {
        await copyFile(`public/${icon}`, `dist/extension/${icon}`);
      }
      const leftovers = await readdir('dist-reader');
      for (const file of leftovers) await rm(`dist-reader/${file}`, { recursive: true, force: true });
      await rm('dist-reader', { recursive: true, force: true });
    },
  };
}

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

export default defineConfig({
  // relative asset URLs so the same build works at a domain root, in a
  // subdirectory, or behind a preview proxy
  base: './',
  plugins: [react(), readerSingleFile(), serveBuiltReader()],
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

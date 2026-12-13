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
      const { rename, readdir, rm } = await import('node:fs/promises');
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
      const leftovers = await readdir('dist-reader');
      for (const file of leftovers) await rm(`dist-reader/${file}`, { recursive: true, force: true });
      await rm('dist-reader', { recursive: true, force: true });
    },
  };
}

export default defineConfig({
  plugins: [react(), readerSingleFile()],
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

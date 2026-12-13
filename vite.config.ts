import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The preview runs behind a proxy host, so allow any Host header and skip the
// strict origin check for the dev server.
export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    allowedHosts: true,
    hmr: { clientPort: 443 },
  },
  preview: { host: '0.0.0.0', port: 4173, allowedHosts: true },
  worker: { format: 'es' },
});

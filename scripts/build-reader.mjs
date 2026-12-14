// Builds the standalone reader the Live panel's console snippet and bookmarklet
// load. It only streams positions to the app, for people who want the app's
// relay view; the on-page analyzer is a separate build (build-extension.mjs).
//
// Output: dist/reader.js, served at /reader.js by both the dev server and the
// static build (and copied into dist/extension/ for the unpacked extension).

import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const result = await build({
  entryPoints: [resolve(root, 'src/live/reader-main.ts')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome100', 'firefox100', 'safari15'],
  minify: true,
  write: false,
  legalComments: 'none',
  logLevel: 'warning',
});

const readerSource = result.outputFiles[0].text;
mkdirSync(resolve(root, 'dist'), { recursive: true });
writeFileSync(resolve(root, 'dist/reader.js'), readerSource);

// keep a copy for whoever unzips the extension and also wants the reader
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
void pkg;

console.log(`reader: ${readerSource.length}b`);

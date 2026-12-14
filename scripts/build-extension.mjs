// Builds the self-contained on-page analyzer extension:
//
//   dist/extension/
//     manifest.json        copied from public/, version synced from package.json
//     background.js        service worker (toolbar pause/resume, options)
//     content.js           board reading + engine + panel, bundled
//     offscreen.html/js    the engine host: only an extension-origin document
//                          may start a worker from a chrome-extension:// URL
//     options.html/js      settings page
//     engine/stockfish.js  the Stockfish build, hosted by the extension so the
//                          page never has to load anything from the network
//     icons
//
// The result is loaded with "Load unpacked"; the same folder is zipped for the
// GitHub release.

import { build } from 'esbuild';
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(root, 'dist/extension');

const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));

await rm(outDir, { recursive: true, force: true });
await mkdir(resolve(outDir, 'engine'), { recursive: true });

// --- scripts ---------------------------------------------------------------
// The content script is a classic script (MV3 injects it without a module flag),
// so it is bundled to IIFE with every dependency inlined, including chess.js.
await build({
  entryPoints: {
    content: resolve(root, 'src/extension/content.ts'),
    options: resolve(root, 'src/extension/options.ts'),
    background: resolve(root, 'src/extension/background.ts'),
    offscreen: resolve(root, 'src/extension/offscreen.ts'),
  },
  outdir: outDir,
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome100', 'firefox115', 'safari16'],
  minify: true,
  write: true,
  legalComments: 'none',
  logLevel: 'warning',
});

// --- engine ----------------------------------------------------------------
// Stockfish is shipped as a file, not imported: it is its own worker script and
// the extension serves it from its own origin.
await copyFile(resolve(root, 'public/engine/stockfish.js'), resolve(outDir, 'engine/stockfish.js'));
await copyFile(resolve(root, 'public/engine/Copying.txt'), resolve(outDir, 'engine/Copying.txt'));
await copyFile(resolve(root, 'public/engine/NOTICE.md'), resolve(outDir, 'engine/NOTICE.md'));

// --- static files ----------------------------------------------------------
const manifest = JSON.parse(await readFile(resolve(root, 'public/manifest.json'), 'utf8'));
manifest.version = pkg.version;
await writeFile(resolve(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
await copyFile(resolve(root, 'public/options.html'), resolve(outDir, 'options.html'));
await copyFile(resolve(root, 'public/offscreen.html'), resolve(outDir, 'offscreen.html'));

// if the standalone reader has been built, ship it too: some users want the
// app's relay view alongside the on-page analyzer
const readerFile = resolve(root, 'dist/reader.js');
try {
  await copyFile(readerFile, resolve(outDir, 'reader.js'));
} catch {
  /* not built yet; the extension works without it */
}

for (const icon of ['icon-16.png', 'icon-48.png', 'icon-128.png', 'icon-off-48.png']) {
  await copyFile(resolve(root, 'public', icon), resolve(outDir, icon));
}

// --- one-file download for the app's Live tab ------------------------------
// The app offers the extension as a zip. Building it here means the download is
// byte-identical to what "Load unpacked" expects, and no client-side zipping is
// needed. Stored entries only, so it needs no compression library.
import { deflateRawSync as _unused } from 'node:zlib';
void _unused;

const zipEntries = [];
async function addTree(dir, prefix) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      await addTree(full, `${prefix}${entry.name}/`);
      continue;
    }
    zipEntries.push({ name: `${prefix}${entry.name}`, data: await readFile(full) });
  }
}
await addTree(outDir, 'chess-coach-extension/');

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const chunks = [];
const central = [];
let offset = 0;
for (const entry of zipEntries) {
  const name = Buffer.from(entry.name, 'utf8');
  const crc = crc32(entry.data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 6);
  local.writeUInt16LE(0, 8);
  local.writeUInt16LE(0, 10);
  local.writeUInt16LE(0, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(entry.data.length, 18);
  local.writeUInt32LE(entry.data.length, 22);
  local.writeUInt16LE(name.length, 26);
  local.writeUInt16LE(0, 28);
  chunks.push(local, name, entry.data);
  const dir = Buffer.alloc(46);
  dir.writeUInt32LE(0x02014b50, 0);
  dir.writeUInt16LE(20, 4);
  dir.writeUInt16LE(20, 6);
  dir.writeUInt16LE(0, 8);
  dir.writeUInt16LE(0, 10);
  dir.writeUInt16LE(0, 12);
  dir.writeUInt16LE(0, 14);
  dir.writeUInt32LE(crc, 16);
  dir.writeUInt32LE(entry.data.length, 20);
  dir.writeUInt32LE(entry.data.length, 24);
  dir.writeUInt16LE(name.length, 28);
  dir.writeUInt32LE(offset, 42);
  central.push(dir, name);
  offset += local.length + name.length + entry.data.length;
}
const centralBuffer = Buffer.concat(central);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(zipEntries.length, 8);
end.writeUInt16LE(zipEntries.length, 10);
end.writeUInt32LE(centralBuffer.length, 12);
end.writeUInt32LE(offset, 16);
await writeFile(resolve(root, 'dist/chess-coach-extension.zip'), Buffer.concat([...chunks, centralBuffer, end]));

// --- report ----------------------------------------------------------------
const entries = await readdir(outDir, { withFileTypes: true });
const sizes = [];
for (const entry of entries) {
  if (!entry.isFile()) continue;
  const stat = await readFile(resolve(outDir, entry.name));
  sizes.push(`${entry.name} ${(stat.length / 1024).toFixed(1)}kB`);
}
const engineBytes = (await readFile(resolve(outDir, 'engine/stockfish.js'))).length;
console.log(`extension: ${sizes.join(', ')} · engine ${(engineBytes / 1024 / 1024).toFixed(2)}MB`);
console.log(`zip: dist/chess-coach-extension.zip ${(zipEntries.length)} entries`);

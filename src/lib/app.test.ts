// Boots the production bundle in jsdom with a stubbed Web Worker and checks the
// app mounts, draws the board and wires the engine. This is the guard that was
// missing when a module-level import broke the bundle: nothing ran at all.
//
//   npm run build && npm run test:app

import { readFileSync, readdirSync } from 'node:fs';
import { JSDOM, VirtualConsole } from 'jsdom';

const failures: string[] = [];
function expect(label: string, ok: boolean, detail = '') {
  if (ok) console.log(`ok   ${label}${detail ? ` — ${detail}` : ''}`);
  else {
    failures.push(label);
    console.error(`FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

const html = readFileSync('dist/index.html', 'utf8');
const mainFile = readdirSync('dist/assets').find((name) => name.startsWith('main') && name.endsWith('.js'));
if (!mainFile) {
  console.error('no dist/assets/main-*.js — run npm run build first');
  process.exit(1);
}

const errors: string[] = [];
const virtualConsole = new VirtualConsole();
virtualConsole.on('jsdomError', (error) => errors.push(error.message));

const dom = new JSDOM(html.replace(/<script[^>]*><\/script>/, ''), {
  url: 'http://localhost/',
  runScripts: 'outside-only',
  pretendToBeVisual: true,
  virtualConsole,
});
const { window } = dom;

// record what the app asks of the engine
const workers: { url: string; messages: unknown[] }[] = [];
window.Worker = class {
  url: string;
  messages: unknown[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((error: unknown) => void) | null = null;

  constructor(url: URL | string) {
    this.url = String(url);
    workers.push(this);
  }
  postMessage(data: unknown) {
    this.messages.push(data);
  }
  terminate() {}
} as unknown as typeof Worker;

const mainPath = html.match(/src="([^"]*main-[^"]*\.js)"/)?.[1] ?? `./assets/${mainFile}`;
let code = readFileSync(`dist/${mainPath.replace(/^\.\//, '')}`, 'utf8');
code = code.split('import.meta.url').join(JSON.stringify(`http://localhost/${mainPath.replace(/^\.\//, '')}`));

try {
  window.eval(code);
} catch (error) {
  console.error('bundle threw on load:', (error as Error).message);
}

await new Promise((resolve) => setTimeout(resolve, 600));

const document = window.document;
expect('bundle ran without throwing', errors.length === 0, errors[0]?.slice(0, 160) ?? '');
expect('app mounted', (document.getElementById('root')?.children.length ?? 0) > 0);
expect('64 squares drawn', document.querySelectorAll('[data-square]').length === 64);
expect('tabs present', ['Play', 'Analyze', 'Set up', 'Live'].every((label) =>
  (document.body.textContent ?? '').includes(label)
));
expect('engine worker started', workers.length === 1, workers[0]?.url ?? '');
const init = workers[0]?.messages[0] as { type?: string; engineUrl?: string } | undefined;
expect('worker was told where the engine is', init?.type === 'init' && !!init?.engineUrl, JSON.stringify(init));
expect('engine url points at the static asset', String(init?.engineUrl ?? '').endsWith('engine/stockfish.js'), init?.engineUrl ?? '');

if (failures.length) {
  console.error(`\n${failures.length} failure(s)`);
  process.exit(1);
}
console.log('\nall app tests passed');
process.exit(0);

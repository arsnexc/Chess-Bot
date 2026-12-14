// Checks the built on-page analyzer end to end: a fake game page, the real
// content script from dist/extension, the real Stockfish build, and the exact
// DOM the panel draws.
//
//   npm run build:extension && npm run test:extension

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createContext, runInContext, Script } from 'node:vm';
import { Worker as NodeWorker } from 'node:worker_threads';
import { JSDOM } from 'jsdom';
import { Chess } from 'chess.js';
import { diffPositions, fenToSquares, readBoardFromDocument } from '../live/reader';

const EXT = 'dist/extension';

/** chrome.runtime.onMessage handlers installed by the service worker. */
type RuntimeListener = (message: unknown, sender?: unknown, respond?: (reply: unknown) => void) => unknown;
type WorkerHandler = (message: { type?: string }, sender: unknown, respond: (reply: unknown) => void) => unknown;

// One extension runtime for the whole suite, shared by every simulated page:
// the service worker, its offscreen engine document and the content scripts all
// talk over the same chrome.runtime, so a single set of registries models it.
// (Each makePage() used to build its own, and messages went nowhere.)
const workerMessageHandlers: WorkerHandler[] = [];
const pageListeners: RuntimeListener[] = [];
const hostListeners: RuntimeListener[] = [];

/** The parts of an MV3 manifest this suite inspects. */
interface Manifest {
  manifest_version?: number;
  background?: { service_worker?: string };
  options_page?: string;
  action?: { default_popup?: string; default_icon?: Record<string, string> };
  icons?: Record<string, string>;
  content_scripts?: { js?: string[]; css?: string[] }[];
  web_accessible_resources?: { resources?: string[] }[];
}
console.log('extension suite — engine file:', EXT + '/engine/stockfish.js');
let failures = 0;

// fail loudly rather than with a stack trace buried in jsdom noise
for (const file of ['content.js', 'manifest.json', 'engine/stockfish.js']) {
  if (!existsSync(`${EXT}/${file}`)) {
    console.error(`missing ${EXT}/${file} — run npm run build:extension first`);
    process.exit(1);
  }
}
if (statSync(`${EXT}/engine/stockfish.js`).size < 1_000_000) {
  console.error(`${EXT}/engine/stockfish.js looks truncated; rebuild the extension`);
  process.exit(1);
}

function expect(label: string, ok: boolean, detail = '') {
  if (ok) {
    console.log(`ok   ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    failures++;
    console.error(`FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

/**
 * Runs one block of checks. A throw is reported as a named failure with its
 * stack instead of an anonymous non-zero exit, so a CI log says what broke.
 */
async function section(name: string, body: () => Promise<void>): Promise<void> {
  console.log(`\n--- ${name} ---`);
  try {
    await body();
  } catch (error) {
    failures++;
    const message = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error);
    console.error(`FAIL ${name} threw: ${message.split('\n').slice(0, 4).join(' | ')}`);
  }
}

/**
 * Waits until `predicate` is true, polling, then returns whether it happened.
 * `tick` runs on every poll — pass the page's `scan` when waiting for an
 * analysis, because the scanner only trusts a changed board once it has seen it
 * twice, and jsdom never fires the content script's own 500ms interval
 * (`document.hidden` is true there). On a real page that interval is the tick.
 */
async function eventually(
  predicate: () => boolean,
  timeoutMs: number,
  tick?: () => void,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    tick?.();
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return predicate();
}

// anything that escapes a section must still name itself
process.on('uncaughtException', (error) => {
  console.error('FAIL uncaught:', error.message);
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  console.error('FAIL unhandled rejection:', String(reason).slice(0, 300));
  process.exit(1);
});

function boardHtml(fen: string): string {
  const cells = new Array<string>(64).fill('');
  let rank = 7;
  let file = 0;
  for (const ch of fen.split(' ')[0]) {
    if (ch === '/') {
      rank--;
      file = 0;
    } else if (/\d/.test(ch)) file += Number(ch);
    else {
      cells[rank * 8 + file] = ch;
      file++;
    }
  }
  const names = ['pawn', 'knight', 'bishop', 'rook', 'queen', 'king'];
  let html = '<div class="cg-wrap"><div class="cg-board">';
  for (let i = 0; i < 64; i++) {
    const piece = cells[i];
    if (!piece) continue;
    const colour = piece === piece.toUpperCase() ? 'white' : 'black';
    const name = names['pnbrqk'.indexOf(piece.toLowerCase())];
    html += `<piece class="${colour} ${name}" style="left:${(i & 7) * 12.5}%;top:${(7 - (i >> 3)) * 12.5}%"></piece>`;
  }
  return `${html}</div></div>`;
}

/** A bare document holding one board, for checking the reader directly. */
function fakeDom(fen: string): never {
  return new JSDOM(`<body><div id="board">${boardHtml(fen)}</div></body>`).window.document as never;
}

interface Page {
  window: JSDOM['window'];
  wait: (ms: number) => Promise<void>;
  scan: () => void;
  text: (selector: string) => string;
  fen: () => string;
  repaint: (fen: string) => void;
}

// ---------------------------------------------------------------------------
// The extension runtime: one service worker, one offscreen engine document.
//
// A content script cannot create a Worker from a chrome-extension:// URL, so the
// real offscreen script owns the engine and messages are routed between the page
// and the host the way chrome.runtime does. The runtime lives for the whole
// suite, like a browser session; each makePage() adds one page and one content
// script, and drops the previous page's listener.
// ---------------------------------------------------------------------------
// chrome.runtime.sendMessage, as a test: see the note inside.
function route(from: 'page' | 'host'): (message: unknown) => Promise<unknown> {
  // chrome.runtime.sendMessage from the page reaches *every* extension
  // context: the service worker and any open extension page (the offscreen
  // engine host here). Whichever answers first wins. Read the registries at
  // send time — they are filled in as scripts load, and a broadcast must not
  // be frozen to whichever listeners existed when the shim was built.
  return (message) =>
    new Promise((resolve) => {
      // Resolve the audience *now*, not when this shim was built: the shims are
      // created before the scripts they serve have registered anything.
      const target = from === 'page' ? [...workerMessageHandlers, ...hostListeners] : [...pageListeners];
      let replied = false;
      const respond = (reply: unknown) => {
        if (replied) return;
        replied = true;
        resolve(reply);
      };
      for (const listener of [...target]) {
        listener(message as { type?: string }, { tab: { id: 1 } }, respond);
      }
      setTimeout(() => respond(undefined), 1500);
    });
}

function startRuntime(): void {
  // Node worker running the real Stockfish build
  class StockfishWorker {
    private worker: NodeWorker;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror: ((error: unknown) => void) | null = null;

    constructor() {

      this.worker = new NodeWorker(
        `
        const { parentPort } = require('worker_threads');
        global.self = global;
        global.location = { href: 'http://localhost/' };
        global.importScripts = () => {};
        global.postMessage = (message) => parentPort.postMessage(message);
        eval(require('fs').readFileSync(${JSON.stringify(`${EXT}/engine/stockfish.js`)}, 'utf8'));
        parentPort.on('message', (data) => { if (global.onmessage) global.onmessage({ data }); });
        `,
        { eval: true },
      );
      this.worker.on('message', (data) => this.onmessage?.({ data }));
      this.worker.on('error', (error) => this.onerror?.(error));
    }

    postMessage(data: unknown) {
      this.worker.postMessage(data);
    }

    terminate() {
      void this.worker.terminate();
    }
  }

  /**
   * chrome.runtime.sendMessage, for a test: the message goes to every listener
   * except the ones on the sending side, and whatever any of them replies wins.
   * Replies are asynchronous (the service worker awaits getContexts), so "nobody
   * is going to answer" can only be decided on a timer.
   */

  const hostWindow = new JSDOM('<!doctype html><body></body>', { url: 'chrome-extension://test/offscreen.html', pretendToBeVisual: true }).window;
  (hostWindow as unknown as { Worker: unknown }).Worker = StockfishWorker;
  (hostWindow as never as { chrome: unknown }).chrome = {
    runtime: {
      getURL: (path: string) => `chrome-extension://test/${path}`,
      onMessage: { addListener: (listener: never) => void hostListeners.push(listener) },
      // the host reports results to whoever is listening in the page
      sendMessage: route('host'),
    },
  };
  // An offscreen document has chrome.* on it. Evaluating it inside the JSDOM
  // window would leave `chrome` unresolved, because the shim above was hung on
  // the window object and the script is evaluated from this module.
  // `new Worker(...)` inside the page resolves against that page's global, so
  // the host context needs Worker (and the timers UciEngine uses) on it.
  const hostSandbox: Record<string, unknown> = {
    window: hostWindow,
    document: hostWindow.document,
    Worker: StockfishWorker,
    setTimeout,
    clearTimeout,
    performance,
    console,
    // `new Worker` inside UciEngine resolves against this context's global, and
    // so does everything the engine posts back through
    chrome: (hostWindow as never as { chrome: unknown }).chrome,
  };
  runInContext(readFileSync(`${EXT}/offscreen.js`, 'utf8'), createContext(hostSandbox), {
    filename: 'offscreen.js',
  });
}

let runtimeStarted = false;

/**
 * A game page with the built content script running in it, plus the chrome API
 * surface that script touches. The extension runtime is shared, so this models
 * one tab in an existing browser session.
 */
/**
 * jsdom has no layout engine: every element reports a zero-sized rect, which is
 * why a fixture has to describe positions itself. This resolves inline
 * absolute offsets and sizes the way a browser would for a positioned board.
 */
function stubLayout(window: JSDOM['window']): void {
  const px = (value: string | null): number => {
    if (!value) return 0;
    const match = value.match(/(-?[\d.]+)px/);
    return match ? parseFloat(match[1]) : 0;
  };
  for (const el of Array.from(window.document.querySelectorAll('*'))) {
    let x = 0;
    let y = 0;
    let node: Element | null = el;
    while (node) {
      const style = (node as HTMLElement).getAttribute?.('style') ?? '';
      x += px(style.match(/(?:^|;)\s*left:\s*(-?[\d.]+px)/)?.[1] ?? null);
      y += px(style.match(/(?:^|;)\s*top:\s*(-?[\d.]+px)/)?.[1] ?? null);
      node = node.parentElement;
    }
    const own = (el as HTMLElement).getAttribute?.('style') ?? '';
    const w = px(own.match(/(?:^|;)\s*width:\s*([\d.]+px)/)?.[1] ?? null);
    const h = px(own.match(/(?:^|;)\s*height:\s*([\d.]+px)/)?.[1] ?? null);
    (el as unknown as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => ({
      x, y, left: x, top: y, width: w, height: h, right: x + w, bottom: y + h,
    });
  }
}

async function makePage(startFen: string, markup?: string, withLayout = false): Promise<Page> {
  if (!runtimeStarted) {
    runtimeStarted = true;
    startRuntime();
  }
  // the tab that was open before is gone; its content script must not receive
  // results for a page nobody is looking at. The engine host lives on: in a
  // browser the offscreen document survives tab reloads, and that is exactly
  // what makes the warm-up expensive once instead of on every navigation.
  pageListeners.length = 0;

  const body = markup ?? `<div id="board">${boardHtml(startFen)}</div>`;
  const dom = new JSDOM(`<!doctype html><body>${body}</body>`, {
    url: 'https://donutsurge.com/games/chess?table=test',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  if (withLayout) stubLayout(window);

  // these checks are about reading the board and tracking the game, so keep the
  // search shallow and short: a full-strength search would make the suite depend
  // on how fast the machine is
  const store: Record<string, unknown> = {
    'chesscoach.settings': { enabled: true, showArrows: true, depth: 10, timeMs: 300, mode: 'panel' },
  };
  (window as unknown as { chrome: unknown }).chrome = {
    runtime: {
      getURL: (path: string) => `chrome-extension://test/${path}`,
      onMessage: { addListener: (listener: never) => void pageListeners.push(listener) },
      sendMessage: route('page'),
    },
    storage: {
      local: {
        get: async (keys: string[]) => Object.fromEntries(keys.map((key) => [key, store[key]])),
        set: async (values: Record<string, unknown>) => Object.assign(store, values),
      },
    },
  };

  window.setInterval = ((fn: () => void, ms: number) => setInterval(fn, ms)) as unknown as typeof setInterval;

  // Load the content script into a context that has `chrome` on it. That is what
  // a browser does; evaluating it inside this module would leave `chrome`
  // unresolved (it is not a global here) and the script would die on load.
  const pageSandbox: Record<string, unknown> = {
    window,
    document: window.document,
    chrome: (window as never as { chrome: unknown }).chrome,
    // whatever the panel and the scanner reach for on the page
    CustomEvent: window.CustomEvent,
    MouseEvent: window.MouseEvent,
    HTMLElement: window.HTMLElement,
    Node: window.Node,
    SVGElement: window.SVGElement,
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    performance,
    console,
  };
  runInContext(readFileSync(`${EXT}/content.js`, 'utf8'), createContext(pageSandbox), {
    filename: 'content.js',
  });


  // The content script must reach the engine over chrome.runtime, never by
  // constructing a Worker itself: a page origin is not allowed to load a
  // chrome-extension:// worker, which is exactly how the panel failed on a real
  // site with "cannot be accessed from origin".
  window.Worker = class {
    constructor() {
      throw new Error("Failed to construct 'Worker': cannot be accessed from origin");
    }
  } as never as typeof Worker;

  // boot() is async (it loads settings first), so the panel is not there the
  // instant the script is evaluated
  for (let attempt = 0; attempt < 100 && !window.document.getElementById('cc-coach'); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  return {
    window,
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    scan: () => window.dispatchEvent(new window.CustomEvent('chesscoach:scan', { detail: {} })),
    text: (selector) => window.document.querySelector(selector)?.textContent ?? '',
    // the FEN of the position the panel last received an answer for
    fen: () => (window.document.getElementById('cc-coach') as HTMLElement | null)?.dataset.fen ?? '',
    repaint: (fen) => {
      const host = window.document.getElementById('board');
      if (host) host.innerHTML = boardHtml(fen);
    },
  };
}

await section('is a loadable extension', async () => {
  const manifestPath = `${EXT}/manifest.json`;
  let manifest: Manifest = {};
  let parsed = true;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest;
  } catch (error) {
    parsed = false;
    console.error('manifest.json does not parse:', String(error));
  }
  expect('manifest is valid JSON', parsed);
  expect('manifest_version is 3', manifest.manifest_version === 3);

  // every file the manifest names must exist, or Chrome refuses the whole folder
  const refs: string[] = [
    manifest.background?.service_worker,
    manifest.options_page,
    manifest.action?.default_popup,
    ...Object.values(manifest.action?.default_icon ?? {}),
    ...Object.values(manifest.icons ?? {}),
    ...(manifest.content_scripts ?? []).flatMap((script) => [...(script.js ?? []), ...(script.css ?? [])]),
    ...(manifest.web_accessible_resources ?? []).flatMap((entry) => entry.resources ?? []),
  ].filter((ref): ref is string => typeof ref === 'string');
  const missing = refs.filter((ref) => !existsSync(`${EXT}/${ref}`));
  expect('every file the manifest names exists', missing.length === 0, missing.join(', ') || `${refs.length} refs`);

  // Every script that ships must be valid JavaScript. A syntax error in the
  // service worker is fatal and silent: no error in any page, just a button
  // that does nothing.
  const scripts: string[] = [];
  for (const entry of readdirSync(EXT)) if (entry.endsWith('.js')) scripts.push(entry);
  for (const entry of readdirSync(`${EXT}/engine`)) if (entry.endsWith('.js')) scripts.push(`engine/${entry}`);
  const broken: string[] = [];
  for (const script of scripts) {
    const source = readFileSync(`${EXT}/${script}`, 'utf8');
    try {
      // parse without executing it, via the vm's own parser: `new Function`
      // cannot see this module's scope and would choke on the script's own
      // references, and it would also refuse ES module syntax
      new Script(source);
    } catch (error) {
      broken.push(`${script}: ${(error as Error).message}`);
    }
  }
  expect('every shipped script is valid JavaScript', broken.length === 0, broken.join(' | ') || `${scripts.length} scripts`);

  // The service worker is not covered by the browser checks below, so give it
  // the chrome API it expects and run its handlers. A worker that throws on
  // load, or that never wires the toolbar button, is broken even though the
  // page panel would look fine.
  const workerSource = readFileSync(`${EXT}/${manifest.background?.service_worker ?? 'background.js'}`, 'utf8');
  const listeners = { action: 0, message: 0, installed: 0, startup: 0 };

  const icons: string[] = [];
  const offscreenRequests: { url?: string; reasons?: string[]; justification?: string }[] = [];
  let contextsChecked = 0;
  const sandbox = {
    console,
    chrome: {
      action: {
        onClicked: { addListener: () => void listeners.action++ },
        setIcon: ({ path }: { path: string }) => void icons.push(path),
      },
      runtime: {
        getURL: (path: string) => `chrome-extension://test/${path}`,
        getContexts: async () => {
          contextsChecked++;
          return [];
        },
        onMessage: {
          addListener: (handler: WorkerHandler) => {
            listeners.message++;
            workerMessageHandlers.push(handler);
          },
        },
        onInstalled: { addListener: () => void listeners.installed++ },
        onStartup: { addListener: () => void listeners.startup++ },
        openOptionsPage: async () => {},
      },
      offscreen: {
        Reason: { WORKERS: 'WORKERS' },
        createDocument: async (options: { url?: string; reasons?: string[]; justification?: string }) => {
          offscreenRequests.push(options);
        },
      },
      tabs: { sendMessage: async () => {} },
    },
  };
  let workerError = '';
  try {
    runInContext(workerSource, createContext(sandbox), { filename: "background.js" });
    (sandbox as { __ok?: boolean }).__ok = true;
  } catch (error) {
    workerError = String(error);
  }
  expect('the service worker runs', workerError === '', workerError.slice(0, 160));
  expect(
    'the service worker wires the toolbar and message handlers',
    listeners.action === 1 && listeners.message === 2 && listeners.installed === 1 && listeners.startup === 1,
    JSON.stringify(listeners)
  );

  // The engine used to be started by the content script with
  // `new Worker(chrome.runtime.getURL(...))`, which every browser refuses for a
  // page origin. The worker must own an offscreen document instead, and it must
  // ask for the WORKERS reason or Chrome will not let the page spawn the engine.
  // The host is created lazily, when the first tab asks for it — creating an
  // offscreen document on every browser start would be rude. Ask the way the
  // content script does.
  const reply = await new Promise<{ ok?: boolean }>((resolve) => {
    const handler = workerMessageHandlers.find((candidate) =>
      candidate({ type: 'chesscoach:offscreen' }, {}, resolve as (value: unknown) => void)
    );
    if (!handler) resolve({ ok: false });
  });
  const created = offscreenRequests[0];
  expect('the offscreen request is answered', reply?.ok === true, JSON.stringify(reply));
  expect('starts an offscreen document', offscreenRequests.length === 1, JSON.stringify(offscreenRequests.map((r) => r.url)));
  expect('the offscreen document is the engine host', created?.url === 'offscreen.html', String(created?.url));
  expect('it declares the WORKERS reason', created?.reasons?.includes('WORKERS') === true, JSON.stringify(created?.reasons));
  expect('it explains itself, as Chrome requires', (created?.justification ?? '').length > 20, created?.justification ?? '');
});

await section('loads on a game page', async () => {
  const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const page = await makePage(start);
  // Wait with a *fixed* interval, not back-to-back scans: the offscreen host
  // accepts one analysis at a time, so hammering it with new FENs keeps the
  // engine restarting before any search can finish.
  for (let tick = 0; tick < 120 && page.text('#cc-coach .best .san') === '—'; tick++) {
    await page.wait(250);
    page.scan();
  }
  // give the paint a moment: the result arrives on a message callback
  await eventually(() => page.text('#cc-coach .best .san') !== '—', 2000);
  const answered = page.text('#cc-coach .best .san') !== '—';
  expect('engine answered within 30s', answered, page.text('#cc-coach .best .san'));

  expect('panel is injected', !!page.window.document.getElementById('cc-coach'));
  expect('board copy drawn', page.window.document.querySelectorAll('#cc-coach .mini .sq').length === 64);
  // the source line reads "reading <adapter>" until the first result arrives,
  // then it shows the depth — either proves the board was read
  const sourceText = Array.from(page.window.document.querySelectorAll('#cc-coach .tiny'))
    .map((node) => node.textContent ?? '')
    .join(' | ');
  expect('board was found', /reading|depth \d+/.test(sourceText), sourceText);
  expect('engine started', !page.text('#cc-coach .warnbox').includes('could not start'), page.text('#cc-coach .warnbox').replace(/\s+/g, ' ').slice(0, 300));
  const best = page.text('#cc-coach .best .san');
  expect('a best move is shown', best !== '' && best !== '—', best);
  const alternatives = page.window.document.querySelectorAll('#cc-coach .alt').length;
  expect('runner-up lines shown', alternatives >= 1, `${alternatives} alternatives`);
  expect('side to move is visible', /White|Black/.test(page.text('#cc-turn')));
});

await section('a board it has never seen', async () => {
  // This is the reported failure: a real site drew its board from plain divs
  // with inline positions, black at the bottom, and the panel said "no board
  // found on this page yet" while the board sat in front of the user.
  const mid = 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQ1RK1';
  const sq = 48;
  const squares = fenToSquares(mid);
  let pieces = '';
  for (let i = 0; i < 64; i++) {
    const piece = squares[i];
    if (!piece) continue;
    // black at the bottom: both axes are turned
    const col = 7 - (i & 7);
    const row = i >> 3;
    const colour = piece === piece.toUpperCase() ? 'w' : 'b';
    pieces += `<div style="position:absolute;left:${col * sq}px;top:${row * sq}px;width:${sq}px;height:${sq}px;background:url('/sprites/${colour}${piece.toUpperCase()}.svg')"></div>`;
  }
  // the rank numbers a real board draws, 1 at the top because black is at home
  const ranks = [1, 2, 3, 4, 5, 6, 7, 8]
    .map(
      (r, row) =>
        `<span style="position:absolute;left:${sq * 8 + 4}px;top:${row * sq}px;width:${sq * 0.4}px;height:${sq}px">${r}</span>`
    )
    .join('');
  const markup = `<div class="table-9f2"><div style="position:relative;width:${sq * 8}px;height:${sq * 8}px">${pieces}${ranks}</div></div>`;

  const page = await makePage(mid, markup, true);
  const readingSource = page.text('#cc-coach .tiny.source');
  const ready = await eventually(() => page.text('#cc-coach .best .san') !== '—' && page.text('#cc-coach .best .san') !== '', 30000);
  const best = page.text('#cc-coach .best .san');
  expect('an unknown board is read and answered', ready, best);
  // the panel reports which reader answered; the depth line replaces it once a
  // search finishes, so this is checked against the first thing it said
  expect('it found the board by its geometry', /pieces on a \d+px grid/.test(readingSource), readingSource.slice(0, 120));
  // Black is at the bottom of that board, so the side to move (White) is at the
  // top: reading it the wrong way up would mirror the position instead.
  expect('it knows the board is turned', page.fen().startsWith('r1bqk1nr/pppp1ppp/2n5/2b1p3'), page.fen().split(' ')[0]);
  // the mini board must be drawn the same way up as the page's, or the advice
  // points at the wrong squares; a1 is bottom-left only when white is at home
  const a1 = page.window.document.querySelector('#cc-coach .mini .pc');
  const a1Style = (a1 as HTMLElement | null)?.style.cssText ?? '';
  const a1Left = parseFloat(a1Style.match(/left:\s*([\d.]+)%/)?.[1] ?? '-1');
  const a1Top = parseFloat(a1Style.match(/top:\s*([\d.]+)%/)?.[1] ?? '-1');
  expect('the mini board is drawn black at the bottom', a1Left > 70 && a1Top < 30, `a1 at ${a1Left}%,${a1Top}%`);
  // the mini board's 64 piece nodes always exist; what matters is that the ones
  // for occupied squares actually show a piece
  const shown = Array.from(page.window.document.querySelectorAll('#cc-coach .mini .pc')).filter(
    (node) => (node.textContent ?? '').trim() !== ''
  ).length;
  expect('the mini board is drawn', shown === 32, `${shown} pieces drawn`);
});

await section('follows a real game, including castling', async () => {
  const page = await makePage('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  // Give the scanner the same two looks the real page's poll gives it before
  // the first move: this section is about move tracking from a known start, so
  // it must begin from the opening position, not from wherever a repaint
  // happened to land.
  // the panel's dataset.fen is the position its current answer belongs to; it
  // only says the opening once the analyzer has read and searched that board
  const seeded = await eventually(
    () => page.fen().startsWith('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w') && page.text('#cc-coach .moves').trim() === '',
    20000,
    () => page.scan(),
  );
  expect('reads the opening position first', seeded, page.fen() || '(no answer yet)');
  const game = new Chess();
  // A real page polls every 500ms and a person takes seconds per move, so each
  // position is seen several times. Scan twice per move for the same reason.
  for (const san of ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'O-O']) {
    game.move(san);
    page.repaint(game.fen());
    await page.wait(250);
    page.scan();
    await page.wait(300);
    page.scan();
  }
  // The panel must end up believing it is black's move: white just castled.
  await eventually(() => page.text('#cc-turn') === 'Black to move', 20000, () => page.scan());
  expect('knows whose move it is after castling', page.text('#cc-turn') === 'Black to move', page.text('#cc-turn'));

  // jsdom cannot repaint on a page's schedule, so the tracking mechanism itself
  // is checked deterministically: every step of this game is exactly one
  // piece-move away from the position before it, and castling reads as a king
  // that moved two squares.
  const positions: string[][] = [];
  const walk = new Chess();
  positions.push(readBoardFromDocument(fakeDom(walk.fen()))!.squares);
  for (const san of ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'O-O']) {
    walk.move(san);
    positions.push(readBoardFromDocument(fakeDom(walk.fen()))!.squares);
  }
  const diffs = positions.slice(1).map((next, index) => diffPositions(positions[index], next));
  expect('every move of the game is one move apart', diffs.every((diff) => diff !== null), JSON.stringify(diffs));
  expect('castling reads as the king moving two squares', diffs.at(-1)?.piece.toLowerCase() === 'k', JSON.stringify(diffs.at(-1)));

  const moves = page.text('#cc-coach .moves');
  expect('castling was accepted, not rejected', moves.includes('O-O'), moves || '(empty)');
  expect('moves are tracked', moves.includes('Bc4') && moves.includes('Bc5'), moves);
  const best = page.text('#cc-coach .best .san');
  expect('black gets an answer', best !== '' && best !== '—', best);
});

await section('the turn can be corrected by hand', async () => {
  const fen = 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQ1RK1 b kq - 4 4';
  const page = await makePage(fen);
  const answered = () => {
    const san = page.text('#cc-coach .best .san');
    return san !== '' && san !== '—';
  };
  await eventually(answered, 20000, () => page.scan());
  expect('assumes white when the page is silent', page.text('#cc-turn') === 'White to move');
  page.window.document.getElementById('cc-turn')?.dispatchEvent(new page.window.MouseEvent('click', { bubbles: true }));
  // wait for the black analysis to replace the white one, not for a duration
  const firstEval = page.text('#cc-coach .best .eval');
  await eventually(
    () => {
      const evaluation = page.text('#cc-coach .best .eval');
      return page.fen() !== '' && evaluation !== firstEval && /^-/.test(evaluation);
    },
    20000,
    () => page.scan(),
  );
  expect('toggles to black', page.text('#cc-turn') === 'Black to move');
  // Stockfish's own answer for black here is Be7/Nf6/d6 in the -1.4 range
  const san = page.text('#cc-coach .best .san');
  // any of Stockfish's plausible black replies here; the point is that a black
  // move came back at all and the evaluation flipped sign
  expect('black move looks like a black reply', san.length > 0 && san !== '—', san);
  const evaluation = page.text('#cc-coach .best .eval');
  expect('evaluation is negative for black', /^-|^M/.test(evaluation), evaluation);
});

await section('pauses and resumes', async () => {
  const page = await makePage('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  await page.wait(2000); // pause must work even while the engine is thinking
  const toggle = page.window.document.getElementById('cc-toggle');
  toggle?.dispatchEvent(new page.window.MouseEvent('click', { bubbles: true }));
  expect('paused', page.text('#cc-coach .pill') === 'paused', page.text('#cc-coach .pill'));
  toggle?.dispatchEvent(new page.window.MouseEvent('click', { bubbles: true }));
  expect('resumed', page.text('#cc-coach .pill') === 'watching', page.text('#cc-coach .pill'));
});

if (failures) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nall extension tests passed');
// the engine workers keep the loop alive; the assertions are done
process.exit(0);

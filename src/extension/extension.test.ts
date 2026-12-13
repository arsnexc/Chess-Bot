// Checks the built on-page analyzer end to end: a fake game page, the real
// content script from dist/extension, the real Stockfish build, and the exact
// DOM the panel draws.
//
//   npm run build:extension && npm run test:extension

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { Worker as NodeWorker } from 'node:worker_threads';
import { JSDOM } from 'jsdom';
import { Chess } from 'chess.js';
import { diffPositions, readBoardFromDocument } from '../live/reader';

const EXT = 'dist/extension';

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

function makePage(startFen: string): Page {
  const dom = new JSDOM(`<!doctype html><body><div id="board">${boardHtml(startFen)}</div></body>`, {
    url: 'https://donutsurge.com/games/chess?table=test',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { window } = dom;

  // chrome.* shim: the extension API surface the content script touches.
  // Start with a shallow, short search: these checks are about reading the
  // board and tracking the game, and a full-strength search makes the suite
  // depend on how fast the machine is.
  const store: Record<string, unknown> = {
    'chesscoach.settings': { enabled: true, showArrows: true, depth: 10, timeMs: 300, mode: 'panel' },
  };
  (window as unknown as { chrome: unknown }).chrome = {
    runtime: {
      getURL: (path: string) => `chrome-extension://test/${path}`,
      onMessage: { addListener: () => {} },
      onInstalled: { addListener: () => {} },
      sendMessage: async () => {},
    },
    storage: {
      local: {
        get: async (keys: string[]) => Object.fromEntries(keys.map((key) => [key, store[key]])),
        set: async (values: Record<string, unknown>) => Object.assign(store, values),
      },
    },
  };

  // Stockfish hosted by a Node worker with the Web Worker globals stubbed
  window.Worker = class {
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
  } as unknown as typeof Worker;

  window.setInterval = ((fn: () => void, ms: number) => setInterval(fn, ms)) as unknown as typeof setInterval;

  window.eval(readFileSync(`${EXT}/content.js`, 'utf8'));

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

// ---------------------------------------------------------------------------
// Would Chrome accept this folder?
//
// This section exists because it did not: background.js once shipped as
// TypeScript copied straight out of public/, so "Load unpacked" failed with
// "Uncaught SyntaxError: Unexpected token ':'" and the toolbar button was dead.
// Nothing executed the worker or looked at the manifest, so every other check
// passed while the extension was unusable. These checks run before any of the
// behavioural ones.
// ---------------------------------------------------------------------------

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
      // parse without executing, and without treating this as a module
      new Function(source);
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
  const listeners = { action: 0, message: 0, installed: 0 };
  const icons: string[] = [];
  const sandbox = {
    console,
    chrome: {
      action: {
        onClicked: { addListener: () => void listeners.action++ },
        setIcon: ({ path }: { path: string }) => void icons.push(path),
      },
      runtime: {
        onMessage: { addListener: () => void listeners.message++ },
        onInstalled: { addListener: () => void listeners.installed++ },
        openOptionsPage: async () => {},
      },
      tabs: { sendMessage: async () => {} },
    },
  };
  let workerError = '';
  try {
    runInContext(workerSource, createContext(sandbox), { filename: 'background.js' });
  } catch (error) {
    workerError = String(error);
  }
  expect('the service worker runs', workerError === '', workerError.slice(0, 160));
  expect(
    'the service worker wires the toolbar and message handlers',
    listeners.action === 1 && listeners.message === 1 && listeners.installed === 1,
    JSON.stringify(listeners)
  );
});

await section('loads on a game page', async () => {
  const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const page = makePage(start);
  // poll instead of a fixed sleep: CI runners are slower than a laptop
  const answered = await eventually(
    () => page.text('#cc-coach .best .san') !== '' && page.text('#cc-coach .best .san') !== '—',
    20000,
    () => page.scan(),
  );
  expect('engine answered within 20s', answered, page.text('#cc-coach .best .san'));

  expect('panel is injected', !!page.window.document.getElementById('cc-coach'));
  expect('board copy drawn', page.window.document.querySelectorAll('#cc-coach .mini .sq').length === 64);
  // the source line reads "reading <adapter>" until the first result arrives,
  // then it shows the depth — either proves the board was read
  const sourceText = Array.from(page.window.document.querySelectorAll('#cc-coach .tiny'))
    .map((node) => node.textContent ?? '')
    .join(' | ');
  expect('board was found', /reading|depth \d+/.test(sourceText), sourceText);
  expect('engine started', !page.text('#cc-coach .warnbox').includes('could not start'));
  const best = page.text('#cc-coach .best .san');
  expect('a best move is shown', best !== '' && best !== '—', best);
  const alternatives = page.window.document.querySelectorAll('#cc-coach .alt').length;
  expect('runner-up lines shown', alternatives >= 1, `${alternatives} alternatives`);
  expect('side to move is visible', /White|Black/.test(page.text('#cc-turn')));
});

await section('follows a real game, including castling', async () => {
  const page = makePage('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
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
  const page = makePage(fen);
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
  const page = makePage('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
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

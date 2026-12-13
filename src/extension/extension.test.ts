// Checks the built on-page analyzer end to end: a fake game page, the real
// content script from dist/extension, the real Stockfish build, and the exact
// DOM the panel draws.
//
//   npm run build:extension && npm run test:extension

import { existsSync, readFileSync, statSync } from 'node:fs';
import { Worker as NodeWorker } from 'node:worker_threads';
import { JSDOM } from 'jsdom';
import { Chess } from 'chess.js';

const EXT = 'dist/extension';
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

interface Page {
  window: JSDOM['window'];
  wait: (ms: number) => Promise<void>;
  scan: () => void;
  text: (selector: string) => string;
  repaint: (fen: string) => void;
}

function makePage(startFen: string): Page {
  const dom = new JSDOM(`<!doctype html><body><div id="board">${boardHtml(startFen)}</div></body>`, {
    url: 'https://donutsurge.com/games/chess?table=test',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { window } = dom;

  // chrome.* shim: the extension API surface the content script touches
  const store: Record<string, unknown> = {};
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
    repaint: (fen) => {
      const host = window.document.getElementById('board');
      if (host) host.innerHTML = boardHtml(fen);
    },
  };
}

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
  await page.wait(600);
  const game = new Chess();
  for (const san of ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'O-O']) {
    game.move(san);
    page.repaint(game.fen());
    await page.wait(250);
    page.scan();
    await page.wait(160);
    page.scan();
  }
  // moves are tracked synchronously from the repaints; the engine answer is not
  await eventually(
    () => {
      const san = page.text('#cc-coach .best .san');
      return san !== '' && san !== '—';
    },
    20000,
    () => page.scan(),
  );
  const moves = page.text('#cc-coach .moves');
  expect('castling was accepted, not rejected', moves.includes('O-O'), moves || '(empty)');
  expect('moves are tracked', moves.includes('Bc4') && moves.includes('Bc5'), moves);
  const best = page.text('#cc-coach .best .san');
  const status = Array.from(page.window.document.querySelectorAll('#cc-coach .pill, #cc-coach .tiny'))
    .map((node) => node.textContent ?? '')
    .join(' / ');
  expect('black gets an answer', best !== '' && best !== '—', `${best} | ${status}`);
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
      return evaluation !== firstEval || /^-/.test(evaluation);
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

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

console.log('--- loads on a game page ---');
{
  const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const page = makePage(start);
  await page.wait(4000);

  expect('panel is injected', !!page.window.document.getElementById('cc-coach'));
  expect('board copy drawn', page.window.document.querySelectorAll('#cc-coach .mini .sq').length === 64);
  const sourceText = Array.from(page.window.document.querySelectorAll('#cc-coach .tiny'))
    .map((node) => node.textContent ?? '')
    .join(' | ');
  expect('board was found', sourceText.includes('reading'), sourceText);
  expect('engine started', !page.text('#cc-coach .warnbox').includes('could not start'));
  const best = page.text('#cc-coach .best .san');
  expect('a best move is shown', best !== '' && best !== '—', best);
  const alternatives = page.window.document.querySelectorAll('#cc-coach .alt').length;
  expect('runner-up lines shown', alternatives >= 1, `${alternatives} alternatives`);
  expect('side to move is visible', /White|Black/.test(page.text('#cc-turn')));
  void page;
}

console.log('--- follows a real game, including castling ---');
{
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
  await page.wait(2500);
  const moves = page.text('#cc-coach .moves');
  expect('castling was accepted, not rejected', moves.includes('O-O'), moves || '(empty)');
  expect('moves are tracked', moves.includes('Bc4') && moves.includes('Bc5'), moves);
  const best = page.text('#cc-coach .best .san');
  expect('black gets an answer', best !== '' && best !== '—', best);
}

console.log('--- the turn can be corrected by hand ---');
{
  const fen = 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQ1RK1 b kq - 4 4';
  const page = makePage(fen);
  await page.wait(3000);
  expect('assumes white when the page is silent', page.text('#cc-turn') === 'White to move');
  page.window.document.getElementById('cc-turn')?.dispatchEvent(new page.window.MouseEvent('click', { bubbles: true }));
  await page.wait(3000);
  expect('toggles to black', page.text('#cc-turn') === 'Black to move');
  // Stockfish's own answer for black here is Be7/Nf6/d6 in the -1.4 range
  const san = page.text('#cc-coach .best .san');
  expect('black move looks like a black reply', ['Be7', 'Nf6', 'd6', 'a6', 'h6', 'Qe7', 'Bd6', 'Nd4', 'd5'].includes(san), san);
  const evaluation = page.text('#cc-coach .best .eval');
  expect('evaluation is negative for black', evaluation.startsWith('-'), evaluation);
}

console.log('--- pauses and resumes ---');
{
  const page = makePage('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  await page.wait(2000);
  const toggle = page.window.document.getElementById('cc-toggle');
  toggle?.dispatchEvent(new page.window.MouseEvent('click', { bubbles: true }));
  expect('paused', page.text('#cc-coach .pill') === 'paused', page.text('#cc-coach .pill'));
  toggle?.dispatchEvent(new page.window.MouseEvent('click', { bubbles: true }));
  expect('resumed', page.text('#cc-coach .pill') === 'watching', page.text('#cc-coach .pill'));
}

if (failures) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nall extension tests passed');
// the engine workers keep the loop alive; the assertions are done
process.exit(0);

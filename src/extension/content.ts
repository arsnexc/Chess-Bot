// Content script: reads the game board, runs Stockfish and draws the advice on
// the game page itself. No app tab, no relay, no local server — everything
// happens inside this content script (with the engine hosted by the extension).

import { Chess } from 'chess.js';
import {
  countPieces,
  diffPositions,
  guessOrientation,
  readBoardFromDocument,
  squaresToFen,
  type DomDocument,
} from '../live/reader';
import { UciEngine, type SearchResult } from '../sf/uci';
import { createPanel, setMoves, type PanelHandles } from './panel';

interface Settings {
  enabled: boolean;
  showArrows: boolean;
  depth: number;
  timeMs: number;
  /** page elements used by the last successful read, so we can overlay if wanted */
  mode: 'panel' | 'overlay';
}

const DEFAULTS: Settings = { enabled: true, showArrows: true, depth: 18, timeMs: 1200, mode: 'panel' };
const STORE_KEY = 'chesscoach.settings';

const engineUrl = chrome.runtime.getURL('engine/stockfish.js');
const wrapperUrl = chrome.runtime.getURL('wrapper.js');

let engine: UciEngine | null = null;
let engineState: 'idle' | 'starting' | 'ready' | 'failed' = 'idle';
let settings: Settings = DEFAULTS;
let panel: PanelHandles | null = null;

let squares: string[] = new Array(64).fill('');
let pending: string[] | null = null;

// A board read straight from the DOM has no castling rights, no en-passant and
// no halfmove clock, and Stockfish will not castle without the rights — it plays
// Kg1 instead of O-O and the evaluation is wrong. So the position is tracked as
// a real chess.js game: seeded from the first read, then advanced one legal move
// at a time. `invalid` counts moves the tracked game rejected (a promotion we
// could not see, a flipped board); after a couple, the game is re-seeded.
let game: Chess = new Chess();
let invalidMoves = 0;
/** how many scans a changed snapshot has failed to settle */
let stalled = 0;
/** the user's correction for whose move it is when the page does not say */
let turnOverride: 'w' | 'b' | null = null;
/** true once the tracked game matches the board on screen */
let mapped = false;
let sanHistory: string[] = [];
/** true when the game board is drawn black at the bottom */
let flipped = false;

/**
 * Castling rights inferred from piece placement: a king and rook still on their
 * original squares. The DOM has no other way to tell, and without the rights
 * Stockfish refuses to castle.
 */
function castlingRights(next: string[]): string {
  let rights = '';
  const at = (square: string): string => next['abcdefgh'.indexOf(square[0]) + (Number(square[1]) - 1) * 8] ?? '';
  if (at('e1') === 'K') {
    if (at('h1') === 'R') rights += 'K';
    if (at('a1') === 'R') rights += 'Q';
  }
  if (at('e8') === 'k') {
    if (at('h8') === 'r') rights += 'k';
    if (at('a8') === 'r') rights += 'q';
  }
  return rights || '-';
}

/** Board characters -> a real game, for seeding the tracked one. */
/**
 * Makes the tracked game follow `next`. Returns false when the snapshot cannot
 * be a position — a board caught mid-animation can show two kings or none — in
 * which case the previous game is kept and the caller waits for a cleaner read.
 */
function seedGame(next: string[], turn: 'w' | 'b' = 'w'): boolean {
  const placement = squaresToFen(next, turn).split(' ')[0];
  for (const fen of [`${placement} ${turn} ${castlingRights(next)} - 0 1`, squaresToFen(next, turn)]) {
    try {
      game = new Chess(fen);
      invalidMoves = 0;
      sanHistory = [];
      return true;
    } catch {
      /* try the plainer form, then give up on this snapshot */
    }
  }
  return false;
}
let scanTimer: number | undefined;
let searchSeq = 0;
let busy = false;
let queuedFen = ''; // newest position seen while a search was running
let requestedFen = ''; // the position the loop wants scored
let lastFen = ''; // the position last painted
let lastResult: SearchResult | null = null;

/* ------------------------------------------------------------------ */
/* panel (created once the page has a body)                            */
/* ------------------------------------------------------------------ */

function ensurePanel(): PanelHandles | null {
  if (panel) return panel;
  if (!document.body) return null;
  panel = createPanel();
  panel.setShowArrows(settings.showArrows);
  panel.setEnabled(settings.enabled);
  panel.setEngine('Stockfish · loading engine…');
  panel.setSource('looking for the board…');
  panel.setStatus('starting', 'warn');
  return panel;
}

/* ------------------------------------------------------------------ */
/* engine                                                              */
/* ------------------------------------------------------------------ */

async function startEngine(): Promise<void> {
  if (engineState === 'starting' || engineState === 'ready') return;
  engineState = 'starting';
  const ui = ensurePanel();
  try {
    // Direct path: the content script spawns the worker. Where the page's CSP
    // allows it (chrome-extension: worker URLs are usually permitted for
    // content scripts) this is the cleanest.
    engine = await tryDirect(engineUrl);
  } catch {
    // Fallback for strict CSP: inject the wrapper into the page, which may
    // spawn the worker from its own origin.
    try {
      engine = await tryWrapper(wrapperUrl, engineUrl);
    } catch (error) {
      engineState = 'failed';
      ui?.setEngineFailed(String(error instanceof Error ? error.message : error));
      ui?.setStatus('no engine', 'bad');
      return;
    }
  }
  try {
    await engine.init();
    engineState = 'ready';
    ui?.setEngine('Stockfish 10 WASM · local, no network');
    ui?.setStatus('watching', 'ok');
    if (requestedFen) analyze(requestedFen);
  } catch (error) {
    engineState = 'failed';
    ui?.setEngineFailed(String(error instanceof Error ? error.message : error));
    ui?.setStatus('engine error', 'bad');
  }
}

function tryDirect(url: string): Promise<UciEngine> {
  const instance = new UciEngine(url);
  // UciEngine.init() reports problems through its own waiters; a construction
  // failure (CSP) throws synchronously, which the caller catches.
  return Promise.resolve(instance);
}

function tryWrapper(wrapperUrl_: string, stockfishUrl: string): Promise<UciEngine> {
  return UciEngine.fromWrapper(wrapperUrl_, stockfishUrl, '');
}

/* ------------------------------------------------------------------ */
/* analysis                                                            */
/* ------------------------------------------------------------------ */

/**
 * Runs the engine for `fen`, or queues it when a search is already running.
 *
 * The board is polled twice a second, and a player who moves quickly can put a
 * new position on screen while the previous one is still being searched. The
 * engine only works on one position at a time, so overlapping calls each cancel
 * the last one and, on a slow machine, the position on screen never gets
 * answered. Coalescing to the newest FEN keeps the engine busy on the one thing
 * that matters instead of thrashing between stale positions.
 */
function analyze(fen: string): void {
  if (!engine || engineState !== 'ready' || !settings.enabled) return;
  if (fen === lastFen && lastResult) {
    paint(lastResult);
    return;
  }
  if (busy) {
    queuedFen = fen;
    return;
  }
  void runSearch(fen);
}

async function runSearch(fen: string): Promise<void> {
  if (!engine || engineState !== 'ready' || !settings.enabled) return;
  const seq = ++searchSeq;
  busy = true;
  queuedFen = '';
  panel?.setStatus('thinking', 'warn');
  try {
    const result = await engine.analyze(fen, {
      depth: settings.depth,
      timeMs: settings.timeMs,
      multipv: 3,
    });
    if (seq !== searchSeq) return;
    // A search that produced nothing (a timeout, an engine that was restarted
    // under us) must not be remembered as the answer for this position: it
    // would be repainted forever instead of retried.
    if (!result.best && !result.gameOver) {
      panel?.setStatus('engine did not answer — retrying', 'warn');
      queuedFen = fen;
      return;
    }
    lastFen = fen;
    lastResult = result;
    paint(result);
  } catch (error) {
    console.error('[chess coach] analysis failed', error);
    panel?.setStatus('engine error', 'bad');
  } finally {
    if (seq === searchSeq) {
      busy = false;
      // the board may have moved on while we were thinking
      const next = queuedFen || (panel ? requestedFen : '');
      queuedFen = '';
      if (next && next !== lastFen) analyze(next);
    }
  }
}

function paint(result: SearchResult): void {
  if (!panel) return;
  panel.setResult(result);
  panel.setThinking(null);
  panel.setStatus(settings.enabled ? 'watching' : 'paused', settings.enabled ? 'ok' : 'warn');
  panel.setSource(
    result.gameOver
      ? `game over · ${result.resultText ?? 'no moves'}`
      : `depth ${result.depth} · ${Math.round(result.nps / 1000)}k nps`
  );
}

/* ------------------------------------------------------------------ */
/* board reading                                                       */
/* ------------------------------------------------------------------ */

function readBoard(): void {
  const ui = ensurePanel();
  if (!ui) return;
  const found = readBoardFromDocument(document as unknown as DomDocument);
  if (!found) {
    ui.setSource('no board found on this page yet');
    return;
  }
  ui.setSource(`reading ${found.source}`);

  const next = found.squares;

  // first read: seed the tracked game from what is on screen. The DOM rarely
  // says whose turn it is, so start with white and let the panel's turn toggle
  // correct it in one click.
  if (countPieces(squares) === 0 && countPieces(next) > 0) {
    // an unreadable snapshot (half-drawn board) is retried on the next poll
    if (!seedGame(next, turnOverride ?? 'w')) {
      ui.setSource('waiting for a clean board read');
      return;
    }
    flipped = guessOrientation(document as unknown as DomDocument) === 'black';
    mapped = true;
    squares = next;
    pending = null;
    stalled = 0;
    ui.setPosition(next, game.turn(), flipped, null);
    analyzeCurrent();
    return;
  }

  if (next.join('') === squares.join('')) {
    pending = null;
    stalled = 0;
    return;
  }

  // A move is its own evidence: if the snapshot is exactly one legal move from
  // the position we are tracking, it is a real move and waiting for a second
  // look would only make the panel lag a player who moves faster than the poll.
  // A snapshot that is *not* one move away may be a board mid-animation (two
  // pieces on one square, a piece in flight), so that one has to be seen twice
  // before the game is rebuilt from it.
  const diff = diffPositions(squares, next);
  if (!diff) {
    const stable = pending !== null && pending.join('') === next.join('');
    if (!stable) {
      pending = next;
      stalled++;
      if (stalled < 4) return;
      // the page never settles; treat the newest snapshot as the truth
    }
  }
  pending = null;
  stalled = 0;

  if (diff) {
    recordMove(squares, next, diff);
  } else {
    // not one move away: a fresh page mid-game, or a widget that reordered
    // itself. Re-seed rather than follow a position we cannot reach.
    if (!seedGame(next, game.turn())) {
      ui.setSource('waiting for a clean board read');
      return;
    }
    if (panel) setMoves(panel, sanHistory);
  }

  squares = next;
  if (!diff) ui.setPosition(next, game.turn(), flipped, null);
  const sideMatches = Math.abs(next.filter(Boolean).length - squares.filter(Boolean).length) === 0;
  if (sideMatches || mapped) analyzeCurrent();
}

/** Runs the engine for the tracked game, unless that exact position is done. */
function analyzeCurrent(): void {
  const fen = currentFen();
  if (!fen) return;
  if (fen === requestedFen && lastResult) {
    paint(lastResult);
    return;
  }
  requestedFen = fen;
  if (fen === lastFen && lastResult) {
    paint(lastResult);
    return;
  }
  analyze(fen);
}

function currentFen(): string {
  try {
    return game.fen();
  } catch {
    return '';
  }
}

function recordMove(prev: string[], next: string[], diff: { from: number; to: number }): void {
  const files = 'abcdefgh';
  const from = `${files[diff.from & 7]}${(diff.from >> 3) + 1}`;
  const to = `${files[diff.to & 7]}${(diff.to >> 3) + 1}`;
  const moved = prev[diff.from] ?? '';
  const landed = next[diff.to] ?? '';
  // promotion is not visible in a diff; a pawn that reaches the last rank must
  // have become the piece now standing there
  const promotion =
    moved.toLowerCase() === 'p' && landed && landed.toLowerCase() !== 'p' ? landed.toLowerCase() : undefined;

  try {
    const move = game.move({ from, to, promotion });
    if (!move) throw new Error('illegal');
    invalidMoves = 0;
    sanHistory = [...sanHistory, move.san];
    if (panel) setMoves(panel, sanHistory);
  } catch {
    // the tracked game does not accept this move: an unseen piece, a board flip,
    // or a page that renders something odd. Re-seed from what is on screen and
    // treat it as white to move; the engine output is still useful.
    invalidMoves++;
    if (invalidMoves >= 2) seedGame(next, 'w');
  }
  panel?.setPosition(next, game.turn(), flipped, { from: diff.from, to: diff.to });
  panel?.setTurn(game.turn());
}

/* ------------------------------------------------------------------ */
/* wiring                                                              */
/* ------------------------------------------------------------------ */

async function loadSettings(): Promise<void> {
  try {
    const stored = await chrome.storage.local.get([STORE_KEY]);
    settings = { ...DEFAULTS, ...(stored[STORE_KEY] as Partial<Settings> | undefined) };
  } catch {
    settings = DEFAULTS;
  }
}

function scheduleScan(): void {
  if (scanTimer) return;
  scanTimer = window.setInterval(() => {
    if (document.hidden) return;
    if (!settings.enabled) return;
    readBoard();
  }, 500);
}

window.addEventListener('chesscoach:toggle' as string, (event) => {
  const detail = (event as CustomEvent<{ enabled?: boolean }>).detail;
  const next = typeof detail?.enabled === 'boolean' ? detail.enabled : !settings.enabled;
  applyEnabled(next);
});

function applyEnabled(next: boolean): void {
  settings.enabled = next;
  panel?.setEnabled(next);
  panel?.setStatus(next ? 'watching' : 'paused', next ? 'ok' : 'warn');
  void chrome.storage.local.set({ [STORE_KEY]: settings });
  try {
    void chrome.runtime.sendMessage({ type: 'chesscoach:state', enabled: next });
  } catch {
    /* the service worker may be asleep; not fatal */
  }
  if (next) readBoard();
}

// toolbar button from the service worker
chrome.runtime?.onMessage?.addListener((message: { type?: string }) => {
  if (message?.type === 'chesscoach:toggle') applyEnabled(!settings.enabled);
});

window.addEventListener('chesscoach:replay' as string, () => {
  if (lastResult) paint(lastResult);
});

window.addEventListener('chesscoach:turn' as string, () => {
  // the page gave us no turn information and the user corrected it
  turnOverride = game.turn() === 'w' ? 'b' : 'w';
  const placement = game.fen().split(' ')[0];
  const base = `${placement} ${turnOverride} ${castlingRights(squares)} - 0 1`;
  try {
    game = new Chess(base);
  } catch {
    seedGame(squares, turnOverride);
  }
  sanHistory = [];
  if (panel) setMoves(panel, sanHistory);
  panel?.setPosition(squares, game.turn(), flipped, null);
  panel?.setTurn(game.turn());
  requestedFen = '';
  lastResult = null;
  analyzeCurrent();
});

// a single scan, without resetting the tracked game
window.addEventListener('chesscoach:scan' as string, () => {
  // a DOM we do not expect must not take the analyzer down for good
  try {
    readBoard();
  } catch (error) {
    console.error('[chess coach] read failed', error);
  }
});

window.addEventListener('chesscoach:rescan' as string, () => {
  squares = new Array(64).fill('');
  pending = null;
  game = new Chess();
  invalidMoves = 0;
  sanHistory = [];
  requestedFen = '';
  lastFen = '';
  lastResult = null;
  readBoard();
});

async function boot(): Promise<void> {
  await loadSettings();
  ensurePanel();
  void startEngine();
  // read immediately, then poll: the game page changes the board under us
  readBoard();
  scheduleScan();
  console.info('[chess coach] analyzer active on this page');
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void boot(), { once: true });
} else {
  void boot();
}

void engineState;
void busy;

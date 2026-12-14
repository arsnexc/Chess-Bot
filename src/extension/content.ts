// Content script: reads the game board, runs Stockfish and draws the advice on
// the game page itself. No app tab, no relay, no local server — everything
// happens inside this content script (with the engine hosted by the extension).

import { Chess } from 'chess.js';
import {
  countPieces,
  diffPositions,
  guessOrientation,
  readBoardWithOrientation,
  squaresToFen,
  type DomDocument,
} from '../live/reader';
import type { EngineInfo, SearchResult } from '../sf/uci';
import { createPanel, flashSource, setMoves, type PanelHandles } from './panel';

/** A message from the offscreen engine host (see src/extension/offscreen.ts). */
type EngineReply =
  | { type: 'cc:progress'; id: number; info?: EngineInfo }
  | { type: 'cc:result'; id: number; result: SearchResult }
  | { type: 'cc:failed'; id: number; message?: string };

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

let engineState: 'idle' | 'starting' | 'ready' | 'failed' = 'idle';
/** the search we are waiting for, if any */
let pendingSearch: { id: number; fen: string } | null = null;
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
/** which reader answered, kept so the panel can always say where it read from */
let readingSource = '';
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

/**
 * Asks the extension for the engine host and starts it.
 *
 * A content script lives in the page's world, and MV3 pages cannot construct a
 * Worker from a chrome-extension:// URL. Both the direct attempt and the
 * "inject a wrapper into the page" fallback failed on real sites with
 *
 *   Failed to construct 'Worker': Script at
 *   'chrome-extension://…/wrapper.js' cannot be accessed from origin
 *   'https://donutsurge.com'
 *
 * so the engine now runs in an offscreen document — extension origin, no
 * restriction — and this script talks to it over chrome.runtime messaging.
 */
async function startEngine(): Promise<void> {
  if (engineState === 'starting' || engineState === 'ready') return;
  engineState = 'starting';
  const ui = ensurePanel();
  try {
    const host = (await requestOffscreen()) as { ok?: boolean; error?: string } | undefined;
    if (!host?.ok) throw new Error(host?.error || 'the engine host did not start');
    // Deliberately not waiting for the engine itself here: the first warm-up
    // compiles ~1.5MB of WASM, which takes a moment on a cold start and must not
    // be mistaken for a failure. The first search reports a real engine problem
    // through cc:failed, and the panel shows that.
    engineState = 'ready';
    ui?.setEngine('Stockfish 10 WASM · local, no network');
    ui?.setStatus('watching', 'ok');
    if (requestedFen) analyze(requestedFen);
  } catch (error) {
    engineState = 'failed';
    ui?.setEngineFailed(explainEngineFailure(error));
    ui?.setStatus('no engine', 'bad');
  }
}

/** Turns a messaging failure into something a user can act on. */
function explainEngineFailure(error: unknown): string {
  const text = String(error instanceof Error ? error.message : error);
  if (/receiving end does not exist|Could not establish connection/i.test(text)) {
    return 'the extension was updated — reload this page to reconnect';
  }
  if (/Cannot access|chrome:\/\//i.test(text)) {
    return 'open a normal http(s) page; browser pages do not allow extensions';
  }
  return text;
}

/** message the service worker; resolves to undefined when nothing is listening */
function sendToWorker(message: Record<string, unknown>): Promise<unknown> {
  try {
    const result = chrome.runtime.sendMessage(message) as Promise<unknown> | undefined;
    return Promise.resolve(result).catch(() => undefined);
  } catch {
    return Promise.resolve(undefined);
  }
}

function requestOffscreen(): Promise<unknown> {
  return sendToWorker({ type: 'chesscoach:offscreen' });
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
  if (engineState !== 'ready' || !settings.enabled) return;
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
  if (engineState !== 'ready' || !settings.enabled) return;
  const seq = ++searchSeq;
  const id = seq;
  busy = true;
  queuedFen = '';
  panel?.setStatus('thinking', 'warn');
  pendingSearch = { id, fen };
  try {
    const accepted = await sendToWorker({
      type: 'cc:analyze',
      id,
      fen,
      depth: settings.depth,
      timeMs: settings.timeMs,
      multipv: 3,
    });
    if (!accepted) throw new Error('the engine host is not reachable');
    // the result arrives through onEngineMessage; runSearch only starts it
  } catch (error) {
    if (seq === searchSeq) {
      console.error('[chess coach] could not ask the engine', error);
      panel?.setStatus(explainEngineFailure(error), 'bad');
      pendingSearch = null;
      busy = false;
    }
  }
}

/** Handles a reply from the offscreen engine host. */
function onEngineMessage(message: EngineReply): boolean {
  if (!pendingSearch || message?.id !== pendingSearch.id) return false;

  if (message.type === 'cc:progress') {
    const best = message.info?.lines?.[0];
    if (best) panel?.setThinking({ depth: message.info?.depth ?? 0, score: best.score, mate: best.mate });
    return true;
  }

  const { fen } = pendingSearch;
  const seq = searchSeq;
  pendingSearch = null;

  if (message.type === 'cc:failed') {
    console.error('[chess coach] analysis failed', message.message);
    panel?.setStatus(explainEngineFailure(message.message), 'bad');
  } else if (message.type === 'cc:result') {
    const result = message.result;
    // A search that produced nothing must not be remembered as the answer for
    // this position: it would be repainted forever instead of retried.
    if (!result.best && !result.gameOver) {
      panel?.setStatus('engine did not answer — retrying', 'warn');
      queuedFen = fen;
    } else {
      lastFen = fen;
      lastResult = result;
      paint(result);
    }
  }

  if (seq === searchSeq) {
    busy = false;
    // the board may have moved on while we were thinking
    const next = queuedFen || (panel ? requestedFen : '');
    queuedFen = '';
    if (next && next !== lastFen) analyze(next);
  }
  return true;
}

function paint(result: SearchResult): void {
  if (!panel) return;
  panel.setResult(result);
  panel.setThinking(null);
  panel.setStatus(settings.enabled ? 'watching' : 'paused', settings.enabled ? 'ok' : 'warn');
  const where = readingSource ? ` · ${readingSource}` : '';
  panel.setSource(
    result.gameOver
      ? `game over · ${result.resultText ?? 'no moves'}${where}`
      : `depth ${result.depth} · ${Math.round(result.nps / 1000)}k nps${where}`
  );
}

/* ------------------------------------------------------------------ */
/* board reading                                                       */
/* ------------------------------------------------------------------ */

function readBoard(): void {
  const ui = ensurePanel();
  if (!ui) return;
  // The reader checks both ways up and returns the one that is a real position,
  // so the panel follows a black-at-the-bottom board without being told.
  const reading = readBoardWithOrientation(document as unknown as DomDocument);
  const found = reading.board;
  if (!found) {
    ui.setSource('no board found on this page yet');
    return;
  }
  readingSource = found.source;
  ui.setSource(`reading ${found.source}`);

  const next = found.squares;
  const seenFlipped = reading.orientation === 'black' || guessOrientation(document as unknown as DomDocument) === 'black';

  // first read: seed the tracked game from what is on screen. The DOM rarely
  // says whose turn it is, so start with white and let the panel's turn toggle
  // correct it in one click.
  if (countPieces(squares) === 0 && countPieces(next) > 0) {
    // an unreadable snapshot (half-drawn board) is retried on the next poll
    if (!seedGame(next, turnOverride ?? 'w')) {
      ui.setSource('waiting for a clean board read');
      return;
    }
    flipped = seenFlipped;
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

// toolbar button from the service worker, and results from the engine host
chrome.runtime?.onMessage?.addListener((message: { type?: string }) => {
  if (message?.type === 'chesscoach:toggle') applyEnabled(!settings.enabled);
  else onEngineMessage(message as EngineReply);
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

/**
 * Dumps what is actually on the page, for a human to read.
 *
 * Guessing at a site's markup has failed repeatedly, so this stops guessing: it
 * reports what the reader can see, why it rejected it, and what the candidate
 * elements on the page actually are. Copied from the panel by clicking the
 * source line, so the report reaches the person who can act on it.
 */
function diagnose(): string {
  const out: string[] = [];
  const doc = document;
  const all = doc.querySelectorAll('*');
  out.push(`url: ${location.href}`);
  out.push(`frames: ${window.top === window ? 'top' : 'child'}`);
  out.push(`nodes: ${all.length}`);

  // what the reader made of it
  let read: string;
  try {
    const result = readBoardWithOrientation(doc);
    read = result.board ? `READ ${result.board.source} (${result.orientation})` : 'NOT READ';
  } catch (error) {
    read = `THREW ${(error as Error).message}`;
  }
  out.push(`reader: ${read}`);

  // Text-drawn boards: what glyphs exist, and how big the boxes holding them are
  const glyphCount = (doc.documentElement?.textContent ?? '').match(/[\u2654-\u265F]/g);
  out.push(`glyphs: ${glyphCount ? glyphCount.length : 0}`);

  // The most promising elements: those big enough to be squares, holding little
  // text, and repeated at a similar size. Printed with their real names.
  const candidates: string[] = [];
  for (let i = 0; i < all.length && candidates.length < 14; i++) {
    const el = all[i] as Element;
    const rect = el.getBoundingClientRect();
    if (rect.width < 24 || rect.height < 24) continue;
    if (rect.width > 120 || rect.height > 120) continue;
    if (rect.width / rect.height > 1.6 || rect.height / rect.width > 1.6) continue;
    const text = (el.textContent ?? '').trim();
    if (text.length > 2) continue;
    const glyph = /[\u2654-\u265F]/.test(text) ? (text.match(/[\u2654-\u265F]/) ?? [''])[0] : '';
    candidates.push(
      `${el.tagName.toLowerCase()}.${(el.className || '').toString().slice(0, 40) || '-'}` +
        ` ${Math.round(rect.width)}x${Math.round(rect.height)}` +
        ` at ${Math.round(rect.x)},${Math.round(rect.y)}` +
        (glyph ? ` glyph=U+${glyph.codePointAt(0)!.toString(16).toUpperCase()}` : '')
    );
  }
  out.push(`candidates(${candidates.length}):`);
  out.push(...candidates.map((c) => `  ${c}`));

  // whether any stylesheet loads a chess font, another way of drawing glyphs
  const fonts = Array.from(doc.styleSheets).length;
  out.push(`stylesheets: ${fonts}`);

  return out.join('\n');
}

// Clicking the source line copies a report of what the reader can actually see
// on this page. It is how a page the reader does not understand gets fixed.
window.addEventListener('chesscoach:diagnose' as string, () => {
  const report = diagnose();
  void navigator.clipboard.writeText(report).then(
    () => flashSource('copied — paste it to me'),
    () => console.warn('[chess coach] diagnose:\n' + report)
  );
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

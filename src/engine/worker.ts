// Thin worker wrapper around the engine. The engine runs off the main thread so
// the board never freezes while it searches.

import { SHARED_SEARCHER, type Level, type SearchResult } from './search';
import { Position, legalMoves, moveToSan } from './board';
import { moveToUci } from './types';

let history: string[] = []; // FENs played, for threefold detection

// Stream depth/score updates so the UI can show the engine thinking.
SHARED_SEARCHER.setInfoHandler((info) => {
  (self as unknown as Worker).postMessage({ type: 'info', info });
});

function repetitionCount(fen: string): number {
  const key = fen.split(' ').slice(0, 4).join(' ');
  return history.filter((f) => f.split(' ').slice(0, 4).join(' ') === key).length;
}

self.onmessage = (ev: MessageEvent) => {
  const msg = ev.data as
    | { type: 'analyze'; id: number; fen: string; depth: number; timeMs: number; topN: number; history?: string[] }
    | { type: 'move'; id: number; fen: string; level: Level; history?: string[] }
    | { type: 'legal'; id: number; fen: string };

  if (msg.type === 'legal') {
    const pos = new Position(msg.fen);
    const moves = legalMoves(pos).map((m) => {
      const san = moveToSan(pos, m);
      return { uci: moveToUci(m), san };
    });
    (self as unknown as Worker).postMessage({ id: msg.id, moves });
    return;
  }

  if (msg.history) history = msg.history;

  const started = Date.now();
  let result: SearchResult;
  if (msg.type === 'analyze') {
    result = SHARED_SEARCHER.analyze(msg.fen, { depth: msg.depth, timeMs: msg.timeMs, topN: msg.topN });
  } else {
    result = SHARED_SEARCHER.pickMove(msg.fen, msg.level);
  }

  // The engine's own repetition check only sees the current line, so add the
  // real threefold check from the game history here.
  if (!result.gameOver && result.best && repetitionCount(msg.fen) >= 3) {
    result = { ...result, gameOver: true, resultText: 'Draw — threefold repetition' };
  }

  (self as unknown as Worker).postMessage({
    id: msg.id,
    result,
    elapsed: Date.now() - started,
  });
};

export {};

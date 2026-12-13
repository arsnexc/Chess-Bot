// Outer worker: owns the Stockfish worker and exposes a small JSON protocol to
// the page. Stockfish is itself a worker script, so the page cannot talk to it
// directly from React state without a second layer — this is that layer.

import { UciEngine, type Level } from './uci';

// `self.location` inside a worker points at the worker bundle (a hashed asset),
// not at the page, so the page sends the absolute engine URL in an `init`
// message instead of us guessing a relative path.
let engineUrl: string | null = null;

let engine: UciEngine | null = null;

function getEngine(): UciEngine {
  if (!engine) {
    if (!engineUrl) throw new Error('engine URL not initialised');
    engine = new UciEngine(engineUrl);
    engine.onProgress((info) => {
      (self as unknown as Worker).postMessage({ type: 'info', info });
    });
    engine.init().then(() => {
      (self as unknown as Worker).postMessage({ type: 'ready' });
    });
  }
  return engine;
}

self.onmessage = async (event: MessageEvent) => {
  const msg = event.data as
    | { type: 'init'; engineUrl: string }
    | { type: 'analyze'; id: number; fen: string; depth?: number; timeMs?: number; multipv?: number }
    | { type: 'move'; id: number; fen: string; level: Level }
    | { type: 'recommend'; id: number; fen: string; timeMs?: number }
    | { type: 'legal'; id: number; fen: string }
    | { type: 'skill'; id: number; skill: number };

  if (msg.type === 'init') {
    engineUrl = msg.engineUrl;
    getEngine();
    return;
  }
  // the same worker is also spawned directly by the extension's content script,
  // which passes the engine URL up front instead of via an init message
  const withEngine = msg as { engineUrl?: unknown };
  if (typeof withEngine.engineUrl === 'string') engineUrl = withEngine.engineUrl;

  try {
    const instance = getEngine();
    switch (msg.type) {
      case 'analyze': {
        const result = await instance.analyze(msg.fen, {
          depth: msg.depth,
          timeMs: msg.timeMs,
          multipv: msg.multipv,
        });
        (self as unknown as Worker).postMessage({ id: msg.id, result });
        break;
      }
      case 'move': {
        const result = await instance.play(msg.fen, msg.level);
        (self as unknown as Worker).postMessage({ id: msg.id, result });
        break;
      }
      case 'recommend': {
        const result = await instance.recommend(msg.fen, msg.timeMs);
        (self as unknown as Worker).postMessage({ id: msg.id, result });
        break;
      }
      case 'legal': {
        const moves = instance.legalMoves(msg.fen);
        (self as unknown as Worker).postMessage({ id: msg.id, moves });
        break;
      }
      case 'skill': {
        void msg.skill;
        (self as unknown as Worker).postMessage({ id: msg.id, ok: true });
        break;
      }
      default:
        break;
    }
  } catch (error) {
    (self as unknown as Worker).postMessage({
      id: (msg as { id: number }).id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};

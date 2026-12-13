// Typed wrapper around Stockfish's UCI protocol.
//
// The engine file is a Web Worker script (stockfish.js from the `stockfish.js`
// npm package, GPLv3). It speaks plain UCI text over postMessage, so this class
// translates between that text and the app's SearchResult shape.

import { Chess, type Move as ChessMove } from 'chess.js';

export type Level = 'easy' | 'medium' | 'hard' | 'max';

export interface Line {
  uci: string;
  san: string;
  score: number;
  mate: number | null;
  pv: string[];
}

export interface SearchResult {
  fen: string;
  best: string | null;
  bestSan: string | null;
  score: number;
  mate: number | null;
  depth: number;
  nodes: number;
  nps: number;
  timeMs: number;
  pv: string[];
  pvSan: string[];
  lines: Line[];
  gameOver: boolean;
  resultText: string | null;
}

export interface AnalyzeOptions {
  timeMs?: number;
  depth?: number;
  /** how many candidate moves to report (MultiPV) */
  multipv?: number;
}

export interface EngineInfo {
  depth: number;
  score: number;
  mate: number | null;
  nodes: number;
  nps: number;
  lines: Line[];
  timeMs: number;
}

export const LEVELS: Record<Level, { skill: number; depth: number; timeMs: number; multipv: number }> = {
  easy: { skill: 2, depth: 4, timeMs: 250, multipv: 4 },
  medium: { skill: 8, depth: 8, timeMs: 800, multipv: 4 },
  hard: { skill: 15, depth: 14, timeMs: 1800, multipv: 4 },
  max: { skill: 20, depth: 40, timeMs: 6000, multipv: 1 },
};

type Waiter = { match: (line: string) => boolean; resolve: () => void };

export class UciEngine {
  private worker: Worker;
  private partial: Map<number, Line> = new Map();
  private lastInfo: { depth: number; nodes: number; nps: number } = { depth: 0, nodes: 0, nps: 0 };
  private onInfo: ((info: EngineInfo) => void) | null = null;
  private waiters: Waiter[] = [];
  /** true between `go` and its `bestmove` */
  private searching = false;

  constructor(engineUrl: string) {
    this.worker = new Worker(engineUrl);
    this.worker.onmessage = (event: MessageEvent) => this.handleLine(String(event.data));
  }

  /**
   * The main-thread wrapper, for pages that cannot host a nested worker (a
   * content script on a strict-CSP page, for instance). Stockfish is itself a
   * worker script, so it still needs `engineUrl` to spawn; the wrapper only
   * decodes start/finish frames and forwards the rest as raw UCI text.
   */
  static async fromWrapper(wrapperUrl: string, engineUrl: string, wasmUrl: string, timeoutMs = 30000): Promise<UciEngine> {
    const worker = new Worker(wrapperUrl);
    const engine: UciEngine = Object.create(UciEngine.prototype) as UciEngine;
    const state = engine as unknown as {
      worker: Worker;
      partial: Map<number, Line>;
      lastInfo: { depth: number; nodes: number; nps: number };
      onInfo: ((info: EngineInfo) => void) | null;
      waiters: Waiter[];
      searching: boolean;
    };
    state.worker = worker;
    state.partial = new Map();
    state.lastInfo = { depth: 0, nodes: 0, nps: 0 };
    state.onInfo = null;
    state.waiters = [];
    state.searching = false;

    return new Promise<UciEngine>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('engine did not start')), timeoutMs);
      worker.onmessage = (event: MessageEvent) => {
        const raw = event.data;
        if (typeof raw === 'object' && raw && 'ccFrame' in raw) {
          const frame = raw as { ccFrame: string; message?: string };
          if (frame.ccFrame === 'error') {
            clearTimeout(timer);
            reject(new Error(frame.message ?? 'engine failed'));
          } else {
            clearTimeout(timer);
            resolve(engine);
          }
          return;
        }
        engine.handleLine(String(raw));
      };
      worker.onerror = (event) => {
        clearTimeout(timer);
        reject(new Error(String((event as ErrorEvent).message ?? 'engine crashed')));
      };
      worker.postMessage({ ccStart: engineUrl, wasmUrl });
    });
  }

  onProgress(callback: ((info: EngineInfo) => void) | null): void {
    this.onInfo = callback;
  }

  /** Resolves the next time a line matching `match` arrives (or after `timeoutMs`). */
  private waitFor(match: (line: string) => boolean, timeoutMs: number): Promise<void> {
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.waiters = this.waiters.filter((waiter) => waiter.resolve !== finish);
        resolve();
      };
      const finish = done;
      const timer = setTimeout(done, timeoutMs);
      this.waiters.push({ match, resolve: finish });
    });
  }

  /** UCI handshake: `uci`, wait for `uciok`, then set the options we rely on. */
  async init(): Promise<void> {
    const uciok = this.waitFor((line) => line === 'uciok', 20000);
    this.send('uci');
    await uciok;
    // NOTE: this WASM build is single-threaded and hangs if `Threads` is set,
    // even to its own default, so only Hash/MultiPV are configured.
    this.send('setoption name Hash value 32');
    this.send('setoption name MultiPV value 4');
    const readyok = this.waitFor((line) => line === 'readyok', 20000);
    this.send('isready');
    await readyok;
    this.send('ucinewgame');
  }

  send(command: string): void {
    this.worker.postMessage(command);
  }

  handleLine(line: string): void {
    if (line.startsWith('bestmove')) this.searching = false;
    if (this.waiters.length) {
      const fired = this.waiters.filter((waiter) => waiter.match(line));
      if (fired.length) {
        this.waiters = this.waiters.filter((waiter) => !fired.includes(waiter));
        for (const waiter of fired) waiter.resolve();
      }
    }
    if (line.startsWith('info') && line.includes('score')) this.parseInfo(line);
  }

  private parseInfo(line: string): void {
    const tokens = line.split(/\s+/);
    const read = (name: string): string | null => {
      const index = tokens.indexOf(name);
      return index >= 0 && index + 1 < tokens.length ? tokens[index + 1] : null;
    };
    const depth = parseInt(read('depth') ?? '0', 10);
    const multipv = parseInt(read('multipv') ?? '1', 10);
    const nodes = parseInt(read('nodes') ?? '0', 10);
    const nps = parseInt(read('nps') ?? '0', 10);
    const time = parseInt(read('time') ?? '0', 10);
    const scoreIndex = tokens.indexOf('score');
    let score = 0;
    let mate: number | null = null;
    if (scoreIndex >= 0) {
      const kind = tokens[scoreIndex + 1];
      const value = parseInt(tokens[scoreIndex + 2] ?? '0', 10);
      if (kind === 'cp') score = value;
      else if (kind === 'mate') {
        mate = value;
        score = value > 0 ? 30000 - value * 10 : -30000 - value * 10;
      }
    }
    const pvIndex = tokens.indexOf('pv');
    const pvUci = pvIndex >= 0 ? tokens.slice(pvIndex + 1).filter((t) => /^[a-h][1-8][a-h][1-8][nbrq]?$/.test(t)) : [];

    const entry: Line = {
      uci: pvUci[0] ?? '',
      san: '',
      score,
      mate,
      pv: pvUci,
    };
    this.partial.set(multipv, entry);
    this.lastInfo = { depth, nodes, nps };

    if (this.onInfo && depth > 0) {
      const ranked = [...this.partial.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, value]) => value)
        .filter((value) => value.uci);
      this.onInfo({ depth, score, mate, nodes, nps, lines: ranked, timeMs: time });
    }
  }

  /** Interrupts a running search so the next one starts from a clean slate. */
  private async stop(): Promise<void> {
    if (!this.searching) return;
    const bestmove = this.waitFor((line) => line.startsWith('bestmove'), 3000);
    this.send('stop');
    await bestmove;
    this.searching = false;
  }

  private sanLine(fen: string, pvUci: string[], max = 12): string[] {
    const game = new Chess(fen);
    const out: string[] = [];
    for (const uci of pvUci.slice(0, max)) {
      try {
        const move = game.move({
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          promotion: uci.length > 4 ? uci[4] : undefined,
        });
        if (!move) break;
        out.push(move.san);
      } catch {
        break;
      }
    }
    return out;
  }

  /** Frees the engine; safe to call twice. */
  destroy(): void {
    this.worker.terminate();
  }

  /** True when the position itself is already decided. */
  static gameOver(fen: string): string | null {
    const game = new Chess(fen);
    if (game.isCheckmate()) return 'Checkmate';
    if (game.isStalemate()) return 'Stalemate';
    if (game.isInsufficientMaterial()) return 'Draw — insufficient material';
    if (game.isThreefoldRepetition()) return 'Draw — threefold repetition';
    if (game.isDraw()) return 'Draw';
    return null;
  }

  async analyze(fen: string, options: AnalyzeOptions = {}): Promise<SearchResult> {
    const gameOver = UciEngine.gameOver(fen);
    const blank: SearchResult = {
      fen,
      best: null,
      bestSan: null,
      score: 0,
      mate: null,
      depth: 0,
      nodes: 0,
      nps: 0,
      timeMs: 0,
      pv: [],
      pvSan: [],
      lines: [],
      gameOver: gameOver !== null,
      resultText: gameOver,
    };
    if (gameOver) return blank;

    const timeMs = options.timeMs ?? 2000;
    const depth = options.depth ?? 30;
    const multipv = options.multipv ?? 3;

    await this.stop();
    this.partial.clear();

    this.send('setoption name MultiPV value ' + multipv);
    this.send('ucinewgame');
    this.send(`position fen ${fen}`);
    const started = performance.now();

    const bestmove = this.waitFor((line) => line.startsWith('bestmove'), timeMs + 4000);
    this.searching = true;
    this.send(`go depth ${depth} movetime ${timeMs}`);
    await bestmove;

    const elapsed = Math.round(performance.now() - started);
    const raw = [...this.partial.entries()].sort((a, b) => a[0] - b[0]).map(([, line]) => line);
    const lines: Line[] = raw
      .filter((line) => line.uci)
      .map((line) => {
        const sanPv = this.sanLine(fen, line.pv);
        return {
          uci: line.uci,
          san: sanPv[0] ?? line.uci,
          score: line.score,
          mate: line.mate,
          pv: sanPv.length ? sanPv : [line.uci],
        };
      })
      .sort((a, b) => b.score - a.score);

    const best = lines[0];
    this.partial.clear();
    this.searching = false;

    return {
      fen,
      best: best?.uci ?? null,
      bestSan: best?.san ?? null,
      score: best?.score ?? 0,
      mate: best?.mate ?? null,
      depth: this.lastInfo?.depth ?? 0,
      nodes: this.lastInfo?.nodes ?? 0,
      nps: this.lastInfo?.nps ?? 0,
      timeMs: elapsed,
      pv: best?.pv ?? [],
      pvSan: best?.pv ?? [],
      lines,
      gameOver: false,
      resultText: null,
    };
  }

  /** Plays a move for the bot at the requested strength. */
  async play(fen: string, level: Level): Promise<SearchResult & { move: string | null }> {
    const config = LEVELS[level];
    this.send(`setoption name Skill Level value ${config.skill}`);
    const result = await this.analyze(fen, {
      timeMs: config.timeMs,
      depth: config.depth,
      multipv: config.multipv,
    });
    return { ...result, move: result.best };
  }

  /** Engine move for watch mode: fast, single recommendation. */
  async recommend(fen: string, timeMs = 600): Promise<SearchResult> {
    this.send('setoption name Skill Level value 20');
    return this.analyze(fen, { timeMs, depth: 18, multipv: 3 });
  }

  terminate(): void {
    this.worker.terminate();
  }

  legalMoves(fen: string): { uci: string; san: string }[] {
    const game = new Chess(fen);
    return game.moves({ verbose: true }).map((move: ChessMove) => ({
      uci: `${move.from}${move.to}${move.promotion ?? ''}`,
      san: move.san,
    }));
  }

  moveToSan(fen: string, uci: string): string | null {
    const game = new Chess(fen);
    try {
      const move = game.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci.length > 4 ? uci[4] : undefined,
      });
      return move?.san ?? null;
    } catch {
      return null;
    }
  }
}

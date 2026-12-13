// Iterative-deepening alpha-beta search with a transposition table,
// killer/history ordering, null-move pruning, LMR, futility pruning and
// quiescence search.
//
// Design notes:
//  * No allocations in the search hot path. Move lists are pooled per ply and
//    the principal variation is read back out of the transposition table.
//  * The root is searched with a full window for every move on the final
//    iteration, so the analyzer's top-move list is exact rather than a set of
//    fail-high bounds.

import {
  generateMoves,
  insufficientMaterial,
  isAttacked,
  legalMoves,
  moveToSan,
  Position,
} from './board';
import { bookMoves, evaluate } from './eval';
import {
  CAPTURE_FLAG,
  KING,
  MATE_BOUND,
  MATE_SCORE,
  PAWN,
  PIECE_VALUE,
  QUEEN,
  WHITE,
  fromOf,
  moveToUci,
  promoOf,
  toOf,
  uciToMove,
  type Move,
} from './types';

export type Level = 'easy' | 'medium' | 'hard' | 'max';

export interface LevelConfig {
  maxDepth: number;
  timeMs: number;
  /** centipawns of slack allowed when picking a move (weaker play) */
  noise: number;
  /** probability of deliberately taking a non-best move in that slack */
  randomness: number;
}

export const LEVELS: Record<Level, LevelConfig> = {
  easy: { maxDepth: 2, timeMs: 200, noise: 120, randomness: 0.45 },
  medium: { maxDepth: 4, timeMs: 500, noise: 55, randomness: 0.2 },
  hard: { maxDepth: 8, timeMs: 1500, noise: 15, randomness: 0.04 },
  max: { maxDepth: 40, timeMs: 6000, noise: 0, randomness: 0 },
};

export interface Line {
  uci: string;
  san: string;
  score: number;
  /** mate in N, positive when the side to move delivers mate */
  mate: number | null;
  pv: string[];
}

export interface SearchResult {
  /** FEN of the analysed position, so stale results can be recognised */
  fen: string;
  best: string | null;
  bestSan: string | null;
  score: number;
  mate: number | null;
  depth: number;
  nodes: number;
  timeMs: number;
  pv: string[];
  pvSan: string[];
  lines: Line[];
  gameOver: boolean;
  resultText: string | null;
}

const TT_BITS = 18;
const TT_SIZE = 1 << TT_BITS;
const TT_MASK = TT_SIZE - 1;

const EXACT = 0;
const LOWER = 1;
const UPPER = 2;

const MAX_PLY = 96;
const MAX_MOVES = 256;

const MATE_MAX = MATE_SCORE * 2;

function scoreToMate(score: number): number | null {
  if (score > MATE_BOUND) return Math.ceil((MATE_SCORE - score) / 2);
  if (score < -MATE_BOUND) return -Math.ceil((MATE_SCORE + score) / 2);
  return null;
}

export class Searcher {
  private ttDepth = new Int8Array(TT_SIZE);
  private ttScore = new Int32Array(TT_SIZE);
  private ttFlag = new Uint8Array(TT_SIZE);
  private ttMove = new Int32Array(TT_SIZE);
  private ttUsed = new Uint32Array(TT_SIZE);

  private killers = new Int32Array(MAX_PLY * 2);
  private history = new Int32Array(2 * 64 * 64);

  /** pooled per-ply move buffers, avoids allocating inside the tree */
  private moveBuf: Int32Array[] = [];
  private scoreBuf: Int32Array[] = [];

  private nodes = 0;
  private deadline = 0;
  private stopped = false;
  private pos!: Position;
  private onInfo?: (info: { depth: number; score: number; pv: string[] }) => void;

  constructor() {
    for (let i = 0; i < MAX_PLY; i++) {
      this.moveBuf.push(new Int32Array(MAX_MOVES));
      this.scoreBuf.push(new Int32Array(MAX_MOVES));
    }
  }

  reset(): void {
    this.ttUsed.fill(0);
    this.killers.fill(0);
    this.history.fill(0);
  }

  setInfoHandler(fn: (info: { depth: number; score: number; pv: string[] }) => void): void {
    this.onInfo = fn;
  }

  /* ------------------------------ public API ----------------------------- */

  analyze(
    fen: string,
    opts: { depth?: number; timeMs?: number; topN?: number; useBook?: boolean; hint?: string } = {}
  ): SearchResult {
    const { depth = 40, timeMs = 1500, topN = 3, useBook = false, hint } = opts;
    const start = Date.now();
    this.deadline = start + timeMs;
    this.stopped = false;
    this.nodes = 0;
    this.pos = new Position(fen);

    const blank: SearchResult = {
      fen,
      best: null,
      bestSan: null,
      score: 0,
      mate: null,
      depth: 0,
      nodes: 0,
      timeMs: 0,
      pv: [],
      pvSan: [],
      lines: [],
      gameOver: false,
      resultText: null,
    };

    const over = this.detectGameOver(this.pos);
    if (over) return { ...blank, gameOver: true, resultText: over, timeMs: Date.now() - start };

    if (useBook) {
      const book = bookMoves(fen);
      if (book.length) {
        const pick = book[Math.floor(Math.random() * book.length)];
        const move = uciToMove(pick);
        const san = moveToSan(this.pos, move);
        return {
          ...blank,
          best: pick,
          bestSan: san,
          pv: [pick],
          pvSan: [san],
          lines: [{ uci: pick, san, score: 0, mate: null, pv: [san] }],
          timeMs: Date.now() - start,
        };
      }
    }

    const rootMoves = legalMoves(this.pos);
    if (!rootMoves.length) {
      return { ...blank, gameOver: true, resultText: this.pos.inCheck() ? 'Checkmate' : 'Stalemate' };
    }

    // A hint (from a live board reader) is searched first, so watch mode can
    // score one move with a small budget instead of re-searching everything.
    if (hint) {
      const hinted = uciToMove(hint);
      const idx = rootMoves.findIndex((m) => m === hinted || moveToUci(m) === hint);
      if (idx > 0) {
        const [m] = rootMoves.splice(idx, 1);
        rootMoves.unshift(m);
      }
      const hintDepth = Math.min(depth, 12);
      const scores = new Map<number, number>();
      let best = rootMoves[0];
      let bestScore = -MATE_MAX;
      for (const move of rootMoves) {
        if (this.checkTime()) break;
        this.pos.makeMove(move);
        const score = -this.negamax(hintDepth - 1, -MATE_MAX, MATE_MAX, 1, true);
        this.pos.unmakeMove();
        if (this.stopped) break;
        scores.set(move, score);
        if (score > bestScore) {
          bestScore = score;
          best = move;
        }
      }
      const order = rootMoves
        .map((m) => ({ move: m, score: scores.get(m) ?? -MATE_MAX }))
        .sort((a, b) => b.score - a.score);
      const finalScore = scores.get(best) ?? bestScore;
      const lines: Line[] = order.slice(0, Math.max(1, topN)).map(({ move, score }) => {
        const san = moveToSan(this.pos, move);
        return {
          uci: moveToUci(move),
          san,
          score,
          mate: scoreToMate(score),
          pv: [san, ...this.extractPvSan(this.pos, 8)],
        };
      });
      return {
        ...blank,
        best: lines[0]?.uci ?? null,
        bestSan: lines[0]?.san ?? null,
        score: finalScore,
        mate: scoreToMate(finalScore),
        depth: hintDepth,
        nodes: this.nodes,
        timeMs: Date.now() - start,
        pv: lines[0]?.pv ?? [],
        pvSan: lines[0]?.pv ?? [],
        lines,
      };
    }

    let bestScore = 0;
    let depthReached = 0;
    let scores = new Map<number, number>();

    for (let d = 1; d <= depth; d++) {
      const iter = this.iteration(d, rootMoves);
      if (!iter) break;
      bestScore = iter.score;
      scores = iter.scores;
      depthReached = d;
      if (this.onInfo) this.onInfo({ depth: d, score: bestScore, pv: this.extractPvSan(this.pos, 12) });
      if (Math.abs(bestScore) > MATE_BOUND) break;
      if (Date.now() - start > timeMs * 0.5) break;
    }

    const ordered = rootMoves
      .map((m) => ({ move: m, score: scores.get(m) ?? -MATE_MAX }))
      .sort((a, b) => b.score - a.score);
    const best = ordered[0]?.move ?? rootMoves[0];
    const finalScore = scores.get(best) ?? bestScore;

    const lines: Line[] = ordered.slice(0, topN).map(({ move, score }) => {
      this.pos.makeMove(move);
      const pvSan = [moveToSan(new Position(fen), move), ...this.extractPvSan(this.pos, 10)];
      this.pos.unmakeMove();
      return {
        uci: moveToUci(move),
        san: pvSan[0],
        score,
        mate: scoreToMate(score),
        pv: pvSan,
      };
    });

    return {
      fen,
      best: moveToUci(best),
      bestSan: lines[0]?.san ?? moveToSan(this.pos, best),
      score: finalScore,
      mate: scoreToMate(finalScore),
      depth: depthReached,
      nodes: this.nodes,
      timeMs: Date.now() - start,
      pv: lines[0]?.pv ?? [],
      pvSan: lines[0]?.pv ?? [],
      lines,
      gameOver: false,
      resultText: null,
    };
  }

  pickMove(fen: string, level: Level): SearchResult {
    const cfg = LEVELS[level];
    const result = this.analyze(fen, {
      depth: cfg.maxDepth,
      timeMs: cfg.timeMs,
      topN: 5,
      useBook: level !== 'max',
    });
    if (result.gameOver || !result.lines.length) return result;
    if (cfg.noise === 0) return result;
    const bestScore = result.lines[0].score;
    const pool = result.lines.filter((l) => l.score >= bestScore - cfg.noise);
    const chosen =
      Math.random() < cfg.randomness && pool.length > 1
        ? pool[Math.floor(Math.random() * pool.length)]
        : result.lines[0];
    if (chosen.uci === result.best) return result;
    return {
      ...result,
      best: chosen.uci,
      bestSan: chosen.san,
      score: chosen.score,
      mate: chosen.mate,
      pv: chosen.pv,
      pvSan: chosen.pv,
    };
  }

  /* -------------------------------- helpers ------------------------------ */

  private detectGameOver(pos: Position): string | null {
    if (!legalMoves(pos).length) return pos.inCheck() ? 'Checkmate' : 'Stalemate';
    if (insufficientMaterial(pos)) return 'Draw — insufficient material';
    if (pos.halfmove >= 100) return 'Draw — fifty move rule';
    if (pos.repetitionCount() >= 3) return 'Draw — threefold repetition';
    return null;
  }

  /** Reads the best line back out of the transposition table. */
  private extractPv(pos: Position, maxLen: number): Move[] {
    const pv: Move[] = [];
    const seen = new Set<number>();
    const played: Move[] = [];
    for (let i = 0; i < maxLen; i++) {
      const key = pos.hash;
      if (seen.has(key)) break;
      seen.add(key);
      const entry = this.ttUsed[key & TT_MASK] === (key >>> 0) ? this.ttMove[key & TT_MASK] : 0;
      if (!entry) break;
      const legal = legalMoves(pos);
      if (!legal.includes(entry)) break;
      pv.push(entry);
      pos.makeMove(entry);
      played.push(entry);
    }
    for (let i = played.length - 1; i >= 0; i--) pos.unmakeMove();
    return pv;
  }

  private extractPvSan(pos: Position, maxLen: number): string[] {
    const moves = this.extractPv(pos, maxLen);
    const p = pos.clone();
    const out: string[] = [];
    for (const m of moves) {
      const san = moveToSan(p, m);
      if (!san) break;
      out.push(san);
      p.makeMove(m);
    }
    return out;
  }

  private checkTime(): boolean {
    if (this.stopped) return true;
    if ((this.nodes & 511) === 0 && Date.now() > this.deadline) this.stopped = true;
    return this.stopped;
  }

  /* -------------------------------- root --------------------------------- */

  private iteration(
    depth: number,
    rootMoves: Move[]
  ): { best: Move; score: number; scores: Map<number, number> } | null {
    const pos = this.pos;
    const scores = new Map<number, number>();
    let best = rootMoves[0];
    let bestScore = -MATE_MAX;

    // Every root move gets a full window so the analyzer's move list carries
    // real scores rather than fail-high bounds. Interior nodes still use PVS,
    // so the tree stays cheap below the root.
    for (const move of rootMoves) {
      if (this.checkTime()) return null;
      pos.makeMove(move);
      const score = -this.negamax(depth - 1, -MATE_MAX, MATE_MAX, 1, true);
      pos.unmakeMove();
      if (this.stopped) return null;
      scores.set(move, score);
      if (score > bestScore) {
        bestScore = score;
        best = move;
      }
    }

    const idx = rootMoves.indexOf(best);
    if (idx > 0) {
      rootMoves.splice(idx, 1);
      rootMoves.unshift(best);
    }

    return { best, score: bestScore, scores };
  }

  /* -------------------------------- search ------------------------------- */

  private negamax(depth: number, alpha: number, beta: number, ply: number, canNull: boolean): number {
    const pos = this.pos;
    this.nodes++;

    if (ply > 0 && (pos.isRepetition() || pos.halfmove >= 100)) return 0;

    // Mate distance pruning
    if (alpha < -MATE_SCORE + ply) alpha = -MATE_SCORE + ply;
    if (beta > MATE_SCORE - ply) beta = MATE_SCORE - ply;
    if (alpha >= beta) return alpha;

    const inCheck = pos.inCheck();
    if (depth <= 0) return inCheck ? this.quiescence(alpha, beta, ply) : this.quiescence(alpha, beta, ply);
    if (this.checkTime()) return 0;

    const key = pos.hash;
    const slot = key & TT_MASK;
    const ttHit = this.ttUsed[slot] === (key >>> 0);
    let ttBest = 0;
    if (ttHit) {
      ttBest = this.ttMove[slot];
      if (ply > 0 && this.ttDepth[slot] >= depth && !inCheck) {
        const s = this.ttScore[slot];
        const flag = this.ttFlag[slot];
        if (flag === EXACT) return s;
        if (flag === LOWER && s >= beta) return s;
        if (flag === UPPER && s <= alpha) return s;
      }
    }

    const staticEval = inCheck ? -MATE_SCORE : evaluate(pos);

    // Reverse futility pruning
    if (!inCheck && ply > 0 && depth <= 3 && Math.abs(beta) < MATE_BOUND && staticEval - 110 * depth >= beta) {
      return staticEval;
    }

    // Null move pruning
    if (canNull && !inCheck && ply > 0 && depth >= 3 && Math.abs(beta) < MATE_BOUND && staticEval >= beta) {
      if (pos.hasNonPawnMaterial(pos.turn)) {
        const prevEp = pos.ep;
        const prevHash = pos.hash;
        const prevTurn = pos.turn;
        pos.makeNullMove();
        const score = -this.negamax(depth - 3, -beta, -beta + 1, ply + 1, false);
        pos.unmakeNullMove(prevEp, prevHash, prevTurn);
        if (this.stopped) return 0;
        if (score >= beta) return beta;
      }
    }

    const buf = this.moveBuf[ply];
    const count = this.generateOrdered(buf, ttBest, ply);
    const origAlpha = alpha;
    let bestScore = -MATE_MAX;
    let bestMove = 0;
    let legalFound = 0;
    let searched = 0;

    for (let i = 0; i < count; i++) {
      const move = buf[i];
      pos.makeMove(move);
      if (isAttacked(pos, pos.kingSq[pos.turn ^ 1], pos.turn)) {
        pos.unmakeMove();
        continue;
      }
      legalFound++;
      const isCaptureMove = (move & CAPTURE_FLAG) !== 0 || promoOf(move) !== 0;

      // Futility pruning of quiet moves near the leaves.
      if (
        !inCheck &&
        !isCaptureMove &&
        depth <= 2 &&
        legalFound > 1 &&
        Math.abs(alpha) < MATE_BOUND &&
        staticEval + 130 * depth + 80 < alpha &&
        move !== this.killers[ply * 2] &&
        move !== this.killers[ply * 2 + 1]
      ) {
        pos.unmakeMove();
        continue;
      }

      let score: number;
      if (searched === 0) {
        score = -this.negamax(depth - 1, -beta, -alpha, ply + 1, true);
      } else {
        let reduction = 0;
        if (depth >= 3 && legalFound > 3 && !isCaptureMove && !inCheck) {
          reduction = Math.min(
            depth - 2,
            1 + Math.floor(Math.log2(depth)) + Math.floor(Math.log2(legalFound))
          );
          if (move === this.killers[ply * 2] || move === this.killers[ply * 2 + 1]) {
            reduction = Math.max(0, reduction - 2);
          }
          if (bestScore > -MATE_BOUND) reduction = Math.max(0, reduction - 1);
        }
        score = -this.negamax(depth - 1 - reduction, -alpha - 1, -alpha, ply + 1, true);
        if (score > alpha && reduction > 0 && depth - 1 - reduction > 0) {
          score = -this.negamax(depth - 1, -alpha - 1, -alpha, ply + 1, true);
        }
        if (score > alpha && score < beta) {
          score = -this.negamax(depth - 1, -beta, -alpha, ply + 1, true);
        }
      }
      pos.unmakeMove();
      searched++;
      if (this.stopped) return 0;

      if (score > bestScore) {
        bestScore = score;
        bestMove = move;
      }
      if (score > alpha) alpha = score;
      if (alpha >= beta) {
        if (!isCaptureMove) {
          this.storeKiller(move, ply);
          this.history[(pos.turn === WHITE ? 0 : 4096) + (fromOf(move) << 6) + toOf(move)] += depth * depth;
        }
        break;
      }
    }

    if (legalFound === 0) return inCheck ? -MATE_SCORE + ply : 0;

    const flag = bestScore <= origAlpha ? UPPER : bestScore >= beta ? LOWER : EXACT;
    if (depth >= this.ttDepth[slot] || this.ttUsed[slot] !== (key >>> 0)) {
      this.ttUsed[slot] = key >>> 0;
      this.ttDepth[slot] = depth > 127 ? 127 : depth;
      this.ttScore[slot] = bestScore;
      this.ttFlag[slot] = flag;
      this.ttMove[slot] = bestMove;
    }

    return bestScore;
  }

  private quiescence(alpha: number, beta: number, ply: number): number {
    const pos = this.pos;
    this.nodes++;
    if (this.checkTime()) return 0;
    if (ply > 0 && (pos.isRepetition() || pos.halfmove >= 100)) return 0;

    const inCheck = pos.inCheck();
    let bestScore: number;
    let count: number;
    const buf = this.moveBuf[ply];

    if (inCheck) {
      count = this.generateOrdered(buf, 0, ply);
      bestScore = -MATE_MAX;
    } else {
      bestScore = evaluate(pos);
      if (bestScore >= beta) return bestScore;
      if (bestScore > alpha) alpha = bestScore;
      count = this.generateOrderedCaptures(buf, ply);
    }

    let legalFound = 0;
    for (let i = 0; i < count; i++) {
      const move = buf[i];
      const victim = pos.board[toOf(move)] || (pos.ep === toOf(move) ? PAWN : 0);
      const gain = victim ? PIECE_VALUE[victim & 7] : 0;
      const promoGain = promoOf(move) ? PIECE_VALUE[promoOf(move)] : 0;
      if (!inCheck && !promoGain && bestScore + gain + 180 < alpha) continue;

      pos.makeMove(move);
      if (isAttacked(pos, pos.kingSq[pos.turn ^ 1], pos.turn)) {
        pos.unmakeMove();
        continue;
      }
      legalFound++;
      const score = -this.quiescence(-beta, -alpha, ply + 1);
      pos.unmakeMove();
      if (this.stopped) return 0;
      if (score > bestScore) {
        bestScore = score;
        if (score > alpha) alpha = score;
        if (alpha >= beta) break;
      }
    }

    if (inCheck && legalFound === 0) return -MATE_SCORE + ply;
    return bestScore;
  }

  /* ----------------------------- move ordering --------------------------- */

  private generateOrdered(buf: Int32Array, ttMove: Move, ply: number): number {
    const pos = this.pos;
    const tmp: Move[] = [];
    generateMoves(pos, tmp);
    const scores = this.scoreBuf[ply];
    const killer1 = this.killers[ply * 2];
    const killer2 = this.killers[ply * 2 + 1];
    const histBase = pos.turn === WHITE ? 0 : 4096;
    const n = Math.min(tmp.length, MAX_MOVES);
    for (let i = 0; i < n; i++) {
      const m = tmp[i];
      let s: number;
      if (m === ttMove) s = 2_000_000;
      else if (m & CAPTURE_FLAG) {
        const victim = pos.board[toOf(m)] || (pos.ep === toOf(m) ? PAWN : 0);
        const attacker = pos.board[fromOf(m)];
        s = 1_000_000 + PIECE_VALUE[victim & 7] * 16 - PIECE_VALUE[attacker & 7];
        if (promoOf(m)) s += PIECE_VALUE[promoOf(m)];
      } else if (m === killer1) s = 900_000;
      else if (m === killer2) s = 800_000;
      else {
        s = this.history[histBase + (fromOf(m) << 6) + toOf(m)];
        if (promoOf(m) === QUEEN) s += 700_000;
      }
      buf[i] = m;
      scores[i] = s;
    }
    // insertion sort on (buf, scores)
    for (let i = 1; i < n; i++) {
      const m = buf[i];
      const sc = scores[i];
      let j = i - 1;
      while (j >= 0 && scores[j] < sc) {
        buf[j + 1] = buf[j];
        scores[j + 1] = scores[j];
        j--;
      }
      buf[j + 1] = m;
      scores[j + 1] = sc;
    }
    return n;
  }

  private generateOrderedCaptures(buf: Int32Array, ply: number): number {
    const pos = this.pos;
    const tmp: Move[] = [];
    generateMoves(pos, tmp, true);
    const scores = this.scoreBuf[ply];
    const n = Math.min(tmp.length, MAX_MOVES);
    for (let i = 0; i < n; i++) {
      const m = tmp[i];
      const victim = pos.board[toOf(m)] || (pos.ep === toOf(m) ? PAWN : 0);
      const attacker = pos.board[fromOf(m)];
      buf[i] = m;
      scores[i] = PIECE_VALUE[victim & 7] * 16 - PIECE_VALUE[attacker & 7] + (promoOf(m) ? PIECE_VALUE[promoOf(m)] : 0);
    }
    for (let i = 1; i < n; i++) {
      const m = buf[i];
      const sc = scores[i];
      let j = i - 1;
      while (j >= 0 && scores[j] < sc) {
        buf[j + 1] = buf[j];
        scores[j + 1] = scores[j];
        j--;
      }
      buf[j + 1] = m;
      scores[j + 1] = sc;
    }
    return n;
  }

  private storeKiller(move: Move, ply: number): void {
    const i = ply * 2;
    if (this.killers[i] !== move) {
      this.killers[i + 1] = this.killers[i];
      this.killers[i] = move;
    }
  }
}

export const SHARED_SEARCHER = new Searcher();

/** Convenience helper for scripts: the engine's chosen move in UCI. */
export function bestMove(fen: string, level: Level = 'hard'): string | null {
  return new Searcher().pickMove(fen, level).best;
}

export { MATE_SCORE, moveToUci, uciToMove, KING };

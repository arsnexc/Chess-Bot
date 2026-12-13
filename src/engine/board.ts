// Board representation, move generation, make/unmake, FEN and hashing.
// Everything here is dependency free and works in a Web Worker.

import {
  BISHOP,
  BLACK,
  CASTLE_FLAG,
  CAPTURE_FLAG,
  DOUBLE_FLAG,
  EP_FLAG,
  KING,
  KNIGHT,
  PAWN,
  QUEEN,
  ROOK,
  WHITE,
  codeOf,
  colorOf,
  fromOf,
  mk,
  promoOf,
  toOf,
  type Move,
} from './types';

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

/* ------------------------------------------------------------------ */
/* Zobrist keys                                                        */
/* ------------------------------------------------------------------ */

const rng = (() => {
  let s = 0x2f6e2b1;
  return () => {
    s ^= s << 13;
    s |= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s |= 0;
    return s;
  };
})();

const PIECE_KEYS = new Int32Array(12 * 64);
for (let i = 0; i < PIECE_KEYS.length; i++) PIECE_KEYS[i] = rng();
const SIDE_KEY = rng();
const CASTLE_KEYS = new Int32Array(16);
for (let i = 0; i < 16; i++) CASTLE_KEYS[i] = rng();
const EP_KEYS = new Int32Array(8);
for (let i = 0; i < 8; i++) EP_KEYS[i] = rng();

export const pieceKey = (code: number, sq: number): number =>
  PIECE_KEYS[((colorOf(code) * 6 + (code & 7) - 1) << 6) + sq];

/* ------------------------------------------------------------------ */
/* Direction tables                                                    */
/* ------------------------------------------------------------------ */

const KNIGHT_DELTAS = [
  [1, 2],
  [2, 1],
  [2, -1],
  [1, -2],
  [-1, -2],
  [-2, -1],
  [-2, 1],
  [-1, 2],
];
const KING_DELTAS = [
  [0, 1],
  [1, 1],
  [1, 0],
  [1, -1],
  [0, -1],
  [-1, -1],
  [-1, 0],
  [-1, 1],
];
const BISHOP_DELTAS = [
  [1, 1],
  [1, -1],
  [-1, -1],
  [-1, 1],
];
const ROOK_DELTAS = [
  [0, 1],
  [1, 0],
  [0, -1],
  [-1, 0],
];

const CASTLING_MASK = new Uint8Array(64).fill(15);
CASTLING_MASK[0] = 15 & ~2; // a1 -> white queenside
CASTLING_MASK[4] = 15 & ~3; // e1 -> both white
CASTLING_MASK[7] = 15 & ~1; // h1 -> white kingside
CASTLING_MASK[56] = 15 & ~8; // a8 -> black queenside
CASTLING_MASK[60] = 15 & ~12; // e8 -> both black
CASTLING_MASK[63] = 15 & ~4; // h8 -> black kingside

/* Precomputed offset tables: for each square, the destination squares and
   whether stepping further in that direction leaves the board. */

function buildStepTable(deltas: number[][], sliding: boolean): number[][] {
  const table: number[][] = [];
  for (let sq = 0; sq < 64; sq++) {
    const f = sq & 7;
    const r = sq >> 3;
    const list: number[] = [];
    for (const [df, dr] of deltas) {
      let nf = f + df;
      let nr = r + dr;
      while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
        list.push(nr * 8 + nf);
        if (!sliding) break;
        nf += df;
        nr += dr;
      }
      if (sliding) list.push(-1); // sentinel: end of this ray
    }
    table.push(list);
  }
  return table;
}

const KNIGHT_TARGETS = buildStepTable(KNIGHT_DELTAS, false);
const KING_TARGETS = buildStepTable(KING_DELTAS, false);
const BISHOP_RAYS = buildStepTable(BISHOP_DELTAS, true);
const ROOK_RAYS = buildStepTable(ROOK_DELTAS, true);

const PAWN_CAP_WHITE = buildStepTable(
  [
    [-1, 1],
    [1, 1],
  ],
  false
);
const PAWN_CAP_BLACK = buildStepTable(
  [
    [-1, -1],
    [1, -1],
  ],
  false
);

const WP = codeOf(WHITE, PAWN);
const WN = codeOf(WHITE, KNIGHT);
const WB = codeOf(WHITE, BISHOP);
const WR = codeOf(WHITE, ROOK);
const WQ = codeOf(WHITE, QUEEN);
const WK = codeOf(WHITE, KING);
const BP = codeOf(BLACK, PAWN);
const BN = codeOf(BLACK, KNIGHT);
const BB = codeOf(BLACK, BISHOP);
const BR = codeOf(BLACK, ROOK);
const BQ = codeOf(BLACK, QUEEN);
const BK = codeOf(BLACK, KING);

const WHITE_PAWN_CAP_A = PAWN_CAP_WHITE.map((l) => (l.length > 0 ? l[0] : -1));
const WHITE_PAWN_CAP_B = PAWN_CAP_WHITE.map((l) => (l.length > 1 ? l[1] : -1));
const BLACK_PAWN_CAP_A = PAWN_CAP_BLACK.map((l) => (l.length > 0 ? l[0] : -1));
const BLACK_PAWN_CAP_B = PAWN_CAP_BLACK.map((l) => (l.length > 1 ? l[1] : -1));

// Piece codes used in the hot loop
const CHAR_TO_TYPE: Record<string, number> = {
  p: PAWN,
  n: KNIGHT,
  b: BISHOP,
  r: ROOK,
  q: QUEEN,
  k: KING,
};
const TYPE_TO_CHAR = ['', 'p', 'n', 'b', 'r', 'q', 'k'];

interface UndoRecord {
  captured: number;
  capturedSq: number;
  castling: number;
  ep: number;
  halfmove: number;
  hash: number;
  kingW: number;
  kingB: number;
  move: number;
}

function blankUndo(): UndoRecord {
  return {
    captured: 0,
    capturedSq: 0,
    castling: 0,
    ep: -1,
    halfmove: 0,
    hash: 0,
    kingW: 4,
    kingB: 60,
    move: 0,
  };
}

/* ------------------------------------------------------------------ */
/* Position                                                            */
/* ------------------------------------------------------------------ */

export class Position {
  board = new Uint8Array(64);
  turn: number = WHITE;
  castling = 15;
  ep = -1;
  halfmove = 0;
  fullmove = 1;
  kingSq: [number, number] = [4, 60];
  hash = 0;
  /** hashes of every position since the game started, used for repetition. */
  private hashBuf = new Int32Array(1024);
  private histLen = 0;
  private undoStack: UndoRecord[] = [];
  private ply = 0;

  get hashHistory(): number[] {
    return Array.from(this.hashBuf.subarray(0, this.histLen));
  }

  set hashHistory(values: number[]) {
    this.histLen = Math.min(values.length, this.hashBuf.length);
    for (let i = 0; i < this.histLen; i++) this.hashBuf[i] = values[i];
  }

  constructor(fen = START_FEN) {
    this.setFen(fen);
  }

  clone(): Position {
    const p = new Position(this.toFen());
    // Keep repetition history so clones agree about draws.
    p.histLen = this.histLen;
    p.hashBuf.set(this.hashBuf.subarray(0, this.histLen));
    return p;
  }

  setFen(fen: string): void {
    const parts = fen.trim().split(/\s+/);
    const placement = parts[0];
    if (!placement) throw new Error('Invalid FEN');
    this.board.fill(0);
    let sq = 56;
    for (const ch of placement) {
      if (ch === '/') {
        sq -= 16;
      } else if (ch >= '1' && ch <= '8') {
        sq += parseInt(ch, 10);
      } else {
        const lower = ch.toLowerCase();
        const type = CHAR_TO_TYPE[lower];
        if (!type) throw new Error(`Invalid FEN piece: ${ch}`);
        const color = ch === lower ? BLACK : WHITE;
        this.board[sq] = codeOf(color, type);
        if (type === KING) this.kingSq[color] = sq;
        sq++;
      }
    }
    this.turn = parts[1] === 'b' ? BLACK : WHITE;
    this.castling = 0;
    const rights = parts[2] ?? '-';
    if (rights.includes('K')) this.castling |= 1;
    if (rights.includes('Q')) this.castling |= 2;
    if (rights.includes('k')) this.castling |= 4;
    if (rights.includes('q')) this.castling |= 8;
    const epPart = parts[3] ?? '-';
    this.ep = epPart === '-' ? -1 : 'abcdefgh'.indexOf(epPart[0]) + (parseInt(epPart[1], 10) - 1) * 8;
    this.halfmove = parts[4] ? parseInt(parts[4], 10) : 0;
    this.fullmove = parts[5] ? parseInt(parts[5], 10) : 1;
    this.hash = this.computeHash();
    this.histLen = 1;
    this.hashBuf[0] = this.hash;
    this.ply = 0;
  }

  toFen(): string {
    let placement = '';
    for (let r = 7; r >= 0; r--) {
      let empty = 0;
      for (let f = 0; f < 8; f++) {
        const code = this.board[r * 8 + f];
        if (!code) {
          empty++;
        } else {
          if (empty) {
            placement += empty;
            empty = 0;
          }
          const ch = TYPE_TO_CHAR[code & 7];
          placement += code >> 3 === WHITE ? ch.toUpperCase() : ch;
        }
      }
      if (empty) placement += empty;
      if (r) placement += '/';
    }
    let rights = '';
    if (this.castling & 1) rights += 'K';
    if (this.castling & 2) rights += 'Q';
    if (this.castling & 4) rights += 'k';
    if (this.castling & 8) rights += 'q';
    const ep = this.ep >= 0 ? 'abcdefgh'[this.ep & 7] + (Math.floor(this.ep / 8) + 1) : '-';
    return `${placement} ${this.turn === WHITE ? 'w' : 'b'} ${rights || '-'} ${ep} ${this.halfmove} ${this.fullmove}`;
  }

  computeHash(): number {
    let h = 0;
    for (let sq = 0; sq < 64; sq++) {
      const code = this.board[sq];
      if (code) h ^= pieceKey(code, sq);
    }
    h ^= CASTLE_KEYS[this.castling];
    if (this.ep >= 0) h ^= EP_KEYS[this.ep & 7];
    if (this.turn === BLACK) h ^= SIDE_KEY;
    return h;
  }

  inCheck(): boolean {
    return isAttacked(this, this.kingSq[this.turn], this.turn ^ 1);
  }

  /** True if the current position repeats an earlier one (twofold within search). */
  isRepetition(): boolean {
    const h = this.hash;
    const buf = this.hashBuf;
    const end = this.histLen - 1;
    const stop = end - 100 > 0 ? end - 100 : 0;
    for (let i = end - 2; i >= stop; i -= 2) {
      if (buf[i] === h) return true;
    }
    return false;
  }

  /** How many times this exact position occurred in the game so far. */
  repetitionCount(): number {
    const h = this.hash;
    const buf = this.hashBuf;
    let count = 0;
    for (let i = this.histLen - 1; i >= 0; i -= 2) if (buf[i] === h) count++;
    return count;
  }

  hasNonPawnMaterial(color: number): boolean {
    for (let sq = 0; sq < 64; sq++) {
      const code = this.board[sq];
      if (code && colorOf(code) === color && (code & 7) !== PAWN && (code & 7) !== KING) return true;
    }
    return false;
  }

  /* ---------------------------- make / unmake ---------------------- */

  makeMove(m: Move): void {
    const from = fromOf(m);
    const to = toOf(m);
    const piece = this.board[from];
    const us = this.turn;
    const them = us ^ 1;
    const promo = promoOf(m);

    const u = this.undoStack[this.ply] ?? blankUndo();
    this.undoStack[this.ply] = u;
    this.ply++;

    u.move = m;
    u.castling = this.castling;
    u.ep = this.ep;
    u.halfmove = this.halfmove;
    u.hash = this.hash;
    u.kingW = this.kingSq[WHITE];
    u.kingB = this.kingSq[BLACK];
    u.captured = this.board[to];
    u.capturedSq = to;

    let h = this.hash;
    h ^= CASTLE_KEYS[this.castling];
    if (this.ep >= 0) h ^= EP_KEYS[this.ep & 7];

    h ^= pieceKey(piece, from);
    if (u.captured) h ^= pieceKey(u.captured, to);

    this.board[from] = 0;
    const moved = promo ? codeOf(us, promo) : piece;
    this.board[to] = moved;
    h ^= pieceKey(moved, to);

    if (m & EP_FLAG) {
      const capSq = to + (us === WHITE ? -8 : 8);
      const capPawn = codeOf(them, PAWN);
      u.captured = capPawn;
      u.capturedSq = capSq;
      h ^= pieceKey(capPawn, capSq);
      this.board[capSq] = 0;
    }

    if (m & CASTLE_FLAG) {
      const kingSide = (to & 7) === 6;
      const rookFrom = (us === WHITE ? 0 : 56) + (kingSide ? 7 : 0);
      const rookTo = (us === WHITE ? 0 : 56) + (kingSide ? 5 : 3);
      const rook = this.board[rookFrom];
      this.board[rookFrom] = 0;
      this.board[rookTo] = rook;
      h ^= pieceKey(rook, rookFrom) ^ pieceKey(rook, rookTo);
    }

    if ((piece & 7) === KING) this.kingSq[us] = to;

    this.castling &= CASTLING_MASK[from] & CASTLING_MASK[to];

    if (m & DOUBLE_FLAG) {
      this.ep = (from + to) >> 1;
    } else {
      this.ep = -1;
    }

    if ((piece & 7) === PAWN || u.captured) {
      this.halfmove = 0;
    } else {
      this.halfmove++;
    }

    if (us === BLACK) this.fullmove++;
    this.turn = them;
    h ^= SIDE_KEY;
    h ^= CASTLE_KEYS[this.castling];
    if (this.ep >= 0) h ^= EP_KEYS[this.ep & 7];
    this.hash = h;
    if (this.histLen < this.hashBuf.length) this.hashBuf[this.histLen++] = h;
  }

  unmakeMove(): void {
    this.ply--;
    const u = this.undoStack[this.ply];
    const m = u.move;
    const from = fromOf(m);
    const to = toOf(m);
    const us = this.turn ^ 1;

    this.board[from] = promoOf(m) ? codeOf(us, PAWN) : this.board[to];
    this.board[to] = 0;

    if (m & EP_FLAG) {
      this.board[u.capturedSq] = u.captured;
    } else if (u.captured) {
      this.board[to] = u.captured;
    }

    if (m & CASTLE_FLAG) {
      const kingSide = (to & 7) === 6;
      const rookFrom = (us === WHITE ? 0 : 56) + (kingSide ? 7 : 0);
      const rookTo = (us === WHITE ? 0 : 56) + (kingSide ? 5 : 3);
      this.board[rookFrom] = this.board[rookTo];
      this.board[rookTo] = 0;
    }

    this.kingSq[WHITE] = u.kingW;
    this.kingSq[BLACK] = u.kingB;
    this.castling = u.castling;
    this.ep = u.ep;
    this.halfmove = u.halfmove;
    this.hash = u.hash;
    this.turn = us;
    if (us === BLACK) this.fullmove--;
    this.histLen--;
  }

  makeNullMove(): void {
    this.ep = -1;
    this.turn ^= 1;
    this.hash = this.computeHash();
  }

  unmakeNullMove(prevEp: number, prevHash: number, prevTurn: number): void {
    this.ep = prevEp;
    this.hash = prevHash;
    this.turn = prevTurn;
  }
}

/* ------------------------------------------------------------------ */
/* Attack detection                                                    */
/* ------------------------------------------------------------------ */

export function isAttacked(pos: Position, sq: number, by: number): boolean {
  const b = pos.board;
  const f = sq & 7;
  const r = sq >> 3;

  // pawns: a white pawn attacks upward, so check the squares below
  if (by === WHITE) {
    if (r > 0) {
      if (f > 0 && b[sq - 9] === WP) return true;
      if (f < 7 && b[sq - 7] === WP) return true;
    }
  } else if (r < 7) {
    if (f > 0 && b[sq + 7] === BP) return true;
    if (f < 7 && b[sq + 9] === BP) return true;
  }

  const knight = by === WHITE ? WN : BN;
  const knightTargets = KNIGHT_TARGETS[sq];
  for (let i = 0; i < knightTargets.length; i++) if (b[knightTargets[i]] === knight) return true;

  const king = by === WHITE ? WK : BK;
  const kingTargets = KING_TARGETS[sq];
  for (let i = 0; i < kingTargets.length; i++) if (b[kingTargets[i]] === king) return true;

  const bishop = by === WHITE ? WB : BB;
  const rook = by === WHITE ? WR : BR;
  const queen = by === WHITE ? WQ : BQ;

  const bishopRays = BISHOP_RAYS[sq];
  for (let i = 0; i < bishopRays.length; i++) {
    const to = bishopRays[i];
    if (to < 0) continue;
    const code = b[to];
    if (code) {
      if (code === bishop || code === queen) return true;
      while (i + 1 < bishopRays.length && bishopRays[i + 1] >= 0) i++;
    }
  }

  const rookRays = ROOK_RAYS[sq];
  for (let i = 0; i < rookRays.length; i++) {
    const to = rookRays[i];
    if (to < 0) continue;
    const code = b[to];
    if (code) {
      if (code === rook || code === queen) return true;
      while (i + 1 < rookRays.length && rookRays[i + 1] >= 0) i++;
    }
  }

  return false;
}

/* ------------------------------------------------------------------ */
/* Move generation                                                     */
/* ------------------------------------------------------------------ */

function addRay(out: Move[], b: Uint8Array, sq: number, rays: number[], us: number, capturesOnly: boolean): void {
  for (let i = 0; i < rays.length; i++) {
    const to = rays[i];
    if (to < 0) continue;
    const target = b[to];
    if (target) {
      if ((target >> 3) !== us) out.push(mk(sq, to, 0, CAPTURE_FLAG));
      // skip the rest of this ray
      while (i + 1 < rays.length && rays[i + 1] >= 0) i++;
      continue;
    }
    if (!capturesOnly) out.push(mk(sq, to, 0, 0));
  }
}

export function generateMoves(pos: Position, out: Move[] = [], capturesOnly = false): Move[] {
  const b = pos.board;
  const us = pos.turn;
  const them = us ^ 1;
  const promoRank = us === WHITE ? 7 : 0;
  const startRank = us === WHITE ? 1 : 6;

  for (let sq = 0; sq < 64; sq++) {
    const code = b[sq];
    if (!code || (code >> 3) !== us) continue;

    if (code === WP) {
      const one = sq + 8;
      if (one < 64 && b[one] === 0) {
        if ((one >> 3) === promoRank) {
          out.push(mk(sq, one, QUEEN, 0));
          if (!capturesOnly) {
            out.push(mk(sq, one, ROOK, 0));
            out.push(mk(sq, one, BISHOP, 0));
            out.push(mk(sq, one, KNIGHT, 0));
          }
        } else {
          if (!capturesOnly) {
            out.push(mk(sq, one, 0, 0));
            if ((sq >> 3) === startRank && b[sq + 16] === 0) out.push(mk(sq, sq + 16, 0, DOUBLE_FLAG));
          }
        }
      }
      const ca = WHITE_PAWN_CAP_A[sq];
      if (ca >= 0) {
        const t = b[ca];
        if (t && (t >> 3) === them) {
          if ((ca >> 3) === promoRank) {
            out.push(mk(sq, ca, QUEEN, CAPTURE_FLAG));
            if (!capturesOnly) {
              out.push(mk(sq, ca, ROOK, CAPTURE_FLAG));
              out.push(mk(sq, ca, BISHOP, CAPTURE_FLAG));
              out.push(mk(sq, ca, KNIGHT, CAPTURE_FLAG));
            }
          } else out.push(mk(sq, ca, 0, CAPTURE_FLAG));
        } else if (!t && ca === pos.ep) out.push(mk(sq, ca, 0, CAPTURE_FLAG | EP_FLAG));
      }
      const cb = WHITE_PAWN_CAP_B[sq];
      if (cb >= 0) {
        const t = b[cb];
        if (t && (t >> 3) === them) {
          if ((cb >> 3) === promoRank) {
            out.push(mk(sq, cb, QUEEN, CAPTURE_FLAG));
            if (!capturesOnly) {
              out.push(mk(sq, cb, ROOK, CAPTURE_FLAG));
              out.push(mk(sq, cb, BISHOP, CAPTURE_FLAG));
              out.push(mk(sq, cb, KNIGHT, CAPTURE_FLAG));
            }
          } else out.push(mk(sq, cb, 0, CAPTURE_FLAG));
        } else if (!t && cb === pos.ep) out.push(mk(sq, cb, 0, CAPTURE_FLAG | EP_FLAG));
      }
      continue;
    }

    if (code === BP) {
      const one = sq - 8;
      if (one >= 0 && b[one] === 0) {
        if ((one >> 3) === promoRank) {
          out.push(mk(sq, one, QUEEN, 0));
          if (!capturesOnly) {
            out.push(mk(sq, one, ROOK, 0));
            out.push(mk(sq, one, BISHOP, 0));
            out.push(mk(sq, one, KNIGHT, 0));
          }
        } else {
          if (!capturesOnly) {
            out.push(mk(sq, one, 0, 0));
            if ((sq >> 3) === startRank && b[sq - 16] === 0) out.push(mk(sq, sq - 16, 0, DOUBLE_FLAG));
          }
        }
      }
      const ca = BLACK_PAWN_CAP_A[sq];
      if (ca >= 0) {
        const t = b[ca];
        if (t && (t >> 3) === them) {
          if ((ca >> 3) === promoRank) {
            out.push(mk(sq, ca, QUEEN, CAPTURE_FLAG));
            if (!capturesOnly) {
              out.push(mk(sq, ca, ROOK, CAPTURE_FLAG));
              out.push(mk(sq, ca, BISHOP, CAPTURE_FLAG));
              out.push(mk(sq, ca, KNIGHT, CAPTURE_FLAG));
            }
          } else out.push(mk(sq, ca, 0, CAPTURE_FLAG));
        } else if (!t && ca === pos.ep) out.push(mk(sq, ca, 0, CAPTURE_FLAG | EP_FLAG));
      }
      const cb = BLACK_PAWN_CAP_B[sq];
      if (cb >= 0) {
        const t = b[cb];
        if (t && (t >> 3) === them) {
          if ((cb >> 3) === promoRank) {
            out.push(mk(sq, cb, QUEEN, CAPTURE_FLAG));
            if (!capturesOnly) {
              out.push(mk(sq, cb, ROOK, CAPTURE_FLAG));
              out.push(mk(sq, cb, BISHOP, CAPTURE_FLAG));
              out.push(mk(sq, cb, KNIGHT, CAPTURE_FLAG));
            }
          } else out.push(mk(sq, cb, 0, CAPTURE_FLAG));
        } else if (!t && cb === pos.ep) out.push(mk(sq, cb, 0, CAPTURE_FLAG | EP_FLAG));
      }
      continue;
    }

    if (code === WN || code === BN) {
      const targets = KNIGHT_TARGETS[sq];
      for (let i = 0; i < targets.length; i++) {
        const to = targets[i];
        const target = b[to];
        if (target && (target >> 3) === us) continue;
        if (capturesOnly && !target) continue;
        out.push(mk(sq, to, 0, target ? CAPTURE_FLAG : 0));
      }
      continue;
    }

    if (code === WB || code === BB) {
      addRay(out, b, sq, BISHOP_RAYS[sq], us, capturesOnly);
      continue;
    }

    if (code === WR || code === BR) {
      addRay(out, b, sq, ROOK_RAYS[sq], us, capturesOnly);
      continue;
    }

    if (code === WQ || code === BQ) {
      addRay(out, b, sq, BISHOP_RAYS[sq], us, capturesOnly);
      addRay(out, b, sq, ROOK_RAYS[sq], us, capturesOnly);
      continue;
    }

    // king (both colours land here)
    const targets = KING_TARGETS[sq];
    for (let i = 0; i < targets.length; i++) {
      const to = targets[i];
      const target = b[to];
      if (target && (target >> 3) === us) continue;
      if (capturesOnly && !target) continue;
      out.push(mk(sq, to, 0, target ? CAPTURE_FLAG : 0));
    }

    if (!capturesOnly) {
      const home = us === WHITE ? 4 : 60;
      if (sq === home && !isAttacked(pos, home, them)) {
        const kingSideRight = us === WHITE ? 1 : 4;
        const queenSideRight = us === WHITE ? 2 : 8;
        if (
          pos.castling & kingSideRight &&
          b[home + 1] === 0 &&
          b[home + 2] === 0 &&
          b[home + 3] === codeOf(us, ROOK) &&
          !isAttacked(pos, home + 1, them) &&
          !isAttacked(pos, home + 2, them)
        ) {
          out.push(mk(home, home + 2, 0, CASTLE_FLAG));
        }
        if (
          pos.castling & queenSideRight &&
          b[home - 1] === 0 &&
          b[home - 2] === 0 &&
          b[home - 3] === 0 &&
          b[home - 4] === codeOf(us, ROOK) &&
          !isAttacked(pos, home - 1, them) &&
          !isAttacked(pos, home - 2, them)
        ) {
          out.push(mk(home, home - 2, 0, CASTLE_FLAG));
        }
      }
    }
  }
  return out;
}

export function legalMoves(pos: Position): Move[] {
  const pseudo: Move[] = [];
  generateMoves(pos, pseudo);
  const legal: Move[] = [];
  const us = pos.turn;
  for (const m of pseudo) {
    pos.makeMove(m);
    if (!isAttacked(pos, pos.kingSq[us], us ^ 1)) legal.push(m);
    pos.unmakeMove();
  }
  return legal;
}

export function hasLegalMove(pos: Position): boolean {
  const pseudo: Move[] = [];
  generateMoves(pos, pseudo);
  const us = pos.turn;
  for (const m of pseudo) {
    pos.makeMove(m);
    const ok = !isAttacked(pos, pos.kingSq[us], us ^ 1);
    pos.unmakeMove();
    if (ok) return true;
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* Draw helpers                                                        */
/* ------------------------------------------------------------------ */

export function insufficientMaterial(pos: Position): boolean {
  let pieces: number[] = [];
  let bishopsLight = 0;
  let bishopsDark = 0;
  for (let sq = 0; sq < 64; sq++) {
    const code = pos.board[sq];
    if (!code) continue;
    const type = code & 7;
    if (type === PAWN || type === ROOK || type === QUEEN) return false;
    if (type === BISHOP) {
      if ((sq & 7) + (sq >> 3) === 0) return false; // never true, keeps TS happy
      if (((sq & 7) + (sq >> 3)) % 2 === 0) bishopsDark++;
      else bishopsLight++;
    }
    if (type !== KING) pieces.push(code);
  }
  if (pieces.length === 0) return true;
  if (pieces.length === 1) return true; // lone knight or bishop
  if (bishopsLight === 0 || bishopsDark === 0) {
    // only bishops, all on one colour
    return pieces.every((c) => (c & 7) === BISHOP);
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* SAN (needs legal moves for disambiguation)                          */
/* ------------------------------------------------------------------ */

const SAN_PIECE = ['', '', 'N', 'B', 'R', 'Q', 'K'];

export function moveToSan(pos: Position, move: Move): string {
  const from = fromOf(move);
  const to = toOf(move);
  const piece = pos.board[from];
  const type = piece & 7;
  const legal = legalMoves(pos);
  if (!legal.includes(move)) {
    // tolerate aliases where flags differ but squares match
    const alias = legal.find((m) => fromOf(m) === from && toOf(m) === to && promoOf(m) === promoOf(move));
    if (alias === undefined) return '';
    move = alias;
  }
  const promo = promoOf(move);
  let san = '';
  if (move & CASTLE_FLAG) {
    san = (to & 7) === 6 ? 'O-O' : 'O-O-O';
  } else if (type === PAWN) {
    if (isAttackedByPawnCapture(pos, move)) {
      san = 'abcdefgh'[from & 7] + 'x' + 'abcdefgh'[to & 7] + (Math.floor(to / 8) + 1);
    } else {
      san = 'abcdefgh'[to & 7] + (Math.floor(to / 8) + 1);
    }
    if (promo) san += '=' + SAN_PIECE[promo];
  } else {
    san = SAN_PIECE[type];
    const others = legal.filter((m) => {
      if (m === move) return false;
      if (toOf(m) !== to) return false;
      const other = pos.board[fromOf(m)];
      return (other & 7) === type;
    });
    if (others.length) {
      const sameFile = others.some((m) => (fromOf(m) & 7) === (from & 7));
      const sameRank = others.some((m) => fromOf(m) >> 3 === from >> 3);
      if (!sameFile) san += 'abcdefgh'[from & 7];
      else if (!sameRank) san += String((from >> 3) + 1);
      else san += 'abcdefgh'[from & 7] + String((from >> 3) + 1);
    }
    if (move & CAPTURE_FLAG) san += 'x';
    san += 'abcdefgh'[to & 7] + (Math.floor(to / 8) + 1);
  }
  pos.makeMove(move);
  const oppMoves = hasLegalMove(pos);
  const check = pos.inCheck();
  pos.unmakeMove();
  if (!oppMoves) san += '#';
  else if (check) san += '+';
  return san;
}

function isAttackedByPawnCapture(pos: Position, move: Move): boolean {
  const from = fromOf(move);
  const to = toOf(move);
  return (from & 7) !== (to & 7);
}

export function perft(pos: Position, depth: number): number {
  if (depth === 0) return 1;
  const moves: Move[] = [];
  generateMoves(pos, moves);
  let nodes = 0;
  const us = pos.turn;
  for (const m of moves) {
    pos.makeMove(m);
    if (!isAttacked(pos, pos.kingSq[us], us ^ 1)) nodes += perft(pos, depth - 1);
    pos.unmakeMove();
  }
  return nodes;
}

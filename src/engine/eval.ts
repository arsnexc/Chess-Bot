// Static evaluation: tapered material + piece-square tables + pawn structure.
// Scores are from the side-to-move perspective, in centipawns.

import { Position } from './board';
import { BISHOP, BLACK, KING, KNIGHT, PAWN, QUEEN, ROOK } from './types';

// Material values (midgame, endgame)
const MG_VALUE = [0, 82, 337, 365, 477, 1025, 0];
const EG_VALUE = [0, 94, 281, 297, 512, 936, 0];

// Piece square tables written from White's point of view, rank 8 first (a8..h1).
const PST_MG: Record<number, number[]> = {
  [PAWN]: [
    0, 0, 0, 0, 0, 0, 0, 0, 98, 134, 61, 95, 68, 126, 34, -11, -6, 7, 26, 31, 65, 56, 25, -20, -14, 13,
    6, 21, 23, 12, 17, -23, -27, -2, -5, 12, 17, 6, 10, -25, -26, -4, -4, -10, 3, 3, 33, -12, -35, -1,
    -20, -23, -15, 24, 38, -22, 0, 0, 0, 0, 0, 0, 0, 0,
  ],
  [KNIGHT]: [
    -167, -89, -34, -49, 61, -97, -15, -107, -73, -41, 72, 36, 23, 62, 7, -17, -47, 60, 37, 65, 84, 129,
    73, 44, -9, 17, 19, 53, 37, 69, 18, 22, -13, 4, 16, 13, 28, 19, 21, -8, -23, -9, 12, 10, 19, 17, 25,
    -16, -29, -53, -12, -3, -1, 18, -14, -19, -105, -21, -58, -33, -17, -28, -19, -23,
  ],
  [BISHOP]: [
    -29, 4, -82, -37, -25, -42, 7, -8, -26, 16, -18, -13, 30, 59, 18, -47, -16, 37, 43, 40, 35, 50, 37,
    -2, -4, 5, 19, 50, 37, 37, 7, -2, -6, 13, 13, 26, 34, 12, 10, 4, 0, 15, 15, 15, 14, 27, 18, 10, 4,
    15, 16, 0, 7, 21, 33, 1, -33, -3, -14, -21, -13, -12, -39, -21,
  ],
  [ROOK]: [
    32, 42, 32, 51, 63, 9, 31, 43, 27, 32, 58, 62, 80, 67, 26, 44, -5, 19, 26, 36, 17, 45, 61, 16, -24,
    -11, 7, 26, 24, 35, -8, -20, -36, -26, -12, -1, 9, -7, 6, -23, -45, -25, -16, -17, 3, 0, -5, -33,
    -44, -16, -20, -9, -1, 11, -6, -71, -19, -13, 1, 17, 16, 7, -37, -26,
  ],
  [QUEEN]: [
    -28, 0, 29, 12, 59, 44, 43, 45, -24, -39, -5, 1, -16, 57, 28, 54, -13, -17, 7, 8, 29, 56, 47, 57,
    -27, -27, -16, -16, -1, 17, -2, 1, -9, -26, -9, -10, -2, -4, 3, -3, -14, 2, -11, -2, -5, 2, 14, 5,
    -35, -8, 11, 2, 8, 15, -3, 1, -1, -18, -9, 10, -15, -25, -31, -50,
  ],
  [KING]: [
    -65, 23, 16, -15, -56, -34, 2, 13, 29, -1, -20, -7, -8, -4, -38, -29, -9, 24, 2, -16, -20, 6, 22,
    -22, -17, -20, -12, -27, -30, -25, -14, -36, -49, -1, -27, -39, -46, -44, -33, -51, -14, -14, -22,
    -46, -44, -30, -15, -27, 1, 7, -8, -64, -43, -16, 9, 8, -15, 36, 12, -54, 8, -28, 24, 14,
  ],
};

const PST_EG: Record<number, number[]> = {
  [PAWN]: [
    0, 0, 0, 0, 0, 0, 0, 0, 178, 173, 158, 134, 147, 132, 165, 187, 94, 100, 85, 67, 56, 53, 82, 84, 32,
    24, 13, 5, -2, 4, 17, 17, 13, 9, -3, -7, -7, -8, 3, -1, 4, 7, -6, 1, 0, -5, -1, -8, 13, 8, 8, 10,
    13, 0, 2, -7, 0, 0, 0, 0, 0, 0, 0, 0,
  ],
  [KNIGHT]: [
    -58, -38, -13, -28, -31, -27, -63, -99, -25, -8, -25, -2, -9, -25, -24, -52, -24, -20, 10, 9, -1, -9,
    -19, -41, -17, 3, 22, 22, 22, 11, 8, -18, -18, -6, 16, 25, 16, 17, 4, -18, -23, -3, -1, 15, 10, -3,
    -20, -22, -42, -20, -10, -5, -2, -20, -23, -44, -29, -51, -23, -15, -22, -18, -50, -64,
  ],
  [BISHOP]: [
    -14, -21, -11, -8, -7, -9, -17, -24, -8, -4, 7, -12, -3, -13, -4, -14, 2, -8, 0, -1, -2, 6, 0, 4,
    -3, 9, 12, 9, 14, 10, 3, 2, -6, 3, 13, 19, 7, 10, -3, -9, -12, -3, 8, 10, 13, 3, -7, -15, -14, -18,
    -7, -1, 4, -9, -15, -27, -23, -9, -23, -5, -9, -16, -5, -17,
  ],
  [ROOK]: [
    13, 10, 18, 15, 12, 12, 8, 5, 11, 13, 13, 11, -3, 3, 8, 3, 7, 7, 7, 5, 4, -3, -5, -3, 4, 3, 13, 1, 2,
    1, -1, 2, 3, 5, 8, 4, -5, -6, -8, -11, -4, 0, -5, -1, -7, -12, -8, -16, -6, -6, 0, 2, -9, -9, -11,
    -3, -9, 2, 3, -1, -5, -13, 4, -20,
  ],
  [QUEEN]: [
    -9, 22, 22, 27, 27, 19, 10, 20, -17, 20, 32, 41, 58, 25, 30, 0, -20, 6, 9, 49, 47, 35, 19, 9, 3, 22,
    24, 45, 57, 40, 57, 36, -18, 28, 19, 47, 31, 34, 39, 23, -16, -27, 15, 6, 9, 17, 10, 5, -22, -23,
    -30, -16, -16, -23, -36, -32, -33, -28, -22, -43, -5, -32, -20, -41,
  ],
  [KING]: [
    -74, -35, -18, -18, -11, 15, 4, -17, -12, 17, 14, 17, 17, 38, 23, 11, 10, 17, 23, 15, 20, 45, 44,
    13, -8, 22, 24, 27, 26, 33, 26, 3, -18, -4, 21, 24, 27, 23, 9, -11, -19, -3, 11, 21, 23, 16, 7, -9,
    -27, -11, 4, 13, 14, 4, -5, -17, -53, -34, -21, -11, -28, -14, -24, -43,
  ],
};

const FLIP = new Uint8Array(64);
for (let sq = 0; sq < 64; sq++) FLIP[sq] = (7 - (sq >> 3)) * 8 + (sq & 7);

/** Flat tables: index = type * 64 + square, keeps the hot loop monomorphic. */
const MG_TABLE = new Int32Array(7 * 64);
const EG_TABLE = new Int32Array(7 * 64);
for (const type of [PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING]) {
  for (let sq = 0; sq < 64; sq++) {
    MG_TABLE[type * 64 + sq] = MG_VALUE[type] + PST_MG[type][sq];
    EG_TABLE[type * 64 + sq] = EG_VALUE[type] + PST_EG[type][sq];
  }
}

const PASSED_MG = [0, 5, 10, 17, 26, 45, 75, 0];
const PASSED_EG = [0, 8, 18, 35, 62, 110, 165, 0];
const DOUBLED = 12;
const ISOLATED = 14;
const ROOK_OPEN = 22;
const ROOK_SEMI_OPEN = 11;
const BISHOP_PAIR = 32;
const TEMPO = 10;

const PHASE_VALUE = new Int32Array([0, 0, 1, 1, 2, 4, 0]);

/** Computes a midgame/endgame blend. Positive = side to move is better. */
export function evaluate(pos: Position): number {
  const b = pos.board;
  const mgTable = MG_TABLE;
  const egTable = EG_TABLE;
  let mg = 0;
  let eg = 0;
  let phase = 0;
  let wBishops = 0;
  let bBishops = 0;

  // pawn bookkeeping, indexed by square bucket
  let wPawnCount = 0;
  let bPawnCount = 0;
  const wPawns = new Int32Array(8);
  const bPawns = new Int32Array(8);
  const wFiles = new Int32Array(8);
  const bFiles = new Int32Array(8);

  // rooks are scored after the pawn scan, remember their squares
  let wRookCount = 0;
  let bRookCount = 0;
  const wRooks = new Int32Array(10);
  const bRooks = new Int32Array(10);

  for (let sq = 0; sq < 64; sq++) {
    const code = b[sq];
    if (!code) continue;
    const color = code >> 3;
    const type = code & 7;
    phase += PHASE_VALUE[type];
    const idx = color === 0 ? sq : FLIP[sq];
    if (color === 0) {
      mg += mgTable[type * 64 + idx];
      eg += egTable[type * 64 + idx];
    } else {
      mg -= mgTable[type * 64 + idx];
      eg -= egTable[type * 64 + idx];
    }
    if (type === PAWN) {
      if (color === 0) {
        wPawns[wPawnCount++] = sq;
        wFiles[sq & 7]++;
      } else {
        bPawns[bPawnCount++] = sq;
        bFiles[sq & 7]++;
      }
    } else if (type === BISHOP) {
      if (color === 0) wBishops++;
      else bBishops++;
    } else if (type === ROOK) {
      if (color === 0) wRooks[wRookCount++] = sq;
      else bRooks[bRookCount++] = sq;
    }
  }

  for (let i = 0; i < wRookCount; i++) {
    const file = wRooks[i] & 7;
    if (!wFiles[file]) {
      if (!bFiles[file]) {
        mg += ROOK_OPEN;
        eg += ROOK_OPEN;
      } else {
        mg += ROOK_SEMI_OPEN;
        eg += ROOK_SEMI_OPEN;
      }
    }
  }
  for (let i = 0; i < bRookCount; i++) {
    const file = bRooks[i] & 7;
    if (!bFiles[file]) {
      if (!wFiles[file]) {
        mg -= ROOK_OPEN;
        eg -= ROOK_OPEN;
      } else {
        mg -= ROOK_SEMI_OPEN;
        eg -= ROOK_SEMI_OPEN;
      }
    }
  }

  if (wBishops >= 2) {
    mg += BISHOP_PAIR;
    eg += BISHOP_PAIR + 8;
  }
  if (bBishops >= 2) {
    mg -= BISHOP_PAIR;
    eg -= BISHOP_PAIR + 8;
  }

  for (let i = 0; i < wPawnCount; i++) {
    const sq = wPawns[i];
    const file = sq & 7;
    const rank = sq >> 3;
    if (wFiles[file] > 1) {
      mg -= DOUBLED;
      eg -= DOUBLED;
    }
    if ((file === 0 || !wFiles[file - 1]) && (file === 7 || !wFiles[file + 1])) {
      mg -= ISOLATED;
      eg -= ISOLATED;
    }
    let passed = true;
    const lo = file > 0 ? file - 1 : 0;
    const hi = file < 7 ? file + 1 : 7;
    for (let f = lo; f <= hi; f++) {
      if (bFiles[f]) {
        passed = false;
        break;
      }
    }
    if (passed) {
      mg += PASSED_MG[rank];
      eg += PASSED_EG[rank];
    }
  }

  for (let i = 0; i < bPawnCount; i++) {
    const sq = bPawns[i];
    const file = sq & 7;
    const rank = 7 - (sq >> 3);
    if (bFiles[file] > 1) {
      mg += DOUBLED;
      eg += DOUBLED;
    }
    if ((file === 0 || !bFiles[file - 1]) && (file === 7 || !bFiles[file + 1])) {
      mg += ISOLATED;
      eg += ISOLATED;
    }
    let passed = true;
    const lo = file > 0 ? file - 1 : 0;
    const hi = file < 7 ? file + 1 : 7;
    for (let f = lo; f <= hi; f++) {
      if (wFiles[f]) {
        passed = false;
        break;
      }
    }
    if (passed) {
      mg -= PASSED_MG[rank];
      eg -= PASSED_EG[rank];
    }
  }

  const mgPhase = phase < 24 ? phase : 24;
  const egPhase = 24 - mgPhase;
  let score = (mg * mgPhase + eg * egPhase) / 24;

  if (pos.turn === BLACK) score = -score;
  return (score | 0) + TEMPO;
}

/** Opening book: a handful of solid main lines keyed by FEN prefix. */
const BOOK: Record<string, string[]> = {
  'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1': ['e2e4', 'd2d4', 'g1f3', 'c2c4'],
  'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1': ['c7c5', 'e7e5', 'e7e6', 'c7c6'],
  'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1': ['g8f6', 'd7d5', 'e7e6'],
  'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1': ['g8f6', 'd7d5', 'c7c5'],
  'rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b KQkq - 0 1': ['e7e5', 'g8f6', 'c7c5'],
};

export function bookMoves(fen: string): string[] {
  const key = Object.keys(BOOK).find((k) => {
    const [a, b] = k.split(' ');
    const [c, d] = fen.split(' ');
    return a === c && b === d;
  });
  if (!key) return [];
  return BOOK[key];
}

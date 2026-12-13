// Core constants and move encoding shared by the whole engine.

export const WHITE = 0;
export const BLACK = 1;

export const PAWN = 1;
export const KNIGHT = 2;
export const BISHOP = 3;
export const ROOK = 4;
export const QUEEN = 5;
export const KING = 6;

export type Color = 0 | 1;
export type Move = number;

// A move is a 22 bit integer:
//   bits 0-5   from square
//   bits 6-11  to square
//   bits 12-14 promotion piece type (0 when none)
//   bits 15-18 flags
export const CAPTURE_FLAG = 1 << 15;
export const EP_FLAG = 1 << 16;
export const CASTLE_FLAG = 1 << 17;
export const DOUBLE_FLAG = 1 << 18;

export const fromOf = (m: Move): number => m & 63;
export const toOf = (m: Move): number => (m >>> 6) & 63;
export const promoOf = (m: Move): number => (m >>> 12) & 7;
export const isCapture = (m: Move): boolean => (m & CAPTURE_FLAG) !== 0;

export const mk = (from: number, to: number, promo = 0, flags = 0): Move =>
  from | (to << 6) | (promo << 12) | flags;

/** Piece code: 0 = empty, otherwise (color << 3) | type. */
export const codeOf = (color: number, type: number): number => (color << 3) | type;
export const colorOf = (code: number): number => code >> 3;
export const typeOf = (code: number): number => code & 7;

export const FILES = 'abcdefgh';

export function squareName(sq: number): string {
  return FILES[sq & 7] + (Math.floor(sq / 8) + 1);
}

export function squareIndex(name: string): number {
  const f = FILES.indexOf(name[0]);
  const r = parseInt(name[1], 10) - 1;
  if (f < 0 || r < 0 || r > 7) return -1;
  return r * 8 + f;
}

export function moveToUci(m: Move): string {
  const p = promoOf(m);
  const suffix = p ? 'nbrq'[p - 2] : '';
  return squareName(fromOf(m)) + squareName(toOf(m)) + suffix;
}

export function uciToMove(uci: string): Move {
  const from = squareIndex(uci.slice(0, 2));
  const to = squareIndex(uci.slice(2, 4));
  if (from < 0 || to < 0) return 0;
  const p = uci.length > 4 ? 'nbrq'.indexOf(uci[4]) : -1;
  return mk(from, to, p >= 0 ? p + 2 : 0);
}

export const PIECE_VALUE = [0, 100, 320, 330, 500, 900, 20000];

export const MATE_SCORE = 30000;
export const MATE_BOUND = MATE_SCORE - 1000;
export const INF = 1 << 25;

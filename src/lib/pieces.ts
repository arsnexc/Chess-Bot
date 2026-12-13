import type { Position } from '../engine/board';
import {
  BISHOP,
  KING,
  KNIGHT,
  PAWN,
  QUEEN,
  ROOK,
  fromOf,
  moveToUci,
  toOf,
  typeOf,
  type Move,
} from '../engine/types';

export type PieceCode = number; // 0 empty, else (color<<3)|type

export interface PlacedPiece {
  code: PieceCode;
  square: number;
}

const START_LAYOUT = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';

export function parseFenPlacement(fen: string): PieceCode[] {
  const board = new Array<number>(64).fill(0);
  const placement = fen.trim().split(/\s+/)[0];
  let rank = 7;
  let file = 0;
  for (const ch of placement) {
    if (ch === '/') {
      rank--;
      file = 0;
      continue;
    }
    if (ch >= '1' && ch <= '8') {
      file += parseInt(ch, 10);
      continue;
    }
    const lower = ch.toLowerCase();
    const type = 'pnbrqk'.indexOf(lower) + 1;
    if (!type) return board;
    const color = ch === lower ? 1 : 0;
    board[rank * 8 + file] = (color << 3) | type;
    file++;
  }
  return board;
}

export const START_FEN = `${START_LAYOUT} w KQkq - 0 1`;

export const PIECE_GLYPHS: Record<number, string> = {
  [PAWN]: '♟',
  [KNIGHT]: '♞',
  [BISHOP]: '♝',
  [ROOK]: '♜',
  [QUEEN]: '♛',
  [KING]: '♚',
};

/** Uses outline glyphs for white and filled ones for black. */
export function glyphFor(code: PieceCode): string {
  const color = code >> 3;
  const type = code & 7;
  const filled = ['', '♟', '♞', '♝', '♜', '♛', '♚'];
  const outline = ['', '♙', '♘', '♗', '♖', '♕', '♔'];
  return color === 1 ? filled[type] : outline[type];
}

export function pieceName(code: PieceCode): string {
  return ['', 'Pawn', 'Knight', 'Bishop', 'Rook', 'Queen', 'King'][typeOf(code)];
}

export function squareLabel(sq: number): string {
  return 'abcdefgh'[sq & 7] + (Math.floor(sq / 8) + 1);
}

export function uciParts(uci: string): { from: number; to: number; promo: number } {
  const file = (c: string) => 'abcdefgh'.indexOf(c);
  const from = (parseInt(uci[1], 10) - 1) * 8 + file(uci[0]);
  const to = (parseInt(uci[3], 10) - 1) * 8 + file(uci[2]);
  const promo = uci.length > 4 ? 'nbrq'.indexOf(uci[4]) + 2 : 0;
  return { from, to, promo };
}

export function moveMatches(item: { from: string; to: string; promotion?: string }, uci: string): boolean {
  return `${item.from}${item.to}`.toLowerCase() === uci.slice(0, 4).toLowerCase();
}

export function moveKey(m: Move, pos?: Position): string {
  if (!pos) return String(m);
  return moveToUci(m) + ':' + fromOf(m) + '-' + toOf(m);
}

export { fromOf, toOf };

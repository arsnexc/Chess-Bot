// Live board reading.
//
// Everything here works on a duck-typed DOM (a real one in the app, jsdom in
// tests) so the extraction logic can be verified without a browser. The goal is
// to answer one question: "what position is on the page right now, and whose
// move is it?" for as many chess board widgets as possible.
//
// Adapters, tried in order:
//   1. chessground  <div class="cg-board"> with <piece class="white knight" style="transform: translate(...)">
//   2. lichess web components   <piece class="white king" style="top:0%;left:56.25%">
//   3. text grid    8 lines of pieces like  r n b q k b n r
//   4. chessboard.js  <div class="square-55d63 square-e4"> with an <img> or class-named piece
//   5. generic image / CSS pieces inside any .board-like element

export type PieceChar = 'p' | 'n' | 'b' | 'r' | 'q' | 'k' | '';

export interface LiveBoard {
  /** 64 squares, index 0 = a1, character like 'P' (white) or 'n' (black) */
  squares: string[];
  /** which reader produced this */
  source: string;
  /** where the board lives, for the UI */
  selector: string;
  /** pages usually also tell us whose turn it is; null when unknown */
  orientation: 'white' | 'black';
}

const FILES = 'abcdefgh';

export function emptySquares(): string[] {
  return new Array(64).fill('');
}

export function squaresToFen(squares: string[], turn: 'w' | 'b' = 'w'): string {
  const rows: string[] = [];
  for (let rank = 7; rank >= 0; rank--) {
    let row = '';
    let empty = 0;
    for (let file = 0; file < 8; file++) {
      const piece = squares[rank * 8 + file];
      if (!piece) {
        empty++;
        continue;
      }
      if (empty) {
        row += empty;
        empty = 0;
      }
      row += piece;
    }
    if (empty) row += empty;
    rows.push(row);
  }
  return `${rows.join('/')} w - - 0 1`.replace(' w ', ` ${turn} `);
}

export function fenToSquares(fen: string): string[] {
  const squares = emptySquares();
  const placement = fen.trim().split(/\s+/)[0] ?? '';
  let rank = 7;
  let file = 0;
  for (const ch of placement) {
    if (ch === '/') {
      rank--;
      file = 0;
    } else if (ch >= '1' && ch <= '8') {
      file += parseInt(ch, 10);
    } else {
      if (rank >= 0 && rank < 8 && file >= 0 && file < 8) squares[rank * 8 + file] = ch;
      file++;
    }
  }
  return squares;
}

/* ------------------------------------------------------------------ */
/* small DOM helpers (no direct dependency on the DOM typings)         */
/* ------------------------------------------------------------------ */

interface DomElement {
  tagName: string;
  className: string | { baseVal: string };
  textContent: string | null;
  children: ArrayLike<DomElement>;
  getAttribute(name: string): string | null;
  querySelector(sel: string): DomElement | null;
  querySelectorAll(sel: string): ArrayLike<DomElement>;
  parentElement: DomElement | null;
  getBoundingClientRect?(): { width: number; height: number };
}

interface DomDocument {
  querySelectorAll(sel: string): ArrayLike<DomElement>;
  querySelector(sel: string): DomElement | null;
}

function classList(el: DomElement | null | undefined): string[] {
  if (!el) return [];
  const raw = typeof el.className === 'string' ? el.className : el.className?.baseVal ?? '';
  return raw.split(/\s+/).filter(Boolean);
}

const TYPE_WORDS: Record<string, string> = {
  pawn: 'p',
  knight: 'n',
  bishop: 'b',
  rook: 'r',
  queen: 'q',
  king: 'k',
};

/** Reads a piece description out of class names, piece names or img filenames. */
export function parsePieceDescriptor(text: string): { color: 'w' | 'b'; type: string } | null {
  const t = text.toLowerCase();

  // 1. an image or code name that pairs colour and piece: wQ.png, piece-bR, "wp"
  const paired = t.match(/(?:^|[\/\-_. ])([wb])([pnbrqk])(?:[\/\-_. ]|$)/);
  if (paired) return { color: paired[1] === 'w' ? 'w' : 'b', type: paired[2] };

  // 2. plain words: "white knight", "black-pawn"
  let type = '';
  for (const [word, letter] of Object.entries(TYPE_WORDS)) {
    if (new RegExp(`(^|[^a-z])${word}([^a-z]|$)`).test(t)) {
      type = letter;
      break;
    }
  }
  // 3. a bare FEN letter, where case carries the colour: "piece-K" is white
  let upperLetter = false;
  if (!type) {
    const bare = text.match(/(?:^|[\/\-_.\s])([pnbrqkPNBRQK])(?=$|[\/\-_.\s])/g);
    if (bare && bare.length) {
      const last = bare[bare.length - 1].slice(-1);
      type = last.toLowerCase();
      upperLetter = last !== last.toLowerCase();
    }
  }
  // 4. numeric piece ids used by some widgets
  if (!type) {
    const numeric = t.match(/(?:^|\D)([1-6])(?:$|\D)/);
    if (numeric) type = 'pnbrqk'[parseInt(numeric[1], 10) - 1];
  }

  let color: 'w' | 'b' | null = null;
  const colorWord = t.match(/\b(white|black)\b/);
  if (colorWord) color = colorWord[1] === 'white' ? 'w' : 'b';
  else if (upperLetter) color = 'w';
  else if (/(?:^|[\/\-_. ])(?:[wb])(?=[pnbrqk])/.test(t)) {
    color = /(?:^|[\/\-_. ])w(?=[pnbrqk])/.test(t) ? 'w' : 'b';
  } else if (t.includes(type)) {
    // the lowercase letter in the original text means black
    color = 'b';
  }

  if (!color || !type) return null;
  return { color, type };
}

/* ------------------------------------------------------------------ */
/* adapter 1 + 2: chessground / lichess <piece> elements               */
/* ------------------------------------------------------------------ */

function readPercentPlacement(el: DomElement): { file: number; rank: number } | null {
  const style = el.getAttribute('style') ?? '';
  // left/top come as percentages of the board
  // `top` counts from the top of the board, which is the 8th rank, so the rank
  // index is inverted when converting to a1-based square numbers.
  const left = style.match(/left:\s*([\d.]+)%/);
  const top = style.match(/top:\s*([\d.]+)%/);
  if (left && top) {
    const file = Math.min(7, Math.max(0, Math.round(parseFloat(left[1]) / 12.5)));
    const fromTop = Math.min(7, Math.max(0, Math.round(parseFloat(top[1]) / 12.5)));
    return { file, rank: 7 - fromTop };
  }
  // chessground moves pieces with transform: translate(x%, y%), same origin
  const translate = style.match(/translate\(\s*(-?[\d.]+)%\s*,\s*(-?[\d.]+)%\s*\)/);
  if (translate) {
    const file = Math.min(7, Math.max(0, Math.round(parseFloat(translate[1]) / 12.5)));
    const fromTop = Math.min(7, Math.max(0, Math.round(parseFloat(translate[2]) / 12.5)));
    return { file, rank: 7 - fromTop };
  }
  return null;
}

function readPieceElements(root: DomDocument): LiveBoard | null {
  const pieces = root.querySelectorAll('piece');
  if (!pieces.length) return null;
  const squares = emptySquares();
  let placed = 0;
  for (let i = 0; i < pieces.length; i++) {
    const el = pieces[i];
    const descriptor = parsePieceDescriptor(classList(el).join(' '));
    const spot = readPercentPlacement(el);
    if (!descriptor || !spot) continue;
    const piece =
      descriptor.color === 'w' ? descriptor.type.toUpperCase() : descriptor.type;
    squares[spot.rank * 8 + spot.file] = piece;
    placed++;
  }
  if (!placed) return null;
  return {
    squares,
    source: pieces[0].tagName.toLowerCase() === 'piece' ? 'lichess-style <piece> elements' : 'pieces',
    selector: 'piece',
    orientation: 'white',
  };
}

/* ------------------------------------------------------------------ */
/* adapter 3: text grid                                               */
/* ------------------------------------------------------------------ */

const PIECE_LETTERS = /^[prnbqkPRNBQK.·]$/;

function readTextGrid(root: DomDocument): LiveBoard | null {
  const candidates = root.querySelectorAll('pre, textarea, .board, .fen, .position, code');
  for (let i = 0; i < candidates.length; i++) {
    const text = candidates[i].textContent ?? '';
    if (!text) continue;
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length >= 8);
    // look for 8 consecutive lines that look like a board
    for (let start = 0; start + 8 <= lines.length; start++) {
      const board = lines.slice(start, start + 8);
      const rows: string[][] = [];
      let ok = true;
      for (const line of board) {
        const cells = line.replace(/\s+/g, ' ').trim().split(' ');
        const tokens = cells.length === 8 ? cells : line.split('');
        if (tokens.length !== 8) {
          ok = false;
          break;
        }
        rows.push(tokens);
      }
      if (!ok) continue;
      const squares = emptySquares();
      let filled = 0;
      for (let r = 0; r < 8; r++) {
        for (let f = 0; f < 8; f++) {
          const token = rows[r][f];
          if (PIECE_LETTERS.test(token) && token !== '.' && token !== '·') {
            squares[(7 - r) * 8 + f] = token;
            filled++;
          }
        }
      }
      if (filled >= 2) {
        return { squares, source: 'text board', selector: 'pre/.board text', orientation: 'white' };
      }
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* adapter 4 + 5: square-per-element boards                           */
/* ------------------------------------------------------------------ */

function readSquareElements(root: DomDocument): LiveBoard | null {
  const squares = emptySquares();
  let seen = 0;
  let filled = 0;
  // chessboard.js / react-chessboard use classes like square-e4 / square-55d63 square-e4
  const named = root.querySelectorAll('[class*="square-"]');
  for (let i = 0; i < named.length; i++) {
    const el = named[i];
    const match = classList(el).join(' ').match(/\bsquare-([a-h][1-8])\b/);
    if (!match) continue;
    const file = FILES.indexOf(match[1][0]);
    const rank = parseInt(match[1][1], 10) - 1;
    if (file < 0 || rank < 0) continue;
    seen++;
    const piece = pieceInside(el);
    if (piece) {
      squares[rank * 8 + file] = piece;
      filled++;
    }
  }
  if (seen >= 32 && filled > 0) {
    return { squares, source: 'square grid', selector: '[class*="square-"]', orientation: 'white' };
  }

  // generic: 64 children in a board container, described by CSS classes
  const boards = root.querySelectorAll('.board, .chessboard, [class*="board"]');
  for (let i = 0; i < boards.length; i++) {
    const children = Array.from({ length: boards[i].children.length }, (_, k) => boards[i].children[k]);
    const flat: DomElement[] = [];
    for (const child of children) {
      if (child.children.length >= 8 && child.children.length <= 72) {
        for (let k = 0; k < child.children.length; k++) flat.push(child.children[k]);
      } else {
        flat.push(child);
      }
    }
    if (flat.length < 64) continue;
    const board = emptySquares();
    let count = 0;
    for (let k = 0; k < 64; k++) {
      const el = flat[k];
      const file = k % 8;
      const rank = 7 - Math.floor(k / 8);
      const piece = pieceInside(el) ?? pieceFromClasses(el);
      if (piece) {
        board[rank * 8 + file] = piece;
        count++;
      }
    }
    if (count >= 2) {
      return { squares: board, source: 'element grid', selector: 'board children', orientation: 'white' };
    }
  }
  return null;
}

function pieceInside(el: DomElement): string | null {
  const tag = el.tagName.toLowerCase();
  if (tag === 'img') return pieceFromClasses(el);
  if (tag === 'piece') {
    const d = parsePieceDescriptor(classList(el).join(' '));
    if (d) return d.color === 'w' ? d.type.toUpperCase() : d.type;
  }
  const img = el.querySelector('img');
  if (img) {
    const fromName =
      parsePieceDescriptor((img.getAttribute('src') ?? '') + ' ' + (img.getAttribute('alt') ?? '')) ??
      parsePieceDescriptor(classList(img).join(' '));
    if (fromName) return fromName.color === 'w' ? fromName.type.toUpperCase() : fromName.type;
  }
  const nested = el.querySelector('piece, .piece, [class*="piece"]');
  if (nested) {
    const d = parsePieceDescriptor(classList(nested).join(' '));
    if (d) return d.color === 'w' ? d.type.toUpperCase() : d.type;
  }
  return pieceFromClasses(el);
}

function pieceFromClasses(el: DomElement): string | null {
  const cls = classList(el).filter(
    (name) =>
      !/^square-([a-h][1-8]|[a-h]\d\d[a-z0-9]+)$/i.test(name) &&
      !/^(light|dark|white|black|empty|highlight|last-move|selected|check)$/i.test(name)
  );
  if (!cls.length) return null;
  const d = parsePieceDescriptor(cls.join(' '));
  if (!d) return null;
  return d.color === 'w' ? d.type.toUpperCase() : d.type;
}

/* ------------------------------------------------------------------ */
/* public entry point                                                 */
/* ------------------------------------------------------------------ */

export function readBoardFromDocument(root: DomDocument): LiveBoard | null {
  const readers = [readPieceElements, readSquareElements, readTextGrid];
  for (const reader of readers) {
    try {
      const board = reader(root);
      if (board && countPieces(board.squares) >= 2) return board;
    } catch {
      /* keep trying the other adapters */
    }
  }
  return null;
}

export function countPieces(squares: string[]): number {
  let n = 0;
  for (const s of squares) if (s) n++;
  return n;
}

/** Highest board area on the page, used to pick the right element to watch. */
export function pickLargestBoardElement(root: DomDocument): Element | null {
  const candidates = root.querySelectorAll('.cg-wrap, .cg-board, [class*="board"], .board');
  let best: Element | null = null;
  let bestArea = 0;
  const doc = root as unknown as Document;
  for (let i = 0; i < candidates.length; i++) {
    const el = candidates[i] as unknown as Element;
    const rect = el.getBoundingClientRect?.();
    if (!rect) continue;
    const area = rect.width * rect.height;
    if (area > bestArea) {
      bestArea = area;
      best = el;
    }
  }
  return best ?? doc.body ?? null;
}

/* ------------------------------------------------------------------ */
/* move tracking                                                      */
/* ------------------------------------------------------------------ */

/**
 * Compares two positions and returns the single move that links them, or null
 * when more than one piece changed. `prev` is the position before the move and
 * `next` the position after it.
 */
export function diffPositions(
  prev: string[],
  next: string[]
): { from: number; to: number; piece: string; captured: string } | null {
  const removed: number[] = [];
  const added: number[] = [];
  for (let sq = 0; sq < 64; sq++) {
    if (prev[sq] && !next[sq]) removed.push(sq);
    else if (!prev[sq] && next[sq]) added.push(sq);
    else if (prev[sq] !== next[sq]) {
      removed.push(sq);
      added.push(sq);
    }
  }
  if (removed.length === 0 && added.length === 0) return null;

  // castling moves two pieces at once: king + rook
  if (removed.length === 2 && added.length === 2) {
    const kingFrom = removed.find((sq) => prev[sq]?.toLowerCase() === 'k');
    if (kingFrom !== undefined) {
      const kingTo = added.find((sq) => next[sq]?.toLowerCase() === 'k');
      if (kingTo !== undefined) {
        return { from: kingFrom, to: kingTo, piece: prev[kingFrom], captured: '' };
      }
    }
  }

  // normal move: one origin, one destination (captures leave one extra vacancy)
  if (removed.length === 1 && added.length === 1) {
    return { from: removed[0], to: added[0], piece: prev[removed[0]], captured: '' };
  }
  if (removed.length === 2 && added.length === 1) {
    // capture: the origin square emptied and the target changed hands
    const origin = removed.find((sq) => added.includes(sq) === false && prev[sq] !== next[sq]);
    const dest = added[0];
    const candidates = removed.filter((sq) => sq !== dest);
    const from = origin !== undefined ? origin : candidates[0];
    if (from === undefined) return null;
    const captured = prev[dest] ?? '';
    return { from, to: dest, piece: prev[from], captured };
  }
  if (removed.length === 1 && added.length === 2) {
    // en passant or promotion
    const from = removed[0];
    const dest = added.find((sq) => prev[sq] === '' && Math.abs(sq - from) <= 11);
    if (dest === undefined) return null;
    return { from, to: dest, piece: prev[from], captured: '' };
  }
  if (removed.length === 2 && added.length === 2) {
    // promotion with capture, or castling already handled
    const from = removed[0];
    return { from, to: added[0], piece: prev[from], captured: '' };
  }
  return null;
}

/** Board orientation, guessed from coordinates drawn around the board. */
export function guessOrientation(root: DomDocument): 'white' | 'black' {
  const nodes = root.querySelectorAll('.ranks, .files, coords, .coords, rank, file');
  const text = Array.from({ length: nodes.length }, (_, i) => nodes[i].textContent ?? '').join('');
  if (text && /(^|\D)1/.test(text)) {
    // find the first rank number in reading order; if it is 1 the board is white at the bottom
    const firstRank = text.match(/[1-8]/);
    if (firstRank && firstRank[0] === '1') return 'white';
    if (firstRank && firstRank[0] === '8') return 'black';
  }
  return 'white';
}

export type { DomDocument, DomElement };

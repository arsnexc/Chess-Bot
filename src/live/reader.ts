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

interface DomRect {
  x?: number;
  y?: number;
  left?: number;
  top?: number;
  width: number;
  height: number;
}

interface DomElement {
  tagName: string;
  className: string | { baseVal: string };
  textContent: string | null;
  children: ArrayLike<DomElement>;
  getAttribute(name: string): string | null;
  querySelector(sel: string): DomElement | null;
  querySelectorAll(sel: string): ArrayLike<DomElement>;
  parentElement: DomElement | null;
  getBoundingClientRect?(): DomRect;
  getClientRects?(): ArrayLike<DomRect>;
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

/**
 * Chess pieces drawn as text.
 *
 * A board can be nothing but a grid of characters: U+2654..U+265F are the
 * standard chess glyphs, and a site that uses them names its pieces nowhere —
 * not in a class, not in a src, not in an alt. The glyph *is* the piece. Sites
 * that draw both colours with the same filled set carry the colour in CSS, so
 * the colour is read from the computed style when the glyph itself is silent.
 */
const GLYPH_PIECES: Record<string, { color: 'w' | 'b'; type: string }> = {
  '\u2654': { color: 'w', type: 'k' },
  '\u2655': { color: 'w', type: 'q' },
  '\u2656': { color: 'w', type: 'r' },
  '\u2657': { color: 'w', type: 'b' },
  '\u2658': { color: 'w', type: 'n' },
  '\u2659': { color: 'w', type: 'p' },
  '\u265A': { color: 'b', type: 'k' },
  '\u265B': { color: 'b', type: 'q' },
  '\u265C': { color: 'b', type: 'r' },
  '\u265D': { color: 'b', type: 'b' },
  '\u265E': { color: 'b', type: 'n' },
  '\u265F': { color: 'b', type: 'p' },
  // the outline forms used by some fonts for the white set
  '\u2654\uFE0E': { color: 'w', type: 'k' },
};

/** The piece a text node draws, if it draws one. */
export function parsePieceGlyph(text: string): { color: 'w' | 'b'; type: string } | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  for (const ch of trimmed) {
    const hit = GLYPH_PIECES[ch];
    if (hit) return hit;
  }
  return null;
}

/** Whether a string draws a chess glyph at all (colour not yet decided). */
function hasChessGlyph(text: string): boolean {
  return /[\u2654-\u265F]/.test(text);
}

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
  // last resort, and it only runs when something reads like a printed position
  if (!pageShape(root).textBoard) return null;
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


/**
 * The page's own markup, for a cheap "is this worth looking at" test.
 *
 * `innerHTML` on the document element is one string; testing it is far cheaper
 * than asking the selector engine two substring questions per node.
 */
function pageMarkup(root: DomDocument): string {
  const el = root as unknown as { innerHTML?: string; documentElement?: { innerHTML?: string }; body?: { innerHTML?: string } };
  try {
    if (typeof el.innerHTML === 'string') return el.innerHTML;
    return (el.documentElement?.innerHTML ?? '') + (el.body?.innerHTML ?? '');
  } catch {
    return '';
  }
}

/**
 * What the page is made of, worked out once per read.
 *
 * Each adapter used to make its own pass over the page asking a different
 * question — is there a <piece>, a square-*, a printed board, anything drawn from
 * an image — and on a busy page every one of those passes costs tens of
 * milliseconds. This answers all of them in a single walk, and the result is
 * cached for the DOM it describes, so a scan pays for it once.
 */
interface PageShape {
  /** some element looks like a chess piece */
  pieces: boolean;
  /** the pieces are drawn as chess glyphs */
  glyphs: boolean;
  /** a board is drawn as a grid of named squares */
  squareGrid: boolean;
  /** a position might be printed as text */
  textBoard: boolean;
}

const shapes = new WeakMap<object, { token: string; shape: PageShape }>();

/**
 * A cheap change token for the page.
 *
 * Serialising the DOM is the expensive way to notice that it changed, so this
 * uses what is already to hand: how many elements there are, and how long the
 * longest few classes are. A move removes and adds nothing, so the count alone
 * catches nearly every change; the class lengths catch a move that swaps which
 * squares hold pieces.
 */
function pageToken(root: DomDocument): string {
  const all = root.querySelectorAll('*');
  // Every node's tag and classes, hashed in place. This is a real change
  // detector — a move always changes some class — and it walks the same list
  // the adapters are about to walk anyway.
  let hash = 5381;
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    const text = el.tagName + '.' + classList(el).join('.');
    for (let c = 0; c < text.length; c++) hash = ((hash << 5) + hash + text.charCodeAt(c)) | 0;
  }
  return `${all.length}:${hash}`;
}

function pageShape(root: DomDocument): PageShape {
  const key = root as unknown as object;
  const token = pageToken(root);
  const cached = shapes.get(key);
  if (cached && cached.token === token) return cached.shape;
  const markup = pageMarkup(root);

  const shape: PageShape = { pieces: false, glyphs: false, squareGrid: false, textBoard: false };
  // U+2654..U+265F: the standard chess glyphs, wherever in the markup they sit
  shape.glyphs = /[\u2654-\u265F]/.test(markup);
  shape.squareGrid = /square-[a-h1-8]|class="[^"]*\bboard\b/i.test(markup);
  shape.textBoard = /[prnbqk]{8}|(?:[prnbqk][\s,]+){7}[prnbqk]/i.test(markup);

  // The markup string already carries every tag, class and inline style on the
  // page, so these questions are answered without touching a single node.
  // Walking the DOM to ask them cost ten times as much and found nothing extra.
  shape.pieces =
    /<img\b|<svg\b|<piece\b/i.test(markup) ||
    /\b(piece|pawn|knight|bishop|rook|queen|king)\b/i.test(markup) ||
    /url\(/i.test(markup);

  shapes.set(key, { token, shape });
  return shape;
}


function readSquareElements(root: DomDocument): LiveBoard | null {
  // The substring selectors below are expensive, and this reader runs on every
  // scan of every page whether or not a board is there.
  if (!pageShape(root).squareGrid) return null;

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
  const boards = root.querySelectorAll('.board, .chessboard, [class*="board" i]');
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
/* adapter 6: boards drawn as text                                     */
/* ------------------------------------------------------------------ */
//
// Some boards are a grid of characters. The piece is the glyph, and the element
// may say nothing else about itself: no class naming the piece, no image, no alt.
// Two styles are handled:
//
//   * the glyph carries the colour — U+2654..U+2659 are white, U+265A..U+265F black
//   * every piece uses the same filled glyph and CSS colours it instead, which is
//     how a site gets crisp pieces out of a Unicode font; the computed colour of
//     the text is the only thing that distinguishes the two sides

/** Splits "color: rgb(238, 238, 238)" into numbers, so lightness can be judged. */
function cssColorOf(el: DomElement): string {
  try {
    const view = (globalThis as unknown as { getComputedStyle?: (e: unknown) => { color?: string } }).getComputedStyle;
    if (view) {
      const computed = view(el as unknown as Element);
      if (computed?.color) return computed.color;
    }
  } catch {
    /* no layout engine, or a detached node */
  }
  return el.getAttribute('style') ?? '';
}

/** The lightness of a CSS colour, 0 (black) to 255 (white). */
function lightnessOf(css: string): number | null {
  const rgb = css.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/);
  if (rgb) return 0.299 * +rgb[1] + 0.587 * +rgb[2] + 0.114 * +rgb[3];
  const hex = css.match(/#([0-9a-f]{6}|[0-9a-f]{3})\b/i);
  if (hex) {
    let value = hex[1];
    if (value.length === 3) value = value.split('').map((c) => c + c).join('');
    const n = parseInt(value, 16);
    return 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  }
  // a colour word is better than nothing
  if (/\bwhite\b|\bsilver\b|\b#fff/i.test(css)) return 240;
  if (/\bblack\b|\bdark/i.test(css)) return 20;
  return null;
}

interface GlyphPiece {
  piece: string;
  rect: Vec;
  el: DomElement;
}

function readGlyphBoard(root: DomDocument, viewport: Vec): LiveBoard | null {
  if (!pageShape(root).glyphs) return null;
  const nodes = root.querySelectorAll('*');
  const maxSize = Math.min(viewport.w, viewport.h) / 3;
  const found: GlyphPiece[] = [];

  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    const text = (el.textContent ?? '').trim();
    if (!text || text.length > 2) continue;
    if (!hasChessGlyph(text)) continue;
    // the innermost element that holds the glyph is the one with the colour;
    // a container listing the whole board is not a piece
    let glyph = '';
    for (const ch of text) if (GLYPH_PIECES[ch]) glyph = ch;
    if (!glyph) continue;
    const rect = rectOf(el);
    if (!rect || rect.w > maxSize || rect.h > maxSize) continue;

    let color = GLYPH_PIECES[glyph].color;
    const type = GLYPH_PIECES[glyph].type;
    // A filled glyph drawn near-white is the white player's. This is what makes
    // the "one glyph set, coloured by CSS" style readable: the glyph itself says
    // black, and only the text colour knows better.
    const lightness = lightnessOf(cssColorOf(el));
    if (lightness !== null && lightness > 150) color = 'w';
    const piece = color === 'w' ? type.toUpperCase() : type;
    found.push({ piece, rect, el });
  }
  if (found.length < 3) return null;
  return assembleGrid(found.map((f) => ({ piece: f.piece, box: f.rect, el: f.el, rect: f.rect })), 'glyphs');
}

/* ------------------------------------------------------------------ */
/* adapter 6: any layout, found by geometry                            */
/* ------------------------------------------------------------------ */
//
// The adapters above each assume a widget's markup. A site none of them has
// seen renders *nothing*, which is the worst outcome: the user is told there is
// no board while a board is plainly on the screen. So this adapter reads the
// board from where the pieces actually are, rather than how they are marked up.
//
//  1. List every element on the page that looks like a piece.
//  2. Keep the ones that sit on a 1/8 grid of one square-sized box — the
//     signature of a board, whatever drew it. This step alone rejects the rest
//     of the page: chat avatars, menu icons and buttons do not line up.
//  3. Turn that grid into 64 squares.
//
// Nothing here needs a class name, so it works for <img>, <div>, <span>, <svg>
// and background images alike: if it is drawn on a board, its pieces are laid
// out on a grid, and that is all this adapter needs.

interface Vec {
  x: number;
  y: number;
  w: number;
  h: number;
}

const PIECE_WORDS = /pawn|knight|bishop|rook|queen|king/i;
const PIECE_TAGS = new Set(['piece', 'img', 'svg', 'i', 'span', 'div', 'button']);

/** Where an element sits on screen, in viewport pixels. */
function rectOf(el: DomElement): Vec | null {
  let rect: DomRect | null = null;
  try {
    rect = el.getBoundingClientRect?.() ?? null;
  } catch {
    rect = null;
  }
  if (!rect) return null;
  const x = rect.x ?? rect.left ?? 0;
  const y = rect.y ?? rect.top ?? 0;
  const { width, height } = rect;
  if (!(width > 0) || !(height > 0)) return null;
  return { x, y, w: width, h: height };
}

/** Everything an element says about itself that might name a piece. */
function descriptorText(el: DomElement): string {
  return [
    classList(el).join(' '),
    el.getAttribute('alt') ?? '',
    el.getAttribute('title') ?? '',
    el.getAttribute('src') ?? '',
    el.getAttribute('data-piece') ?? '',
    el.getAttribute('data-testid') ?? '',
    // pieces drawn with CSS name their image in an inline background, and that
    // name is often the only clue the element gives
    el.getAttribute('style') ?? '',
  ].join(' ');
}


/**
 * Elements that could be a piece, cheaply.
 *
 * Asking for every element on the page and testing each one costs ~250ms on a
 * busy page, and this runs twice a second. The selector narrows the field to the
 * things a board actually draws pieces with — including anything that carries a
 * background image, which is how CSS-drawn pieces appear.
 */
const PIECE_SELECTOR = [
  'piece',
  'img',
  'svg',
  // six separate attribute matches cost ~35ms each on a busy page; one
  // case-insensitive substring match covers the same ground far more cheaply
  '[class*="piece" i]',
  // CSS-drawn pieces carry their image inline, which is the only clue they give
  '[style*="url("]',
].join(', ');

/** Cheap rejection before the regexes: most nodes are not worth looking at. */
function mightBePiece(el: DomElement): boolean {
  const text = el.textContent ?? '';
  if (text.length === 1 && /^[1-8a-h]$/.test(text)) return false; // a rank label
  if (text.length > 3 && !el.children.length) return false; // a word, not a piece
  const tag = el.tagName.toLowerCase();
  if (tag === 'piece') return true;
  const data = descriptorText(el);
  if (PIECE_WORDS.test(data)) return true;
  const lower = data.toLowerCase();
  // the compact forms: wQ.png, b-pawn, "wp", piece-3
  return /[wb][pnbrqk]/.test(lower) || /piece/.test(lower);
}

function looksLikePiece(el: DomElement): boolean {
  if (!mightBePiece(el)) return false;
  const tag = el.tagName.toLowerCase();
  if (tag === 'piece') return true;
  if (parsePieceDescriptor(descriptorText(el))) return true;
  return PIECE_TAGS.has(tag) && PIECE_WORDS.test(descriptorText(el));
}

/** descriptor text -> FEN character, uppercase for white */
function pieceFromDescriptorText(text: string): string | null {
  if (!text.trim()) return null;
  const d = parsePieceDescriptor(text);
  if (!d) return null;
  return d.color === 'w' ? d.type.toUpperCase() : d.type;
}

function describePiece(el: DomElement): string | null {
  const own = pieceFromDescriptorText(descriptorText(el));
  if (own) return own;
  try {
    const nested = el.querySelector(
      'img, piece, [class*="piece"], [class*="pawn"], [class*="knight"], [class*="bishop"], [class*="rook"], [class*="queen"], [class*="king"]'
    );
    if (nested) return pieceFromDescriptorText(descriptorText(nested)) ?? pieceFromClasses(nested);
  } catch {
    /* a detached node */
  }
  return null;
}

interface Candidate {
  rect: Vec;
  piece: string;
  /** the element that defines the piece's real box (the <img>, usually) */
  box: Vec;
  /** where to start looking for the board that holds it */
  el: DomElement;
}

/** The pieces on the page, and where each one is drawn. */
function findPieceCandidates(root: DomDocument, viewport: Vec): Candidate[] {
  const out: Candidate[] = [];
  const maxSize = Math.min(viewport.w, viewport.h) / 3;
  const nodes = root.querySelectorAll(PIECE_SELECTOR);
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    if (!looksLikePiece(el)) continue;
    const rect = rectOf(el);
    if (!rect) continue;
    if (rect.w > maxSize || rect.h > maxSize) continue;
    const piece = describePiece(el);
    if (!piece) continue;
    let box = rect;
    try {
      const inner = el.querySelector('img, svg');
      const innerRect = inner ? rectOf(inner) : null;
      if (innerRect && innerRect.w > 0 && innerRect.w <= rect.w * 1.5) box = innerRect;
    } catch {
      /* keep the outer box */
    }
    out.push({ rect, piece, box, el });
  }
  return out;
}

/**
 * The size of one square: the commonest piece size.
 *
 * On a chess board almost every piece is the same size, and that size is the
 * size of one square. The commonest is taken rather than the median, because a
 * sparse endgame has more rank labels beside the board than pieces on it, and a
 * median would pick a label's size as the square.
 */
function squareSize(pieces: Candidate[]): number | null {
  const bySize = new Map<number, number>();
  for (const p of pieces) {
    const size = Math.round(Math.min(p.box.w, p.box.h));
    if (!(size > 0)) continue;
    bySize.set(size, (bySize.get(size) ?? 0) + 1);
  }
  let square = 0;
  let best = 0;
  for (const [size, count] of bySize) {
    if (count > best || (count === best && size > square)) {
      square = size;
      best = count;
    }
  }
  // a board is never made of a single square
  if (best < 2) return null;
  return square;
}

/**
 * The board's own top-left corner, which is *not* the top-left piece: an empty
 * edge file or back rank would otherwise shift every square by one. Look for
 * the element that is exactly eight squares wide, walking up from a piece.
 */
function boardOrigin(piece: Candidate, square: number): { x: number; y: number } | null {
  const want = square * 8;
  const near = (value: number, target: number) => Math.abs(value - target) <= Math.max(2, target * 0.06);
  let node: DomElement | null = piece.el;
  for (let depth = 0; node && depth < 8; depth++) {
    const rect = rectOf(node);
    if (rect && near(rect.w, want) && near(rect.h, want)) return { x: rect.x, y: rect.y };
    node = node.parentElement;
  }
  return null;
}

/**
 * Places pieces on the 8x8 grid that holds them.
 *
 * Shared by the two adapters that find pieces by where they are rather than what
 * they are called: the one that measures images and divs, and the one that reads
 * chess glyphs. Both end up with a list of pieces and boxes, and the grid is the
 * same arithmetic either way.
 */
function assembleGrid(pieces: Candidate[], kind: string): LiveBoard | null {
  if (pieces.length < 3) return null;
  const square = squareSize(pieces);
  if (!square) return null;

  // The board is anchored to its own corner when one can be found, and to the
  // pieces' bounding box when it cannot.
  const left = Math.min(...pieces.map((p) => p.box.x));
  const top = Math.min(...pieces.map((p) => p.box.y));
  const origin = boardOrigin(pieces[0], square);
  const originX = origin ? origin.x : left;
  const originY = origin ? origin.y : top;

  const squares = emptySquares();
  let placed = 0;
  for (const p of pieces) {
    const col = Math.round((p.box.x - originX) / square);
    const row = Math.round((p.box.y - originY) / square);
    if (col < 0 || col > 7 || row < 0 || row > 7) continue;
    // rows count down from the top of the screen, files left to right
    const rank = 7 - row;
    if (squares[rank * 8 + col]) continue;
    squares[rank * 8 + col] = p.piece;
    placed++;
  }
  // the 8x8 window must account for the pieces, or this was page furniture
  if (placed < 3 || placed < pieces.length * 0.6) return null;
  return {
    squares,
    source: `${placed} ${kind} on a ${Math.round(square)}px grid`,
    selector: 'geometric board',
    orientation: 'white',
  };
}

function readByGeometry(root: DomDocument, viewport: Vec): LiveBoard | null {
  // If the page does not draw pieces with an image or a piece-ish class there is
  // nothing to measure, and scanning every node to find that out is the most
  // expensive thing this file does. One string test replaces it.
  if (!pageShape(root).pieces) return null;
  return assembleGrid(findPieceCandidates(root, viewport), 'pieces');
}

/* ------------------------------------------------------------------ */
/* public entry point                                                 */
/* ------------------------------------------------------------------ */

export function readBoardFromDocument(root: DomDocument): LiveBoard | null {
  return readBoardWithOrientation(root).board;
}

/** The positional rules a real board must satisfy, whichever way round it is. */
export function boardIsPlausible(squares: string[]): boolean {
  const counts: Record<string, number> = { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0, P: 0, N: 0, B: 0, R: 0, Q: 0, K: 0 };
  let kings = 0;
  let pawnsOnEdge = 0;
  for (let sq = 0; sq < 64; sq++) {
    const piece = squares[sq];
    if (!piece) continue;
    if (!(piece in counts)) return false;
    counts[piece]++;
    if (piece === 'k' || piece === 'K') kings++;
    if (piece === 'p' || piece === 'P') {
      const rank = sq >> 3;
      if (rank === 0 || rank === 7) pawnsOnEdge++;
    }
  }
  if (kings !== 2) return false;
  if (counts.K !== 1 || counts.k !== 1) return false;
  // a pawn can never stand on the far edge: seeing one there means the board is
  // being read upside down, which is how a flipped board is detected
  if (pawnsOnEdge) return false;
  if (counts.p > 8 || counts.P > 8) return false;
  if (counts.q > 9 || counts.Q > 9) return false;
  if (counts.n + counts.b + counts.r > 10) return false;
  return true;
}

/** Mirrors a position through its centre — the board turned 180 degrees. */
function turnBoard(squares: string[]): string[] {
  const out = emptySquares();
  for (let sq = 0; sq < 64; sq++) {
    out[(7 - (sq >> 3)) * 8 + (7 - (sq & 7))] = squares[sq];
  }
  return out;
}

function readEveryWay(root: DomDocument): LiveBoard | null {
  // Ordered by cost, not by age: the geometry read is one pass over the elements
  // that could be pieces, while the square-grid and printed-board adapters ask
  // the selector engine substring questions that cost far more on a busy page.
  const attempt = (read: () => LiveBoard | null, minimum = 2): LiveBoard | null => {
    try {
      const board = read();
      if (board && countPieces(board.squares) >= minimum) return board;
    } catch {
      /* an adapter must never take the others down with it */
    }
    return null;
  };

  const viewport = candidateViewports(root)[0];
  return (
    attempt(() => readPieceElements(root)) ??
    attempt(() => readGlyphBoard(root, viewport), 3) ??
    attempt(() => readByGeometry(root, viewport), 3) ??
    attempt(() => readSquareElements(root)) ??
    attempt(() => readTextGrid(root))
  );
}

/** The page box, which is what "how big can a piece be" is measured against. */
function candidateViewports(root: DomDocument): Vec[] {
  const out: Vec[] = [];
  const doc = root as unknown as { documentElement?: DomElement; body?: DomElement };
  for (const el of [doc.documentElement, doc.body]) {
    const rect = el ? rectOf(el) : null;
    if (rect) out.push(rect);
  }
  if (!out.length) out.push({ x: 0, y: 0, w: 1280, h: 800 });
  return out;
}

/**
 * Which side is at the bottom, judged from the rank numbers drawn beside the
 * board.
 *
 * A board showing its coordinates always numbers the ranks down one edge: 8 to 1
 * when white is at the bottom, 1 to 8 when black is. That is the only dependable
 * thing a page says about orientation. Fewer than four numbers means the page
 * draws no coordinates, and then this says nothing.
 */
function orientationHint(root: DomDocument): 'white' | 'black' | null {
  // Rank numbers down one edge settle it: 8..1 is white at the bottom, 1..8 black.
  const ranks = labelColumn(root, /^[1-8]$/);
  if (ranks === '1') return 'black';
  if (ranks === '8') return 'white';

  // File letters do the same job along the other edge, and a turned board reads
  // h..a from left to right where an upright one reads a..h.
  const files = labelColumn(root, /^[a-h]$/, 'x');
  if (files === 'h') return 'black';
  if (files === 'a') return 'white';
  return null;
}

/**
 * The first label of a run drawn down (or across) the page.
 *
 * Looks only at leaf elements holding a single character, in the set the caller
 * names, and orders them by position when positions are available. Returns the
 * first one, which is the top (or left) of the run — or null when the page draws
 * no such labels at all.
 */
function labelColumn(root: DomDocument, test: RegExp, axis: 'y' | 'x' = 'y'): string | null {
  const nodes = root.querySelectorAll('span, div, i, b, small, text, .ranks, .files, coords');
  const labels: { value: string; at: number }[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    const text = (el.textContent ?? '').trim();
    if (text.length !== 1 || !test.test(text)) continue;
    if (el.children.length) continue; // a container's text is the whole board
    const rect = rectOf(el);
    labels.push({ value: text, at: rect ? (axis === 'y' ? rect.y : rect.x) : Number.NaN });
    if (labels.length > 64) break;
  }
  if (labels.length < 4) return null;
  if (new Set(labels.map((l) => l.value)).size < 4) return null; // all one label
  const positioned = labels.every((l) => Number.isFinite(l.at));
  const ordered = positioned ? [...labels].sort((a, b) => a.at - b.at) : labels;
  return ordered[0].value;
}

/**
 * Which side is at the bottom, judged by who is standing on the home ranks.
 *
 * Not every board draws coordinates, and a position turned 180 degrees is
 * usually a legal position too, so neither the labels nor the rules can always
 * decide. What does survive a turn is where the armies are: a side keeps its
 * pieces on its own two ranks, so the colour massed at the bottom is the colour
 * playing from the bottom. Only used when the answer is lopsided enough that a
 * chance misread is unlikely.
 */
function homeRankHint(squares: string[]): 'white' | 'black' | null {
  let whiteBottom = 0;
  let blackBottom = 0;
  let whiteTop = 0;
  let blackTop = 0;
  for (let sq = 0; sq < 64; sq++) {
    const piece = squares[sq];
    if (!piece) continue;
    const row = 7 - (sq >> 3); // 0 is the bottom rank of the screen
    const white = piece === piece.toUpperCase();
    if (row <= 1) (white ? whiteBottom++ : blackBottom++);
    else if (row >= 6) (white ? whiteTop++ : blackTop++);
  }
  const whiteHome = whiteBottom >= 6 && blackTop >= 6 && whiteBottom > blackTop * 2;
  const blackHome = blackBottom >= 6 && whiteTop >= 6 && blackBottom > whiteTop * 2;
  if (whiteHome && !blackHome) return 'white';
  if (blackHome && !whiteHome) return 'black';
  return null;
}

/** An explicit statement on the board's container, e.g. class="flipped". */
function explicitOrientation(root: DomDocument): 'white' | 'black' | null {
  const nodes = root.querySelectorAll('[class*="flip"], [class*="orientation"], [class*="rotate"]');
  for (let i = 0; i < nodes.length; i++) {
    const text =
      classList(nodes[i]).join(' ').toLowerCase() + ' ' + (nodes[i].getAttribute('data-orientation') ?? '');
    if (/\bflipped\b|orientation-?black|black-at-bottom|rotated-?180/.test(text)) return 'black';
    if (/\bflip\b|orientation-?white/.test(text)) return 'white';
  }
  return null;
}

/**
 * Reads the board and decides which way up it is.
 *
 * Orientation is not cosmetic: read a board the wrong way round and every square
 * is mirrored, so the advice is nonsense. A page that states the orientation is
 * believed; otherwise the rank numbers decide; otherwise the position itself
 * does, since a mirrored board usually has a pawn on the far edge where no pawn
 * can stand.
 */
export function readBoardWithOrientation(root: DomDocument): {
  board: LiveBoard | null;
  orientation: 'white' | 'black';
} {
  const raw = readEveryWay(root);
  if (!raw) return { board: null, orientation: 'white' };

  const up = raw.squares;
  const turned = turnBoard(up);
  const upOk = boardIsPlausible(up);
  const turnedOk = boardIsPlausible(turned);
  // Reading the rank numbers means a pass over the page's text, so only ask when
  // the position itself is ambiguous. A legal position that mirrors to a
  // different legal one is rare, so this is nearly always decisive on its own.
  const decisive = upOk !== turnedOk;
  const stated =
    explicitOrientation(root) ??
    (decisive ? null : orientationHint(root) ?? homeRankHint(up));

  let flipped: boolean;
  if (stated === 'black' && (turnedOk || !upOk)) flipped = true;
  else if (stated === 'white' && (upOk || !turnedOk)) flipped = false;
  else if (stated === 'black') flipped = true;
  else if (upOk && !turnedOk) flipped = false;
  else if (turnedOk && !upOk) flipped = true;
  else flipped = false;

  if (flipped) {
    return {
      board: { ...raw, squares: turned, orientation: 'black', source: `${raw.source} · black at the bottom` },
      orientation: 'black',
    };
  }
  return { board: { ...raw, squares: up, orientation: 'white' }, orientation: 'white' };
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

/**
 * Board orientation, guessed from coordinates drawn around the board.
 *
 * Only a fallback: the coordinates a widget draws are often inset in a way that
 * is hard to tell apart, and the real decision is made by checking which way up
 * the position is legal (see readBoardWithOrientation). The rank digits run 8 at
 * the top of a white-perspective board and 1 at the top of a flipped one.
 */
export function guessOrientation(root: DomDocument): 'white' | 'black' {
  const nodes = root.querySelectorAll('.ranks, .files, coords, .coords, rank, file');
  const text = Array.from({ length: nodes.length }, (_, i) => nodes[i].textContent ?? '').join(' ');
  const firstRank = text.match(/[1-8]/);
  if (!firstRank) return 'white';
  // reading order puts the top of the board first; "1" up there means flipped
  return firstRank[0] === '1' ? 'black' : 'white';
}

export type { DomDocument, DomElement };

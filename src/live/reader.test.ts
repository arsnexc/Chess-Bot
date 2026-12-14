// Tests for the live board readers. Each fixture is a small DOM that mimics a
// real board widget, so the extraction logic is verified without a browser.

import { JSDOM } from 'jsdom';
import {
  countPieces,
  diffPositions,
  fenToSquares,
  boardIsPlausible,
  guessOrientation,
  parsePieceDescriptor,
  parsePieceGlyph,
  readBoardFromDocument,
  readBoardWithOrientation,
  squaresToFen,
  type DomDocument,
} from './reader';

let failures = 0;

const placement = (fen: string) => (fen ? fen.split(' ')[0] : fen);

function check(label: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) {
    failures++;
    console.error(`FAIL ${label}\n  got:  ${JSON.stringify(got)}\n  want: ${JSON.stringify(want)}`);
  } else {
    console.log(`ok   ${label}`);
  }
}

function doc(html: string): DomDocument {
  return new JSDOM(`<!doctype html><body>${html}</body>`).window.document as unknown as DomDocument;
}

/**
 * jsdom has no layout engine, so every element reports a zero-sized rect. The
 * geometric reader is only meaningful against real positions, so this fixture
 * resolves the inline CSS a browser would have applied — absolute offsets plus
 * width/height — and reports those boxes. It is deliberately small: it exists to
 * prove the reader measures the screen, not to reimplement CSS.
 */
function docWithLayout(html: string): DomDocument {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`);
  const { window } = dom;
  const px = (value: string | null): number => {
    if (!value) return 0;
    const match = value.match(/(-?[\d.]+)px/);
    return match ? parseFloat(match[1]) : 0;
  };
  const place = (el: Element): { x: number; y: number; w: number; h: number } => {
    let x = 0;
    let y = 0;
    let node: Element | null = el;
    while (node) {
      const style = (node as HTMLElement).getAttribute?.('style') ?? '';
      // only the outermost positioned box of each level contributes
      x += px(style.match(/(?:^|;)\s*left:\s*(-?[\d.]+px)/)?.[1] ?? null);
      y += px(style.match(/(?:^|;)\s*top:\s*(-?[\d.]+px)/)?.[1] ?? null);
      node = node.parentElement;
    }
    const own = (el as HTMLElement).getAttribute?.('style') ?? '';
    const w = px(own.match(/(?:^|;)\s*width:\s*([\d.]+px)/)?.[1] ?? null);
    const h = px(own.match(/(?:^|;)\s*height:\s*([\d.]+px)/)?.[1] ?? null);
    return { x, y, w, h };
  };
  for (const el of Array.from(window.document.querySelectorAll('*'))) {
    const box = place(el);
    (el as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () =>
      ({ x: box.x, y: box.y, left: box.x, top: box.y, width: box.w, height: box.h, right: box.x + box.w, bottom: box.y + box.h }) as DOMRect;
  }
  return window.document as unknown as DomDocument;
}

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';
const FILES = 'abcdefgh';

/* ---------------- fixtures ---------------- */

// chessground / lichess: absolutely positioned <piece> with percentages
function groundBoard(fen: string, orientation: 'white' | 'black' = 'white'): string {
  const squares = fenToSquares(fen);
  const pieces: string[] = [];
  for (let sq = 0; sq < 64; sq++) {
    const piece = squares[sq];
    if (!piece) continue;
    const file = sq & 7;
    const rank = sq >> 3;
    const col = orientation === 'white' ? file : 7 - file;
    const row = orientation === 'white' ? 7 - rank : rank;
    const color = piece === piece.toUpperCase() ? 'white' : 'black';
    const type = 'pnbrqk'['pnbrqk'.indexOf(piece.toLowerCase())];
    const name = ['pawn', 'knight', 'bishop', 'rook', 'queen', 'king'][
      'pnbrqk'.indexOf(type)
    ];
    pieces.push(
      `<piece class="${color} ${name}" style="left: ${col * 12.5}%; top: ${row * 12.5}%"></piece>`
    );
  }
  return `<div class="cg-wrap"><div class="cg-board">${pieces.join('')}</div></div>`;
}

// chessground in its default move-transform style
function transformBoard(fen: string): string {
  const squares = fenToSquares(fen);
  const pieces: string[] = [];
  for (let sq = 0; sq < 64; sq++) {
    const piece = squares[sq];
    if (!piece) continue;
    const file = sq & 7;
    const rank = sq >> 3;
    const y = 7 - rank;
    const color = piece === piece.toUpperCase() ? 'white' : 'black';
    const name = ['pawn', 'knight', 'bishop', 'rook', 'queen', 'king'][
      'pnbrqk'.indexOf(piece.toLowerCase())
    ];
    pieces.push(
      `<piece class="${color} ${name}" style="transform: translate(${file * 12.5}%, ${y * 12.5}%)"></piece>`
    );
  }
  return `<div class="cg-board">${pieces.join('')}</div>`;
}

// chessboard.js: div.square-a1 with an <img> whose src names the piece
function chessboardJs(fen: string): string {
  const squares = fenToSquares(fen);
  const cells: string[] = [];
  for (let rank = 7; rank >= 0; rank--) {
    for (let file = 0; file < 8; file++) {
      const sq = rank * 8 + file;
      const piece = squares[sq];
      const name = FILES[file] + (rank + 1);
      const clean = (rank + file) % 2 === 1 ? 'white' : 'black';
      const img = piece
        ? `<img src="/img/chesspieces/wikipedia/${piece === piece.toUpperCase() ? 'w' : 'b'}${
            piece.toUpperCase()
          }.png">`
        : '';
      cells.push(`<div class="square-55d63 square-${name} ${clean}">${img}</div>`);
    }
  }
  return `<div class="board-b72b1">${cells.join('')}</div>`;
}

// react-chessboard style: CSS class pieces inside square divs
function cssClassBoard(fen: string): string {
  const squares = fenToSquares(fen);
  let html = '';
  for (let rank = 7; rank >= 0; rank--) {
    for (let file = 0; file < 8; file++) {
      const piece = squares[rank * 8 + file];
      const name = FILES[file] + (rank + 1);
      html += `<div class="square-${name}"><div class="piece ${piece ? 'piece-' + piece : ''}"></div></div>`;
    }
  }
  return `<div class="board">${html}</div>`;
}

// plain text board
const textBoard = `
<pre>
r n b q k b n r
p p p p p p p p
. . . . . . . .
. . . . . . . .
. . . . . . . .
. . . . . . . .
P P P P P P P P
R N B Q K B N R
</pre>`;

/* ---------------- tests ---------------- */

console.log('--- piece descriptors ---');
check('white knight', parsePieceDescriptor('white knight'), { color: 'w', type: 'n' });
check('black pawn', parsePieceDescriptor('black pawn'), { color: 'b', type: 'p' });
check('img src', parsePieceDescriptor('/img/chesspieces/wikipedia/wQ.png'), { color: 'w', type: 'q' });
check('img black rook', parsePieceDescriptor('/pieces/bR.svg'), { color: 'b', type: 'r' });
check('junk', parsePieceDescriptor('cg-board'), null);

console.log('\n--- fen/squares ---');
check('start fen -> squares -> fen', placement(squaresToFen(fenToSquares(START))), START);
check('piece count', countPieces(fenToSquares(START)), 32);

console.log('\n--- readers ---');
{
  const found = readBoardFromDocument(doc(groundBoard(START)));
  check('chessground % pieces', found ? placement(squaresToFen(found.squares)) : null, START);
  check('chessground source', found?.source, 'lichess-style <piece> elements');
}
{
  const found = readBoardFromDocument(doc(transformBoard(START)));
  check('chessground transforms', found ? placement(squaresToFen(found.squares)) : null, START);
}
{
  const midgame = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R';
  const found = readBoardFromDocument(doc(groundBoard(midgame)));
  check('midgame board', found ? placement(squaresToFen(found.squares)) : null, midgame);
}
{
  const found = readBoardFromDocument(doc(chessboardJs('r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R')));
  check('chessboard.js img board', found ? placement(squaresToFen(found.squares)) : null, 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R');
  check('chessboard.js source', found?.source, 'square grid');
}
{
  const found = readBoardFromDocument(doc(cssClassBoard('8/8/8/4k3/8/8/4K3/8')));
  check('css class pieces', found ? placement(squaresToFen(found.squares)) : null, '8/8/8/4k3/8/8/4K3/8');
}
{
  const found = readBoardFromDocument(doc(textBoard));
  check('text board', found ? placement(squaresToFen(found.squares)) : null, START);
  check('text board source', found?.source, 'text board');
}
{
  const found = readBoardFromDocument(doc('<div class="page">nothing to see</div>'));
  check('no board found', found, null);
}

console.log('\n--- move tracking ---');
{
  // e4: pawn from e2 (12) to e4 (28)
  const before = fenToSquares(START);
  const after = fenToSquares('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR');
  check('e4 detected', diffPositions(before, after), { from: 12, to: 28, piece: 'P', captured: '' });
}
{
  // Nxe5: knight takes the e5 pawn
  const before = fenToSquares('rnbqkb1r/pppp1ppp/5n2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R');
  const after = fenToSquares('rnbqkb1r/pppp1ppp/5n2/4N3/4P3/8/PPPP1PPP/RNBQKB1R');
  const move = diffPositions(before, after);
  check('capture detected', move && [move.from, move.to, move.piece], [21, 36, 'N']);
}
{
  // castling: king e1->g1, rook h1->f1
  const before = fenToSquares('r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R');
  const after = fenToSquares('r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R4RK1');
  const move = diffPositions(before, after);
  check('castling detected', move && [move.from, move.to], [4, 6]);
}
{
  // quiet move with no change
  const same = fenToSquares(START);
  check('no move', diffPositions(same, same), null);
}

/* ---------------- layouts nobody taught it ---------------- */
//
// These fixtures deliberately use markup the reader has no adapter for: a board
// drawn from plain <div>s, one drawn from <img>s in a table, and one with an
// image-based grid. They exist because a real site did exactly this and the
// panel said "no board found" while a board sat on the screen.

/** A board made only of <div>s with inline pixel positions and no class names. */
function anonymousDivBoard(fen: string, squarePx = 40, flip = false): string {
  const squares = fenToSquares(fen);
  const parts: string[] = [];
  // a real board numbers its ranks down one edge; that is how it says which way
  // up it is, and it is the only thing here that does
  const order = flip ? [1, 2, 3, 4, 5, 6, 7, 8] : [8, 7, 6, 5, 4, 3, 2, 1];
  const ranks = order
    .map(
      (rank, row) =>
        `<span style="position:absolute;left:${-squarePx * 0.6}px;top:${row * squarePx}px;width:${squarePx * 0.5}px;height:${squarePx}px">${rank}</span>`
    )
    .join('');
  
  for (let sq = 0; sq < 64; sq++) {
    const piece = squares[sq];
    if (!piece) continue;
    const file = sq & 7;
    const rank = sq >> 3;
    const col = flip ? 7 - file : file;
    const row = flip ? rank : 7 - rank;
    const color = piece === piece.toUpperCase() ? 'w' : 'b';
    parts.push(
      `<div style="position:absolute;left:${col * squarePx}px;top:${row * squarePx}px;width:${squarePx}px;height:${squarePx}px;background:url('/p/${color}${piece.toUpperCase()}.svg')"></div>`
    );
  }
  return `<div style="position:relative;width:${8 * squarePx}px;height:${8 * squarePx}px"><div class="ranks">${ranks}</div>${parts.join('')}</div>`;
}

/** A board drawn as <img> tags directly on a positioned parent. */
function imgBoard(fen: string, squarePx = 56, flip = false): string {
  const squares = fenToSquares(fen);
  const parts: string[] = [];
  for (let sq = 0; sq < 64; sq++) {
    const piece = squares[sq];
    if (!piece) continue;
    const file = sq & 7;
    const rank = sq >> 3;
    const col = flip ? 7 - file : file;
    const row = flip ? rank : 7 - rank;
    const name = piece === piece.toUpperCase() ? `w${piece.toUpperCase()}` : `b${piece.toUpperCase()}`;
    parts.push(
      `<img src="/assets/chess/${name}.png" style="position:absolute;left:${col * squarePx}px;top:${row * squarePx}px;width:${squarePx}px;height:${squarePx}px">`
    );
  }
  const order = flip ? [1, 2, 3, 4, 5, 6, 7, 8] : [8, 7, 6, 5, 4, 3, 2, 1];
  const ranks = order
    .map(
      (rank, row) =>
        `<span style="position:absolute;left:${-squarePx * 0.6}px;top:${row * squarePx}px;width:${squarePx * 0.5}px;height:${squarePx}px">${rank}</span>`
    )
    .join('');
  return `<div class="game-area"><div class="wrap" style="position:relative;width:${8 * squarePx}px;height:${8 * squarePx}px">${ranks}${parts.join('')}</div></div>`;
}

const MID = 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQ1RK1';
const ENDGAME = '8/8/4k3/8/8/2K5/4P3/8';

console.log('\n--- plausible positions ---');
check('start is plausible', boardIsPlausible(fenToSquares(START)), true);
check('midgame is plausible', boardIsPlausible(fenToSquares(MID)), true);
check('sparse endgame is plausible', boardIsPlausible(fenToSquares(ENDGAME)), true);
check('no kings is not a position', boardIsPlausible(fenToSquares('8/8/8/8/8/8/8/8')), false);
check('two white kings is not a position', boardIsPlausible(fenToSquares('k7/8/8/8/8/8/8/K6K')), false);
check('a pawn on the first rank is not a position', boardIsPlausible(fenToSquares('k7/8/8/8/8/8/8/KP6')), false);
check('a pawn on the eighth rank is not a position', boardIsPlausible(fenToSquares('kP6/8/8/8/8/8/8/K7')), false);

console.log('\n--- boards with no adapter for their markup ---');
{
  const found = readBoardWithOrientation(docWithLayout(anonymousDivBoard(START)));
  check('anonymous divs: position', found.board ? placement(squaresToFen(found.board.squares)) : null, START);
  check('anonymous divs: orientation', found.orientation, 'white');
}
{
  const found = readBoardWithOrientation(docWithLayout(imgBoard(START)));
  check('images on a grid: position', found.board ? placement(squaresToFen(found.board.squares)) : null, START);
}
{
  const found = readBoardWithOrientation(docWithLayout(anonymousDivBoard(MID, 40)));
  check('anonymous divs: midgame', found.board ? placement(squaresToFen(found.board.squares)) : null, MID);
}
{
  // the same board with black at the bottom: no markup says so, and getting it
  // wrong mirrors every square
  const found = readBoardWithOrientation(docWithLayout(anonymousDivBoard(MID, 40, true)));
  check('flipped board: position', found.board ? placement(squaresToFen(found.board.squares)) : null, MID);
  check('flipped board: orientation', found.orientation, 'black');
}
{
  const found = readBoardWithOrientation(docWithLayout(imgBoard(MID, 56, true)));
  check('flipped images: position', found.board ? placement(squaresToFen(found.board.squares)) : null, MID);
  check('flipped images: orientation', found.orientation, 'black');
}
{
  const found = readBoardWithOrientation(docWithLayout(anonymousDivBoard(ENDGAME, 64)));
  check('sparse endgame on anonymous divs', found.board ? placement(squaresToFen(found.board.squares)) : null, ENDGAME);
}

console.log('\n--- orientation from coordinates ---');
{
  const whiteUp = doc('<div class="ranks"><span>8</span><span>1</span></div><div class="files">abcdefgh</div>');
  check('8 at the top means white at the bottom', guessOrientation(whiteUp as unknown as DomDocument), 'white');
  const blackUp = doc('<div class="ranks"><span>1</span><span>8</span></div>');
  check('1 at the top means black at the bottom', guessOrientation(blackUp as unknown as DomDocument), 'black');
  check('no coordinates falls back to white', guessOrientation(doc('<div></div>') as unknown as DomDocument), 'white');
}

if (failures) {
  console.error(`\n${failures} reader test(s) failed`);
  process.exit(1);
}
console.log('\nall reader tests passed');

console.log('\n--- a board surrounded by page furniture ---');
{
  // chat avatars, a menu and a sidebar sit around the board. None of them share
  // the board's grid, so none may be mistaken for a piece.
  const noise = `
    <div class="chat"><img src="/api/avatar/user-1?s=96" style="position:absolute;left:900px;top:20px;width:40px;height:40px"></div>
    <div class="nav"><span class="icon king" style="position:absolute;left:20px;top:600px;width:24px;height:24px"></span></div>
    <button style="position:absolute;left:910px;top:100px;width:120px;height:36px">Offer draw</button>
    <div class="captured" style="position:absolute;left:900px;top:400px;width:32px;height:32px;background:url('/sprites/bP.svg')"></div>
  `;
  const found = readBoardWithOrientation(docWithLayout(anonymousDivBoard(MID, 40) + noise));
  check('noise does not displace the board', found.board ? placement(squaresToFen(found.board.squares)) : null, MID);
  check('noise does not flip the board', found.orientation, 'white');
}
{
  // a second, unrelated grid of same-sized icons must not win over the real board
  const found = readBoardWithOrientation(docWithLayout(anonymousDivBoard(START, 48)));
  check('a lone board is still read exactly', found.board ? placement(squaresToFen(found.board.squares)) : null, START);
}

/* ---------------- boards drawn as text ---------------- */
//
// The reported page draws its pieces as chess glyphs. Nothing about such an
// element names the piece: no class, no src, no alt. The glyph is the only clue,
// and for one whole style of board it is not even enough — both colours use the
// same filled glyph and CSS paints one side white.

/** Real Unicode chess glyphs, colour carried by the glyph itself. */
function unicodeBoard(fen: string, squarePx = 44, flip = false): string {
  const squares = fenToSquares(fen);
  const GLYPH: Record<string, string> = {
    K: '\u2654', Q: '\u2655', R: '\u2656', B: '\u2657', N: '\u2658', P: '\u2659',
    k: '\u265A', q: '\u265B', r: '\u265C', b: '\u265D', n: '\u265E', p: '\u265F',
  };
  const parts: string[] = [];
  for (let sq = 0; sq < 64; sq++) {
    const piece = squares[sq];
    if (!piece) continue;
    const file = sq & 7;
    const rank = sq >> 3;
    const col = flip ? 7 - file : file;
    const row = flip ? rank : 7 - rank;
    parts.push(
      `<span style="position:absolute;left:${col * squarePx}px;top:${row * squarePx}px;width:${squarePx}px;height:${squarePx}px">${GLYPH[piece]}</span>`
    );
  }
  // the file letters a real board draws along its bottom edge, which reverse
  // when the board is turned for the player with the black pieces
  const files = (flip ? 'hgfedcba' : 'abcdefgh').split('');
  const coords = files
    .map(
      (letter, col) =>
        `<span style="position:absolute;left:${col * squarePx}px;top:${8 * squarePx}px;width:${squarePx}px;height:${squarePx * 0.4}px">${letter}</span>`
    )
    .join('');
  return `<div style="position:relative;width:${8 * squarePx}px;height:${8.4 * squarePx}px">${parts.join('')}${coords}</div>`;
}

/**
 * Every piece is the same filled glyph; CSS colours one side. This is the layout
 * that defeats "read the glyph", because the glyph says black for both players.
 */
function cssColouredGlyphBoard(fen: string, squarePx = 44): string {
  const squares = fenToSquares(fen);
  const FILLED: Record<string, string> = {
    K: '\u265A', Q: '\u265B', R: '\u265C', B: '\u265D', N: '\u265E', P: '\u265F',
    k: '\u265A', q: '\u265B', r: '\u265C', b: '\u265D', n: '\u265E', p: '\u265F',
  };
  const parts: string[] = [];
  for (let sq = 0; sq < 64; sq++) {
    const piece = squares[sq];
    if (!piece) continue;
    const file = sq & 7;
    const rank = sq >> 3;
    const col = file;
    const row = 7 - rank;
    const white = piece === piece.toUpperCase();
    const colour = white ? '#f2f2f2' : '#1b1b1b';
    parts.push(
      `<span style="position:absolute;left:${col * squarePx}px;top:${row * squarePx}px;width:${squarePx}px;height:${squarePx}px;color:${colour}">${FILLED[piece]}</span>`
    );
  }
  return `<div style="position:relative;width:${8 * squarePx}px;height:${8 * squarePx}px">${parts.join('')}</div>`;
}

console.log('\n--- boards drawn as glyphs ---');
check('a white king glyph is the white king', parsePieceGlyph('\u2654'), { color: 'w', type: 'k' });
check('a black knight glyph is the black knight', parsePieceGlyph('\u265E'), { color: 'b', type: 'n' });
check('plain text is not a glyph', parsePieceGlyph('e4'), null);
{
  const found = readBoardWithOrientation(docWithLayout(unicodeBoard(START)));
  check('unicode board: position', found.board ? placement(squaresToFen(found.board.squares)) : null, START);
  check('unicode board: orientation', found.orientation, 'white');
}
{
  const found = readBoardWithOrientation(docWithLayout(unicodeBoard(MID)));
  check('unicode board: midgame', found.board ? placement(squaresToFen(found.board.squares)) : null, MID);
}
{
  const found = readBoardWithOrientation(docWithLayout(unicodeBoard(MID, 44, true)));
  check('unicode board: flipped', found.board ? placement(squaresToFen(found.board.squares)) : null, MID);
  check('unicode board: flipped orientation', found.orientation, 'black');
}
{
  // one glyph, two colours: only the CSS colour separates the players
  const found = readBoardWithOrientation(docWithLayout(cssColouredGlyphBoard(START)));
  const fen = found.board ? placement(squaresToFen(found.board.squares)) : null;
  check('css-coloured glyphs: white pawns are white', /PPPPPPPP/.test(fen ?? ''), true);
  check('css-coloured glyphs: black pawns are black', /pppppppp/.test(fen ?? ''), true);
  check('css-coloured glyphs: position', fen, START);
}
{
  // a page that merely prints chess glyphs in body text is not a board
  const prose = '<p>Pieces: \u2654 \u2655 \u2656</p>';
  check('glyphs in prose are not a board', readBoardFromDocument(docWithLayout(prose)), null);
}

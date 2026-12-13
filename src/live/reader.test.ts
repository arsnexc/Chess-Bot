// Tests for the live board readers. Each fixture is a small DOM that mimics a
// real board widget, so the extraction logic is verified without a browser.

import { JSDOM } from 'jsdom';
import {
  countPieces,
  diffPositions,
  fenToSquares,
  parsePieceDescriptor,
  readBoardFromDocument,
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

if (failures) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nall reader tests passed');

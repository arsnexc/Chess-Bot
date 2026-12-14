// Rules/legality suite: chess.js is the authority for moves, SAN and FEN.
import { Chess } from 'chess.js';
import { UciEngine } from './uci';

let failures = 0;
function expectEq(label: string, got: unknown, want: unknown) {
  if (String(got) !== String(want)) {
    failures++;
    console.error(`FAIL ${label}: got ${got}, want ${want}`);
  } else {
    console.log(`ok   ${label} = ${got}`);
  }
}

console.log('--- move generation ---');
expectEq('start legal moves', new Chess().moves().length, 20);
expectEq('apply e4', new Chess().move('e4').san, 'e4');
expectEq('apply Nf3', new Chess().move('Nf3').san, 'Nf3');
{
  const game = new Chess();
  game.move('e4');
  game.move('e5');
  expectEq('position after 1.e4 e5', game.fen(), 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2');
}

console.log('--- terminal positions ---');
expectEq('fools mate is checkmate', new Chess('rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3').isCheckmate(), true);
expectEq('stalemate', new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1').isStalemate(), true);
expectEq('gameOver text', UciEngine.gameOver('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1'), 'Stalemate');
expectEq('gameOver on play', UciEngine.gameOver('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'), null);

console.log('--- illegal input ---');
{
  let threw = false;
  try {
    new Chess('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1').move('e5');
  } catch {
    threw = true;
  }
  expectEq('illegal move rejected', threw, true);
  expectEq('bad FEN rejected', (() => { try { new Chess('nonsense'); return false; } catch { return true; } })(), true);
}

console.log('--- uci notation round trip ---');
{
  const engine = Object.create(UciEngine.prototype) as UciEngine;
  const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';
  expectEq('moveToSan g8f6', engine.moveToSan(fen, 'g8f6'), 'Nf6');
  expectEq('legal move count', engine.legalMoves(fen).length, 31);
  expectEq('promotion notation', engine.moveToSan('8/P6k/8/8/8/8/8/7K w - - 0 1', 'a7a8q'), 'a8=Q');
}

if (failures) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nall rules tests passed');

import { Position, perft, legalMoves, moveToSan } from './board';
import { moveToUci } from './types';
import { Searcher } from './search';
import { START_FEN } from './board';

let failures = 0;

function expectEq(label: string, got: unknown, want: unknown) {
  if (String(got) !== String(want)) {
    failures++;
    console.error(`FAIL ${label}: got ${got}, want ${want}`);
  } else {
    console.log(`ok   ${label} = ${got}`);
  }
}

console.log('--- perft ---');
expectEq('perft start depth 1', perft(new Position(START_FEN), 1), 20);
expectEq('perft start depth 2', perft(new Position(START_FEN), 2), 400);
expectEq('perft start depth 3', perft(new Position(START_FEN), 3), 8902);
expectEq('perft start depth 4', perft(new Position(START_FEN), 4), 197281);

const kiwipete = 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1';
expectEq('perft kiwipete depth 1', perft(new Position(kiwipete), 1), 48);
expectEq('perft kiwipete depth 2', perft(new Position(kiwipete), 2), 2039);
expectEq('perft kiwipete depth 3', perft(new Position(kiwipete), 3), 97862);

const pos3 = '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1';
expectEq('perft pos3 depth 1', perft(new Position(pos3), 1), 14);
expectEq('perft pos3 depth 2', perft(new Position(pos3), 2), 191);
expectEq('perft pos3 depth 3', perft(new Position(pos3), 3), 2812);
expectEq('perft pos3 depth 4', perft(new Position(pos3), 4), 43238);

const pos4 = 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1';
expectEq('perft pos4 depth 2', perft(new Position(pos4), 2), 264);
expectEq('perft pos4 depth 3', perft(new Position(pos4), 3), 9467);

const pos5 = 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8';
expectEq('perft pos5 depth 3', perft(new Position(pos5), 3), 62379);

console.log('--- san ---');
{
  const p = new Position(START_FEN);
  expectEq('san e4', moveToSan(p, legalMoves(p).find((m) => moveToUci(m) === 'e2e4')!), 'e4');
  const p2 = new Position('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  p2.makeMove(legalMoves(p2).find((m) => moveToUci(m) === 'e2e4')!);
  expectEq('fen after e4', p2.toFen(), 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1');
}

console.log('--- search sanity ---');
{
  const s = new Searcher();
  // mate in one: Qh5-g6# is not legal here, use a clean back rank mate
  const m1 = '6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1';
  const r = s.analyze(m1, { depth: 4, timeMs: 1500, topN: 3 });
  expectEq('finds Re8#', r.bestSan, 'Re8#');

  const freeQueen = 'rnb1kbnr/pppp1ppp/8/4p3/6q1/5N2/PPPPP1PP/RNBQKB1R w KQkq - 0 1';
  const r2 = s.analyze(freeQueen, { depth: 5, timeMs: 1500, topN: 2 });
  console.log('free queen best:', r2.bestSan, r2.score);
}

if (failures) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nall engine tests passed');

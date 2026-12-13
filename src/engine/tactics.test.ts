import { Searcher } from './search';

// A small tactical suite: every position has one clearly best move.
const SUITE: { fen: string; best: string; name: string }[] = [
  { name: 'back rank mate', fen: '6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1', best: 'Re8#' },
  { name: 'scholars mate', fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4', best: 'Qxf7#' },
  { name: 'win the queen', fen: 'rnb1kbnr/pppp1ppp/8/4p3/4P2q/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 1', best: 'Nxh4' },
  { name: 'mate in 1 (KRK)', fen: 'k7/8/1K6/8/8/8/8/7R w - - 0 1', best: 'Rh8#' },
  { name: 'mate in 1 (KRK 2)', fen: '3k4/8/3K4/8/8/8/8/7R w - - 0 1', best: 'Rh8#' },
  { name: 'hanging queens', fen: '4k3/8/8/8/3q4/8/3Q4/4K3 w - - 0 1', best: 'Qxd4' },
  { name: 'free rook', fen: '4k3/8/8/8/8/8/4K3/4R2r w - - 0 1', best: 'Rxh1' },
];

let solved = 0;
for (const test of SUITE) {
  const s = new Searcher();
  const r = s.analyze(test.fen, { depth: 12, timeMs: 2500, topN: 3 });
  const ok = r.bestSan === test.best || r.best === test.best;
  if (ok) solved++;
  console.log(
    `${ok ? 'ok  ' : 'MISS'} ${test.name.padEnd(16)} ${String(r.bestSan).padEnd(8)} ` +
      `(want ${test.best}) d${r.depth} ${(r.timeMs / 1000).toFixed(2)}s ` +
      `${Math.round(r.nodes / (r.timeMs / 1000)).toLocaleString()} nps`
  );
}
console.log(`\n${solved}/${SUITE.length} solved`);

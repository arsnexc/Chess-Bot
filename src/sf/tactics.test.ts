// Tactics suite against the real Stockfish build the app ships.
import { installNodeWorker } from './engine-node';
installNodeWorker();

const { UciEngine } = await import('./uci');

// Every position has one clearly best move.
const SUITE: { fen: string; best: string; name: string }[] = [
  { name: 'back rank mate', fen: '6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1', best: 'Re8#' },
  { name: 'scholars mate', fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4', best: 'Qxf7#' },
  { name: 'win the queen', fen: 'rnb1kbnr/pppp1ppp/8/4p3/4P2q/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 1', best: 'Nxh4' },
  { name: 'mate in 1 (KRK)', fen: 'k7/8/1K6/8/8/8/8/7R w - - 0 1', best: 'Rh8#' },
  { name: 'mate in 1 (KRK 2)', fen: '3k4/8/3K4/8/8/8/8/7R w - - 0 1', best: 'Rh8#' },
  { name: 'hanging queens', fen: '4k3/8/8/8/3q4/8/3Q4/4K3 w - - 0 1', best: 'Qxd4' },
  { name: 'free rook', fen: '4k3/8/8/8/8/8/4K3/4R2r w - - 0 1', best: 'Rxh1' },
];

const engine = new UciEngine(process.env.STOCKFISH_URL ?? '/engine/stockfish.js');
await engine.init();

let solved = 0;
for (const test of SUITE) {
  const started = performance.now();
  const result = await engine.analyze(test.fen, { depth: 14, timeMs: 2500, multipv: 3 });
  const elapsed = (performance.now() - started) / 1000;
  const ok = result.bestSan === test.best || result.best === test.best;
  if (ok) solved++;
  console.log(
    `${ok ? 'ok  ' : 'MISS'} ${test.name.padEnd(16)} ${String(result.bestSan).padEnd(8)} ` +
      `(want ${test.best}) d${result.depth} ${elapsed.toFixed(2)}s ` +
      `${Math.round(result.nodes / Math.max(elapsed, 0.01)).toLocaleString()} nps`,
  );
  if (result.lines.length > 1) {
    console.log(`     alt: ${result.lines.slice(1).map((line) => `${line.san} ${line.score}`).join(', ')}`);
  }
}

engine.terminate();
console.log(`\n${solved}/${SUITE.length} solved`);
if (solved !== SUITE.length) process.exit(1);

# Chess Coach

A local chess engine plus a clean board UI that tells you **the best move to play**, shows
the runner-up candidate moves and keeps analyzing automatically after every move. It was
built to be used alongside a live game on
[DonutSurge chess](https://donutsurge.com/games/chess?table=8f6cb5c23503): you keep the
position in sync, the coach tells you what to play.

Everything runs in your browser. No account, no server, no network calls.

## What you get

- **Best move, front and centre** - the top move in algebraic notation with an evaluation, plus
  the engine's principal variation.
- **Top 3 moves with real scores**, not just the best one, so you can see *why* the engine
  prefers a move and what the alternatives cost.
- **Arrows on the board** - green for the best move, blue for the second, amber for the third.
- **Auto analyzer** - a search is launched again after every move you enter (toggleable).
- **Evaluation bar** next to the board, with mate scores shown as `M4` style values.
- **Practice bot** - play a full game against the engine at Easy / Club / Strong / Maximum.
- **Set-up mode** - paint any position on the board (the usual way to mirror a live game), or
  paste a FEN. Analyse mode also accepts a FEN directly.
- Move history you can click through, undo, board flip, copy FEN, keyboard shortcuts
  (`←`/`→` history, `f` flip, `a` toggle auto analyze).
- All search runs in a **Web Worker**, so the board never freezes while the engine thinks.

## Using it with a DonutSurge game

1. Open the app (below) and the DonutSurge table in two windows side by side.
2. Go to **Set up**, pick pieces from the palette and click squares to reproduce the position
   on your DonutSurge board. Use **Switch turn** to match whose move it is.
3. Hit **Analyze this position**. The green arrow is the recommendation.
4. Play that move on DonutSurge, update the position, repeat. Once you are in **Play** mode with
   auto analyzer on, the panel refreshes by itself after each move you enter.

The helper does not connect to DonutSurge or touch your account. Auto-reading a live board
would need a browser extension and the site's sign-off, so syncing the position stays manual
in this app.

## Running it

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # production bundle in dist/
npm test         # perft + search correctness
npm run test:tactics
```

## How the engine works

Written from scratch in TypeScript (`src/engine`), no third-party chess code:

| Piece | Location |
| --- | --- |
| Board, move generation, make/unmake, FEN, Zobrist hashing | `src/engine/board.ts` |
| Evaluation: tapered material, piece-square tables, pawn structure, bishop pair, rook files | `src/engine/eval.ts` |
| Search: iterative deepening, alpha-beta, TT, PVS, null-move, LMR, futility, quiescence | `src/engine/search.ts` |
| Web Worker wrapper | `src/engine/worker.ts` |

Correctness is checked with reference [perft](https://www.chessprogramming.org/Perft_Results)
counts (start position to depth 4, Kiwipete to depth 3, and four other positions) and a small
tactical suite of mate-in-one, fork and free-piece tests.

Strength: roughly 1900-2100 Elo at a couple of seconds per move on a normal laptop, around
250k-1M nodes per second depending on the position. Use the **Depth** and **Think time** sliders
to trade speed for accuracy.

### Level presets

| Level | Depth | Think time | Play style |
| --- | --- | --- | --- |
| Easy | 2 | 0.2 s | picks among moves within 1.2 pawns of best |
| Club | 4 | 0.5 s | small chance of a second-best move |
| Strong | 8 | 1.5 s | near-perfect |
| Maximum | unlimited | 6 s | plays the best move found |

## Layout

```
src/
  App.tsx               game state, analysis loop, controls
  components/Board.tsx  board rendering, drag & drop, arrows
  components/Analyzer.tsx  best move panel, move list, history
  components/EvalBar.tsx
  components/Guide.tsx  the DonutSurge workflow
  lib/useEngine.ts      worker client
  lib/pieces.ts         piece glyphs and helpers
  engine/               the chess engine + tests
```

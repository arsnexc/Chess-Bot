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

Two ways to keep the position in sync.

### Live mode (reads the board for you)

1. Open this app and keep the tab open. It hosts the analysis engine and a small local relay.
2. Open your DonutSurge table in another tab.
3. In this app's **Live** tab, press **Console one-liner** and copy the snippet.
4. On the DonutSurge tab press `F12`, open the **Console**, paste the snippet, press Enter.
5. A small "Chess Coach reader" panel appears on the game page and the app's Live tab turns
   green. From here on the app follows the board automatically: every move is detected, the
   engine re-analyzes, and the recommendation is shown in the panel on the game page too.

The reader understands the common board widgets: chessground (used by lichess-style boards,
including `<piece>` elements placed with percentages or transforms), chessboard.js style
`square-e4` grids with piece images, CSS-class pieces, and plain text boards. If the site uses
something else, the panel shows `no board found` and you can fall back to manual entry.

If the one-liner is blocked by the page's Content-Security-Policy, use the **Bookmarklet** or
**Script file** options instead.

Notes:

- The reader only runs after you start it, stays on your machine, and stops when the tab closes.
  Nothing is sent anywhere except between your own two tabs.
- The relay is a small WebSocket process on port `8787`. On the dev server the app proxies it at
  `/bridge`; for proxied/preview hosts you can override the address under "Relay address".
- Reading a live board is a local-helper pattern (the same thing a userscript does). Whether
  the site you play on allows outside assistance is its call, not this tool's. Chess prize
  games commonly forbid engine help, and being caught can cost the account.

### Manual mode (no reader)

1. Open the app and the game side by side.
2. **Set up** mode: paint the position from the game board, set the turn, hit analyze.
3. Or paste a FEN into **Analyze**.

Either way the app never touches your account or places moves for you.

## Running it

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # production bundle in dist/
npm test           # perft + search correctness
npm run test:tactics
npm run test:reader # live board readers against DOM fixtures

# dev with the relay running alongside the app
npm run dev

# one process serving dist/ + relay, for production use
npm run build && npm run serve
```

`npm run dev` starts Vite on `:5173` and the relay on `:8787`; the app reaches the relay
through the `/bridge` proxy (`server/relay.mjs`). `npm run serve` serves the built app on
`:4173` and the relay on `:8787` from a single process (`server/bridge.mjs`).

## How the engine works

Written from scratch in TypeScript (`src/engine`), no third-party chess code:

| Piece | Location |
| --- | --- |
| Board, move generation, make/unmake, FEN, Zobrist hashing | `src/engine/board.ts` |
| Evaluation: tapered material, piece-square tables, pawn structure, bishop pair, rook files | `src/engine/eval.ts` |
| Search: iterative deepening, alpha-beta, TT, PVS, null-move, LMR, futility, quiescence | `src/engine/search.ts` |
| Web Worker wrapper | `src/engine/worker.ts` |
| Live board readers (chessground, square grids, text boards) | `src/live/reader.ts` |
| Reader that runs on the game page | `src/live/reader-main.ts` |
| Local WebSocket relay | `server/relay.mjs`, `server/bridge.mjs` |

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
  lib/useLive.ts        relay client for live positions
  components/LivePanel.tsx  live mode UI and reader snippets
  live/                 board readers, reader entry point, relay helpers
  lib/pieces.ts         piece glyphs and helpers
  engine/               the chess engine + tests
```

# Chess Coach

A clean board UI driven by real **Stockfish** that tells you **the best move to play**, shows
the runner-up candidate moves and keeps analyzing automatically after every move. It was
built to be used alongside a live game on
[DonutSurge chess](https://donutsurge.com/games/chess?table=8f6cb5c23503): you keep the
position in sync, the coach tells you what to play.

Everything runs in your browser. No account, no server, no network calls. The engine is
[Stockfish](https://stockfishchess.org/) compiled to WebAssembly and run in a Web Worker;
legality, SAN and FEN handling come from [chess.js](https://github.com/jhlywa/chess.js).

## What you get

- **Best move, front and centre** - the top move in algebraic notation with an evaluation, plus
  the engine's principal variation.
- **Top 3 moves with real scores**, not just the best one, so you can see *why* the engine
  prefers a move and what the alternatives cost.
- **Arrows on the board** - green for the best move, blue for the second, amber for the third.
- **Auto analyzer** - a search is launched again after every move you enter (toggleable).
- **Evaluation bar** next to the board, with mate scores shown as `M4` style values.
- **Practice bot** - play a full game against Stockfish at Easy / Club / Strong / Maximum
  (its own `Skill Level` option), so weaker levels blunder like a human instead of just
  searching shallower.
- **Set-up mode** - paint any position on the board (the usual way to mirror a live game), or
  paste a FEN. Analyse mode also accepts a FEN directly.
- Move history you can click through, undo, board flip, copy FEN, keyboard shortcuts
  (`←`/`→` history, `f` flip, `a` toggle auto analyze).
- All search runs in a **Web Worker**, so the board never freezes while the engine thinks.

## The extension: analysis on the game page

The recommended way. The extension **is** the analyzer: it reads the board on the game page, runs
Stockfish inside the extension and draws the best move, the top three lines and arrows on the page.
No app tab, no relay, no local server, nothing loaded from the network.

1. Download `chess-coach-extension.zip` from the [latest release](https://github.com/arsnexc/Chess-Bot/releases)
   (or press **Extension** in the app's Live tab) and unzip it.
2. `chrome://extensions` → **Developer mode** → **Load unpacked** → pick the unzipped folder.
3. Open the game. A panel appears with the recommendation.

What it does on the page:

- Reads chessground-style boards (`<piece>` elements with percentage placement or `translate()`),
  square grids (`square-e4` style classes, `data-square` attributes), CSS-class pieces and text boards.
- Tracks the position as a real game, so it can infer castling rights (the DOM cannot tell you) and
  therefore suggests `O-O` rather than `Kf1`. Promotion is inferred from the piece that lands.
- Shows the panel copy of the board with your own arrows — it never writes to the game's elements.
- Toolbar icon pauses/resumes; right-click → **Options** sets depth, think time and arrow behaviour.
- Click the "White/Black to move" pill to correct the side to move: a board image rarely says whose
  turn it is, and the engine needs it.

If a site's Content-Security-Policy refuses extension workers, the extension falls back to injecting
`wrapper.js` into the page, which spawns the engine from its own origin.

> Reading a live board is outside assistance. The extension only shows moves and never plays them,
> but whether the site you play on allows engine help is their call.

## Using the web app with a DonutSurge game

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
npm test            # rules/legality (chess.js) + FEN/SAN round trips
npm run test:tactics # tactical suite run against the real Stockfish build
npm run test:reader  # live board readers against DOM fixtures

# dev with the relay running alongside the app
npm run dev

# one process serving dist/ + relay, for production use
npm run build && npm run serve
```

`npm run dev` starts Vite on `:5173` and the relay on `:8787`; the app reaches the relay
through the `/bridge` proxy (`server/relay.mjs`). In dev the app also serves `/reader.js`
from `dist/reader.js` (building it on demand), so the console one-liner works locally. `npm run serve` serves the built app on
`:4173` and the relay on `:8787` from a single process (`server/bridge.mjs`).

## How the engine works

This is not a home-grown engine. The heavy lifting is done by maintained libraries:

| Piece | Source |
| --- | --- |
| Search + evaluation | [Stockfish 10 (Multi-Variant)](https://github.com/nmrugg/stockfish.js) WASM build, served from `public/engine/stockfish.js`, GPLv3 |
| Legal moves, SAN, FEN, game-over detection | [chess.js](https://github.com/jhlywa/chess.js) 1.x |
| UI | React + TypeScript + Vite |

| Our code | Location |
| --- | --- |
| Typed UCI client (handshake, options, MultiPV parsing, `go`/`stop`) | `src/sf/uci.ts` |
| Web Worker that owns the engine and exposes a JSON protocol | `src/sf/worker.ts` |
| React hook, serialized request queue, streamed info | `src/lib/useStockfish.ts` |
| Node shim so the test suite runs the same engine file | `src/sf/engine-node.ts` |
| Live board readers (chessground, square grids, text boards) | `src/live/reader*.ts` |
| Local WebSocket relay | `server/relay.mjs`, `server/bridge.mjs` |

The engine file is a static asset, not imported through the bundler: the page passes its
absolute URL to the worker, which spawns Stockfish as a nested worker. Anything that serves
`dist/` must therefore also serve `dist/engine/stockfish.js` (about 1.6 MB, cached by the
browser after the first load).

Two notes on this particular build:

- It is single-threaded. Sending `setoption name Threads` makes it stop responding, even with
  its own default value, so the client never sets it.
- `Hash` caps at 16 MB and `Skill Level` runs 0-20; `MultiPV` gives the top-N lines the UI
  shows. Requests are serialized by the hook, so a new position waits for the previous search
  to emit `bestmove`.

Correctness is checked by `npm test` (legal move counts, SAN, promotion, terminal positions,
illegal input rejected) and `npm run test:tactics`, which runs seven tactical positions
through the shipped engine file and expects the top move each time.

Strength: full Stockfish, so analysis quality is limited only by think time. The UI defaults
to a 2 s / depth-30 search for analysis and 6 s for the Maximum bot level.

### Level presets

| Level | Skill Level | Depth | Think time |
| --- | --- | --- | --- |
| Easy | 2 | 4 | 0.25 s |
| Club | 8 | 8 | 0.8 s |
| Strong | 15 | 14 | 1.8 s |
| Maximum | 20 | 40 | 6 s |

## Layout

```
src/
  App.tsx               game state, analysis loop, controls
  components/Board.tsx  board rendering, drag & drop, arrows
  components/Analyzer.tsx  best move panel, move list, history
  components/EvalBar.tsx
  components/Guide.tsx  the DonutSurge workflow
  lib/useStockfish.ts   engine client hook
  lib/useLive.ts        relay client for live positions
  components/LivePanel.tsx  live mode UI and reader snippets
  live/                 board readers, reader entry point, relay helpers
  lib/pieces.ts         piece glyphs and helpers
  sf/                   UCI client, engine worker, engine tests
public/engine/stockfish.js  the engine binary (GPLv3, ~1.6 MB)
```

## Licence and credits

- Engine: [Stockfish](https://stockfishchess.org/) via the
  [`stockfish.js`](https://github.com/nmrugg/stockfish.js) WASM build, **GPLv3**. The unmodified
  build and its `Copying.txt` ship in `public/engine/`, with attribution in
  `public/engine/NOTICE.md`.
- Move legality, SAN and FEN: [chess.js](https://github.com/jhlywa/chess.js), BSD-2-Clause.
- UI: React (MIT), Vite (MIT), TypeScript (Apache-2.0).

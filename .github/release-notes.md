# Chess Coach __VERSION__

Best-move coach powered by Stockfish (WASM) with a live-board reader.

## What's in this release

| File | What to do with it |
| --- | --- |
| `chess-coach-__VERSION__.tar.gz` | The built app. Unpack it and serve the folder (`npx serve .` or any static host), then open the page. No network calls — the engine ships inside. |
| `chess-coach-extension-__VERSION__.zip` | The live-board reader as an unpacked Chrome extension. Unzip, open `chrome://extensions`, switch on Developer mode, click **Load unpacked**, pick the folder. |
| `chess-coach-reader-__VERSION__.js` | The raw reader on its own, for userscript managers or the bookmarklet. |

## Using it

- **Analyze / Play**: open the app, drag pieces or paste a FEN, and follow the green arrow. Blue and amber are the runners-up.
- **Live board**: run `npm run dev` (or `npm run build && npm run serve`) from the source tree and keep the tab open. Then paste the console one-liner from the **Live** tab on the game page, or use the extension. A static host cannot serve the WebSocket relay, so the Live tab stays offline on hosted copies.

## Notes

- Engine: Stockfish 10 Multi-Variant WASM (GPLv3), unmodified, with its licence in `engine/Copying.txt`. Move legality and notation: chess.js.
- Reading a live board is outside assistance. This tool only recommends moves — it never plays them — but whether the site you play on allows engine help is their call.
- Built from commit `__SHA__` by GitHub Actions. Source: <https://github.com/arsnexc/Chess-Bot>

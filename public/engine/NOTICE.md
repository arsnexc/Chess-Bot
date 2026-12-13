# Stockfish (GPLv3)

`stockfish.js` in this directory is the WebAssembly build from the
[`stockfish.js`](https://www.npmjs.com/package/stockfish.js) npm package, version 10.0.2
("Stockfish 2019-08-15 Multi-Variant" by D. Dugovic, F. Fichter et al.).

- License: GNU General Public License v3 — see `Copying.txt` beside this file.
- Source: <https://github.com/nmrugg/stockfish.js> (which tracks
  <https://github.com/official-stockfish/Stockfish>).
- It is served as a plain static asset and loaded by a Web Worker; it is not bundled or
  modified. Anyone who receives this build can obtain the corresponding source at the links
  above.

Our own code (the app, the UCI client in `src/sf/`) is provided as-is for local use.

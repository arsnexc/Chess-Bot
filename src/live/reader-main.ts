// The reader that runs on the game page (loaded as a bookmarklet or as a file
// picked in the app's Live tab). It watches the board, works out every move that
// is played and streams positions to the app over the local relay.

import {
  countPieces,
  diffPositions,
  fenToSquares,
  readBoardFromDocument,
  squaresToFen,
  type DomDocument,
} from './reader';
// Enums are described structurally here, so the reader bundle stays a single
// file that can be dropped into any page.
type BridgeMessage =
  | { type: 'position'; squares: string[]; turn: 'w' | 'b'; source: string; fen?: string }
  | { type: 'move'; from: number; to: number; piece: string; captured?: string }
  | { type: 'recommend'; uci: string; san: string; score: number; line: string[] }
  | { type: 'joined' | 'peers'; peers?: number }
  | { type: 'hello'; room: string };

const normalizeRoom = (value: string): string =>
  value.trim().toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32) || 'default';

const ROOM_KEY = 'chesscoach.room';
const URL_KEY = 'chesscoach.bridge';

function readConfig(): { room: string; bridge: string } {
  const params = new URLSearchParams(location.search);
  const room = normalizeRoom(
    params.get('cc-room') ?? localStorage.getItem(ROOM_KEY) ?? roomFromCurrentUrl()
  );
  const appOrigin = params.get('cc-app');
  const guessed = appOrigin
    ? `${appOrigin.startsWith('https') ? 'wss' : 'ws'}://${new URL(appOrigin).host}/bridge`
    : '';
  const bridge = params.get('cc-bridge') ?? localStorage.getItem(URL_KEY) ?? guessed;
  if (room) localStorage.setItem(ROOM_KEY, room);
  if (bridge) localStorage.setItem(URL_KEY, bridge);
  return { room, bridge };
}

function roomFromCurrentUrl(): string {
  try {
    const table = new URL(location.href).searchParams.get('table');
    if (table) return normalizeRoom(table);
    return normalizeRoom(location.hostname);
  } catch {
    return 'default';
  }
}

const { room, bridge } = readConfig();

/* ------------------------------------------------------------------ */
/* panel                                                              */
/* ------------------------------------------------------------------ */

const PANEL_CSS = `
  #chess-coach-reader {
    position: fixed; right: 16px; bottom: 16px; z-index: 2147483000;
    width: 268px; font: 12px/1.45 ui-sans-serif, system-ui, sans-serif;
    background: #10161e; color: #e6edf3; border: 1px solid #2b3743;
    border-radius: 12px; box-shadow: 0 18px 50px rgba(0,0,0,.5); overflow: hidden;
  }
  #chess-coach-reader .hd {
    display: flex; align-items: center; justify-content: space-between;
    padding: 9px 11px; background: #17212b; border-bottom: 1px solid #2b3743;
    font-weight: 700; letter-spacing: .02em;
  }
  #chess-coach-reader .bd { padding: 10px 11px; display: flex; flex-direction: column; gap: 7px; }
  #chess-coach-reader .row { display: flex; align-items: center; gap: 6px; justify-content: space-between; }
  #chess-coach-reader .pill {
    font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: .05em;
    padding: 3px 7px; border-radius: 999px; border: 1px solid #2b3743; color: #8b98a5;
  }
  #chess-coach-reader .pill.on { color: #34d399; border-color: rgba(52,211,153,.4); background: rgba(52,211,153,.1); }
  #chess-coach-reader .pill.bad { color: #f87171; border-color: rgba(248,113,113,.4); background: rgba(248,113,113,.1); }
  #chess-coach-reader .best { font-size: 22px; font-weight: 800; color: #fff; }
  #chess-coach-reader .muted { color: #8b98a5; }
  #chess-coach-reader .small { font-size: 10px; }
  #chess-coach-reader button {
    background: #1c2530; color: #e6edf3; border: 1px solid #2b3743; border-radius: 8px;
    padding: 5px 8px; font-size: 11px; font-weight: 600; cursor: pointer;
  }
  #chess-coach-reader button:hover { border-color: #3a4858; }
  #chess-coach-reader input {
    flex: 1; min-width: 0; background: #0d1117; color: #e6edf3; border: 1px solid #2b3743;
    border-radius: 8px; padding: 5px 7px; font-size: 11px; font-family: ui-monospace, Menlo, monospace;
  }
  #chess-coach-reader .board { display: flex; align-items: center; gap: 8px; }
  #chess-coach-reader .grid {
    display: grid; grid-template-columns: repeat(8, 9px); grid-auto-rows: 9px; gap: 1px;
    border: 1px solid #2b3743; border-radius: 4px; overflow: hidden; flex: none;
  }
  #chess-coach-reader .sq { background: #7d8b7a; }
  #chess-coach-reader .sq.l { background: #e9e2cf; }
  #chess-coach-reader .sq.p { background-image: radial-gradient(circle, #111 30%, transparent 32%); }
  #chess-coach-reader .sq.P { background-image: radial-gradient(circle, #fff 30%, transparent 32%); }
`;

const style = document.createElement('style');
style.textContent = PANEL_CSS;
document.head.appendChild(style);

const panel = document.createElement('div');
panel.id = 'chess-coach-reader';

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const head = el('div', 'hd');
head.append(el('span', undefined, '♞ Chess Coach reader'), (() => {
  const pill = el('span', 'pill', 'connecting');
  pill.id = 'cc-state';
  return pill;
})());

const body = el('div', 'bd');

// shown while waiting for the app to introduce itself (extension mode)
const hintEl = el('div');
hintEl.hidden = true;
hintEl.style.cssText =
  'position:fixed;right:16px;bottom:16px;z-index:2147483000;max-width:280px;padding:10px 12px;' +
  'border-radius:10px;background:#10161e;color:#e6edf3;border:1px solid #2b3743;' +
  'font:12px/1.45 ui-sans-serif,system-ui,sans-serif;box-shadow:0 12px 30px rgba(0,0,0,.45);';
hintEl.textContent = 'Chess Coach reader is running. Open the Chess Coach app in another tab to connect.';
document.body.appendChild(hintEl);

// the app announces itself by opening a socket in this room from its own origin
function announce(showHint: boolean) {
  if (!showHint) return;
  hintEl.hidden = false;
  // The reader cannot know the app origin from a content script, so it listens
  // on this page for the app's pointer in `window.name`, which survives when the
  // app opens the game page itself. The relay handshake below is the main path.
}

announce(true);

function labelledRow(label: string, value: string): { row: HTMLDivElement; value: HTMLSpanElement } {
  const row = el('div', 'row');
  const left = el('span', 'muted', label);
  const right = el('span', undefined, value);
  row.append(left, right);
  return { row, value: right };
}

const sourceRow = labelledRow('board', 'looking…');
sourceRow.value.id = 'cc-source';

const boardRow = el('div', 'board');
const grid = el('div', 'grid');
grid.id = 'cc-grid';
const bestSide = el('div');
bestSide.style.flex = '1';
const bestLabel = el('div', 'muted small', 'best');
const best = el('div', 'best', '—');
best.id = 'cc-best';
const score = el('div', 'muted small', '');
score.id = 'cc-score';
bestSide.append(bestLabel, best, score);
boardRow.append(grid, bestSide);

const countRow = el('div', 'row');
const moves = el('span', 'muted', '0 moves seen');
moves.id = 'cc-moves';
const roomLabel = el('span', 'muted', '');
roomLabel.id = 'cc-room';
countRow.append(moves, roomLabel);

const bridgeRow = el('div', 'row');
const bridgeField = el('input');
bridgeField.id = 'cc-bridge';
bridgeField.placeholder = 'bridge url ws://…';
bridgeField.spellcheck = false;
const applyButton = el('button', undefined, 'save');
applyButton.id = 'cc-apply';
bridgeRow.append(bridgeField, applyButton);

const buttonRow = el('div', 'row');
const rescanButton = el('button', undefined, 'rescan');
rescanButton.id = 'cc-rescan';
const closeButton = el('button', undefined, 'close');
closeButton.id = 'cc-close';
buttonRow.append(rescanButton, closeButton);

body.append(sourceRow.row, boardRow, countRow, bridgeRow, buttonRow);
panel.append(head, body);

document.body.appendChild(panel);

const stateEl = document.getElementById('cc-state') as HTMLElement;
const sourceEl = document.getElementById('cc-source') as HTMLElement;
const bestEl = document.getElementById('cc-best') as HTMLElement;
const scoreEl = document.getElementById('cc-score') as HTMLElement;
const gridEl = document.getElementById('cc-grid') as HTMLElement;
const movesEl = document.getElementById('cc-moves') as HTMLElement;
const roomEl = document.getElementById('cc-room') as HTMLElement;
const bridgeInput = document.getElementById('cc-bridge') as HTMLInputElement;

bridgeInput.value = bridge;
roomEl.textContent = room;
closeButton.addEventListener('click', () => panel.remove());
applyButton.addEventListener('click', () => {
  localStorage.setItem(URL_KEY, bridgeInput.value.trim());
  location.reload();
});

/* ------------------------------------------------------------------ */
/* board tracking                                                     */
/* ------------------------------------------------------------------ */

let squares: string[] = new Array(64).fill('');
let pending: string[] | null = null;
let turn: 'w' | 'b' = 'w';
let moveCount = 0;
let source = '';
let scanTimer: number | undefined;

const gridCells: HTMLElement[] = [];
for (let i = 0; i < 64; i++) {
  const cell = document.createElement('div');
  cell.className = 'sq';
  gridCells.push(cell);
  gridEl.appendChild(cell);
}

function renderGrid() {
  let index = 0;
  for (let rank = 7; rank >= 0; rank--) {
    for (let file = 0; file < 8; file++) {
      const piece = squares[rank * 8 + file];
      const light = (rank + file) % 2 === 1;
      const cell = gridCells[index++];
      cell.className = `sq${light ? ' l' : ''}${piece ? ` ${piece}` : ''}`;
    }
  }
}

/** How many pieces changed between two snapshots. */
function changedCount(a: string[], b: string[]): number {
  let changed = 0;
  for (let i = 0; i < 64; i++) if (a[i] !== b[i]) changed++;
  return changed;
}

function scan() {
  const found = readBoardFromDocument(document as unknown as DomDocument);
  if (!found) {
    sourceEl.textContent = 'no board found';
    return;
  }
  if (found.squares.join('') === squares.join('')) {
    pending = null;
    return;
  }
  sourceEl.textContent = found.source;
  source = found.source;

  const previous = squares;
  const next = found.squares;

  // While a piece animates, the widget can briefly report two pieces on the
  // same square or a piece in flight. Wait for the same snapshot twice before
  // treating it as the settled position.
  if (changedCount(next, pending ?? previous) > 0) {
    const stable = pending !== null && pending.join('') === next.join('');
    if (!stable) {
      pending = next;
      return;
    }
  }
  pending = null;
  const hadPieces = countPieces(previous) > 0;

  // A reader that sees a fresh board (page reload, piece animation) keeps the
  // history coherent by only recording plausible single-piece moves.
  const diff = hadPieces ? diffPositions(previous, next) : null;
  if (diff && hadPieces) {
    moveCount++;
    movesEl.textContent = `${moveCount} moves seen`;
    send({
      type: 'move',
      from: diff.from,
      to: diff.to,
      piece: diff.piece,
      captured: diff.captured,
    });
  }
  squares = next;
  renderGrid();

  send({
    type: 'position',
    squares: next,
    turn,
    source,
    fen: squaresToFen(next, turn),
  });
}

function send(message: BridgeMessage | Record<string, unknown>) {
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

/* ------------------------------------------------------------------ */
/* relay connection                                                   */
/* ------------------------------------------------------------------ */

let socket: WebSocket | null = null;
let reconnectDelay = 800;

function connect() {
  const url = `${bridgeInput.value.trim()}?room=${encodeURIComponent(room)}`;
  try {
    socket = new WebSocket(url);
  } catch {
    setState('bad', 'ws blocked');
    return;
  }
  socket.onopen = () => {
    reconnectDelay = 800;
    setState('on', 'live');
    send({ type: 'hello', room });
    if (countPieces(squares)) {
      send({ type: 'position', squares, turn, source, fen: squaresToFen(squares, turn) });
    }
  };
  socket.onclose = () => {
    setState('bad', 'offline');
    setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 15000);
  };
  socket.onerror = () => setState('bad', 'error');
  socket.onmessage = (ev) => {
    let msg: BridgeMessage;
    try {
      msg = JSON.parse(String(ev.data));
    } catch {
      return;
    }
    if (msg.type === 'recommend') {
      bestEl.textContent = msg.san || msg.uci;
      const p = msg.score / 100;
      scoreEl.textContent = `${p > 0 ? '+' : ''}${p.toFixed(2)}${msg.line?.length ? ` · ${msg.line.slice(0, 4).join(' ')}` : ''}`;
    } else if (msg.type === 'joined' || msg.type === 'peers') {
      setState('on', 'live');
    } else if ((msg as { type: string }).type === 'app-hello') {
      // the app found us; switch to the app's relay and show the panel
      const target = (msg as unknown as { bridge?: string }).bridge;
      reveal();
      setState('on', 'live');
      if (target && target !== bridgeInput.value.trim()) {
        bridgeInput.value = target;
        localStorage.setItem(URL_KEY, target);
        socket?.close();
        return;
      }
      send({ type: 'reader-ready', room });
      if (countPieces(squares)) {
        send({ type: 'position', squares, turn, source, fen: squaresToFen(squares, turn) });
      }
    }
  };
}

function setState(kind: 'on' | 'bad', text: string) {
  stateEl.className = `pill ${kind}`;
  stateEl.textContent = text;
}

/* ------------------------------------------------------------------ */
/* boot                                                               */
/* ------------------------------------------------------------------ */

// An unpacked extension injects this file as a content script. It cannot know
// which site you are on, so it stays quiet until the Chess Coach app says hello.
const extensionMode =
  !new URLSearchParams(location.search).get('cc-app') && location.protocol !== 'file:';
const quiet = extensionMode;

if (quiet) panel.style.display = 'none';

function reveal() {
  if (panel.style.display !== 'none') return;
  panel.style.display = '';
  hintEl.hidden = true;
}

// Load a FEN if the app sends one for debugging: ?cc-fen=...
const fenParam = new URLSearchParams(location.search).get('cc-fen');
if (fenParam) squares = fenToSquares(fenParam);

// Start reading the page and dial the relay. Without this the panel only ever
// reacted to events and never produced a position.
const SCAN_MS = 500;
scan();
scanTimer = window.setInterval(scan, SCAN_MS);
connect();



// The app can ask for a rescan (e.g. after the user starts the game).
window.addEventListener('message', (ev) => {
  const data = ev.data as
    | { type?: string; room?: string; bridge?: string; turn?: 'w' | 'b' }
    | undefined;
  if (!data) return;
  if (data.type === 'chesscoach:hello') {
    // the app introduces itself: adopt its relay and show the panel
    if (data.bridge) {
      bridgeInput.value = data.bridge;
      localStorage.setItem(URL_KEY, data.bridge);
    }
    reveal();
    if (!socket) connect();
    else send({ type: 'reader-ready', room });
  }
  if (data.type === 'chesscoach:rescan') scan();
  if (data?.type === 'chesscoach:turn' && (data as { turn?: 'w' | 'b' }).turn) {
    turn = (data as { turn: 'w' | 'b' }).turn;
    send({ type: 'position', squares, turn, source, fen: squaresToFen(squares, turn) });
  }
});

rescanButton.addEventListener('click', () => {
  squares = new Array(64).fill('');
  pending = null;
  scan();
});

window.addEventListener('beforeunload', () => {
  if (scanTimer) clearInterval(scanTimer);
});

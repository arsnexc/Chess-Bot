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

const panel = document.createElement('div');
panel.id = 'chess-coach-reader';
panel.innerHTML = `
  <style>
    #chess-coach-reader {
      position: fixed; right: 16px; bottom: 16px; z-index: 2147483000;
      width: 260px; font: 12px/1.45 ui-sans-serif, system-ui, sans-serif;
      background: #10161e; color: #e6edf3; border: 1px solid #2b3743;
      border-radius: 12px; box-shadow: 0 18px 50px rgba(0,0,0,.5);
      overflow: hidden;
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
    #chess-coach-reader button {
      background: #1c2530; color: #e6edf3; border: 1px solid #2b3743; border-radius: 8px;
      padding: 5px 8px; font-size: 11px; font-weight: 600; cursor: pointer;
    }
    #chess-coach-reader button:hover { border-color: #3a4858; }
    #chess-coach-reader input {
      flex: 1; min-width: 0; background: #0d1117; color: #e6edf3; border: 1px solid #2b3743;
      border-radius: 8px; padding: 5px 7px; font-size: 11px; font-family: ui-monospace, Menlo, monospace;
    }
    #chess-coach-reader .board { display: flex; align-items: center; gap: 6px; }
    #chess-coach-reader .grid {
      display: grid; grid-template-columns: repeat(8, 9px); grid-auto-rows: 9px; gap: 1px;
      border: 1px solid #2b3743; border-radius: 4px; overflow: hidden;
    }
    #chess-coach-reader .sq { background: #7d8b7a; }
    #chess-coach-reader .sq.l { background: #e9e2cf; }
    #chess-coach-reader .sq.p::after {
      content: ''; display: block; width: 100%; height: 100%;
      background: radial-gradient(circle, #111 30%, transparent 32%);
    }
    #chess-coach-reader .sq.P::after {
      content: ''; display: block; width: 100%; height: 100%;
      background: radial-gradient(circle, #fff 30%, transparent 32%);
    }
  </style>
  <div class="hd"><span>♞ Chess Coach reader</span><span class="pill" id="cc-state">connecting</span></div>
  <div class="bd">
    <div class="row"><span class="muted">board</span><span id="cc-source">looking…</span></div>
    <div class="board">
      <div class="grid" id="cc-grid"></div>
      <div style="flex:1">
        <div class="muted" style="font-size:10px">best</div>
        <div class="best" id="cc-best">—</div>
        <div class="muted" id="cc-score"></div>
      </div>
    </div>
    <div class="row">
      <span class="muted" id="cc-moves">0 moves seen</span>
      <span class="muted" id="cc-room"></span>
    </div>
    <div class="row">
      <input id="cc-bridge" placeholder="bridge url ws://…" />
      <button id="cc-apply">save</button>
    </div>
    <div class="row">
      <button id="cc-rescan">rescan</button>
      <button id="cc-close">close</button>
    </div>
  </div>
`;
document.body.appendChild(panel);

const $ = <T extends HTMLElement>(id: string) => panel.querySelector(`#${id}`) as T;
const stateEl = $('cc-state');
const sourceEl = $('cc-source');
const bestEl = $('cc-best');
const scoreEl = $('cc-score');
const gridEl = $('cc-grid');
const movesEl = $('cc-moves');
const roomEl = $('cc-room');
const bridgeInput = $<HTMLInputElement>('cc-bridge');

bridgeInput.value = bridge;
roomEl.textContent = room;
$('cc-close').addEventListener('click', () => panel.remove());
$('cc-apply').addEventListener('click', () => {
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

function renderGrid() {
  const cells: string[] = [];
  for (let rank = 7; rank >= 0; rank--) {
    for (let file = 0; file < 8; file++) {
      const piece = squares[rank * 8 + file];
      const light = (rank + file) % 2 === 1;
      cells.push(`<div class="sq ${light ? 'l' : ''} ${piece || ''}"></div>`);
    }
  }
  gridEl.innerHTML = cells.join('');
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

// Load a FEN if the app sends one for debugging: ?cc-fen=...
const fenParam = new URLSearchParams(location.search).get('cc-fen');
if (fenParam) squares = fenToSquares(fenParam);

renderGrid();
scan();
scanTimer = window.setInterval(scan, 350);
connect();

// The app can ask for a rescan (e.g. after the user starts the game).
window.addEventListener('message', (ev) => {
  const data = ev.data as { type?: string } | undefined;
  if (data?.type === 'chesscoach:rescan') scan();
  if (data?.type === 'chesscoach:turn' && (data as { turn?: 'w' | 'b' }).turn) {
    turn = (data as { turn: 'w' | 'b' }).turn;
    send({ type: 'position', squares, turn, source, fen: squaresToFen(squares, turn) });
  }
});

$('cc-rescan').addEventListener('click', () => {
  squares = new Array(64).fill('');
  pending = null;
  scan();
});

window.addEventListener('beforeunload', () => {
  if (scanTimer) clearInterval(scanTimer);
});

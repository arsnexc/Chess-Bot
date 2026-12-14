// The on-page panel: its own copy of the board (so highlighting is safe), the
// best-move arrows, the top lines and the move list. It reads and writes only
// its own DOM and never touches the game's elements.

import type { Line, SearchResult } from '../sf/uci';

export interface PanelHandles {
  root: HTMLDivElement;
  panel: HTMLDivElement;
  /** repaint the internal board from the game's squares */
  setPosition: (squares: string[], turn: 'w' | 'b', flip: boolean, lastMove: { from: number; to: number } | null) => void;
  setStatus: (text: string, tone: 'ok' | 'warn' | 'bad') => void;
  setSource: (text: string) => void;
  setThinking: (info: { depth: number; score: number; mate: number | null } | null) => void;
  setResult: (result: SearchResult | null) => void;
  setEngine: (text: string) => void;
  setPlaying: (playing: boolean) => void;
  setEnabled: (enabled: boolean) => void;
  setShowArrows: (show: boolean) => void;
  setEngineFailed: (message: string) => void;
  /** show whose move it is; the page rarely says, so this is also a control */
  setTurn: (turn: 'w' | 'b') => void;
  /** redraw the size/position of the arrow layer after a layout change */
  syncBoard: () => void;
  onPlay: (() => void) | null;
  isEnabled: () => boolean;
}

const CSS = `
  #cc-coach {
    position: fixed; right: 14px; bottom: 14px; z-index: 2147483000;
    width: 292px; font: 12px/1.45 ui-sans-serif, system-ui, -apple-system, sans-serif;
    background: #0f151c; color: #e6edf3; border: 1px solid #26313d;
    border-radius: 12px; box-shadow: 0 18px 50px rgba(0,0,0,.55);
    overflow: hidden; user-select: none;
  }
  #cc-coach .hd {
    display: flex; align-items: center; gap: 8px; justify-content: space-between;
    padding: 8px 10px; background: #151d26; border-bottom: 1px solid #26313d;
  }
  #cc-coach .title { font-weight: 700; letter-spacing: .02em; }
  #cc-coach .pill {
    font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: .05em;
    padding: 2px 7px; border-radius: 999px; border: 1px solid #2b3743; color: #93a1b0;
  }
  #cc-coach .pill.ok { color: #34d399; border-color: rgba(52,211,153,.45); background: rgba(52,211,153,.1); }
  #cc-coach .pill.warn { color: #fbbf24; border-color: rgba(251,191,36,.45); background: rgba(251,191,36,.1); }
  #cc-coach .pill.bad { color: #f87171; border-color: rgba(248,113,113,.45); background: rgba(248,113,113,.1); }
  #cc-coach .bd { padding: 9px 10px 10px; display: flex; flex-direction: column; gap: 8px; }
  #cc-coach .mini { position: relative; width: 160px; height: 160px; margin: 0 auto; border-radius: 6px; overflow: hidden; }
  #cc-coach .mini .sq { position: absolute; width: 12.5%; height: 12.5%; box-sizing: border-box; }
  #cc-coach .mini .sq.l { background: #b9c3ac; }
  #cc-coach .mini .sq.d { background: #6d7b6a; }
  #cc-coach .mini .sq.last { box-shadow: inset 0 0 0 2px rgba(56,189,248,.75); }
  #cc-coach .mini .pc { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 14px; line-height: 1; }
  #cc-coach .mini .pc.w { color: #fff; text-shadow: 0 0 2px #000, 0 1px 2px rgba(0,0,0,.8); }
  #cc-coach .mini .pc.b { color: #111; text-shadow: 0 0 2px #fff8, 0 1px 2px rgba(255,255,255,.35); }
  #cc-coach svg.arrows { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
  #cc-coach .best { display: flex; align-items: baseline; gap: 8px; }
  #cc-coach .best .san { font-size: 26px; font-weight: 800; letter-spacing: -.01em; }
  #cc-coach .best .eval { font-variant-numeric: tabular-nums; font-weight: 700; }
  #cc-coach .pos { color: #34d399; }
  #cc-coach .neg { color: #f87171; }
  #cc-coach .line { color: #9fb0c0; font-family: ui-monospace, Menlo, monospace; font-size: 11px; }
  #cc-coach .alts { display: flex; flex-direction: column; gap: 3px; }
  #cc-coach .alt { display: flex; gap: 6px; align-items: baseline; font-size: 11.5px; }
  #cc-coach .alt .idx { width: 12px; color: #6b7a89; }
  #cc-coach .alt .san { font-weight: 600; min-width: 48px; }
  #cc-coach .alt .sc { font-variant-numeric: tabular-nums; }
  #cc-coach .alt .pv { color: #8b98a5; font-family: ui-monospace, Menlo, monospace; font-size: 10.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
  #cc-coach .row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  #cc-coach .moves { font-family: ui-monospace, Menlo, monospace; font-size: 10.5px; color: #9fb0c0; max-height: 46px; overflow: hidden; }
  #cc-coach button {
    background: #1b2430; color: #e6edf3; border: 1px solid #2b3743; border-radius: 7px;
    padding: 4px 8px; font-size: 11px; font-weight: 600; cursor: pointer;
  }
  #cc-coach button:hover { border-color: #3a4858; }
  #cc-coach button.on { background: #1d4ed8; border-color: #1d4ed8; }
  #cc-coach button:disabled { opacity: .5; cursor: default; }
  #cc-coach .tiny { font-size: 10px; color: #8b98a5; }
  #cc-coach .warnbox {
    border: 1px solid rgba(251,191,36,.4); background: rgba(251,191,36,.08); color: #fde68a;
    border-radius: 8px; padding: 6px 8px; font-size: 10.5px; line-height: 1.4;
  }
  #cc-coach .hidden { display: none !important; }
`;

const GLYPH: Record<string, string> = {
  p: '♟', n: '♞', b: '♝', r: '♜', q: '♛', k: '♚',
  P: '♙', N: '♘', B: '♗', R: '♖', Q: '♕', K: '♔',
};

const ARROW_COLOURS = ['#22c55e', '#3b82f6', '#f59e0b'];
const SVG_NS = 'http://www.w3.org/2000/svg';

/** Lets the content script show a message on the source line without a redraw. */
let diagnoseFlash: ((message: string) => void) | null = null;

export function flashSource(message: string): void {
  diagnoseFlash?.(message);
}

function squareXY(square: number, flip: boolean): { x: number; y: number } {
  const file = square & 7;
  const rank = square >> 3;
  return {
    x: flip ? 7 - file : file,
    y: flip ? rank : 7 - rank,
  };
}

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

export function createPanel(): PanelHandles {
  const style = el('style');
  style.textContent = CSS;
  document.head.appendChild(style);

  const panel = el('div');
  panel.id = 'cc-coach';

  const head = el('div', 'hd');
  head.append(el('span', 'title', '♞ Chess Coach'));
  const status = el('span', 'pill', 'starting');
  head.append(status);
  panel.append(head);

  const body = el('div', 'bd');
  panel.append(body);

  // --- warning about engine help -------------------------------------------
  const warn = el('div', 'warnbox');
  warn.textContent =
    'Engine help on a live PvP game may break the site rules — check before you rely on it. This panel only shows moves; it never plays them.';
  body.append(warn);

  // --- mini board ----------------------------------------------------------
  const mini = el('div', 'mini');
  const cells: HTMLDivElement[] = [];
  for (let i = 0; i < 64; i++) {
    const cell = el('div', 'sq');
    cells.push(cell);
    mini.append(cell);
  }
  const pieceLayer = el('div');
  pieceLayer.style.cssText = 'position:absolute;inset:0;';
  const pieceNodes = new Map<number, HTMLDivElement>();
  for (let i = 0; i < 64; i++) {
    const pc = el('div', 'pc');
    pc.style.cssText = 'left:0;top:0;width:12.5%;height:12.5%;position:absolute;';
    mini.append(pc);
    pieceNodes.set(i, pc);
  }
  mini.append(pieceLayer);
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'arrows');
  svg.setAttribute('viewBox', '0 0 8 8');
  mini.append(svg);
  body.append(mini);

  // --- best move + lines ---------------------------------------------------
  const bestRow = el('div', 'best');
  const bestSan = el('span', 'san', '—');
  const bestEval = el('span', 'eval', '');
  bestRow.append(bestSan, bestEval);
  body.append(bestRow);
  const bestLine = el('div', 'line', '');
  body.append(bestLine);

  const alts = el('div', 'alts');
  body.append(alts);

  const movesEl = el('div', 'moves', '');
  body.append(movesEl);

  // --- controls ------------------------------------------------------------
  const row = el('div', 'row');
  const toggle = el('button', undefined, 'Pause');
  toggle.id = 'cc-toggle';
  const playBtn = el('button', undefined, 'Best move');
  playBtn.id = 'cc-play';
  playBtn.title = 'Highlight the move on your copy of the board';
  const hideBtn = el('button', undefined, 'Hide');
  hideBtn.id = 'cc-hide';
  hideBtn.title = 'Collapse to a small tab; analysis keeps running';
  const rescanBtn = el('button', undefined, 'Rescan');
  rescanBtn.id = 'cc-rescan';
  row.append(toggle, playBtn, rescanBtn, hideBtn);
  body.append(row);

  const turnBtn = el('button', undefined, 'White to move');
  turnBtn.id = 'cc-turn';
  turnBtn.title = 'Heads up: the page does not always say whose move it is. Click to switch.';
  turnBtn.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('chesscoach:turn', { detail: {} }));
  });
  row.append(turnBtn);

  const foot = el('div', 'tiny engine', '');
  body.append(foot);

  // where the position was read from: kept separate so it is always visible,
  // even after the depth line replaces everything else
  const sourceLine = el('div', 'tiny source', '');
  sourceLine.title = 'Click to copy a report of what the reader sees on this page';
  sourceLine.style.cursor = 'pointer';
  sourceLine.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('chesscoach:diagnose', { detail: {} }));
  });
  body.append(sourceLine);

  /** Briefly shows a message on the source line, then puts the real one back. */
  let flashTimer = 0;
  const flashSource = (message: string) => {
    const original = sourceLine.textContent ?? '';
    sourceLine.textContent = message;
    window.clearTimeout(flashTimer);
    flashTimer = window.setTimeout(() => {
      sourceLine.textContent = original;
    }, 4000);
  };
  diagnoseFlash = flashSource;

  document.body.append(panel);

  // collapsed tab, so a game is never blocked by the panel
  const tab = el('button');
  tab.id = 'cc-coach-tab';
  tab.textContent = '♞ coach';
  tab.className = 'cc-tab';
  tab.style.cssText = `display:none;position:fixed;right:14px;bottom:14px;z-index:2147483000;
    background:#151d26;color:#e6edf3;border:1px solid #26313d;border-radius:999px;
    padding:6px 12px;font:600 11px ui-sans-serif,system-ui,sans-serif;cursor:pointer;`;
  document.body.append(tab);

  const handles: PanelHandles = {
    root: panel,
    panel,
    onPlay: null,
    isEnabled: () => enabled,
    syncBoard: () => {},
    setPosition(squares, turn, flip, lastMove) {
      let lastSquare = -1;
      let lastTarget = -1;
      if (lastMove) {
        lastSquare = lastMove.from;
        lastTarget = lastMove.to;
      }
      for (let i = 0; i < 64; i++) {
        const cell = cells[i];
        const light = ((i & 7) + (i >> 3)) % 2 === 1;
        const { x, y } = squareXY(i, flip);
        cell.className = `sq ${light ? 'l' : 'd'}${i === lastSquare || i === lastTarget ? ' last' : ''}`;
        cell.style.left = `${x * 12.5}%`;
        cell.style.top = `${y * 12.5}%`;
        const node = pieceNodes.get(i)!;
        const glyph = squares[i] ? GLYPH[squares[i]] ?? '' : '';
        node.textContent = glyph;
        node.className = `pc ${squares[i] ? (squares[i] === squares[i].toUpperCase() ? 'w' : 'b') : ''}`;
        node.style.left = `${x * 12.5}%`;
        node.style.top = `${y * 12.5}%`;
      }
      turnFlip = flip;
      currentSquares = squares;
    },
    setStatus(text, tone) {
      status.className = `pill ${tone}`;
      status.textContent = text;
    },
    setSource(text) {
      sourceLine.textContent = text;
    },
    setThinking(info) {
      if (!info) {
        evalStream.textContent = '';
        return;
      }
      evalStream.textContent = formatEval(info.score, info.mate);
    },
    setResult(result) {
      clearArrows();
      // which position this answer belongs to — visible for debugging, and the
      // guard against showing a stale move after the board has moved on
      if (result?.fen) panel.dataset.fen = result.fen;
      if (!result) {
        delete panel.dataset.fen;
        bestSan.textContent = '—';
        bestEval.textContent = '';
        bestEval.className = 'eval';
        bestLine.textContent = '';
        alts.replaceChildren();
        return;
      }
      const top = result.lines[0];
      bestSan.textContent = top?.san ?? result.bestSan ?? '—';
      bestEval.textContent = formatEval(result.score, result.mate);
      bestEval.className = `eval ${result.score >= 0 ? 'pos' : 'neg'}`;
      bestLine.textContent = result.pvSan?.length ? result.pvSan.slice(0, 6).join(' ') : '';
      alts.replaceChildren();
      result.lines.slice(1, 3).forEach((line: Line, index) => {
        const alt = el('div', 'alt');
        alt.append(el('span', 'idx', String(index + 2)));
        alt.append(el('span', 'san', line.san));
        const score = el('span', `sc ${line.score >= 0 ? 'pos' : 'neg'}`, formatEval(line.score, line.mate));
        alt.append(score);
        const pv = el('span', 'pv', line.pv.slice(1, 6).join(' '));
        alt.append(pv);
        alts.append(alt);
      });
      drawArrows(result);
    },
    setEngine(text) {
      foot.textContent = text;
    },
    setPlaying(playing) {
      playingHighlight = playing;
      playBtn.className = playing ? 'on' : '';
    },
    setShowArrows(next) {
      showArrows = next;
      if (!next) clearArrows();
    },
    setEnabled(next) {
      enabled = next;
      toggle.textContent = next ? 'Pause' : 'Resume';
      toggle.className = next ? '' : 'on';
    },
    setTurn(turn) {
      turnBtn.textContent = turn === 'w' ? 'White to move' : 'Black to move';
      turnBtn.className = turn === 'w' ? 'turn-w' : 'turn-b';
    },
    setEngineFailed(message) {
      warn.textContent = `Engine could not start on this page: ${message}. Analysis is unavailable here.`;
      warn.className = 'warnbox bad';
    },
  };

  /* ------------------------------ internals ------------------------------ */

  let flipBoard = false;
  let turnFlip = false;
  let currentSquares: string[] = new Array(64).fill('');
  let enabled = true;
  let showArrows = true;
  let playingHighlight = false;
  let arrows: SVGElement[] = [];

  const evalStream = el('span', 'tiny', '');
  body.append(evalStream);

  function formatEval(score: number, mate: number | null): string {
    if (mate !== null && mate !== undefined) return `M${Math.abs(mate)}${mate < 0 ? ' (against)' : ''}`;
    const pawns = score / 100;
    return `${pawns > 0 ? '+' : ''}${pawns.toFixed(2)}`;
  }

  function clearArrows() {
    for (const arrow of arrows) arrow.remove();
    arrows = [];
  }

  function drawArrows(result: SearchResult) {
    clearArrows();
    if (!playingHighlight || !showArrows) return;
    result.lines.slice(0, 3).forEach((candidate: Line, index) => {
      const from = 'abcdefgh'.indexOf(candidate.uci[0]) + (parseInt(candidate.uci[1], 10) - 1) * 8;
      const to = 'abcdefgh'.indexOf(candidate.uci[2]) + (parseInt(candidate.uci[3], 10) - 1) * 8;
      if (!Number.isFinite(from) || !Number.isFinite(to)) return;
      const a = squareXY(from, turnFlip);
      const b = squareXY(to, turnFlip);
      const x1 = a.x + 0.5;
      const y1 = a.y + 0.5;
      const x2 = b.x + 0.5;
      const y2 = b.y + 0.5;
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const head = 0.34;
      const shaftEndX = x2 - Math.cos(angle) * head * 0.9;
      const shaftEndY = y2 - Math.sin(angle) * head * 0.9;
      const line = document.createElementNS(SVG_NS, 'line');
      line.setAttribute('x1', String(x1));
      line.setAttribute('y1', String(y1));
      line.setAttribute('x2', String(shaftEndX));
      line.setAttribute('y2', String(shaftEndY));
      line.setAttribute('stroke', ARROW_COLOURS[index] ?? '#22c55e');
      line.setAttribute('stroke-width', '0.16');
      line.setAttribute('stroke-linecap', 'round');
      line.setAttribute('opacity', index === 0 ? '0.95' : '0.7');
      const headPath = document.createElementNS(SVG_NS, 'polygon');
      const left = angle + Math.PI * 0.86;
      const right = angle - Math.PI * 0.86;
      headPath.setAttribute(
        'points',
        `${x2},${y2} ${x2 + Math.cos(left) * head},${y2 + Math.sin(left) * head} ${x2 + Math.cos(right) * head},${y2 + Math.sin(right) * head}`
      );
      headPath.setAttribute('fill', ARROW_COLOURS[index] ?? '#22c55e');
      headPath.setAttribute('opacity', index === 0 ? '0.95' : '0.7');
      svg.append(line, headPath);
      arrows.push(line, headPath);
    });
    void currentSquares;
    void flipBoard;
  }

  // keep the arrow layer aligned if the panel is resized or the window changes
  handles.syncBoard = () => {
    if (svg.parentElement) svg.setAttribute('viewBox', '0 0 8 8');
  };

  // --- wiring -------------------------------------------------------------
  toggle.addEventListener('click', () => {
    enabled = !enabled;
    handles.setEnabled(enabled);
    handles.setStatus(enabled ? 'watching' : 'paused', enabled ? 'ok' : 'warn');
    window.dispatchEvent(new CustomEvent('chesscoach:toggle', { detail: { enabled } }));
  });
  playBtn.addEventListener('click', () => {
    playingHighlight = !playingHighlight;
    handles.setPlaying(playingHighlight);
    handles.onPlay?.();
    window.dispatchEvent(new CustomEvent('chesscoach:replay', { detail: { playing: playingHighlight } }));
  });
  hideBtn.addEventListener('click', () => {
    panel.style.display = 'none';
    tab.style.display = '';
  });
  tab.addEventListener('click', () => {
    panel.style.display = '';
    tab.style.display = 'none';
  });
  rescanBtn.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('chesscoach:rescan'));
  });
  window.addEventListener('resize', handles.syncBoard);

  handles.setEnabled(true);
  return handles;
}

export function setMoves(panel: PanelHandles, san: string[]): void {
  const moves = panel.root.querySelector('#cc-coach .moves');
  if (!moves) return;
  const text = san
    .map((move, index) => (index % 2 === 0 ? `${index / 2 + 1}. ${move}` : move))
    .join(' ');
  moves.textContent = text;
}

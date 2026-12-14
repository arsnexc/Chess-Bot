import { useMemo, useState } from 'react';
import { parseFenPlacement, glyphFor, squareLabel } from '../lib/pieces';
import { Chess } from 'chess.js';

export interface Arrow {
  from: number;
  to: number;
  color: string;
  label?: string;
}

interface BoardProps {
  fen: string;
  orientation: 'white' | 'black';
  selected: number | null;
  targets: Map<number, string[]>; // target square -> moves (uci)
  lastMoveUci: string | null;
  arrows: Arrow[];
  onSquareClick: (sq: number) => void;
  onDropMove: (from: number, to: number) => void;
  editable?: boolean;
  paletteCode?: number;
}

function squareIndexFromUci(uci: string): [number, number] {
  const file = (c: string) => 'abcdefgh'.indexOf(c);
  const from = (parseInt(uci[1], 10) - 1) * 8 + file(uci[0]);
  const to = (parseInt(uci[3], 10) - 1) * 8 + file(uci[2]);
  return [from, to];
}

export function Board({
  fen,
  orientation,
  selected,
  targets,
  lastMoveUci,
  arrows,
  onSquareClick,
  onDropMove,
  editable = false,
  paletteCode = 0,
}: BoardProps) {
  const board = useMemo(() => parseFenPlacement(fen), [fen]);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [hoverSq, setHoverSq] = useState<number | null>(null);

  const lastMove = lastMoveUci ? squareIndexFromUci(lastMoveUci) : null;

  // ring the king in red only when it is actually attacked
  const checkSquare = useMemo(() => {
    if (editable) return null;
    try {
      const game = new Chess(fen);
      if (!game.inCheck()) return null;
      const turn = game.turn();
      const board = parseFenPlacement(fen);
      const kingCode = (turn === 'w' ? 0 : 8) | 6; // colour << 3 | KING
      for (let sq = 0; sq < 64; sq++) if (board[sq] === kingCode) return sq;
      return null;
    } catch {
      return null;
    }
  }, [fen, editable]);

  const rows = orientation === 'white' ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
  const cols = orientation === 'white' ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];

  const handleClick = (sq: number) => {
    if (editable) {
      onSquareClick(sq);
      return;
    }
    onSquareClick(sq);
  };

  const arrowPath = (from: number, to: number, color: string) => {
    const coord = (sq: number) => {
      const file = sq & 7;
      const rank = sq >> 3;
      const col = orientation === 'white' ? file : 7 - file;
      const row = orientation === 'white' ? 7 - rank : rank;
      return [12.5 + col * 12.5, 12.5 + row * 12.5] as const;
    };
    const [f, fr] = coord(from);
    const [t, tr] = coord(to);
    const dx = t - f;
    const dy = tr - fr;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const head = 5.4;
    const sx = f + ux * 3.4;
    const sy = fr + uy * 3.4;
    const ex = t - ux * 2.6;
    const ey = tr - uy * 2.6;
    const bx = ex - ux * head;
    const by = ey - uy * head;
    const px = -uy * head * 0.62;
    const py = ux * head * 0.62;
    return {
      line: `M ${sx} ${sy} L ${bx} ${by}`,
      head: `M ${ex} ${ey} L ${bx + px} ${by + py} L ${bx - px} ${by - py} Z`,
      color,
    };
  };

  return (
    <div className={`board-wrap ${editable ? 'editable' : ''}`}>
      <div className="board" aria-label="chess board">
        {rows.map((rank) =>
          cols.map((file) => {
            const sq = rank * 8 + file;
            const code = board[sq];
            const light = (rank + file) % 2 === 1;
            const isSelected = selected === sq;
            const isTarget = targets.has(sq);
            const isLast = lastMove && (lastMove[0] === sq || lastMove[1] === sq);
            const isCheck = checkSquare === sq && !editable;
            const dragging = dragFrom === sq;
            return (
              <div
                key={sq}
                className={[
                  'square',
                  light ? 'light' : 'dark',
                  isSelected ? 'selected' : '',
                  isLast ? 'last' : '',
                  isTarget ? 'target' : '',
                  hoverSq === sq && dragFrom !== null ? 'drop-hover' : '',
                  isCheck ? 'check' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                onClick={() => handleClick(sq)}
                onDragOver={(e) => {
                  if (dragFrom === null) return;
                  e.preventDefault();
                  setHoverSq(sq);
                }}
                onDragLeave={() => setHoverSq(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragFrom !== null && dragFrom !== sq) onDropMove(dragFrom, sq);
                  setDragFrom(null);
                  setHoverSq(null);
                }}
                data-square={squareLabel(sq)}
              >
                {code ? (
                  <span
                    className={`piece ${code >> 3 === 0 ? 'white-piece' : 'black-piece'} ${dragging ? 'dragging' : ''}`}
                    draggable={!editable}
                    onDragStart={(e) => {
                      e.dataTransfer.setData('text/plain', String(sq));
                      e.dataTransfer.effectAllowed = 'move';
                      setDragFrom(sq);
                    }}
                    onDragEnd={() => {
                      setDragFrom(null);
                      setHoverSq(null);
                    }}
                  >
                    {glyphFor(code)}
                  </span>
                ) : null}
                {isTarget ? (
                  code || (lastMove && lastMove[1] === sq) ? <span className="ring" /> : <span className="dot" />
                ) : null}
                {isCheck ? <span className="check-glow" /> : null}
                {file === cols[0] ? <span className="coord rank">{rank + 1}</span> : null}
                {rank === rows[7] ? <span className="coord file">{'abcdefgh'[file]}</span> : null}
              </div>
            );
          })
        )}

        <svg className="arrow-layer" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
          {arrows.map((a, i) => {
            const p = arrowPath(a.from, a.to, a.color);
            return (
              <g key={`${a.from}-${a.to}-${i}`} opacity={0.82}>
                <path d={p.line} stroke={a.color} strokeWidth={2.1} fill="none" strokeLinecap="round" />
                <path d={p.head} fill={a.color} />
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

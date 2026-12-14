import type { SearchResult } from '../sf/uci';

interface AnalyzerProps {
  result: SearchResult | null;
  thinking: boolean;
  history: { san: string; uci: string; fen: string; color: 'w' | 'b' }[];
  onJump: (index: number) => void;
  /** number of plies played in the position currently on the board */
  currentPly: number;
  progressDepth: number;
}

export function scoreText(score: number, mate: number | null): string {
  if (mate !== null) return `M${Math.abs(mate)}${mate < 0 ? ' (being mated)' : ''}`;
  const p = score / 100;
  return `${p > 0 ? '+' : ''}${p.toFixed(2)}`;
}

export function humanEval(score: number, mate: number | null): string {
  if (mate !== null) return mate > 0 ? 'Forced mate for the side to move' : 'Side to move is getting mated';
  const p = score / 100;
  if (Math.abs(p) < 0.4) return 'Dead equal';
  if (Math.abs(p) < 1) return p > 0 ? 'Slight edge' : 'Slight edge against';
  if (Math.abs(p) < 2) return p > 0 ? 'Clearly better' : 'Clearly worse';
  if (Math.abs(p) < 4) return p > 0 ? 'Winning' : 'Losing';
  return p > 0 ? 'Completely winning' : 'Completely losing';
}

export function Analyzer({ result, thinking, history, onJump, currentPly, progressDepth }: AnalyzerProps) {
  const best = result?.lines[0];
  const turn = result ? 'side to move' : '';

  return (
    <div className="panel analyzer">
      <header className="panel-head">
        <h2>Best move</h2>
        {thinking ? (
          <span className="pill live">depth {progressDepth || 1}…</span>
        ) : (
          <span className="pill ok">ready</span>
        )}
      </header>

      {result?.gameOver ? (
        <div className="gameover">
          <strong>Game over</strong>
          <span>{result.resultText}</span>
        </div>
      ) : best ? (
        <>
          <div className="best-move">
            <span className="best-san">{best.san}</span>
            <span className={`best-eval ${(result?.mate ?? best.score) >= 0 ? 'pos' : 'neg'}`}>
              {scoreText(best.score, best.mate)}
            </span>
          </div>
          <p className="best-note">{humanEval(best.score, best.mate)} for the {turn}.</p>
          <div className="pv-line">
            <span className="muted">line</span>
            <span>{best.pv.join(' ')}</span>
          </div>

          <h3 className="sub">Top engine moves</h3>
          <ol className="move-list">
            {result?.lines.map((line, i) => (
              <li key={line.uci} className={i === 0 ? 'top' : ''}>
                <span className="idx">{i + 1}</span>
                <span className="san">{line.san}</span>
                <span className={`e ${line.score >= 0 ? 'pos' : 'neg'}`}>{scoreText(line.score, line.mate)}</span>
                <span className="line-pv">{line.pv.slice(1, 4).join(' ')}</span>
              </li>
            ))}
          </ol>

          <div className="stats">
            <span>depth {result?.depth}</span>
            <span>{result?.timeMs} ms</span>
            <span>{formatNodes(result?.nodes ?? 0)} nodes</span>
            {result?.nps ? <span>{formatNodes(result.nps)} nps</span> : null}
          </div>
        </>
      ) : (
        <p className="muted">Waiting for a position…</p>
      )}

      <h3 className="sub">Move history</h3>
      <div className="history">
        {history.length === 0 && <span className="muted">No moves yet</span>}
        {history.map((h, i) => (
          <button
            key={`${h.uci}-${i}`}
            className={i + 1 === currentPly ? 'hist current' : 'hist'}
            onClick={() => onJump(i + 1)}
            title={`Jump to move ${Math.floor(i / 2) + 1}`}
          >
            {h.color === 'w' ? `${Math.floor(i / 2) + 1}.` : ''}
            {h.san}
          </button>
        ))}
      </div>
    </div>
  );
}

function formatNodes(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

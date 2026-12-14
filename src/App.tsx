import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Board, type Arrow } from './components/Board';
import { Analyzer } from './components/Analyzer';
import { EvalBar } from './components/EvalBar';
import { parseFenPlacement, uciParts, squareLabel, glyphFor } from './lib/pieces';
import { useStockfish } from './lib/useStockfish';
import type { Level, SearchResult } from './sf/uci';
import { Chess } from 'chess.js';
import { Guide } from './components/Guide';
import { LivePanel } from './components/LivePanel';
import { useLive } from './lib/useLive';
import { squaresToFen } from './live/reader';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

type Mode = 'play' | 'analyze' | 'setup' | 'live';

interface HistoryEntry {
  san: string;
  uci: string;
  fen: string;
  color: 'w' | 'b';
}

const LEVEL_LABEL: Record<Level, string> = {
  easy: 'Easy (~800)',
  medium: 'Club (~1400)',
  hard: 'Strong (~1900)',
  max: 'Maximum',
};

export default function App() {
  const engine = useStockfish();
  const live = useLive();
  const [watching, setWatching] = useState(false);
  const [liveRec, setLiveRec] = useState<{ san: string; score: number; line: string[] } | null>(null);
  const liveSeenFen = useRef('');
  const recommendSeq = useRef(0);
  const runAnalysisRef = useRef<((fen: string, hist: (string | HistoryEntry)[]) => Promise<void>) | null>(null);

  const [mode, setMode] = useState<Mode>('play');
  // `fens` holds the position after every ply, starting with the initial
  // position, so jumping through history is cheap and always accurate.
  const [fens, setFens] = useState<string[]>([START_FEN]);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [viewPly, setViewPly] = useState(0); // 0 = start position
  const [selection, setSelection] = useState<number | null>(null);
  const [orientation, setOrientation] = useState<'white' | 'black'>('white');
  const [autoAnalyze, setAutoAnalyze] = useState(true);
  const [depth, setDepth] = useState(14);
  const [thinkMs, setThinkMs] = useState(2500);
  const [level, setLevel] = useState<Level>('medium');
  const [playVsBot, setPlayVsBot] = useState(true);
  const [botColor, setBotColor] = useState<'w' | 'b'>('b');
  const [analysis, setAnalysis] = useState<SearchResult | null>(null);
  const [thinking, setThinking] = useState(false);
  const [promoPending, setPromoPending] = useState<{ from: number; to: number } | null>(null);
  const [boardFenInput, setBoardFenInput] = useState('');
  const [palette, setPalette] = useState(0);
  const [copied, setCopied] = useState(false);
  const [progressDepth, setProgressDepth] = useState(0);
  const [liveEval, setLiveEval] = useState<{ score: number; mate: number | null } | null>(null);
  const requestSeq = useRef(0);

  useEffect(() => {
    engine.onInfo((info) => {
      setProgressDepth(info.depth);
      setLiveEval({ score: info.score, mate: info.mate });
    });
  }, [engine]);

  const displayedFen = fens[viewPly] ?? START_FEN;
  const fen = displayedFen;
  const liveFen = fens[fens.length - 1];
  const atLive = viewPly === fens.length - 1;

  const turn: 'w' | 'b' = fen.split(' ')[1] === 'b' ? 'b' : 'w';
  const gameOver = analysis?.gameOver ?? false;

  /* --------------------------- derived board state -------------------------- */

  const legal = useMemo(() => {
    try {
      const game = new Chess(fen);
      return game.moves({ verbose: true }).map((move) => ({
        uci: `${move.from}${move.to}${move.promotion ?? ''}`,
        san: move.san,
      }));
    } catch {
      return [] as { uci: string; san: string }[];
    }
  }, [fen]);

  const legalByFrom = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const entry of legal) {
      const from = uciParts(entry.uci).from;
      const list = map.get(from) ?? [];
      list.push(entry.uci);
      map.set(from, list);
    }
    return map;
  }, [legal]);

  const targets = useMemo(() => {
    const map = new Map<number, string[]>();
    if (selection === null) return map;
    for (const uci of legalByFrom.get(selection) ?? []) {
      const to = uciParts(uci).to;
      map.set(to, [...(map.get(to) ?? []), uci]);
    }
    return map;
  }, [selection, legalByFrom]);

  const lastMoveUci = history[viewPly - 1]?.uci ?? null;

  const arrows: Arrow[] = useMemo(() => {
    if (mode === 'setup' || !analysis || analysis.gameOver) return [];
    if (mode === 'play' && gameOver) return [];
    const colors = ['#34d399', '#60a5fa', '#f59e0b'];
    return analysis.lines.slice(0, 3).map((line, i) => {
      const { from, to } = uciParts(line.uci);
      return { from, to, color: colors[i], label: line.san };
    });
  }, [analysis, mode, gameOver]);

  /* ------------------------------ analysis loop ----------------------------- */

  const runAnalysis = useCallback(
    async (targetFen: string, hist: (string | HistoryEntry)[], opts?: { depth?: number; timeMs?: number }) => {
      if (!engine.ready) return;
      const seq = ++requestSeq.current;
      setThinking(true);
      setProgressDepth(0);
      try {
        void hist;
        const result = await engine.analyze(targetFen, {
          depth: opts?.depth ?? depth,
          timeMs: opts?.timeMs ?? thinkMs,
          multipv: 3,
        });
        if (seq !== requestSeq.current) return;
        setAnalysis(result);
      } catch (err) {
        console.error(err);
      } finally {
        if (seq === requestSeq.current) setThinking(false);
      }
    },
    [engine, depth, thinkMs]
  );

  useEffect(() => {
    runAnalysisRef.current = runAnalysis;
  }, [runAnalysis]);

  // Analyze whenever the position changes (in analyze mode, or with the live
  // coach enabled during a game).
  useEffect(() => {
    if (!engine.ready) return;
    const shouldAnalyze =
      mode === 'analyze' ||
      (mode === 'play' && autoAnalyze && !(playVsBot && turn === botColor));
    if (!shouldAnalyze) return;
    void runAnalysis(fen, history);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fen, mode, autoAnalyze, engine.ready, playVsBot, turn, botColor]);

  /* ------------------------------ live board ------------------------------- */

  // A position pushed by the reader becomes the board in live mode.
  const liveFenIncoming = live.position ? squaresToFen(live.position.squares, live.position.turn) : '';
  useEffect(() => {
    if (mode !== 'live' || !liveFenIncoming) return;
    if (liveSeenFen.current === liveFenIncoming) return;
    liveSeenFen.current = liveFenIncoming;
    setFens([liveFenIncoming]);
    setHistory([]);
    setViewPly(0);
    setSelection(null);
    setAnalysis(null);
    setLiveRec(null);
  }, [mode, liveFenIncoming]);

  const useLivePosition = useCallback((nextFen: string, nextTurn: 'w' | 'b') => {
    liveSeenFen.current = nextFen;
    setFens([nextFen]);
    setHistory([]);
    setViewPly(0);
    setSelection(null);
    setAnalysis(null);
    setLiveRec(null);
    setMode('live');
    setAutoAnalyze(true);
    void runAnalysisRef.current?.(nextFen, []);
    void nextTurn;
  }, []);

  // Watch mode: score the newest live position with a small budget and push the
  // recommendation back to the reader panel on the game page.
  useEffect(() => {
    if (mode !== 'live' || !watching || !live.position || !engine.ready) return;
    const fenToScore = squaresToFen(live.position.squares, live.position.turn);
    const seq = ++recommendSeq.current;
    const timer = window.setTimeout(async () => {
      try {
        const result = await engine.recommend(fenToScore, 700);
        if (seq !== recommendSeq.current) return;
        const best = result.lines[0];
        if (!best) return;
        const recommendation = { san: best.san, score: best.score, line: best.pv };
        setLiveRec(recommendation);
        setAnalysis(result);
        live.sendRecommendation({
          uci: best.uci,
          san: best.san,
          score: best.score,
          line: best.pv,
        });
      } catch (err) {
        console.error(err);
      }
    }, 120);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, watching, liveFenIncoming, engine.ready, depth]);

  /* -------------------------------- gameplay ------------------------------- */

  const applyMove = useCallback(
    (uci: string) => {
      const game = new Chess(liveFen);
      let move;
      try {
        move = game.move({
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          promotion: uci.length > 4 ? uci[4] : undefined,
        });
      } catch {
        return;
      }
      if (!move) return;
      const san = move.san;
      const nextFen = game.fen();
      const mover = liveFen.split(' ')[1] === 'b' ? 'b' : 'w';
      const entry: HistoryEntry = { san, uci, fen: nextFen, color: mover };

      let nextFens = fens;
      let nextHistory = history;
      if (!atLive) {
        // replaying from an earlier point truncates the game
        nextFens = fens.slice(0, viewPly + 1);
        nextHistory = history.slice(0, viewPly);
      }
      nextFens = [...nextFens, nextFen];
      nextHistory = [...nextHistory, entry];
      setFens(nextFens);
      setHistory(nextHistory);
      setViewPly(nextFens.length - 1);
      setSelection(null);
      setAnalysis(null);
    },
    [liveFen, fens, history, viewPly, atLive]
  );

  const tryMove = useCallback(
    (from: number, to: number) => {
      if (mode === 'setup') {
        setPaletteSquare(from, to);
        return;
      }
      const candidates = (legalByFrom.get(from) ?? []).filter((u) => uciParts(u).to === to);
      if (!candidates.length) return;
      if (candidates.length > 1) {
        setPromoPending({ from, to });
        return;
      }
      applyMove(candidates[0]);
    },
    [mode, legalByFrom, applyMove]
  );

  const onSquareClick = useCallback(
    (sq: number) => {
      if (mode === 'setup') {
        paintSquare(sq);
        return;
      }
      if (selection !== null && selection !== sq) {
        if (targets.has(sq)) {
          tryMove(selection, sq);
          return;
        }
      }
      if (legalByFrom.has(sq)) setSelection(sq === selection ? null : sq);
      else setSelection(null);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mode, selection, targets, legalByFrom, tryMove]
  );

  /* ------------------------------- setup mode ------------------------------ */

  const serialize = (board: number[], activeTurn: 'w' | 'b'): string => {
    const placement: string[] = [];
    for (let rank = 7; rank >= 0; rank--) {
      let empty = 0;
      for (let file = 0; file < 8; file++) {
        const code = board[rank * 8 + file];
        if (!code) {
          empty++;
          continue;
        }
        if (empty) {
          placement.push(String(empty));
          empty = 0;
        }
        const ch = 'pnbrqk'[(code & 7) - 1];
        placement.push(code >> 3 === 0 ? ch.toUpperCase() : ch);
      }
      if (empty) placement.push(String(empty));
      if (rank) placement.push('/');
    }
    return `${placement.join('')} ${activeTurn} - - 0 1`;
  };

  const setPosition = (newFen: string) => {
    setFens([newFen]);
    setHistory([]);
    setViewPly(0);
    setSelection(null);
    setAnalysis(null);
  };

  const paintSquare = (sq: number) => {
    paintSquareWith(palette, sq);
  };

  const paintSquareWith = (code: number, sq: number) => {
    const board = parseFenPlacement(fen);
    board[sq] = code;
    setPosition(serialize(board, turn));
  };

  function setPaletteSquare(from: number, to: number) {
    const board = parseFenPlacement(fen);
    board[to] = board[from];
    board[from] = 0;
    setPosition(serialize(board, turn));
  }

  /* ------------------------------ bot playing ------------------------------ */

  const botThinkingRef = useRef(false);
  useEffect(() => {
    if (mode !== 'play' || !playVsBot) return;
    if (turn !== botColor || gameOver || !engine.ready) return;
    if (botThinkingRef.current) return;
    // don't move if the user is looking at an earlier position
    if (!atLive) return;
    let cancelled = false;
    botThinkingRef.current = true;
    setThinking(true);
    (async () => {
      try {
        const result = await engine.play(liveFen, level);
        if (cancelled) return;
        if (result.best) applyMove(result.best);
        else setAnalysis(result);
      } catch (err) {
        console.error(err);
      } finally {
        botThinkingRef.current = false;
        setThinking(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveFen, turn, mode, playVsBot, botColor, level, engine.ready, atLive]);

  const flip = () => setOrientation((o) => (o === 'white' ? 'black' : 'white'));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.key === 'ArrowLeft') step(-1);
      else if (e.key === 'ArrowRight') step(1);
      else if (e.key === 'f') flip();
      else if (e.key === 'a') setAutoAnalyze((v) => !v);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewPly, fens.length]);

  /* -------------------------------- controls ------------------------------- */

  const jumpTo = (ply: number) => {
    setViewPly(ply);
    setSelection(null);
    setAnalysis(null);
  };

  const step = (delta: number) => {
    const next = Math.max(0, Math.min(fens.length - 1, viewPly + delta));
    jumpTo(next);
  };

  const resetGame = () => {
    setFens([START_FEN]);
    setHistory([]);
    setViewPly(0);
    setSelection(null);
    setAnalysis(null);
    setMode('play');
    setPlayVsBot(true);
  };

  const undo = () => {
    if (!history.length) return;
    const drop = playVsBot && history[history.length - 1].color === botColor ? 2 : 1;
    const newLen = Math.max(1, fens.length - drop);
    setFens(fens.slice(0, newLen));
    setHistory(history.slice(0, newLen - 1));
    setViewPly(newLen - 1);
    setSelection(null);
    setAnalysis(null);
  };


  const copyFen = async () => {
    try {
      await navigator.clipboard.writeText(fen);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard can be blocked in an iframe; the field is selectable */
    }
  };

  const loadFen = () => {
    try {
      const game = new Chess(boardFenInput.trim());
      setPosition(game.fen());
      setMode('analyze');
    } catch {
      alert('That FEN could not be read. Check the piece placement field.');
    }
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo">♞</span>
          <div>
            <h1>Chess Coach</h1>
            <p>
              Stockfish 10 WASM · best-move analyzer &amp; practice bot
              {engine.failed ? ' · engine failed to start' : engine.ready ? '' : ' · loading…'}
            </p>
          </div>
        </div>
        <nav className="tabs">
          <button className={mode === 'play' ? 'tab active' : 'tab'} onClick={() => setMode('play')}>
            Play
          </button>
          <button className={mode === 'analyze' ? 'tab active' : 'tab'} onClick={() => setMode('analyze')}>
            Analyze
          </button>
          <button className={mode === 'setup' ? 'tab active' : 'tab'} onClick={() => setMode('setup')}>
            Set up
          </button>
          <button
            className={mode === 'live' ? 'tab active live-tab' : 'tab live-tab'}
            onClick={() => {
              setMode('live');
              if (live.status === 'idle') live.connect();
            }}
          >
            Live
            {live.status === 'connected' && <span className="tab-dot" />}
          </button>
        </nav>
        <a className="donut-link" href="https://donutsurge.com/games/chess?table=8f6cb5c23503" target="_blank" rel="noreferrer">
          DonutSurge table ↗
        </a>
      </header>

      <main className="layout">
        <section className="board-column">
          <div className="board-row">
            <EvalBar
              score={thinking && liveEval ? liveEval.score : (analysis?.score ?? null)}
              mate={thinking && liveEval ? liveEval.mate : (analysis?.mate ?? null)}
              orientation={orientation}
            />
            <div>
              <Board
                fen={fen}
                orientation={orientation}
                selected={selection}
                targets={mode === 'setup' ? new Map() : targets}
                lastMoveUci={lastMoveUci}
                arrows={arrows}
                onSquareClick={onSquareClick}
                onDropMove={tryMove}
                editable={mode === 'setup'}
              />
              <div className="player-strip">
                <span className={`dot-turn ${turn === 'w' ? 'white' : 'black'}`} />
                <strong>{turn === 'w' ? 'White' : 'Black'} to move</strong>
                {thinking && <span className="thinking">engine thinking…</span>}
                {mode === 'live' && live.position && (
                  <span className="live-chip">
                    live · {live.position.source}
                    {live.lastMove ? ` · ${squareLabel(live.lastMove.from)}→${squareLabel(live.lastMove.to)}` : ''}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="controls">
            <button className="btn" onClick={resetGame}>
              New game
            </button>
            <button className="btn" onClick={undo} disabled={!history.length}>
              Undo
            </button>
            <button className="btn" onClick={() => step(-1)} disabled={viewPly === 0}>
              ←
            </button>
            <button className="btn" onClick={() => step(1)} disabled={atLive}>
              →
            </button>
            <button className="btn" onClick={flip}>
              Flip board
            </button>
            <button className="btn" onClick={() => copyFen()}>
              {copied ? 'FEN copied' : 'Copy FEN'}
            </button>
            <button
              className="btn"
              onClick={() => runAnalysis(mode === 'analyze' ? fen : liveFen, fens)}
              disabled={!engine.ready || thinking}
            >
              {thinking ? 'Analyzing…' : 'Analyze now'}
            </button>
          </div>

          <div className="fen-box">
            <label>FEN</label>
            <input readOnly value={fen} onFocus={(e) => e.currentTarget.select()} />
          </div>

          {mode === 'analyze' && (
            <div className="load-fen">
              <input
                placeholder="Paste a FEN to analyze a position…"
                value={boardFenInput}
                onChange={(e) => setBoardFenInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && loadFen()}
              />
              <button className="btn" onClick={loadFen}>
                Load
              </button>
            </div>
          )}

          {mode === 'setup' && (
            <div className="setup">
              <p className="muted">
                Click a piece from the palette, then click squares to paint. Reproduce the position from
                your DonutSurge game (watch the rank letters), pick whose move it is, then hit Analyze.
              </p>
              <div className="palette">
                <button className={palette === 0 ? 'pal selected' : 'pal'} onClick={() => setPalette(0)}>
                  ⌫
                </button>
                {[1, 2, 3, 4, 5, 6].map((type) =>
                  [0, 8].map((offset) => {
                    const code = offset | type;
                    return (
                      <button
                        key={code}
                        className={palette === code ? `pal sel ${offset ? 'bp' : 'wp'}` : `pal ${offset ? 'bp' : 'wp'}`}
                        onClick={() => setPalette(code)}
                      >
                        {glyphFor(code)}
                      </button>
                    );
                  })
                )}
              </div>
              <div className="controls">
                <button
                  className="btn"
                  onClick={() => {
                    const nextTurn = turn === 'w' ? 'b' : 'w';
                    setPosition(serialize(parseFenPlacement(fen), nextTurn));
                  }}
                >
                  Switch turn
                </button>
                <button
                  className="btn primary"
                  onClick={() => {
                    setMode('analyze');
                    requestAnimationFrame(() => void runAnalysis(fen, []));
                  }}
                >
                  Analyze this position
                </button>
              </div>
            </div>
          )}
        </section>

        <aside className="side">
          {mode === 'live' && (
            <LivePanel
              live={live}
              appOrigin={window.location.origin}
              onUsePosition={useLivePosition}
              recommendation={liveRec}
              watching={watching}
              setWatching={setWatching}
            />
          )}
          <div className="panel settings">
            <header className="panel-head">
              <h2>Engine</h2>
            </header>
            <div className="field">
              <label>
                Depth <strong>{depth}</strong>
              </label>
              <input
                type="range"
                min={6}
                max={20}
                value={depth}
                onChange={(e) => setDepth(parseInt(e.target.value, 10))}
              />
            </div>
            <div className="field">
              <label>
                Think time <strong>{(thinkMs / 1000).toFixed(1)}s</strong>
              </label>
              <input
                type="range"
                min={300}
                max={8000}
                step={100}
                value={thinkMs}
                onChange={(e) => setThinkMs(parseInt(e.target.value, 10))}
              />
            </div>

            <label className="switch">
              <input
                type="checkbox"
                checked={autoAnalyze}
                onChange={(e) => setAutoAnalyze(e.target.checked)}
              />
              <span>
                <strong>Auto analyzer</strong>
                <small>Search again after every move and draw the best lines</small>
              </span>
            </label>

            <h3 className="sub">Practice opponent</h3>
            <div className="field">
              <label>Strength</label>
              <select value={level} onChange={(e) => setLevel(e.target.value as Level)}>
                {(Object.keys(LEVEL_LABEL) as Level[]).map((l) => (
                  <option key={l} value={l}>
                    {LEVEL_LABEL[l]}
                  </option>
                ))}
              </select>
            </div>
            <label className="switch">
              <input
                type="checkbox"
                checked={playVsBot}
                onChange={(e) => setPlayVsBot(e.target.checked)}
              />
              <span>
                <strong>Bot replies</strong>
                <small>Play a full game against the engine</small>
              </span>
            </label>
            {playVsBot && (
              <div className="field">
                <label>Bot plays</label>
                <div className="segmented">
                  <button className={botColor === 'b' ? 'on' : ''} onClick={() => setBotColor('b')}>
                    Black
                  </button>
                  <button className={botColor === 'w' ? 'on' : ''} onClick={() => setBotColor('w')}>
                    White
                  </button>
                </div>
              </div>
            )}
            <p className="tiny muted">
              Arrows: green = best move, blue = second best, amber = third. All analysis happens locally in
              your browser.
            </p>
          </div>

          <Analyzer
            result={analysis}
            thinking={thinking}
            history={history}
            onJump={jumpTo}
            currentPly={viewPly}
            progressDepth={progressDepth}
          />

          <Guide />
        </aside>
      </main>

      {promoPending && (
        <div className="modal-backdrop" onClick={() => setPromoPending(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>Promote to</h3>
            <div className="promo-row">
              {[5, 4, 3, 2].map((type) => {
                const code = (turn === 'w' ? 0 : 8) | type;
                return (
                  <button
                    key={type}
                    className="promo-btn"
                    onClick={() => {
                      const uci =
                        squareLabel(promoPending.from) +
                        squareLabel(promoPending.to) +
                        'nbrq'[type - 2];
                      setPromoPending(null);
                      applyMove(uci);
                    }}
                  >
                    {glyphFor(code)}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

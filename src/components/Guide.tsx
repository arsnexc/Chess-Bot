import { useState } from 'react';

const DONUT_TABLE = 'https://donutsurge.com/games/chess?table=8f6cb5c23503';

/**
 * The in-app how-to. It has to match what the code actually does: the manual
 * path (Set up / Analyze) and the automatic one (Live + reader).
 */
export function Guide() {
  const [open, setOpen] = useState(true);
  return (
    <div className="panel guide">
      <header className="panel-head">
        <h2>How to use it</h2>
        <button className="link" onClick={() => setOpen(!open)}>
          {open ? 'hide' : 'show'}
        </button>
      </header>

      {open && (
        <>
          <h3 className="sub">The thirty-second version</h3>
          <ol className="steps tight">
            <li>
              Play here, or mirror your DonutSurge game. The green arrow is the move to make; blue and
              amber are the runners-up.
            </li>
            <li>
              Prefer typing moves? Drag pieces on the board in <strong>Play</strong> — the coach re-analyzes
              after every move.
            </li>
            <li>
              Best strength: raise <strong>Think time</strong> to 4-6s and <strong>Depth</strong> to 20 before
              a critical move.
            </li>
          </ol>

          <h3 className="sub">Option 1 — mirror the game by hand</h3>
          <ol className="steps tight">
            <li>
              Keep{' '}
              <a href={DONUT_TABLE} target="_blank" rel="noreferrer">
                your DonutSurge table
              </a>{' '}
              open next to this page.
            </li>
            <li>
              Open <strong>Set up</strong>, pick a piece from the palette, click the squares to copy the
              position exactly as it looks on the game board, then set whose move it is.
            </li>
            <li>
              Press <strong>Analyze this position</strong>. Update the board the same way after every move.
            </li>
            <li>
              Faster alternative: paste a FEN into the box under the board in <strong>Analyze</strong>, or
              type the moves in <strong>Play</strong> — legal moves are accepted in algebraic or by dragging.
            </li>
          </ol>

          <h3 className="sub">Option 2 — let it read the game (Live)</h3>
          <ol className="steps tight">
            <li>
              Open the <strong>Live</strong> tab and leave it open; it shows the relay address and the room
              (taken from your table id).
            </li>
            <li>
              Read the notice on that tab first: it only works while a relay is reachable (the local{' '}
              <code>npm run dev</code> / <code>npm run serve</code> process), so a hosted copy of this page
              cannot connect on its own.
            </li>
            <li>
              On the game page press <kbd>F12</kbd> → <strong>Console</strong>, paste the{' '}
              <strong>Console one-liner</strong> from the Live tab, press Enter. If the site blocks it, use
              the <strong>Extension</strong> tab instead (download the zip, <code>chrome://extensions</code>,
              Developer mode, Load unpacked).
            </li>
            <li>
              A small panel appears on the game page and the Live tab goes green. Switch on{' '}
              <strong>Auto-recommend</strong> and the engine's move shows up on the game page itself after
              each move.
            </li>
          </ol>

          <h3 className="sub">Practice</h3>
          <ol className="steps tight">
            <li>
              <strong>Play</strong> tab → <strong>Bot replies</strong> on, pick a strength, choose the
              bot's colour. Easy and Club use Stockfish's skill limit, so they make human-ish mistakes.
            </li>
            <li>
              No connection at all? The Live tab's <strong>Paste instead</strong> box takes a FEN plus whose
              move it is.
            </li>
          </ol>
        </>
      )}

      <p className="tiny muted">
        Everything runs in your browser — the engine is Stockfish compiled to WebAssembly. This helper
        never plays moves for you and never touches your account.
      </p>
    </div>
  );
}

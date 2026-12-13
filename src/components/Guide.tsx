import { useState } from 'react';

const DONUT_TABLE = 'https://donutsurge.com/games/chess?table=8f6cb5c23503';

export function Guide() {
  const [open, setOpen] = useState(true);
  return (
    <div className="panel guide">
      <header className="panel-head">
        <h2>Use it with DonutSurge</h2>
        <button className="link" onClick={() => setOpen(!open)}>
          {open ? 'hide' : 'show'}
        </button>
      </header>
      {open && (
        <ol className="steps">
          <li>
            Keep your game open in one window at{' '}
            <a href={DONUT_TABLE} target="_blank" rel="noreferrer">
              your DonutSurge table
            </a>
            .
          </li>
          <li>
            Copy the current position here: use <strong>Set up</strong> to paint the pieces exactly as they
            sit on the DonutSurge board, or paste a FEN if you have one.
          </li>
          <li>
            The panel and the arrows update on their own after each move. Green is the move the engine
            rates highest, blue and amber are the runners-up.
          </li>
          <li>Make the green move on DonutSurge, then update the position and repeat.</li>
        </ol>
      )}
      <p className="tiny muted">
        This helper does not connect to DonutSurge and never touches your account. A board-sync browser
        extension would need TOS sign-off from the site, so reading the position stays manual by design.
      </p>
    </div>
  );
}

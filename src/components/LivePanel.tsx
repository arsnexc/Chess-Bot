import { useEffect, useMemo, useState } from 'react';
import type { UseLiveResult } from '../lib/useLive';
import { countPieces, fenToSquares, squaresToFen } from '../live/reader';
import { readerBookmarklet, readerInjectionSnippet, READER_URL } from '../live/snippet';
import { base64ToBytes, buildZip, downloadBytes } from '../live/zip';
import { BACKGROUND_JS, ICONS, MANIFEST_JSON, READER_SOURCE } from '../generated/reader-assets';

interface LivePanelProps {
  live: UseLiveResult;
  /** whichever app page the user is currently on */
  appOrigin: string;
  onUsePosition: (fen: string, turn: 'w' | 'b') => void;
  recommendation: { san: string; score: number; line: string[] } | null;
  watching: boolean;
  setWatching: (value: boolean) => void;
}

function statusLabel(status: UseLiveResult['status']): { text: string; tone: string } {
  switch (status) {
    case 'connected':
      return { text: 'live', tone: 'live' };
    case 'connecting':
      return { text: 'connecting…', tone: 'warn' };
    case 'offline':
      return { text: 'relay unreachable', tone: 'bad' };
    case 'error':
      return { text: 'connection error', tone: 'bad' };
    default:
      return { text: 'not connected', tone: '' };
  }
}

export function LivePanel({ live, appOrigin, onUsePosition, recommendation, watching, setWatching }: LivePanelProps) {
  const [roomInput, setRoomInput] = useState(live.room);
  const [pasteFen, setPasteFen] = useState('');
  const [pasteTurn, setPasteTurn] = useState<'w' | 'b'>('w');
  const [bridgeInput, setBridgeInput] = useState(live.bridgeOverride);
  const [snippetOpen, setSnippetOpen] = useState<'bookmarklet' | 'console' | 'file' | 'extension' | null>(
    null
  );
  const [extensionState, setExtensionState] = useState<'idle' | 'building' | 'ready' | 'failed'>('idle');
  const [copied, setCopied] = useState<string | null>(null);
  const [bookmarkHref, setBookmarkHref] = useState('');

  const readerUrl = `${appOrigin}${READER_URL}`;

  useEffect(() => {
    setBookmarkHref(readerBookmarklet(live.room));
  }, [readerUrl, live.room]);

  const copy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied(null), 1600);
    } catch {
      setCopied('failed');
    }
  };

  const status = statusLabel(live.status);
  const liveFen = useMemo(
    () => (live.position ? squaresToFen(live.position.squares, live.position.turn) : ''),
    [live.position]
  );

  const usePaste = () => {
    try {
      const squares = fenToSquares(pasteFen.trim());
      if (countPieces(squares) < 2) throw new Error('no pieces');
      const fenTurn = pasteFen.trim().split(/\s+/)[1];
      const turn: 'w' | 'b' = fenTurn === 'w' || fenTurn === 'b' ? fenTurn : pasteTurn;
      onUsePosition(squaresToFen(squares, turn), turn);
    } catch {
      setCopied('bad-fen');
      setTimeout(() => setCopied(null), 1600);
    }
  };

  /**
   * Bundles the reader, manifest, service worker and icons into one zip the user
   * unzips and loads with "Load unpacked". Files are fetched from the app itself,
   * so a hosted copy works with no build step.
   */
  const downloadExtension = () => {
    setExtensionState('building');
    try {
      const entries = [
        { name: 'chess-coach-extension/manifest.json', data: MANIFEST_JSON },
        { name: 'chess-coach-extension/background.js', data: BACKGROUND_JS },
        { name: 'chess-coach-extension/reader.js', data: READER_SOURCE },
        ...Object.entries(ICONS).map(([name, base64]) => ({
          name: `chess-coach-extension/${name}`,
          data: base64ToBytes(base64),
        })),
      ];
      downloadBytes(buildZip(entries), 'chess-coach-extension.zip');
      setExtensionState('ready');
    } catch (err) {
      console.error(err);
      setExtensionState('failed');
    }
  };

  return (
    <div className="panel live">
      <header className="panel-head">
        <h2>Live board</h2>
        <span className={`pill ${status.tone}`}>{status.text}</span>
      </header>

      <div className="live-room">
        <label>Room</label>
        <input
          value={roomInput}
          onChange={(e) => setRoomInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && live.setRoom(roomInput)}
          spellCheck={false}
        />
        <button className="btn" onClick={() => live.setRoom(roomInput)}>
          {live.status === 'connected' ? 'Rejoin' : 'Join'}
        </button>
        {live.status === 'connected' ? (
          <button className="btn" onClick={live.disconnect}>
            Stop
          </button>
        ) : null}
      </div>
      <details className="bridge-config">
        <summary>Relay address (change for proxied hosts)</summary>
        <div className="live-room">
          <input
            value={bridgeInput}
            onChange={(e) => setBridgeInput(e.target.value)}
            placeholder="wss://8787-your-sandbox.example/ws"
            spellCheck={false}
          />
          <button
            className="btn small"
            onClick={() => {
              live.setBridgeOverride(bridgeInput);
              live.connect();
            }}
          >
            Save
          </button>
        </div>
      </details>
      <p className={`tiny ${live.offline ? 'neg' : 'muted'}`}>
        {live.offline
          ? 'No relay reachable. The reader needs a running relay process — locally that is `npm run dev` (or `npm run serve`), which serves this page and the relay together. A hosted copy of this page has no relay, so live reading cannot connect there.'
          : ''}
      </p>
      <p className="tiny muted">
        {live.status === 'connected'
          ? `Relay ${live.bridgeAddress} · ${live.peers} client${live.peers === 1 ? '' : 's'} in this room`
          : `Relay address: ${live.bridgeAddress || 'unknown'}`}
      </p>

      {live.position && (
        <div className="live-state">
          <div className="live-fen" title={liveFen}>
            {liveFen}
          </div>
          <div className="live-meta">
            <span>{countPieces(live.position.squares)} pieces</span>
            <span>from {live.position.source}</span>
            <span>{live.position.turn === 'w' ? 'white' : 'black'} to move</span>
          </div>
          <div className="live-actions">
            <button className="btn primary" onClick={() => onUsePosition(liveFen, live.position!.turn)}>
              Analyze this position
            </button>
            <button
              className="btn"
              onClick={() => live.setTurn(live.position!.turn === 'w' ? 'b' : 'w')}
              title="Flip whose move it is when the reader guessed wrong"
            >
              Switch turn
            </button>
          </div>
          <label className="switch">
            <input type="checkbox" checked={watching} onChange={(e) => setWatching(e.target.checked)} />
            <span>
              <strong>Auto-recommend</strong>
              <small>Score the move the reader sees and push it back to the panel on the game page</small>
            </span>
          </label>
          {recommendation && (
            <div className="live-rec">
              <span className="best-san small">{recommendation.san}</span>
              <span className={recommendation.score >= 0 ? 'pos' : 'neg'}>
                {recommendation.score > 0 ? '+' : ''}
                {(recommendation.score / 100).toFixed(2)}
              </span>
              <span className="muted">{recommendation.line.slice(1, 4).join(' ')}</span>
            </div>
          )}
        </div>
      )}

      {!live.position && (
        <p className="tiny muted">
          Nothing arriving yet. Start the reader on the game page below; this panel updates the moment it
          sees the board.
        </p>
      )}

      <h3 className="sub">Start the reader on the game page</h3>
      <ol className="steps tight">
        <li>
          Run this app with <code>npm run dev</code> (or <code>npm run serve</code>) and keep the tab open:
          that process hosts the relay the reader dials.
        </li>
        <li>
          On the DonutSurge tab press <kbd>F12</kbd>, open <strong>Console</strong>, paste the one-liner and
          press Enter.
        </li>
        <li>The reader panel appears on the game page, and this panel goes live.</li>
      </ol>

      <div className="live-tools">
        <button className="btn small" onClick={() => setSnippetOpen(snippetOpen === 'console' ? null : 'console')}>
          Console one-liner
        </button>
        <button className="btn small" onClick={() => setSnippetOpen(snippetOpen === 'bookmarklet' ? null : 'bookmarklet')}>
          Bookmarklet
        </button>
        <button className="btn small" onClick={() => setSnippetOpen(snippetOpen === 'file' ? null : 'file')}>
          Script file
        </button>
        <button
          className="btn small"
          onClick={() => setSnippetOpen(snippetOpen === 'extension' ? null : 'extension')}
        >
          Extension
        </button>
      </div>

      {snippetOpen === 'console' && (
        <div className="snippet">
          <p className="tiny muted">
            Paste into the game page's console. Content-Security-Policy may block it; if so use the script
            file or bookmarklet.
          </p>
          <code>{readerInjectionSnippet(readerUrl, live.room)}</code>
          <button className="btn small" onClick={() => copy(readerInjectionSnippet(readerUrl, live.room), 'inject')}>
            {copied === 'inject' ? 'Copied' : 'Copy one-liner'}
          </button>
        </div>
      )}

      {snippetOpen === 'bookmarklet' && (
        <div className="snippet">
          <p className="tiny muted">
            Drag this to your bookmarks bar, then click it on the game page:
          </p>
          <a className="bookmarklet" href={bookmarkHref} onClick={(e) => e.preventDefault()}>
            Read board
          </a>
          <p className="tiny muted">
            Bookmarklet links are often stripped by browsers; if the drag does not work, create the
            bookmark yourself and paste the copied text as its URL.
          </p>
          <button className="btn small" onClick={() => copy(bookmarkHref, 'bookmarklet')}>
            {copied === 'bookmarklet' ? 'Copied' : 'Copy bookmarklet code'}
          </button>
        </div>
      )}

      {snippetOpen === 'extension' && (
        <div className="snippet">
          <p className="tiny muted">
            Install the reader once as a Chrome extension and it loads on its own for every game — no
            pasting, nothing to remember. One-time setup:
          </p>
          <ol className="steps tight">
            <li>Download the zip below and unzip it.</li>
            <li>
              Open <code>chrome://extensions</code>, switch on <strong>Developer mode</strong>, click{' '}
              <strong>Load unpacked</strong> and choose that folder.
            </li>
            <li>
              Open your game, then open this app in another tab. The reader connects automatically and
              this panel goes live. On a hosted copy of the app, open the app from the extension button or
              add <code>?from=&lt;game url&gt;</code> to its address.
            </li>
          </ol>
          <button className="btn small primary" onClick={downloadExtension} disabled={extensionState === 'building'}>
            {extensionState === 'building'
              ? 'Building zip…'
              : extensionState === 'ready'
                ? 'Download again'
                : 'Download extension (.zip)'}
          </button>
          {extensionState === 'ready' && (
            <p className="tiny muted">
              Unzip it, then load the unzipped folder with <strong>Load unpacked</strong>. If the download
              did not start, fetch the files directly from <code>/extension/</code>.
            </p>
          )}
          {extensionState === 'failed' && (
            <p className="tiny neg">
              Could not build the zip from this address. Load the folder from <code>/extension/</code> in
              the deployed build instead.
            </p>
          )}
        </div>
      )}

      {snippetOpen === 'file' && (
        <div className="snippet">
          <p className="tiny muted">
            Best when the site blocks inline scripts. Drag this link to your bookmarks bar and click it on
            the game page (a javascript: bookmark runs even when the console refuses pasted code):
          </p>
          <a className="btn small" href={bookmarkHref} onClick={(e) => e.preventDefault()}>
            Read board
          </a>
          <a className="btn small" href={`${appOrigin}${READER_URL}`} download="chess-coach-reader.js">
            Download reader script
          </a>
          <p className="tiny muted">
            The download is the raw reader for userscript managers (Tampermonkey: new script, paste it).
            Loading it as a plain <code>&lt;script&gt;</code> from disk will not connect.
          </p>
        </div>
      )}

      <h3 className="sub">No connection? Paste instead</h3>
      <div className="load-fen">
        <input
          placeholder="FEN from the game, e.g. r1bqk… w - - 0 1"
          value={pasteFen}
          onChange={(e) => setPasteFen(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && usePaste()}
        />
        <select
          className="turn-select"
          value={pasteTurn}
          onChange={(e) => setPasteTurn(e.target.value as 'w' | 'b')}
          title="Used when the FEN has no turn field"
        >
          <option value="w">white</option>
          <option value="b">black</option>
        </select>
        <button className="btn" onClick={usePaste}>
          Use
        </button>
      </div>
      {copied === 'bad-fen' && <p className="tiny neg">That FEN could not be read.</p>}

      <p className="tiny muted">
        The reader runs only while you start it and stops when the tab closes. It reads the board that is
        already on your screen, keeps everything on this machine and sends nothing to any third party.
      </p>
    </div>
  );
}

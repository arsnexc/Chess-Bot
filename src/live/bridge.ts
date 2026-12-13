// Small WebSocket relay between the live reader (running on the game page) and
// this app. Both connect to the same room; the reader broadcasts positions and
// moves, the app answers with its recommendation.
//
// Protocol (JSON, one message per frame):
//   reader -> { type: 'position', squares: string[], turn: 'w'|'b', source: string }
//   reader -> { type: 'move', from: number, to: number, piece: string }
//   reader -> { type: 'hello', room: string, target?: string }
//   app    -> { type: 'recommend', uci: string, san: string, score: number, line: string[] }
//   app    -> { type: 'want-move' }
//   server -> { type: 'joined', room: string, peers: number }
//   server -> { type: 'error', message: string }

export const BRIDGE_PORT = 8787;

export interface PositionMessage {
  type: 'position';
  squares: string[];
  turn: 'w' | 'b';
  source: string;
  fen?: string;
}

export interface MoveMessage {
  type: 'move';
  from: number;
  to: number;
  piece: string;
  captured?: string;
}

export type BridgeMessage =
  | PositionMessage
  | MoveMessage
  | { type: 'hello'; room: string; target?: string }
  | { type: 'recommend'; uci: string; san: string; score: number; line: string[] }
  | { type: 'want-move' }
  | { type: 'joined'; room: string; peers: number }
  | { type: 'error'; message: string }
  | { type: 'peers'; peers: number }
  | { type: 'ping' };

export const BRIDGE_PATH = '/bridge';

/**
 * Local relay URL for a page. On the dev server the app proxies `/bridge` to the
 * relay, which keeps the socket same-origin; production serves the relay
 * directly on its own port.
 */
export function localBridgeUrl(locationLike: { protocol: string; hostname: string }): string {
  const scheme = locationLike.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${locationLike.hostname}${BRIDGE_PATH}`;
}

export function normalizeRoom(value: string): string {
  const room = value.trim().toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32);
  return room || 'default';
}

/** Deterministic room name for a game URL, so the app can auto-connect. */
export function roomFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const table = parsed.searchParams.get('table');
    if (table) return normalizeRoom(table);
    return normalizeRoom(parsed.hostname + parsed.pathname);
  } catch {
    return 'default';
  }
}

/**
 * WebSocket URL for the relay, in the same shape as the page it is opened from.
 * Preview/proxy hosts are served as `<port>-<id>.host`, where a different port
 * is reached by swapping the prefix rather than changing the port number, so
 * that form is detected and reused.
 */
export function bridgeUrl(
  room: string,
  locationLike: { protocol: string; hostname: string },
  override?: string
): string {
  const scheme = locationLike.protocol === 'https:' ? 'wss' : 'ws';
  const query = `?room=${encodeURIComponent(room)}`;
  if (override) {
    const base = override.trim().replace(/\/$/, '').replace(/\?.*$/, '');
    const withPath = /\/ws$/.test(base) ? base : `${base}/ws`;
    return `${withPath}${query}`;
  }
  const proxied = locationLike.hostname.match(/^(\d+)-(.+)$/);
  if (proxied) return `${scheme}://${BRIDGE_PORT}-${proxied[2]}/ws${query}`;
  return `${scheme}://${locationLike.hostname}:${BRIDGE_PORT}/ws${query}`;
}

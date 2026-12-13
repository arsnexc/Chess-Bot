import { useCallback, useEffect, useRef, useState } from 'react';
import { bridgeUrl, localBridgeUrl, normalizeRoom, roomFromUrl, type BridgeMessage } from '../live/bridge';
import { squaresToFen } from '../live/reader';

export type LiveStatus = 'idle' | 'connecting' | 'connected' | 'offline' | 'error';

export interface LivePosition {
  squares: string[];
  turn: 'w' | 'b';
  source: string;
  receivedAt: number;
}

export interface UseLiveResult {
  status: LiveStatus;
  room: string;
  peers: number;
  position: LivePosition | null;
  lastMove: { from: number; to: number; piece: string; captured: string } | null;
  setRoom: (room: string) => void;
  connect: (room?: string) => void;
  disconnect: () => void;
  sendRecommendation: (payload: { uci: string; san: string; score: number; line: string[] }) => void;
  setTurn: (turn: 'w' | 'b') => void;
  /** true when the relay could not be reached, the UI then offers manual paste */
  offline: boolean;
  bridgeAddress: string;
  /** saved override for proxied/preview hosts */
  bridgeOverride: string;
  setBridgeOverride: (url: string) => void;
}

const OVERRIDE_KEY = 'chesscoach.bridgeUrl';

const DEFAULT_TABLE = 'https://donutsurge.com/games/chess?table=8f6cb5c23503';

function initialRoom(): string {
  if (typeof window === 'undefined') return 'default';
  const params = new URLSearchParams(window.location.search);
  const explicit = params.get('room');
  if (explicit) return normalizeRoom(explicit);
  // the extension button opens the app with ?from=<the game tab's url>
  const from = params.get('from');
  if (from) return roomFromUrl(from);
  return roomFromUrl(DEFAULT_TABLE);
}

export function useLive(): UseLiveResult {
  const [status, setStatus] = useState<LiveStatus>('idle');
  const [room, setRoomState] = useState(initialRoom);
  const [peers, setPeers] = useState(0);
  const [position, setPosition] = useState<LivePosition | null>(null);
  const [lastMove, setLastMove] = useState<{ from: number; to: number; piece: string; captured: string } | null>(
    null
  );
  const [offline, setOffline] = useState(false);
  const socketRef = useRef<WebSocket | null>(null);
  const retryRef = useRef<number | null>(null);
  const attemptRef = useRef(0);
  const wantRef = useRef(false);
  const bridgeOverrideRef = useRef('');
  const roomRef = useRef(room);
  roomRef.current = room;

  const [bridgeOverride, setBridgeOverrideState] = useState(() =>
    typeof window === 'undefined' ? '' : (window.localStorage.getItem(OVERRIDE_KEY) ?? '')
  );

  const bridgeAddress =
    typeof window === 'undefined'
      ? ''
      : bridgeOverride ||
        localBridgeUrl({ protocol: window.location.protocol, hostname: window.location.hostname });

  bridgeOverrideRef.current = bridgeAddress;

  const setBridgeOverride = useCallback((url: string) => {
    setBridgeOverrideState(url);
    if (typeof window !== 'undefined') window.localStorage.setItem(OVERRIDE_KEY, url);
  }, []);

  /**
   * The reader on the game page waits for the app to introduce itself before it
   * shows its panel and adopts this relay. Repeated on a timer because the
   * reader may be injected after the app connected.
   */
  const greet = useCallback((socket: WebSocket) => {
    if (socket.readyState !== WebSocket.OPEN) return;
    socket.send(
      JSON.stringify({ type: 'app-hello', room: roomRef.current, bridge: bridgeOverrideRef.current })
    );
  }, []);

  const closeSocket = useCallback(() => {
    if (retryRef.current) {
      window.clearTimeout(retryRef.current);
      retryRef.current = null;
    }
    const socket = socketRef.current;
    socketRef.current = null;
    if (socket) {
      socket.onclose = null;
      socket.onerror = null;
      socket.close();
    }
  }, []);

  const connect = useCallback(
    (nextRoom?: string) => {
      if (typeof window === 'undefined') return;
      const targetRoom = normalizeRoom(nextRoom ?? room);
      if (nextRoom) setRoomState(targetRoom);
      closeSocket();
      wantRef.current = true;
      setStatus('connecting');
      setOffline(false);

      const url = bridgeOverride
        ? bridgeUrl(targetRoom, window.location, bridgeOverride)
        : `${localBridgeUrl(window.location)}?room=${encodeURIComponent(targetRoom)}`;

      let socket: WebSocket;
      try {
        socket = new WebSocket(url);
      } catch {
        setStatus('error');
        setOffline(true);
        return;
      }
      socketRef.current = socket;

      socket.onopen = () => {
        attemptRef.current = 0;
        setStatus('connected');
        setOffline(false);
        socket.send(JSON.stringify({ type: 'hello', room: targetRoom }));
        greet(socket);
      };

      socket.onmessage = (ev) => {
        let msg: BridgeMessage;
        try {
          msg = JSON.parse(String(ev.data)) as BridgeMessage;
        } catch {
          return;
        }
        if (msg.type === 'position') {
          setPosition({
            squares: msg.squares,
            turn: msg.turn ?? 'w',
            source: msg.source ?? 'reader',
            receivedAt: Date.now(),
          });
          setLastMove(null);
        } else if (msg.type === 'move') {
          setLastMove({ from: msg.from, to: msg.to, piece: msg.piece, captured: msg.captured ?? '' });
        } else if (msg.type === 'peers') {
          setPeers(msg.peers);
        } else if (msg.type === 'joined') {
          setPeers(msg.peers);
          setStatus('connected');
        }
      };

      socket.onclose = () => {
        if (socketRef.current !== socket) return;
        socketRef.current = null;
        setStatus('offline');
        attemptRef.current++;
        if (attemptRef.current >= 3) setOffline(true);
        if (wantRef.current) {
          retryRef.current = window.setTimeout(
            () => connect(targetRoom),
            Math.min(800 * 2 ** attemptRef.current, 10000)
          );
        }
      };

      socket.onerror = () => {
        setStatus('error');
      };
    },
    [closeSocket, room, bridgeOverride, greet]
  );

  const disconnect = useCallback(() => {
    wantRef.current = false;
    closeSocket();
    setStatus('idle');
  }, [closeSocket]);

  const sendRecommendation = useCallback(
    (payload: { uci: string; san: string; score: number; line: string[] }) => {
      const socket = socketRef.current;
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'recommend', ...payload }));
      }
    },
    []
  );

  const setTurn = useCallback((turn: 'w' | 'b') => {
    setPosition((prev) => {
      if (!prev) return prev;
      const next = { ...prev, turn };
      const socket = socketRef.current;
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(
          JSON.stringify({
            type: 'position',
            squares: next.squares,
            turn,
            source: next.source,
            fen: squaresToFen(next.squares, turn),
          })
        );
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const socket = socketRef.current;
      if (socket) greet(socket);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [greet]);

  useEffect(() => () => closeSocket(), [closeSocket]);

  return {
    status,
    room,
    peers,
    position,
    lastMove,
    setRoom: (next: string) => {
      const normalized = normalizeRoom(next);
      setRoomState(normalized);
      connect(normalized);
    },
    connect,
    disconnect,
    sendRecommendation,
    setTurn,
    offline,
    bridgeAddress,
    bridgeOverride,
    setBridgeOverride,
  };
}

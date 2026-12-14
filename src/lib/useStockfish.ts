import { useCallback, useEffect, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import type { EngineInfo, Level, SearchResult } from '../sf/uci';

interface Pending {
  resolve: (value: SearchResult) => void;
  reject: (error: unknown) => void;
}

export interface UseStockfishResult {
  ready: boolean;
  failed: boolean;
  analyze: (fen: string, opts?: { depth?: number; timeMs?: number; multipv?: number }) => Promise<SearchResult>;
  play: (fen: string, level: Level) => Promise<SearchResult>;
  recommend: (fen: string, timeMs?: number) => Promise<SearchResult>;
  getLegalMoves: (fen: string) => Promise<{ uci: string; san: string }[]>;
  onInfo: (callback: ((info: EngineInfo) => void) | null) => void;
  legalMovesLocal: (fen: string) => { uci: string; san: string }[];
}

/**
 * React client for the Stockfish worker. Requests are serialized so a new
 * search always waits for the previous one to finish.
 */
export function useStockfish(): UseStockfishResult {
  const workerRef = useRef<Worker | null>(null);
  const pending = useRef(new Map<number, Pending>());
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const nextId = useRef(1);
  const infoHandler = useRef<((info: EngineInfo) => void) | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('../sf/worker.ts', import.meta.url), { type: 'module' });
      worker.postMessage({ type: 'init', engineUrl: new URL('engine/stockfish.js', document.baseURI).href });
    } catch (error) {
      console.error('could not start the engine worker', error);
      setFailed(true);
      return;
    }
    worker.onmessage = (event: MessageEvent) => {
      const data = event.data as {
        type?: string;
        info?: EngineInfo;
        id?: number;
        result?: SearchResult;
        moves?: { uci: string; san: string }[];
        error?: string;
      };
      if (data.type === 'ready') {
        setReady(true);
        return;
      }
      if (data.type === 'info') {
        infoHandler.current?.(data.info!);
        return;
      }
      if (data.id === undefined) return;
      const request = pending.current.get(data.id);
      if (!request) return;
      pending.current.delete(data.id);
      if (data.error) request.reject(new Error(data.error));
      else request.resolve((data.result ?? data.moves) as unknown as SearchResult);
    };
    worker.onerror = (event) => {
      console.error('engine worker error', event);
      setFailed(true);
    };
    workerRef.current = worker;
    return () => {
      worker.terminate();
      workerRef.current = null;
    };
  }, []);

  const send = useCallback(<T,>(payload: Record<string, unknown>): Promise<T> => {
    const worker = workerRef.current;
    if (!worker) return Promise.reject(new Error('engine not ready'));
    const id = nextId.current++;
    return new Promise<T>((resolve, reject) => {
      pending.current.set(id, {
        resolve: resolve as (value: SearchResult) => void,
        reject,
      });
      worker.postMessage({ ...payload, id });
    });
  }, []);

  const enqueue = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const run = queue.current.then(task, task);
    queue.current = run.catch(() => undefined);
    return run;
  }, []);

  const analyze = useCallback(
    (fen: string, opts?: { depth?: number; timeMs?: number; multipv?: number }) =>
      enqueue(() => send<SearchResult>({ type: 'analyze', fen, ...opts })),
    [enqueue, send]
  );

  const play = useCallback(
    (fen: string, level: Level) => enqueue(() => send<SearchResult>({ type: 'move', fen, level })),
    [enqueue, send]
  );

  const recommend = useCallback(
    (fen: string, timeMs = 600) => enqueue(() => send<SearchResult>({ type: 'recommend', fen, timeMs })),
    [enqueue, send]
  );

  const getLegalMoves = useCallback(
    (fen: string) => enqueue(() => send<{ uci: string; san: string }[]>({ type: 'legal', fen })),
    [enqueue, send]
  );

  const onInfo = useCallback((callback: ((info: EngineInfo) => void) | null) => {
    infoHandler.current = callback;
  }, []);

  const legalMovesLocal = useCallback((fen: string) => {
    // chess.js in the page: instant, used for highlighting and SAN
    try {
      const game = new Chess(fen);
      return game.moves({ verbose: true }).map((move) => ({
        uci: `${move.from}${move.to}${move.promotion ?? ''}`,
        san: move.san,
      }));
    } catch {
      return [];
    }
  }, []);

  return { ready, failed, analyze, play, recommend, getLegalMoves, onInfo, legalMovesLocal };
}

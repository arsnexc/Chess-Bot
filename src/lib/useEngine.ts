import { useCallback, useEffect, useRef, useState } from 'react';
import type { Level, SearchResult } from '../engine/search';

export interface EngineInfo {
  depth: number;
  score: number;
  pv: string[];
}

interface PendingRequest {
  resolve: (r: SearchResult) => void;
  reject: (e: unknown) => void;
}

export interface EngineRequest {
  fen: string;
  history: string[];
  depth: number;
  timeMs: number;
  topN: number;
}

export interface UseEngineResult {
  onInfo: (cb: (info: EngineInfo) => void) => void;
  analyze: (req: EngineRequest) => Promise<SearchResult>;
  play: (fen: string, level: Level, history: string[]) => Promise<SearchResult>;
  getLegalMoves: (fen: string) => Promise<{ uci: string; san: string }[]>;
  ready: boolean;
  busy: boolean;
}

/**
 * Owns a Web Worker running the engine. Requests are queued so a stale
 * analysis always finishes before the newest one starts.
 */
export function useEngine(): UseEngineResult {
  const workerRef = useRef<Worker | null>(null);
  const pending = useRef<Map<number, PendingRequest>>(new Map());
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const nextId = useRef(1);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(0);
  const infoHandler = useRef<((info: EngineInfo) => void) | null>(null);

  useEffect(() => {
    const worker = new Worker(new URL('../engine/worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (ev: MessageEvent) => {
      if (ev.data?.type === 'info') {
        infoHandler.current?.(ev.data.info as EngineInfo);
        return;
      }
      const { id, result, moves } = ev.data as {
        id: number;
        result?: SearchResult;
        moves?: { uci: string; san: string }[];
      };
      const req = pending.current.get(id);
      if (!req) return;
      pending.current.delete(id);
      req.resolve((result ?? moves) as unknown as SearchResult);
    };
    worker.onerror = (e) => {
      console.error('engine worker error', e);
    };
    workerRef.current = worker;
    setReady(true);
    return () => {
      worker.terminate();
      workerRef.current = null;
    };
  }, []);

  const send = useCallback(<T,>(payload: Record<string, unknown>): Promise<T> => {
    const worker = workerRef.current;
    if (!worker) return Promise.reject(new Error('Engine not ready'));
    const id = nextId.current++;
    return new Promise<T>((resolve, reject) => {
      pending.current.set(id, { resolve: resolve as (r: SearchResult) => void, reject });
      worker.postMessage({ ...payload, id });
    });
  }, []);

  const enqueue = useCallback(
    <T,>(fn: () => Promise<T>): Promise<T> => {
      inFlight.current++;
      setBusy(true);
      const run = queue.current.then(fn, fn);
      queue.current = run.catch(() => undefined);
      return run.finally(() => {
        inFlight.current--;
        if (inFlight.current <= 0) setBusy(false);
      }) as Promise<T>;
    },
    []
  );

  const onInfo = useCallback((cb: (info: EngineInfo) => void) => {
    infoHandler.current = cb;
  }, []);

  const analyze = useCallback(
    (req: EngineRequest) =>
      enqueue(() => send<SearchResult>({ type: 'analyze', ...req })),
    [enqueue, send]
  );

  const play = useCallback(
    (fen: string, level: Level, history: string[]) =>
      enqueue(() => send<SearchResult>({ type: 'move', fen, level, history })),
    [enqueue, send]
  );

  const getLegalMoves = useCallback(
    (fen: string) => enqueue(() => send<{ uci: string; san: string }[]>({ type: 'legal', fen })),
    [enqueue, send]
  );

  return { analyze, play, getLegalMoves, onInfo, ready, busy };
}

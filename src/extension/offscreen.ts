// The engine host.
//
// This page runs in the extension's own origin, so — unlike a content script —
// it is allowed to start a Worker from a chrome-extension:// URL. The content
// script reaches it over chrome.runtime messaging:
//
//   in:  { type: 'cc:analyze', id, fen, depth, timeMs, multipv }
//   out: { type: 'cc:result', id, result }      a finished search
//   out: { type: 'cc:progress', id, info }      a partial MultiPV update
//   out: { type: 'cc:failed', id, message }
//
// One search runs at a time. Requests that arrive mid-search are coalesced: the
// engine is not interrupted for every new position, because the newest position
// is the only one worth scoring.

import { UciEngine, type SearchResult } from '../sf/uci';

interface AnalyzeRequest {
  type: 'cc:analyze';
  id: number;
  fen: string;
  depth: number;
  timeMs: number;
  multipv: number;
}

const ENGINE_URL = 'engine/stockfish.js';

let engine: UciEngine | null = null;
let starting: Promise<UciEngine> | null = null;
let running = false;
/** the newest request seen while a search was running */
let queued: AnalyzeRequest | null = null;

async function getEngine(): Promise<UciEngine> {
  if (engine) return engine;
  if (!starting) {
    starting = (async () => {
      const instance = new UciEngine(ENGINE_URL);
      await instance.init();
      engine = instance;
      return instance;
    })().finally(() => {
      starting = null;
    });
  }
  return starting;
}

/**
 * Posts a message to the tab that asked. Never awaits the reply: the receiving
 * content script does not answer, and awaiting it would turn a successful
 * analysis into an exception.
 */
function post(message: Record<string, unknown>): void {
  try {
    void Promise.resolve(chrome.runtime.sendMessage(message)).catch(() => {
      /* the tab was closed or reloaded mid-search */
    });
  } catch {
  }
}

/** How long a single request may take before it is reported as a failure. */
const REQUEST_TIMEOUT_MS = 30_000;

async function run(request: AnalyzeRequest): Promise<void> {
  running = true;
  // A search that never returns must not leave the panel on "thinking" forever.
  // The guard wraps the whole request; the queue is advanced in `finally` only,
  // so a late answer cannot race a newer search onto the single engine.
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    post({ type: 'cc:failed', id: request.id, message: 'the engine took too long to answer' });
  }, REQUEST_TIMEOUT_MS);
  try {
    const active = await getEngine();
    active.onProgress((info) => {
      if (!expired) post({ type: 'cc:progress', id: request.id, info });
    });
    const result: SearchResult = await active.analyze(request.fen, {
      depth: request.depth,
      timeMs: request.timeMs,
      multipv: request.multipv,
    });
    if (!expired) post({ type: 'cc:result', id: request.id, result });
  } catch (error) {
    if (!expired) post({ type: 'cc:failed', id: request.id, message: String(error) });
  } finally {
    clearTimeout(timer);
    running = false;
    const next = queued;
    queued = null;
    if (next) void run(next);
  }
}

chrome.runtime.onMessage.addListener((message: AnalyzeRequest | { type?: string }, _sender, respond) => {
  if (message?.type === 'cc:ping') {
    // the content script asks whether the worker is up before it sends work
    void getEngine()
      .then(() => respond({ ok: true }))
      .catch((error: unknown) => respond({ ok: false, error: String(error) }));
    return true;
  }
  if (message?.type !== 'cc:analyze') return undefined;

  const request = message as AnalyzeRequest;
  if (running) {
    queued = request;
  } else {
    void run(request);
  }
  respond({ accepted: true });
  return undefined;
});

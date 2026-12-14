// Test-only adapter: runs the *browser* Stockfish worker inside a Node
// worker_thread (Web Worker shims: self, location, postMessage, importScripts)
// so the UCI wrapper and the tactics suite exercise the exact file the app
// ships in `public/engine/stockfish.js`.
import { Worker as NodeWorker } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ENGINE_PATH = fileURLToPath(new URL('../../public/engine/stockfish.js', import.meta.url));

const SHIM = `
const { parentPort } = require('worker_threads');
global.self = global;
global.location = { href: 'http://localhost/' };
global.importScripts = () => {};
global.postMessage = (message) => parentPort.postMessage(message);
eval(require('fs').readFileSync(${JSON.stringify(ENGINE_PATH)}, 'utf8'));
parentPort.on('message', (data) => { if (global.onmessage) global.onmessage({ data }); });
`;

/** A `Worker`-shaped facade over a Node worker running stockfish.js. */
class StockfishWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  private worker: NodeWorker;

  constructor() {
    this.worker = new NodeWorker(SHIM, { eval: true });
    this.worker.on('message', (data: string) => this.onmessage?.({ data }));
    this.worker.on('error', (error: Error) => this.onerror?.(error));
  }

  postMessage(message: string): void {
    this.worker.postMessage(message);
  }

  terminate(): void {
    void this.worker.terminate();
  }
}

/** Installs the shim as the global `Worker` so `UciEngine` can be constructed. */
export function installNodeWorker(): void {
  (globalThis as unknown as { Worker: unknown }).Worker = StockfishWorker;
}

export function engineFileSize(): number {
  return readFileSync(ENGINE_PATH).length;
}

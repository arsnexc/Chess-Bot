// Engine wrapper for pages that cannot host a nested worker.
//
// A content script inherits the page's Content-Security-Policy, and
// `worker-src` on a strict site will refuse a worker created from an extension
// URL. This wrapper is a plain script the content script injects into the page
// with `chrome.runtime.getURL`, which the CSP exception in the manifest allows;
// it then spawns Stockfish from its own origin and relays UCI lines.
//
// Protocol (postMessage, one object per frame):
//   in:  { ccStart: engineUrl, wasmUrl }   -> spawn
//   out: { ccFrame: 'start' }              -> wrapper is ready for UCI
//   out: { ccFrame: 'error', message }     -> could not start
//   out: string                            -> a raw UCI line from Stockfish
//   in:  string                            -> a raw UCI command

declare global {
  interface Window {
    ChessCoachEngineWrapper?: boolean;
  }
}

(() => {
  if (window.ChessCoachEngineWrapper) return;
  window.ChessCoachEngineWrapper = true;

  let engine: Worker | null = null;
  let started = false;

  window.addEventListener('message', (event) => {
    // the content script posts into the page; only our own window talks here
    if (event.source !== window) return;
    const data = (event.data as { ccStart?: unknown } | null)?.ccStart;
    if (typeof data === 'object' && data) {
      const { engineUrl } = data as { engineUrl?: string };
      if (!engineUrl) return;
      try {
        engine = new Worker(engineUrl);
        engine.onmessage = (message: MessageEvent) => {
          const line = message.data;
          if (typeof line !== 'string') return;
          if (!started) {
            started = true;
            window.postMessage({ ccFrame: 'start' }, '*');
          }
          window.postMessage(line, '*');
        };
        engine.onerror = (error: ErrorEvent) => {
          window.postMessage({ ccFrame: 'error', message: String(error.message ?? error) }, '*');
        };
      } catch (error) {
        window.postMessage({ ccFrame: 'error', message: String(error) }, '*');
      }
      return;
    }

    if (typeof event.data === 'string' && engine) engine.postMessage(event.data);
  });
})();

export {};

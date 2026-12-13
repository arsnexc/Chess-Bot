// Service worker for the Chess Coach extension.
//
// The content script does the reading and the analysis; this worker only owns
// the toolbar button (pause/resume), the settings page and per-tab icons.
//
// This is bundled by esbuild like every other script in the extension. It used
// to live in public/ as a .js file holding TypeScript, which the build copied
// verbatim — Chrome then refused to start the worker with
// "Uncaught SyntaxError: Unexpected token ':'". Anything shipped to the browser
// now goes through the bundler, so that cannot come back.

const ON_ICON = 'icon-48.png';
const OFF_ICON = 'icon-off-48.png';

/**
 * Worker host for the content script.
 *
 * A content script runs in the page's world, and MV3 pages are not allowed to
 * construct a Worker from a chrome-extension:// URL: both the direct attempt
 * and the wrapper-injection fallback failed with
 *
 *   Failed to construct 'Worker': Script at
 *   'chrome-extension://<id>/wrapper.js' cannot be accessed from origin
 *   'https://donutsurge.com'
 *
 * The extension's own pages have no such restriction, so the engine lives here,
 * in the offscreen document, and the content script talks to it over
 * chrome.runtime messaging. This service worker only owns the offscreen
 * document's lifetime.
 */

const OFFSCREEN_PATH = 'offscreen.html';
const OFFSCREEN_URL = chrome.runtime.getURL(OFFSCREEN_PATH);

let creatingOffscreen: Promise<void> | null = null;

/** True when an engine host is already up. */
async function offscreenExists(): Promise<boolean> {
  // getContexts is Chrome 116+; older builds fall back to creating and letting
  // Chrome reject a duplicate, which the catch below turns into success.
  const contexts = chrome.runtime.getContexts;
  if (typeof contexts !== 'function') return false;
  try {
    const open = await contexts({
      contextTypes: ['OFFSCREEN_DOCUMENT' as chrome.runtime.ContextType],
      documentUrls: [OFFSCREEN_URL],
    });
    return open.length > 0;
  } catch {
    return false;
  }
}

/** Creates the engine host once, no matter how many tabs ask at the same time. */
function ensureOffscreen(): Promise<void> {
  if (!creatingOffscreen) {
    creatingOffscreen = (async () => {
      if (await offscreenExists()) return;
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_PATH,
        reasons: [chrome.offscreen.Reason.WORKERS],
        justification:
          'Runs the bundled Stockfish WASM engine for the on-page analyzer; a content script cannot start a worker from an extension URL.',
      });
    })()
      .catch((error: unknown) => {
        // two tabs racing to create it: only one wins, the other gets an error
        if (!String(error).includes('Only a single offscreen')) throw error;
      })
      .finally(() => {
        creatingOffscreen = null;
      });
  }
  return creatingOffscreen;
}

interface StateMessage {
  type?: string;
  enabled?: boolean;
}

chrome.action.onClicked.addListener((tab) => {
  void (async () => {
    if (!tab?.id) {
      await chrome.runtime.openOptionsPage();
      return;
    }
    // clicking the toolbar button pauses/resumes the analyzer on that tab
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'chesscoach:toggle' });
    } catch {
      // no content script on this tab (not a page we inject into)
      await chrome.runtime.openOptionsPage();
    }
  })();
});

chrome.runtime.onMessage.addListener((message: StateMessage, sender) => {
  if (message?.type !== 'chesscoach:state' || !sender.tab?.id) return;
  void chrome.action.setIcon({
    tabId: sender.tab.id,
    path: message.enabled ? ON_ICON : OFF_ICON,
  });
});

// the content script asks for the engine host before it has an engine
chrome.runtime.onMessage.addListener((message: StateMessage, sender, respond) => {
  if (message?.type !== 'chesscoach:offscreen') return undefined;
  void ensureOffscreen()
    .then(() => respond({ ok: true }))
    .catch((error: unknown) => respond({ ok: false, error: String(error) }));
  return true; // keep the channel open for the async reply
});

chrome.runtime.onInstalled.addListener((details) => {
  console.info('[chess coach] installed', details.reason);
});

// the worker is torn down when idle; the next analysis creates it again
chrome.runtime.onStartup.addListener(() => {
  void ensureOffscreen().catch(() => {
    /* created lazily on the first analysis instead */
  });
});

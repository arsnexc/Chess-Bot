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

chrome.runtime.onInstalled.addListener((details) => {
  console.info('[chess coach] installed', details.reason);
});

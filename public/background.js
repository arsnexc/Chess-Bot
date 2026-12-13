// Service worker for the Chess Coach extension.
//
// The content script does the reading and the analysis; this worker only owns
// the toolbar button (pause/resume), the settings page and per-tab icons.

const APP_URL = 'chrome.runtime.openOptionsPage';

const ON_ICON = 'icon-48.png';
const OFF_ICON = 'icon-off-48.png';

chrome.action.onClicked.addListener(async (tab) => {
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
});

chrome.runtime.onMessage.addListener((message: { type?: string; enabled?: boolean }, sender) => {
  if (message?.type !== 'chesscoach:state' || !sender.tab?.id) return;
  void chrome.action.setIcon({
    tabId: sender.tab.id,
    path: message.enabled ? ON_ICON : OFF_ICON,
  });
});

chrome.runtime.onInstalled.addListener((details) => {
  console.info('[chess coach] installed', details.reason);
});

void APP_URL;

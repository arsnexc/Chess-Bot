// Service worker for the Chess Coach reader extension.
//
// The toolbar button opens the Chess Coach app with this tab's game URL, so the
// app can pick the right room and hand back the board it is already watching.

const DEFAULT_APP = 'https://donutsurge.com/games/chess';

chrome.action.onClicked.addListener(async (tab) => {
  try {
    const stored = await chrome.storage.local.get(['appUrl']);
    const app = stored.appUrl || DEFAULT_APP;
    const url = new URL(app);
    if (tab?.url) url.searchParams.set('from', tab.url);
    await chrome.tabs.create({ url: url.toString() });
  } catch (error) {
    console.error('[chess coach] could not open the app', error);
  }
});

chrome.runtime.onInstalled.addListener(() => {
  console.info('[chess coach] reader installed; open your game and start the app.');
});

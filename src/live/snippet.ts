// Helpers that produce the snippets a user pastes into the game page.

export const READER_URL = '/reader.js';
/** the built on-page analyzer extension, zipped for "Load unpacked" */
export const EXTENSION_ZIP = '/chess-coach-extension.zip';
export const READER_ENTRY = 'src/live/reader-main.ts';
export const BRIDGE_PORT = 8787;
export const BRIDGE_PATH = '/bridge';

/** Origin the reader should talk back to, derived from the running app. */
export function appOrigin(): string {
  if (typeof window === 'undefined') return '';
  return window.location.origin;
}

export function bridgeSocketUrl(room: string): string {
  const origin = appOrigin();
  try {
    const url = new URL(origin);
    const scheme = url.protocol === 'https:' ? 'wss' : 'ws';
    // same-origin proxy path by default, port form only when the app says so
    return `${scheme}://${url.host}${BRIDGE_PATH}?room=${encodeURIComponent(room)}`;
  } catch {
    return `ws://127.0.0.1:${BRIDGE_PORT}/ws?room=${encodeURIComponent(room)}`;
  }
}

/** Finds the way back to this app, even when the preview host changes. */
export function bridgeUrlFor(room: string): string {
  return bridgeSocketUrl(room);
}

/**
 * Loads the reader on the game page. The reader itself figures out the bridge
 * address from the app origin passed here.
 */
export function readerInjectionSnippet(readerUrl: string, room: string): string {
  const root = readerUrl.replace(READER_URL, '');
  const q = `?cc-room=${encodeURIComponent(room)}&cc-app=${encodeURIComponent(root)}`;
  const base = readerUrl.replace(READER_URL, '') + READER_URL;
  const src = `${base}${q}`;
  return `(()=>{const s=document.createElement('script');s.src=${JSON.stringify(src)};s.onload=()=>console.log('[chess coach] reader ready');document.body.appendChild(s);})()`;
}

/** javascript: URL that loads the reader, for a bookmark. */
export function readerBookmarklet(room = 'default'): string {
  return `javascript:${readerInjectionSnippet(`${appOrigin()}${READER_URL}`, room)}`;
}

export function consoleSnippet(room: string): string {
  return readerInjectionSnippet(`${appOrigin()}${READER_URL}`, room);
}

export { appOrigin as currentAppOrigin };

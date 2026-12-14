// Options page for the Chess Coach extension: strength, and where the advice
// appears. Saved to chrome.storage.local, which the content script reads.

const STORE_KEY = 'chesscoach.settings';

interface Settings {
  enabled: boolean;
  showArrows: boolean;
  depth: number;
  timeMs: number;
  mode: 'panel' | 'overlay';
}

const DEFAULTS: Settings = { enabled: true, showArrows: true, depth: 18, timeMs: 1200, mode: 'panel' };

const form = document.getElementById('settings') as HTMLFormElement | null;
const depthInput = document.getElementById('depth') as HTMLInputElement;
const depthValue = document.getElementById('depth-value') as HTMLSpanElement;
const timeInput = document.getElementById('time') as HTMLInputElement;
const timeValue = document.getElementById('time-value') as HTMLSpanElement;
const savedNote = document.getElementById('saved') as HTMLParagraphElement;

function render(value: Settings): void {
  depthInput.value = String(value.depth);
  depthValue.textContent = String(value.depth);
  timeInput.value = String(value.timeMs);
  timeValue.textContent = `${(value.timeMs / 1000).toFixed(1)}s`;
  const enabled = document.querySelector<HTMLInputElement>('input[name="enabled"]');
  const arrows = document.querySelector<HTMLInputElement>('input[name="showArrows"]');
  const mode = document.querySelector<HTMLInputElement>(`input[name="mode"][value="${value.mode}"]`);
  if (enabled) enabled.checked = value.enabled;
  if (arrows) arrows.checked = value.showArrows;
  if (mode) mode.checked = true;
}

async function read(): Promise<Settings> {
  const stored = await chrome.storage.local.get([STORE_KEY]);
  return { ...DEFAULTS, ...((stored[STORE_KEY] as Partial<Settings>) ?? {}) };
}

depthInput.addEventListener('input', () => {
  depthValue.textContent = depthInput.value;
});
timeInput.addEventListener('input', () => {
  timeValue.textContent = `${(Number(timeInput.value) / 1000).toFixed(1)}s`;
});

form?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const current = await read();
  const next: Settings = {
    ...current,
    enabled: document.querySelector<HTMLInputElement>('input[name="enabled"]')?.checked ?? true,
    showArrows: document.querySelector<HTMLInputElement>('input[name="showArrows"]')?.checked ?? true,
    depth: Number(depthInput.value),
    timeMs: Number(timeInput.value),
    mode:
      (document.querySelector<HTMLInputElement>('input[name="mode"]:checked')?.value as
        | 'panel'
        | 'overlay') ?? 'panel',
  };
  await chrome.storage.local.set({ [STORE_KEY]: next });
  savedNote.textContent = 'Saved. Reload the game page to apply.';
  setTimeout(() => {
    savedNote.textContent = '';
  }, 2500);
});

void read().then(render);

// The wait before a daily-limit site opens: the page is covered until you click Open and sit
// through the countdown. Leaving the tab starts it over. The worker keeps the clock and decides
// when the gate is open; this only draws it.
import { DEFAULT_SETTINGS } from '../lib/utils/defaults';
import { windowTimers } from '../lib/utils/window';
import type { GateReply } from '../lib/types';

let host: HTMLDivElement | null = null;
let box: HTMLDivElement | null = null;
let ticker: ReturnType<typeof setInterval> | null = null;
let hush: ReturnType<typeof setInterval> | null = null;
let endsAt = 0;
let delay = 30;
let minutes = 5; // the access window, for the idle text
let lockTimer: ReturnType<typeof setTimeout> | null = null;
let warnTimer: ReturnType<typeof setTimeout> | null = null;
let fadeTimer: ReturnType<typeof setTimeout> | null = null;
let bar: HTMLDivElement | null = null;

const CSS = `
  :host { all: initial; }
  .wrap {
    position: fixed; inset: 0; z-index: 2147483647;
    display: flex; align-items: center; justify-content: center;
    background: radial-gradient(circle at 50% 42%, #fbe9e2, transparent 460px) #f6f6f4; color: #1b1b1a;
    font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
  }
  @media (prefers-color-scheme: dark) { .wrap { background: radial-gradient(circle at 50% 42%, #3a2419, transparent 460px) #0f0f0f; color: #f5f5f4; } }
  .card { text-align: center; max-width: 400px; padding: 24px; }
  h1 { font-size: 26px; font-weight: 600; letter-spacing: -.02em; margin: 0 0 8px; }
  p { margin: 0 0 24px; opacity: .7; }
  .clock { font-size: 88px; line-height: 1.1; font-weight: 600; letter-spacing: -.04em; font-variant-numeric: tabular-nums; margin: 8px 0 16px; }
  button {
    font: inherit; font-weight: 600; padding: 12px 36px; border-radius: 14px;
    border: 0; background: #b4441f; color: #fff; cursor: pointer;
  }
  button:hover { background: #9c3a19; }
  button:focus-visible { outline: 3px solid #e8a487; outline-offset: 2px; }
`;

const BAR_CSS = `
  :host { all: initial; }
  .bar {
    position: fixed; top: 12px; left: 50%; transform: translateX(-50%);
    z-index: 2147483647; pointer-events: none;
    padding: 8px 16px; border-radius: 999px; white-space: nowrap;
    background: #ffffff; color: #1b1b1a; border: 1px solid #b4441f;
    box-shadow: 0 2px 12px rgba(0, 0, 0, .18);
    font: 600 14px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
    opacity: 1; transition: opacity 1s ease;
  }
  .bar.out { opacity: 0; }
  @media (prefers-color-scheme: dark) { .bar { background: #1c1c1c; color: #f5f5f4; } }
`;

const send = (type: string): Promise<GateReply | null> =>
  chrome.runtime.sendMessage({ type }).then(
    (r: GateReply | undefined) => r ?? null,
    () => null // extension reloaded: leave the page alone
  );

const clock = (ms: number): string => {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

const site = location.hostname.replace(/^www\./, '');

function el(tag: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (text) e.textContent = text;
  return e;
}

// Keys and media stay with the page behind the cover otherwise.
function stopKeys(e: Event): void {
  if (host && e.target !== host) {
    e.stopImmediatePropagation();
    e.preventDefault();
  }
}

function silence(): void {
  document.querySelectorAll('video, audio').forEach((m) => (m as HTMLMediaElement).pause());
}

// Put the cover back if the page's own scripts take it out, or swap out the whole <html>.
// Only direct children are watched: the cover is a child of the root, never deeper.
const guard = new MutationObserver(() => {
  const root = document.documentElement;
  if (!host || host.isConnected || !root) return;
  root.appendChild(host);
  watchRoot();
});

function watchRoot(): void {
  guard.disconnect();
  guard.observe(document, { childList: true });
  if (document.documentElement) guard.observe(document.documentElement, { childList: true });
}

function cover(): void {
  if (host) return;
  dropBar();
  host = document.createElement('div');
  const root = host.attachShadow({ mode: 'closed' });
  const style = el('style', CSS);
  const wrap = el('div');
  wrap.className = 'wrap';
  box = el('div') as HTMLDivElement;
  box.className = 'card';
  wrap.appendChild(box);
  root.append(style, wrap);
  document.documentElement.appendChild(host);
  watchRoot();
  window.addEventListener('keydown', stopKeys, true);
  window.addEventListener('keypress', stopKeys, true);
  hush = setInterval(silence, 500);
  silence();
}

function uncover(): void {
  guard.disconnect();
  stopTicker();
  if (hush) clearInterval(hush);
  hush = null;
  window.removeEventListener('keydown', stopKeys, true);
  window.removeEventListener('keypress', stopKeys, true);
  host?.remove();
  host = null;
  box = null;
}

function dropBar(): void {
  if (fadeTimer) clearTimeout(fadeTimer);
  fadeTimer = null;
  bar?.remove();
  bar = null;
}

// A small notice that the site is about to lock again. It never takes clicks and fades on its own.
function warn(): void {
  dropBar();
  const root = document.documentElement;
  if (!root || host) return;
  bar = document.createElement('div');
  const shadow = bar.attachShadow({ mode: 'closed' });
  const note = el('div', `${site} locks in 30 seconds`);
  note.className = 'bar';
  shadow.append(el('style', BAR_CSS), note);
  root.appendChild(bar);
  fadeTimer = setTimeout(() => {
    note.classList.add('out');
    fadeTimer = setTimeout(dropBar, 1000);
  }, 5000);
}

function stopWindowTimers(): void {
  if (lockTimer) clearTimeout(lockTimer);
  if (warnTimer) clearTimeout(warnTimer);
  lockTimer = warnTimer = null;
}

// While the window is open: warn shortly before it ends, and check again when it does.
// endsAt is absolute, so every fresh reply reschedules correctly.
function watchWindow(until: number): void {
  const t = windowTimers(until, Date.now());
  if (t.warnIn !== null) warnTimer = setTimeout(warn, t.warnIn);
  lockTimer = setTimeout(check, t.lockIn);
}

function stopTicker(): void {
  if (ticker) clearInterval(ticker);
  ticker = null;
}

function idleText(): string {
  const m = `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  const tail = `the whole ${minutes} comes off your daily limit.`;
  if (delay <= 0) return `Opening gives you ${m}, and ${tail}`;
  const s = `${delay} ${delay === 1 ? 'second' : 'seconds'}`;
  return `Opening takes ${s}, then you get ${m}, and ${tail}`;
}

function drawIdle(): void {
  cover();
  stopTicker();
  if (!box) return;
  const btn = el('button', 'Open') as HTMLButtonElement;
  btn.onclick = start;
  box.replaceChildren(el('h1', site), el('p', idleText()), btn);
  btn.focus();
}

function drawWait(): void {
  cover();
  if (!box) return;
  const c = el('div', clock(endsAt - Date.now()));
  c.className = 'clock';
  box.replaceChildren(el('h1', site), c, el('p', 'Stay on this tab. Leaving starts it over.'));
  stopTicker();
  ticker = setInterval(async () => {
    const left = endsAt - Date.now();
    c.textContent = clock(Math.max(0, left));
    if (left > 0) return;
    stopTicker();
    show(await send('gatePass'));
  }, 250);
}

async function start(): Promise<void> {
  const r = await send('gateStart');
  if (!r?.gated) return show(r);
  delay = r.delay ?? delay;
  endsAt = Date.now() + (r.waitMs ?? delay * 1000);
  drawWait();
}

function show(r: GateReply | null): void {
  stopWindowTimers();
  if (!r?.gated) {
    const wasCovered = !!host;
    uncover();
    if (wasCovered) window.dispatchEvent(new Event('sever-gate-open')); // the countdown pill
    if (r && typeof r.endsAt === 'number') watchWindow(r.endsAt);
    return;
  }
  dropBar();
  delay = r.delay ?? delay;
  minutes = r.windowMinutes ?? 5;
  if (typeof r.waitMs === 'number' && r.waitMs > 0) {
    endsAt = Date.now() + r.waitMs;
    drawWait();
  } else if (typeof r.waitMs === 'number') {
    send('gatePass').then(show); // the wait ran out while the reply was on its way
  } else {
    drawIdle();
  }
}

// Cover a page that looks like a daily-limit site straight away, from the cached settings,
// so it isn't usable while the worker wakes up to answer. The worker has the final say.
chrome.storage.local.get('cache', (s: { cache?: { settings?: { budget_sites?: string[] } } }) => {
  const name = location.hostname.toLowerCase();
  const sites = s.cache?.settings?.budget_sites ?? DEFAULT_SETTINGS.budget_sites;
  const likely = sites.some((d) => name === d || name.endsWith('.' + d));
  if (likely && !answered) cover();
});

let answered = false;
const check = (): void => {
  send('gateStatus').then((r) => {
    answered = true;
    show(r);
  });
};

check();

// Leaving the tab closes the gate, whether it was waiting or already open.
document.addEventListener('visibilitychange', () => {
  if (document.hidden)
    send('gateReset').then((r) => {
      if (r?.gated) drawIdle();
      else if (r && typeof r.endsAt === 'number') {
        stopWindowTimers();
        watchWindow(r.endsAt);
      }
    });
  else check();
});

// Single-page sites change the address without a page load.
let lastUrl = location.href;
setInterval(() => {
  if (location.href !== lastUrl) {
    lastUrl = location.href;
    check();
  }
}, 500);

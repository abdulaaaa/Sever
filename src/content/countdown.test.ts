import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Runs the real content script against a small stand-in for the page and the background worker.

interface FakeEl {
  textContent: string;
  className: string;
  parentNode: { removeChild: () => void } | null;
  setAttribute: () => void;
}

function fakePage(reply: { remaining: number; tracking?: boolean }) {
  const handlers: Record<string, Array<() => void>> = {};
  const on = (type: string, fn: () => void) => (handlers[type] ??= []).push(fn);
  const location = { href: 'https://example.com/' };
  let pill: FakeEl | null = null;
  const root = {
    appendChild: (el: FakeEl) => {
      el.parentNode = { removeChild: () => {} };
      if ('id' in el && (el as { id?: string }).id === 'sever-countdown') pill = el;
    }
  };
  const document = {
    hidden: false,
    hasFocus: () => true,
    documentElement: root,
    createElement: (): FakeEl => ({
      textContent: '',
      className: '',
      parentNode: null,
      setAttribute: () => {}
    }),
    addEventListener: on
  };
  const chrome = {
    runtime: {
      sendMessage: vi.fn(async (msg: { type: string }) => {
        if (msg.type === 'shouldShowCountdown') return { show: true };
        if (msg.type === 'getTimeLeft') return { ...reply };
        return { ok: true };
      })
    }
  };
  vi.stubGlobal('document', document);
  vi.stubGlobal('window', { addEventListener: on });
  vi.stubGlobal('location', location);
  vi.stubGlobal('chrome', chrome);
  return {
    reply,
    document,
    location,
    chrome,
    fire: (type: string) => handlers[type]?.forEach((fn) => fn()),
    count: (type: string) =>
      chrome.runtime.sendMessage.mock.calls.filter((c) => c[0].type === type).length,
    text: () => (pill as FakeEl | null)?.textContent
  };
}

describe('countdown pill', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('holds still while the background is not counting', async () => {
    const page = fakePage({ remaining: 600, tracking: false });
    await import('./countdown');
    await vi.advanceTimersByTimeAsync(1000);
    expect(page.text()).toBe('10:00 left');

    await vi.advanceTimersByTimeAsync(1000); // a local tick, then a re-sync
    expect(page.text()).toBe('10:00 left');
  });

  it('counts down between re-syncs while the background is counting', async () => {
    const page = fakePage({ remaining: 600, tracking: true });
    await import('./countdown');
    await vi.advanceTimersByTimeAsync(1000);
    expect(page.text()).toBe('9:59 left');
  });

  it('does not sync while hidden, and syncs as soon as the tab is visible again', async () => {
    const page = fakePage({ remaining: 600, tracking: false });
    await import('./countdown');
    await vi.advanceTimersByTimeAsync(1000);
    const before = page.count('getTimeLeft');

    page.document.hidden = true;
    page.fire('visibilitychange');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(page.count('getTimeLeft')).toBe(before);

    page.document.hidden = false;
    page.fire('visibilitychange');
    await vi.advanceTimersByTimeAsync(0);
    expect(page.count('getTimeLeft')).toBe(before + 1);
  });

  it('re-checks when the address changes', async () => {
    const page = fakePage({ remaining: 600 });
    await import('./countdown');
    await vi.advanceTimersByTimeAsync(1000);
    const before = page.count('shouldShowCountdown');

    await vi.advanceTimersByTimeAsync(2000);
    expect(page.count('shouldShowCountdown')).toBe(before);

    page.location.href = 'https://example.com/next';
    await vi.advanceTimersByTimeAsync(500);
    expect(page.count('shouldShowCountdown')).toBe(before + 1);
  });
});

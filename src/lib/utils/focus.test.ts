import { describe, expect, it } from 'vitest';
import { isYouTube, videoId, FOCUS_KEYS, emptyFocusDay, focusLeft, focusSites } from './focus';
import { DEFAULT_SETTINGS, DEFAULT_FOCUS_CONFIG } from './defaults';
import type { FocusState } from '../types';

describe('isYouTube and videoId', () => {
  it('recognises YouTube and its subdomains', () => {
    expect(isYouTube('https://www.youtube.com/watch?v=abc')).toBe(true);
    expect(isYouTube('https://music.youtube.com/')).toBe(true);
    expect(isYouTube('https://vimeo.com/')).toBe(false);
  });

  it('reads the video id from each link shape', () => {
    expect(videoId('https://www.youtube.com/watch?v=abc&t=158s')).toBe('abc');
    expect(videoId('https://youtu.be/abc')).toBe('abc');
    expect(videoId('https://www.youtube.com/shorts/x-_1')).toBe('x-_1');
    expect(videoId('https://www.youtube.com/live/abc')).toBe('abc');
    expect(videoId('https://www.youtube.com/embed/abc')).toBe('abc');
  });

  it('returns null when there is no video', () => {
    expect(videoId('https://youtu.be/')).toBeNull();
    expect(videoId('https://www.youtube.com/feed')).toBeNull();
    expect(videoId('https://vimeo.com/watch?v=abc')).toBeNull();
    expect(videoId('nope')).toBeNull();
  });
});

describe('lock-in helpers', () => {
  const focus: FocusState = { task: 'write', totalMs: 3_600_000, phase: 'focus', endsAt: 10_000 };

  it('starts a focus day with every counter at zero', () => {
    const day = emptyFocusDay();
    expect(Object.keys(day).sort()).toEqual([...FOCUS_KEYS].sort());
    expect(Object.values(day).every((v) => v === 0)).toBe(true);
  });

  it('counts down to the end of the phase and never below zero', () => {
    expect(focusLeft(focus, 4_000)).toBe(6_000);
    expect(focusLeft(focus, 20_000)).toBe(0);
  });

  it('holds the remaining time while paused', () => {
    expect(focusLeft({ ...focus, phase: 'paused', remainingMs: 1_234 }, 20_000)).toBe(1_234);
    expect(focusLeft({ ...focus, phase: 'paused' }, 4_000)).toBe(0);
  });

  it('merges budget, lock-in and session sites, without YouTube', () => {
    const st = {
      settings: { ...DEFAULT_SETTINGS, budget_sites: ['x.com', 'youtube.com'] },
      focusConfig: { ...DEFAULT_FOCUS_CONFIG, sites: ['www.News.com', 'twitter.com'] },
      focus: { ...focus, sites: ['old.reddit.com'] }
    };
    expect(focusSites(st)).toEqual(['x.com', 'news.com', 'reddit.com']);
    expect(focusSites({ ...st, focus: null })).toEqual(['x.com', 'news.com']);
  });
});

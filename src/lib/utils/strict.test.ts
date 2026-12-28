import { describe, it, expect } from 'vitest';
import { isStrict, MIRROR_RE, SAFE_SEARCH } from './strict';
import { decide } from './state';
import { DEFAULT_SETTINGS, DEFAULT_FOCUS_CONFIG } from './defaults';
import type { Block, ExtensionState } from '../types';

const state = (blocks: Block[] = []): ExtensionState => ({
  blocks,
  settings: { ...DEFAULT_SETTINGS, yt_minimize_schedule: null },
  used: 0,
  limit: 1800,
  out: false,
  web: 0,
  phone: 0,
  held: 0,
  session: null,
  lastError: null,
  syncedAt: null,
  usingDefaults: false,
  focus: null,
  focusConfig: DEFAULT_FOCUS_CONFIG
});

describe('built-in blocklist', () => {
  it.each([
    'https://video.twimg.com/amplify_video/1/vid/a.mp4?tag=14',
    'https://pbs.twimg.com/media/a.jpg',
    'https://i.redd.it/a.jpg',
    'https://nitter.net/someone',
    'https://nitter.example.org/someone',
    'https://redlib.example.org/r/all',
    'https://www-example-com.translate.goog/page',
    'https://web.archive.org/web/2020/https://example.com'
  ])('blocks %s', (url) => {
    expect(isStrict(url)).toBe(true);
    expect(decide(url, state())).toEqual({ strict: true });
  });

  it.each([
    'https://x.com/home',
    'https://www.reddit.com/r/typescript',
    'https://translate.google.com/',
    'https://archive.org/details/book',
    'https://nottwimg.com/',
    'https://github.com/zedeus/nitter',
    'https://example.com/?u=https://nitter.net/',
    'chrome://extensions'
  ])('leaves %s alone', (url) => {
    expect(isStrict(url)).toBe(false);
    expect(decide(url, state())).toBeNull();
  });

  it('gives way to an allow rule', () => {
    const allow: Block = {
      id: 'a',
      kind: 'allow',
      target: 'archive.org', // what Settings saves for web.archive.org
      person: null,
      schedule: null
    };
    expect(decide('https://web.archive.org/web/1/', state([allow]))).toBeNull();
  });

  it('matches mirrors on the host only', () => {
    expect(new RegExp(MIRROR_RE).test('https://nitter.example.org/a')).toBe(true);
    expect(new RegExp(MIRROR_RE).test('https://example.org/nitter.a.b/')).toBe(false);
  });
});

describe('SafeSearch', () => {
  const param = (url: string) => {
    const hit = SAFE_SEARCH.find((s) => new RegExp(s.regex).test(url));
    return hit ? `${hit.key}=${hit.value}` : null;
  };
  it.each([
    ['https://www.google.com/search?q=a&udm=2', 'safe=active'],
    ['https://www.google.co.uk/search?q=a&safe=off', 'safe=active'],
    ['https://google.ca/search?q=a', 'safe=active'],
    ['https://www.bing.com/images/search?q=a', 'adlt=strict'],
    ['https://duckduckgo.com/?q=a&kp=-2', 'kp=1'],
    ['https://search.yahoo.com/search?p=a', 'vm=r'],
    ['https://images.search.yahoo.com/search/images?p=a', 'vm=r'],
    ['https://docs.google.com/document/d/1?q=a', null],
    ['https://www.google.com/maps?q=a', null],
    ['https://google.evil.example/search?q=a', null],
    ['https://duckduckgo.com/about', null]
  ])('%s -> %s', (url, want) => expect(param(url)).toBe(want));
});

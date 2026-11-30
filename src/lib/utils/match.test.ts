import { describe, expect, it } from 'vitest';
import {
  normHost,
  normalize,
  cleanTarget,
  isSiteTarget,
  matches,
  domainsFor,
  pageRegex
} from './match';

describe('normHost', () => {
  it('lowercases and strips known subdomain prefixes, repeatedly', () => {
    expect(normHost('WWW.Facebook.com')).toBe('facebook.com');
    expect(normHost('www.m.facebook.com')).toBe('facebook.com');
    expect(normHost('old.reddit.com')).toBe('reddit.com');
    expect(normHost('new.reddit.com')).toBe('reddit.com');
  });

  it('leaves other subdomains alone', () => {
    expect(normHost('news.ycombinator.com')).toBe('news.ycombinator.com');
    expect(normHost('api.x.com')).toBe('api.x.com');
  });

  it('applies aliases after stripping', () => {
    expect(normHost('twitter.com')).toBe('x.com');
    expect(normHost('mobile.twitter.com')).toBe('x.com');
  });

  it('returns an empty string for empty input', () => {
    expect(normHost('')).toBe('');
  });
});

describe('normalize', () => {
  it('returns host plus lowercased path, without query or hash', () => {
    expect(normalize('https://M.Facebook.com/Nadia.Anwar/?x=1')).toBe('facebook.com/nadia.anwar/');
    expect(normalize('http://x.com/a#b')).toBe('x.com/a');
    expect(normalize('https://x.com')).toBe('x.com/');
  });

  it('returns an empty string for invalid or non-http addresses', () => {
    expect(normalize('not a url')).toBe('');
    expect(normalize('')).toBe('');
    expect(normalize('chrome://extensions')).toBe('');
    expect(normalize('ftp://x.com/a')).toBe('');
  });
});

describe('cleanTarget', () => {
  it('reduces any input to the host for a site', () => {
    expect(cleanTarget('https://www.instagram.com/foo/bar?x=1', 'site')).toBe('instagram.com');
    expect(cleanTarget('  Twitter.com  ', 'site')).toBe('x.com');
  });

  it('keeps the path for a page and drops trailing slashes', () => {
    expect(cleanTarget('Twitter.com/SomeOne/', 'page')).toBe('x.com/someone');
    expect(cleanTarget('https://x.com/a/b//', 'page')).toBe('x.com/a/b');
    expect(cleanTarget('x.com', 'page')).toBe('x.com');
  });

  it('returns null for empty, invalid or dotless input', () => {
    expect(cleanTarget('', 'site')).toBeNull();
    expect(cleanTarget('   ', 'page')).toBeNull();
    expect(cleanTarget('localhost', 'site')).toBeNull();
    expect(cleanTarget('exa mple.com', 'site')).toBeNull();
    expect(cleanTarget('http://', 'site')).toBeNull();
  });
});

describe('isSiteTarget', () => {
  it('treats a target with no slash as a site', () => {
    expect(isSiteTarget('x.com')).toBe(true);
    expect(isSiteTarget('x.com/someone')).toBe(false);
  });
});

describe('matches', () => {
  it('matches a site target on the site and its subdomains', () => {
    expect(matches('https://www.x.com/home', 'x.com')).toBe(true);
    expect(matches('https://api.x.com/', 'x.com')).toBe(true);
    expect(matches('https://twitter.com/someone', 'x.com')).toBe(true);
  });

  it('does not match a different site that ends with the same letters', () => {
    expect(matches('https://notx.com/', 'x.com')).toBe(false);
    expect(matches('https://x.com.evil.org/', 'x.com')).toBe(false);
  });

  it('matches a page target on the page and anything under it', () => {
    expect(matches('https://x.com/ab', 'x.com/ab')).toBe(true);
    expect(matches('https://x.com/ab/', 'x.com/ab')).toBe(true);
    expect(matches('https://x.com/ab/photos', 'x.com/ab')).toBe(true);
    expect(matches('https://X.com/AB?tab=1', 'x.com/ab')).toBe(true);
  });

  it('does not match a longer name or another page', () => {
    expect(matches('https://x.com/abc', 'x.com/ab')).toBe(false);
    expect(matches('https://x.com/', 'x.com/ab')).toBe(false);
  });

  it('matches a page target on subdomains, as the Chrome rule does', () => {
    expect(matches('https://uk.linkedin.com/in/jane', 'linkedin.com/in/jane')).toBe(true);
    expect(matches('https://uk.linkedin.com/in/jane/details', 'linkedin.com/in/jane')).toBe(true);
    expect(matches('https://uk.linkedin.com/in/janet', 'linkedin.com/in/jane')).toBe(false);
    expect(matches('https://notlinkedin.com/in/jane', 'linkedin.com/in/jane')).toBe(false);
  });

  it('agrees with pageRegex on every address', () => {
    const target = 'x.com/ab';
    const re = new RegExp(pageRegex(target));
    const urls = [
      'https://x.com/ab',
      'https://x.com/ab/',
      'https://x.com/ab/photos',
      'https://x.com/ab?tab=1',
      'https://x.com/abc',
      'https://x.com/',
      'https://www.x.com/ab',
      'https://api.x.com/ab',
      'https://a.b.x.com/ab/c',
      'https://twitter.com/ab',
      'https://mobile.twitter.com/ab',
      'https://notx.com/ab',
      'https://x.com.evil.org/ab'
    ];
    for (const url of urls) expect([url, matches(url, target)]).toEqual([url, re.test(url)]);
  });

  it('never matches an invalid address', () => {
    expect(matches('not a url', 'x.com')).toBe(false);
    expect(matches('chrome://extensions', 'extensions')).toBe(false);
  });
});

describe('domainsFor', () => {
  it('adds the aliases that point at a host', () => {
    expect(domainsFor('x.com')).toEqual(['x.com', 'twitter.com']);
    expect(domainsFor('reddit.com')).toEqual(['reddit.com']);
  });
});

describe('pageRegex', () => {
  const re = new RegExp(pageRegex('x.com/ab'));

  it('matches the page, its sub-pages, aliases and subdomains', () => {
    expect(re.test('https://x.com/ab')).toBe(true);
    expect(re.test('http://x.com/ab/photos')).toBe(true);
    expect(re.test('https://www.x.com/ab?tab=1')).toBe(true);
    expect(re.test('https://twitter.com/ab#top')).toBe(true);
  });

  it('does not match a longer name or a lookalike host', () => {
    expect(re.test('https://x.com/abc')).toBe(false);
    expect(re.test('https://notx.com/ab')).toBe(false);
  });

  it('escapes dots in the host and path', () => {
    const dotted = new RegExp(pageRegex('a.com/b.c'));
    expect(dotted.test('https://a.com/b.c')).toBe(true);
    expect(dotted.test('https://a.com/bxc')).toBe(false);
    expect(dotted.test('https://axcom/b.c')).toBe(false);
  });
});

// Dates are built with the local constructor so the tests pass in any time zone.

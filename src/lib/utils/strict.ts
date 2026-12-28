// The built-in blocklist and forced SafeSearch. These hold whatever the settings say: the only
// way past the blocklist is an allow rule, which waits 24 hours while settings are locked.
// Only pages opened in a tab are blocked, so images and videos inside other sites still load.

export const STRICT_SITES = [
  // Direct image and video links from X and Reddit
  'twimg.com',
  'redd.it',
  'redditmedia.com',
  // Mirrors of X and Reddit that don't carry the usual name (the rest match MIRROR_RE)
  'xcancel.com',
  // Archived and translated copies of other sites. translate.google.com itself stays open.
  'web.archive.org',
  'archive.today',
  'archive.is',
  'archive.ph',
  'archive.li',
  'archive.vn',
  'archive.fo',
  'archive.md',
  'translate.goog',
  // Web proxies
  'croxyproxy.com',
  'croxyproxy.net',
  'croxyproxy.rocks',
  'blockaway.net',
  'proxysite.com',
  'proxyium.com',
  'kproxy.com',
  'hidester.com',
  '4everproxy.com',
  // A search engine SafeSearch isn't forced on
  'yandex.com',
  'yandex.ru',
  'ya.ru'
];

// Self-hosted mirrors of X and Reddit, e.g. nitter.example.org. Also used as a Chrome rule.
export const MIRROR_RE =
  '^https?://([a-z0-9-]+\\.)*(nitter|redlib|libreddit|teddit)\\.[a-z0-9.-]+(:[0-9]+)?([/?#]|$)';
const mirror = new RegExp(MIRROR_RE, 'i');

// Compares the full host, not normHost's: that drops "web." and would turn web.archive.org into
// archive.org.
export function isStrict(url: string): boolean {
  if (mirror.test(url)) return true;
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return false;
    return STRICT_SITES.some((d) => u.hostname === d || u.hostname.endsWith('.' + d));
  } catch {
    return false;
  }
}

// Search pages, and the address parameter that turns on each engine's strict filter.
export const SAFE_SEARCH: { regex: string; key: string; value: string }[] = [
  {
    regex: '^https?://(www\\.)?google\\.([a-z]{2,3}|com?\\.[a-z]{2})/(search|images)\\?',
    key: 'safe',
    value: 'active'
  },
  {
    regex: '^https?://([a-z0-9-]+\\.)?bing\\.com/(search|images|videos)([/?]|$)',
    key: 'adlt',
    value: 'strict'
  },
  {
    regex: '^https?://([a-z0-9-]+\\.)?duckduckgo\\.com/(html/?|lite/?)?\\?',
    key: 'kp',
    value: '1'
  },
  {
    regex: '^https?://([a-z0-9-]+\\.)*search\\.yahoo\\.com/.*\\?',
    key: 'vm',
    value: 'r'
  }
];

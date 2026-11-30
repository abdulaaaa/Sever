// Matching and normalizing addresses.
const ALIASES: Record<string, string> = { 'twitter.com': 'x.com' };
const SUB = /^(www|m|mobile|old|new|web)\./;

export function normHost(h: string): string {
  h = (h || '').toLowerCase();
  while (SUB.test(h)) h = h.replace(SUB, '');
  return ALIASES[h] || h;
}

// "https://M.Facebook.com/Nadia.Anwar/?x=1" -> "facebook.com/nadia.anwar/"
export function normalize(url: string): string {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return '';
    return normHost(u.hostname) + u.pathname.toLowerCase();
  } catch {
    return '';
  }
}

// Turn whatever was typed or pasted into a target like "x.com/someone" or "x.com".
export function cleanTarget(input: string, kind: 'site' | 'page'): string | null {
  let s = (input || '').trim().toLowerCase();
  if (!s) return null;
  if (!/^[a-z]+:\/\//.test(s)) s = 'https://' + s;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  const host = normHost(u.hostname);
  if (!host.includes('.')) return null;
  if (kind === 'site') return host;
  const path = u.pathname.replace(/\/+$/, '');
  return host + path;
}

export const isSiteTarget = (t: string): boolean => !t.includes('/');

// A site target matches the site and its subdomains. A page target matches the
// page and anything under it, on the site and its subdomains, but not a longer
// name (x.com/ab does not match x.com/abc). Kept in step with pageRegex.
export function matches(url: string, target: string): boolean {
  const n = normalize(url);
  if (!n) return false;
  const cut = n.indexOf('/');
  const onHost = (h: string): boolean => n.slice(0, cut) === h || n.slice(0, cut).endsWith('.' + h);
  if (isSiteTarget(target)) return onHost(target);
  const i = target.indexOf('/');
  const path = n.slice(cut);
  const want = target.slice(i);
  return onHost(target.slice(0, i)) && (path === want || path.startsWith(want + '/'));
}

export function domainsFor(host: string): string[] {
  return [host, ...Object.keys(ALIASES).filter((k) => ALIASES[k] === host)];
}

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Regular expression used by Chrome's built-in blocker for a page target.
export function pageRegex(target: string): string {
  const i = target.indexOf('/');
  const host = target.slice(0, i);
  const path = target.slice(i);
  return (
    '^https?://([a-z0-9-]+\\.)*(' +
    domainsFor(host).map(esc).join('|') +
    ')' +
    esc(path) +
    '([/?#]|$)'
  );
}

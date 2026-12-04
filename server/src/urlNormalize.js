// Normalizes a URL so repeat visits (with different tracking params, trailing
// slashes, www./non-www hosts, or fragments) resolve to the same resource.
// Spec section 4: "Do not create a new resource every time the user revisits
// the same URL."
const TRACKING_PARAMS = new Set([
  'utm_source','utm_medium','utm_campaign','utm_term','utm_content','utm_id',
  'fbclid','gclid','gclsrc','dclid','igshid','mc_cid','mc_eid','ref','ref_src',
  'si','spm','yclid','msclkid'
]);

export function normalizeUrl(raw) {
  if (!raw) return '';
  try {
    const u = new URL(raw);
    u.hash = '';
    const params = new URLSearchParams(u.search);
    for (const key of [...params.keys()]) {
      if (TRACKING_PARAMS.has(key.toLowerCase())) params.delete(key);
    }
    const sorted = new URLSearchParams([...params.entries()].sort(([a],[b]) => a.localeCompare(b)));
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const pathname = u.pathname.replace(/\/+$/, '') || '/';
    const query = sorted.toString();
    return `${u.protocol}//${host}${pathname}${query ? '?' + query : ''}`;
  } catch {
    // Not a parseable absolute URL (e.g. a bare string from a non-browser
    // connector) — fall back to a stable lowercase/trim so it still dedupes.
    return String(raw).trim().toLowerCase();
  }
}

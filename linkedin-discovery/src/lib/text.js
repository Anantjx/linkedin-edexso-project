const DIACRITICS = /[\u0300-\u036f]/g;

/** Lowercase, strip diacritics/quotes noise and collapse whitespace. */
export function normalizeText(value) {
  if (value == null) return '';
  return String(value)
    .normalize('NFKD')
    .replace(DIACRITICS, '')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Keep punctuation inside tokens (k-12, b2b, c#) but split on separators. */
export function tokenize(value) {
  return normalizeText(value).match(/[a-z0-9][a-z0-9+#.-]*/g) ?? [];
}

/** FNV-1a 32-bit, stable across processes. */
export function hash32(input) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function truncate(value, max = 170) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

export function clamp(value, min = 0, max = 1) {
  return Math.min(max, Math.max(min, value));
}

export function round(value, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

const TRACKING_PARAMS = /^(utm_|trk|trackingid|lipi|original_referer|rcm|refid|share)/i;

/** Canonical key for a LinkedIn-style profile URL: host + lowercased path. */
export function canonicalProfileUrl(raw) {
  if (!raw) return null;
  let input = String(raw).trim();
  if (!input) return null;
  if (!/^https?:\/\//i.test(input)) {
    if (/^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+\/[^\s]*$/i.test(input)) input = `https://${input}`;
    else return null;
  }
  try {
    const url = new URL(input);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    const pathname = url.pathname.replace(/\/+$/, '').toLowerCase();
    if (!pathname || pathname === '/') return null;
    return `${host}${pathname}`;
  } catch {
    return null;
  }
}

/** Canonical post identity (host + path); drops tracking query parameters. */
export function canonicalPostUrl(raw) {
  if (!raw) return null;
  let input = String(raw).trim();
  if (!input) return null;
  if (!/^https?:\/\//i.test(input)) {
    if (/^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+\/[^\s]*$/i.test(input)) input = `https://${input}`;
    else return null;
  }
  try {
    const url = new URL(input);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    const pathname = url.pathname.replace(/\/+$/, '');
    const params = [...url.searchParams.entries()]
      .filter(([key]) => !TRACKING_PARAMS.test(key))
      .sort(([a], [b]) => a.localeCompare(b));
    const query = params.length ? `?${new URLSearchParams(params).toString()}` : '';
    return `${host}${pathname}${query}`;
  } catch {
    return null;
  }
}

export function csvCell(value) {
  const text = value == null ? '' : String(value);
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function csvRows(rows) {
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}

export function isoDaysAgo(days, now = Date.now()) {
  return new Date(now - days * 24 * 60 * 60 * 1000).toISOString();
}

export function daysSince(iso, now = Date.now()) {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return 365;
  return Math.max(0, (now - time) / (24 * 60 * 60 * 1000));
}

export function formatDate(iso) {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return 'unknown';
  return new Date(time).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}



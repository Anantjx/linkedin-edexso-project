import { timingSafeEqual } from 'node:crypto';

function safeEqual(candidate, expected) {
  if (typeof candidate !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function parseBasic(header) {
  try {
    const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
    const separator = decoded.indexOf(':');
    if (separator < 0) return null;
    return { username: decoded.slice(0, separator), password: decoded.slice(separator + 1) };
  } catch {
    return null;
  }
}

/**
 * Returns { ok, actor, method }. Never throws; invalid headers are a failure.
 * Basic auth covers the browser UI and downloads; bearer tokens are for scripts.
 */
export function authenticate(req, settings) {
  const auth = settings?.auth;
  if (!auth?.enabled) return { ok: true, actor: 'anonymous', method: 'none' };

  const header = String(req.headers.authorization ?? '');
  if (header.startsWith('Bearer ')) {
    const token = header.slice(7).trim();
    if (auth.token && safeEqual(token, auth.token)) {
      return { ok: true, actor: 'api-token', method: 'bearer' };
    }
    return { ok: false, actor: null, method: 'bearer' };
  }

  if (header.startsWith('Basic ')) {
    const credentials = parseBasic(header);
    if (
      credentials &&
      auth.username &&
      auth.password &&
      safeEqual(credentials.username, auth.username) &&
      safeEqual(credentials.password, auth.password)
    ) {
      return { ok: true, actor: auth.username, method: 'basic' };
    }
    return { ok: false, actor: null, method: 'basic' };
  }

  return { ok: false, actor: null, method: 'none' };
}

export function setAuthChallenge(res, settings) {
  const realm = String(settings?.auth?.realm ?? 'EDXSO Signal Desk').replace(/["\\]/g, '');
  res.setHeader('www-authenticate', `Basic realm="${realm}", charset="UTF-8"`);
}

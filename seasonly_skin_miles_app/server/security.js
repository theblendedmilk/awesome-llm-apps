'use strict';
const crypto = require('node:crypto');

const token = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

function hashPassword(pw, salt = crypto.randomBytes(16).toString('hex')) {
  return `${salt}:${crypto.scryptSync(pw, salt, 64).toString('hex')}`;
}
function checkPassword(pw, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  return safeEqual(crypto.scryptSync(pw, salt, 64).toString('hex'), hash);
}

/* Fixed-window rate limiter kept in memory (one process). */
function rateLimiter() {
  const hits = new Map();
  setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.reset < now) hits.delete(k); }, 60_000).unref();
  return function allow(key, limit, windowMs) {
    const now = Date.now();
    const v = hits.get(key);
    if (!v || v.reset < now) { hits.set(key, { n: 1, reset: now + windowMs }); return true; }
    v.n += 1;
    return v.n <= limit;
  };
}

function parseCookies(header = '') {
  const out = {};
  header.split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}
// Customer sessions use Lax so links from emails and notifications open signed in; admin sessions use Strict.
function cookie(name, value, { maxAge, secure, sameSite = 'Lax' }) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=${sameSite}; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

/* Security headers for every response. */
function headers(req, res, next) {
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; '));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  // The camera is used only by this site, for the skin scan.
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
}

/* Mutating API calls must carry a custom header. Browsers can't add one cross-site without a
   CORS preflight we never allow, so together with SameSite cookies this blocks CSRF. */
function csrf(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('X-Seasonly') !== '1') return res.status(403).json({ error: 'Request blocked. Refresh the app and try again.' });
  next();
}

function normalizePhone(raw) {
  let p = String(raw || '').replace(/[\s.\-()]/g, '');
  if (/^00\d+$/.test(p)) p = '+' + p.slice(2);
  if (/^0[1-9]\d{8}$/.test(p)) p = '+33' + p.slice(1); // French national format
  return /^\+[1-9]\d{7,14}$/.test(p) ? p : null;
}
const normalizeEmail = (raw) => {
  const e = String(raw || '').trim().toLowerCase();
  return /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,24}$/.test(e) ? e : null;
};
const maskPhone = (p) => p.replace(/^(\+\d{2})\d+(\d{2})$/, '$1 •• •• •• $2');
const maskEmail = (e) => e.replace(/^(.)[^@]*(@.*)$/, '$1•••$2');

// Compare secrets without leaking the length or the value through timing.
function secretMatch(got, expected) {
  if (!expected) return false;
  const a = crypto.createHash('sha256').update(String(got ?? ''), 'utf8').digest();
  const b = crypto.createHash('sha256').update(String(expected), 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

function isPrivateAddress(ip) {
  let host = String(ip).toLowerCase().replace(/%.+$/, '');
  if (host.startsWith('::ffff:')) host = host.slice(7);
  const v4 = host.split('.').map((n) => Number(n));
  if (v4.length === 4 && v4.every((n) => n >= 0 && n <= 255)) {
    const [a, b] = v4;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (host === '::1' || host === '::') return true;
  if (/^f[cd]/.test(host)) return true; // fc00::/7
  if (/^fe[89ab]/.test(host)) return true; // fe80::/10
  return false;
}

const BLOCKED_HOST = /^(localhost|.*\.localhost|.*\.local|metadata\.google\.internal)$/i;

// True only for an https URL whose host is not loopback, private, or link-local.
async function isPublicHttps(raw) {
  let url;
  try { url = new URL(String(raw)); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host || BLOCKED_HOST.test(host) || isPrivateAddress(host)) return false;
  if (require('node:net').isIP(host)) return !isPrivateAddress(host);
  try {
    const addrs = await require('node:dns').promises.lookup(host, { all: true, verbatim: true });
    if (!addrs.length) return false;
    return addrs.every((a) => !isPrivateAddress(a.address));
  } catch (err) {
    // A name that does not resolve is not a private address. A lookup that fails
    // for another reason is refused. Push sending checks the address again.
    return err && (err.code === 'ENOTFOUND' || err.code === 'ENODATA');
  }
}

module.exports = { token, sha256, safeEqual, hashPassword, checkPassword, rateLimiter, parseCookies, cookie, headers, csrf, normalizePhone, normalizeEmail, maskPhone, maskEmail, secretMatch, isPublicHttps, isPrivateAddress };

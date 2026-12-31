import { randomBytes, randomUUID, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const derive = promisify(scrypt);
const SESSION_AGE = 7 * 24 * 60 * 60;
const RESET_AGE = 15 * 60 * 1000;
const COOKIE = 'supplysignal_session';
const hashToken = token => createHash('sha256').update(token).digest('hex');
const dummySalt = randomBytes(16).toString('hex');
const escapeHTML = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
class AuthError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
function validatePassword(value) {
  if (typeof value !== 'string' || value.length < 12 || value.length > 128 || Buffer.byteLength(value) > 256) {
    throw new AuthError('Use a password with 12–128 characters (up to 256 bytes).');
  }
  return value;
}
function normalizeEmail(value) {
  if (typeof value !== 'string' || value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())) {
    throw new AuthError('Enter a valid email address.');
  }
  return value.trim().toLowerCase();
}
function validateName(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 80 || /[\x00-\x1f]/.test(value)) {
    throw new AuthError('Enter your name using 1–80 characters.');
  }
  return value.trim();
}
const publicUser = row => row ? { id: row.id, email: row.email, name: row.name } : null;

// This adapter is only mounted by the loopback Node server. Hosted Sites use
// their trusted identity provider, and never expose these local demo accounts.
export function createLocalAuth({ db, origin, mailDirectory, now = Date.now }) {
  const canonical = new URL(origin);
  if (canonical.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(canonical.hostname)) {
    throw new Error('Local demo accounts require a loopback HTTP origin.');
  }
  db.exec(readFileSync(new URL('./accounts.sql', import.meta.url), 'utf8'));
  let activeHashes = 0;
  async function passwordKey(password, salt) {
    if (activeHashes >= 2) throw new AuthError('Sign-in is busy. Please try again shortly.', 429);
    activeHashes++;
    try { return await derive(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }); }
    finally { activeHashes--; }
  }
  async function passwordHash(password) {
    const salt = randomBytes(16).toString('hex');
    return `scrypt$${salt}$${(await passwordKey(validatePassword(password), salt)).toString('hex')}`;
  }
  async function matchesPassword(password, encoded) {
    if (typeof password !== 'string' || password.length > 128 || Buffer.byteLength(password) > 256) return false;
    const [, salt, expected] = encoded?.split('$') || [];
    const actual = await passwordKey(password, salt || dummySalt);
    return timingSafeEqual(actual, expected ? Buffer.from(expected, 'hex') : Buffer.alloc(64)) && Boolean(encoded);
  }
  function transaction(action) {
    db.exec('BEGIN IMMEDIATE');
    try { const value = action(); db.exec('COMMIT'); return value; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function limit(key, count, window = 15 * 60 * 1000) {
    const time = now();
    db.prepare('DELETE FROM auth_rate_limits WHERE expires_at <= ?').run(time);
    const result = db.prepare(`INSERT INTO auth_rate_limits (key, count, expires_at) VALUES (?, 1, ?)
      ON CONFLICT(key) DO UPDATE SET count = count + 1 RETURNING count`).get(hashToken(key), time + window);
    if (result.count > count) throw new AuthError('Too many attempts. Please try again later.', 429);
  }
  function sessionToken(request) {
    const token = (request.headers.get('cookie') || '').split(';').map(s => s.trim()).find(s => s.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    return token && /^[a-f0-9]{64}$/.test(token) ? token : null;
  }
  function authenticate(request) {
    const token = sessionToken(request);
    if (!token) return null;
    return publicUser(db.prepare(`SELECT a.id, a.email, a.name FROM accounts a
      JOIN account_sessions s ON a.id = s.account_id WHERE s.token_hash = ? AND s.expires_at > ?`).get(hashToken(token), now()));
  }
  function requireUser(request) {
    const user = authenticate(request);
    if (!user) throw new AuthError('Sign in to manage your account.', 401);
    return user;
  }
  function cookie(token, age = SESSION_AGE) {
    return `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}`;
  }
  function newSession(id) {
    const token = randomBytes(32).toString('hex');
    db.prepare('DELETE FROM account_sessions WHERE expires_at <= ?').run(now());
    db.prepare('INSERT INTO account_sessions (token_hash, account_id, expires_at) VALUES (?, ?, ?)').run(hashToken(token), id, now() + SESSION_AGE * 1000);
    return cookie(token);
  }
  function reply(data, status = 200, sessionCookie) {
    return new Response(JSON.stringify(data), { status, headers: {
      'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
      ...(sessionCookie ? { 'set-cookie': sessionCookie } : {}),
    } });
  }
  async function handle(request) {
    try {
      const url = new URL(request.url);
      const action = url.pathname.replace('/api/auth/', '');
      if (action === 'session' && request.method === 'GET') {
        return reply({ mode: 'local', user: authenticate(request), recovery: 'demo-mail' });
      }
      if (request.method !== 'POST') throw new AuthError('Endpoint not found.', 404);
      if ((request.headers.get('origin') && request.headers.get('origin') !== url.origin) || request.headers.get('x-supplysignal') !== '1' || request.headers.get('sec-fetch-site') === 'cross-site') {
        throw new AuthError('Cross-origin or missing application request header.', 403);
      }
      if (!request.headers.get('content-type')?.includes('application/json')) throw new AuthError('Send JSON content.', 415);
      if (Number(request.headers.get('content-length')) > 8192) throw new AuthError('Request is too large.', 413);
      const raw = await request.text();
      if (Buffer.byteLength(raw) > 8192) throw new AuthError('Request is too large.', 413);
      let data;
      try { data = JSON.parse(raw); } catch { throw new AuthError('Invalid JSON request.'); }
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new AuthError('Send a JSON object.');
      // The service binds only loopback; this persistent server-wide budget also
      // bounds password-hashing work when callers rotate email addresses.
      limit('all-auth', 100);
      if (action === 'register') {
        limit('registration', 10, 60 * 60 * 1000);
        const email = normalizeEmail(data.email), name = validateName(data.name);
        const password = await passwordHash(data.password);
        if (db.prepare('SELECT id FROM accounts WHERE email = ?').get(email)) {
          throw new AuthError('Unable to create this account. Try signing in or resetting your password.', 409);
        }
        const user = { id: randomUUID(), email, name };
        const session = transaction(() => {
          db.prepare('INSERT INTO accounts (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(user.id, email, name, password, now());
          return newSession(user.id);
        });
        return reply({ user }, 201, session);
      }
      if (action === 'login') {
        const email = normalizeEmail(data.email);
        limit(`login:${email}`, 10);
        const user = db.prepare('SELECT * FROM accounts WHERE email = ?').get(email);
        if (!await matchesPassword(data.password, user?.password_hash)) throw new AuthError('Email or password is incorrect.', 401);
        // A reset that completed while scrypt was running must win over this login.
        if (db.prepare('SELECT password_hash FROM accounts WHERE id = ?').get(user.id)?.password_hash !== user.password_hash) throw new AuthError('Email or password is incorrect.', 401);
        return reply({ user: publicUser(user) }, 200, newSession(user.id));
      }
      if (action === 'logout') {
        const token = sessionToken(request);
        if (token) db.prepare('DELETE FROM account_sessions WHERE token_hash = ?').run(hashToken(token));
        return reply({ ok: true }, 200, cookie('', 0));
      }
      if (action === 'profile') {
        const user = requireUser(request);
        const name = validateName(data.name);
        db.prepare('UPDATE accounts SET name = ? WHERE id = ?').run(name, user.id);
        return reply({ user: { ...user, name } });
      }
      if (action === 'password') {
        const user = requireUser(request);
        limit(`password:${user.id}`, 5);
        const oldHash = db.prepare('SELECT password_hash FROM accounts WHERE id = ?').get(user.id).password_hash;
        if (!await matchesPassword(data.currentPassword, oldHash)) throw new AuthError('Current password is incorrect.', 403);
        const next = await passwordHash(data.password);
        transaction(() => {
          const result = db.prepare('UPDATE accounts SET password_hash = ? WHERE id = ? AND password_hash = ?').run(next, user.id, oldHash);
          if (result.changes !== 1) throw new AuthError('Your password changed. Sign in again.', 409);
          db.prepare('DELETE FROM account_sessions WHERE account_id = ?').run(user.id);
          db.prepare('DELETE FROM password_resets WHERE account_id = ?').run(user.id);
        });
        return reply({ ok: true }, 200, cookie('', 0));
      }
      if (action === 'forgot-password') {
        const started = performance.now();
        const email = normalizeEmail(data.email);
        limit(`recovery:${email}`, 3);
        const user = db.prepare('SELECT id FROM accounts WHERE email = ?').get(email);
        const token = randomBytes(32).toString('hex');
        const time = now();
        db.prepare('DELETE FROM password_resets WHERE expires_at <= ?').run(time);
        if (user) {
          const resetURL = `${canonical.origin}/#reset-password=${token}`;
          const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>SupplySignal password reset · demo email</title><body style="font-family:system-ui;max-width:600px;margin:60px auto;padding:24px;line-height:1.7"><p><strong>DEMO EMAIL · saved on this Mac, not sent</strong></p><p>To: ${escapeHTML(email)}</p><h1>Reset your password</h1><p>This link expires in 15 minutes and can be used once.</p><p><a href="${escapeHTML(resetURL)}">Choose a new SupplySignal password</a></p><p>If you did not request this, you can ignore this email. Your password has not changed.</p></body></html>`;
          // Keep the preview outside all served routes; anyone who can read it
          // already has filesystem access to this local development workspace.
          await mkdir(mailDirectory, { recursive: true, mode: 0o700 });
          await writeFile(join(mailDirectory, `${time}-${randomUUID()}.html`), html, { mode: 0o600, flag: 'wx' });
          transaction(() => {
            db.prepare('DELETE FROM password_resets WHERE account_id = ?').run(user.id);
            db.prepare('INSERT INTO password_resets (token_hash, account_id, expires_at) VALUES (?, ?, ?)').run(hashToken(token), user.id, time + RESET_AGE);
          });
        }
        await delay(Math.max(0, 300 - (performance.now() - started)));
        return reply({ message: 'If an account exists for that email, a reset message has been saved to the demo mail folder on this Mac.', recovery: 'demo-mail' });
      }
      if (action === 'reset-password') {
        limit('reset', 20);
        if (typeof data.token !== 'string' || !/^[a-f0-9]{64}$/.test(data.token)) throw new AuthError('This reset link is invalid or expired. Request a new one.');
        const key = hashToken(data.token);
        if (!db.prepare('SELECT account_id FROM password_resets WHERE token_hash = ? AND expires_at > ?').get(key, now())) throw new AuthError('This reset link is invalid or expired. Request a new one.');
        const next = await passwordHash(data.password);
        transaction(() => {
          const reset = db.prepare('DELETE FROM password_resets WHERE token_hash = ? AND expires_at > ? RETURNING account_id').get(key, now());
          if (!reset) throw new AuthError('This reset link is invalid or expired. Request a new one.');
          db.prepare('UPDATE accounts SET password_hash = ? WHERE id = ?').run(next, reset.account_id);
          db.prepare('DELETE FROM account_sessions WHERE account_id = ?').run(reset.account_id);
          db.prepare('DELETE FROM password_resets WHERE account_id = ?').run(reset.account_id);
        });
        return reply({ ok: true }, 200, cookie('', 0));
      }
      throw new AuthError('Endpoint not found.', 404);
    } catch (error) {
      if (!(error instanceof AuthError)) console.error('Account request failed:', error.name);
      return reply({ error: error instanceof AuthError ? error.message : 'Unable to complete this account request. Please try again.' }, error instanceof AuthError ? error.status : 500);
    }
  }
  return { handle, authenticate };
}

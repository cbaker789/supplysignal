import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalAuth } from '../scripts/local-auth.mjs';
import worker from '../dist/server/index.js';
import { claimLocalWorkspace } from '../scripts/claim-local-workspace.mjs';
import { demoState } from '../src/demo.mjs';

const password = 'a long account test passphrase';
function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'supplysignal-accounts-test-'));
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../drizzle/0000_workspace.sql', import.meta.url), 'utf8').replaceAll('--> statement-breakpoint', ''));
  let time = Date.now();
  const settings = { db, origin: 'http://127.0.0.1:4173', mailDirectory: directory, now: () => time };
  const AUTH = createLocalAuth(settings);
  const DB = { prepare(sql) { const statement = db.prepare(sql); let args = []; return {
    bind(...values) { args = values; return this; }, async first() { return statement.get(...args) || null; },
    async all() { return { results: statement.all(...args) }; }, async run() { return { meta: { changes: Number(statement.run(...args).changes) } }; },
  }; } };
  const env = { AUTH, DB, BUCKET: {}, LOCAL_MODE: true };
  function request(path, data, cookie, headers = {}) {
    return new Request(settings.origin + path, { method: data ? 'POST' : 'GET', headers: {
      ...(data ? { 'content-type': 'application/json', 'x-supplysignal': '1', origin: settings.origin } : {}),
      ...(cookie ? { cookie } : {}), ...headers,
    }, ...(data ? { body: JSON.stringify(data) } : {}) });
  }
  const call = (action, data, cookie, headers) => worker.fetch(request('/api/auth/' + action, data, cookie, headers), env);
  const register = async (email = 'alice@example.com') => {
    const response = await call('register', { email, name: 'Alice Buyer', password });
    assert.equal(response.status, 201, await response.clone().text());
    return { user: (await response.json()).user, cookie: response.headers.get('set-cookie').split(';')[0], response };
  };
  const token = () => {
    const files = readdirSync(directory).sort();
    return readFileSync(join(directory, files.at(-1)), 'utf8').match(/#reset-password=([a-f0-9]{64})/)[1];
  };
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  return { db, env, call, register, request, token, directory, settings, advance(ms) { time += ms; } };
}

test('registration persists accounts, protects sessions, and isolates local workspaces', async t => {
  const f = fixture(t);
  const spoof = await worker.fetch(f.request('/api/bootstrap', undefined, undefined, { 'oai-authenticated-user-id': 'local-owner' }), f.env);
  assert.equal(spoof.status, 401);
  const alice = await f.register('ALICE@example.com');
  assert.equal(alice.user.email, 'alice@example.com');
  assert.match(alice.response.headers.get('set-cookie'), /HttpOnly; SameSite=Strict; Path=\//);
  const stored = f.db.prepare('SELECT * FROM accounts').get();
  assert.notEqual(stored.password_hash, password);
  assert.match(stored.password_hash, /^scrypt\$/);
  assert.notEqual(f.db.prepare('SELECT token_hash FROM account_sessions').get().token_hash, alice.cookie.split('=')[1]);
  const duplicate = await f.call('register', { email: 'alice@example.com', name: 'Duplicate', password });
  assert.equal(duplicate.status, 409);
  const boot = await worker.fetch(f.request('/api/bootstrap', undefined, alice.cookie), f.env);
  assert.equal((await boot.json()).user.id, alice.user.id);
  const changed = await worker.fetch(f.request('/api/command', { revision: 0, command: 'demo' }, alice.cookie), f.env);
  assert.equal(changed.status, 200);
  const bob = await f.register('bob@example.com');
  const bobState = await (await worker.fetch(f.request('/api/bootstrap', undefined, bob.cookie), f.env)).json();
  assert.equal(bobState.state.orders.length, 0);
  assert.notEqual(bob.user.id, alice.user.id);
  const recreated = createLocalAuth(f.settings);
  assert.equal(recreated.authenticate(f.request('/api/bootstrap', undefined, alice.cookie)).id, alice.user.id);
});

test('login, profile, logout, and expired sessions enforce account ownership', async t => {
  const f = fixture(t), alice = await f.register();
  assert.equal((await f.call('login', { email: 'alice@example.com', password: 'wrong password' })).status, 401);
  assert.equal((await f.call('login', { email: 'unknown@example.com', password })).status, 401);
  const signedIn = await f.call('login', { email: 'Alice@Example.com', password });
  assert.equal(signedIn.status, 200);
  const cookie = signedIn.headers.get('set-cookie').split(';')[0];
  const profile = await f.call('profile', { name: 'Updated Buyer' }, cookie);
  assert.equal((await profile.json()).user.name, 'Updated Buyer');
  assert.equal((await f.call('profile', { name: 'Unauthorized' })).status, 401);
  assert.equal((await f.call('logout', {}, cookie)).status, 200);
  assert.equal((await (await f.call('session', undefined, cookie)).json()).user, null);
  assert.equal((await (await f.call('session', undefined, alice.cookie)).json()).user.name, 'Updated Buyer');
  f.advance(8 * 24 * 60 * 60 * 1000);
  assert.equal((await (await f.call('session', undefined, alice.cookie)).json()).user, null);
});

test('password changes require the current password and revoke every session and reset', async t => {
  const f = fixture(t), alice = await f.register();
  const second = await f.call('login', { email: 'alice@example.com', password });
  const secondCookie = second.headers.get('set-cookie').split(';')[0];
  await f.call('forgot-password', { email: 'alice@example.com' });
  const token = f.token();
  assert.equal((await f.call('password', { currentPassword: 'wrong', password: 'replacement password' }, alice.cookie)).status, 403);
  assert.equal((await f.call('password', { currentPassword: password, password: 'replacement password' }, alice.cookie)).status, 200);
  for (const cookie of [alice.cookie, secondCookie]) assert.equal((await (await f.call('session', undefined, cookie)).json()).user, null);
  assert.equal((await f.call('reset-password', { token, password })).status, 400);
  assert.equal((await f.call('login', { email: 'alice@example.com', password })).status, 401);
  assert.equal((await f.call('login', { email: 'alice@example.com', password: 'replacement password' })).status, 200);
});

test('demo recovery returns generic responses and single-use links without exposing tokens through the API', async t => {
  const f = fixture(t), alice = await f.register();
  const known = await f.call('forgot-password', { email: 'alice@example.com' });
  const unknown = await f.call('forgot-password', { email: 'unknown@example.com' });
  assert.deepEqual(await known.json(), await unknown.json());
  assert.equal(readdirSync(f.directory).length, 1);
  const token = f.token();
  const file = join(f.directory, readdirSync(f.directory)[0]);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.notEqual(f.db.prepare('SELECT token_hash FROM password_resets').get().token_hash, token);
  assert.equal((await worker.fetch(f.request('/.local/mail/' + readdirSync(f.directory)[0]), f.env)).status, 404);
  assert.equal((await f.call('reset-password', { token, password: 'new recovery passphrase' })).status, 200);
  assert.equal((await f.call('reset-password', { token, password })).status, 400);
  assert.equal((await (await f.call('session', undefined, alice.cookie)).json()).user, null);
  assert.equal((await f.call('login', { email: 'alice@example.com', password })).status, 401);
  assert.equal((await f.call('login', { email: 'alice@example.com', password: 'new recovery passphrase' })).status, 200);
});

test('expired, replaced, and concurrent reset links cannot change the password twice', async t => {
  const f = fixture(t); await f.register();
  await f.call('forgot-password', { email: 'alice@example.com' });
  const expired = f.token();
  f.advance(16 * 60 * 1000);
  assert.equal((await f.call('reset-password', { token: expired, password })).status, 400);
  await f.call('forgot-password', { email: 'alice@example.com' });
  const replaced = f.token();
  f.advance(1000);
  await f.call('forgot-password', { email: 'alice@example.com' });
  const current = f.token();
  assert.equal((await f.call('reset-password', { token: replaced, password })).status, 400);
  const results = await Promise.all([
    f.call('reset-password', { token: current, password: 'first reset passphrase' }),
    f.call('reset-password', { token: current, password: 'second reset passphrase' }),
  ]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 400]);
});

test('CSRF, malformed requests, password policy, and persistent rate limits are enforced', async t => {
  const f = fixture(t);
  assert.equal((await f.call('register', { email: 'alice@example.com', name: 'Alice', password }, undefined, { origin: 'https://other.example' })).status, 403);
  assert.equal((await f.call('login', {}, undefined, { 'x-supplysignal': '' })).status, 403);
  assert.equal((await f.call('login', [], undefined)).status, 400);
  assert.equal((await f.call('register', { email: 'alice@example.com', name: 'Alice', password: 'short' })).status, 400);
  assert.equal((await f.call('register', { email: 'invalid', name: 'Alice', password })).status, 400);
  assert.equal((await f.call('register', { email: 'alice@example.com', name: 'x'.repeat(9000), password })).status, 413);
  for (let i = 0; i < 3; i++) assert.equal((await f.call('forgot-password', { email: 'nobody@example.com' })).status, 200);
  const restarted = createLocalAuth(f.settings);
  assert.equal((await restarted.handle(f.request('/api/auth/forgot-password', { email: 'nobody@example.com' }))).status, 429);
  f.advance(16 * 60 * 1000);
  assert.equal((await f.call('forgot-password', { email: 'nobody@example.com' })).status, 200);
});

test('legacy workspace migration preserves records and refuses to overwrite active accounts', async t => {
  const f = fixture(t), alice = await f.register();
  f.db.prepare('INSERT INTO workspaces VALUES (?, ?, ?, ?)').run('local-owner', JSON.stringify(demoState()), 3, '2026-12-30');
  f.db.prepare('INSERT INTO documents VALUES (?, ?, ?, ?, ?, ?, ?)').run('legacy-doc', 'local-owner', 'source.txt', 'text/plain', 4, 'local-owner/original-key', '2026-12-30');
  const empty = await (await worker.fetch(f.request('/api/bootstrap', undefined, alice.cookie), f.env)).json();
  assert.equal(empty.state.orders.length, 0);
  claimLocalWorkspace(f.db, 'alice@example.com');
  const moved = await (await worker.fetch(f.request('/api/bootstrap', undefined, alice.cookie), f.env)).json();
  assert.equal(moved.state.orders.length, 12);
  assert.equal(moved.documents[0].id, 'legacy-doc');
  assert.equal(f.db.prepare('SELECT object_key FROM documents').get().object_key, 'local-owner/original-key');
  assert.equal(f.db.prepare('SELECT owner_id FROM workspaces WHERE owner_id = ?').get('local-owner'), undefined);
  f.db.prepare('INSERT INTO workspaces VALUES (?, ?, ?, ?)').run('local-owner', JSON.stringify(demoState()), 1, '2026-12-30');
  assert.throws(() => claimLocalWorkspace(f.db, 'alice@example.com'), /already has workspace activity/);
  assert.equal(f.db.prepare('SELECT revision FROM workspaces WHERE owner_id = ?').get('local-owner').revision, 1);
  assert.equal(f.db.prepare('SELECT revision FROM workspaces WHERE owner_id = ?').get(alice.user.id).revision, 3);
});

test('assistant scopes evidence to the session and falls back when inference fails', async t => {
  const f = fixture(t);
  const alice = await f.register(), bob = await f.register('bob@example.com');
  await worker.fetch(f.request('/api/command',{revision:0,command:'demo'},alice.cookie),f.env);
  const ask = (cookie, revision) => worker.fetch(f.request('/api/assistant',
    {question:'Which deliveries are late?',revision},cookie), f.env);
  assert.equal((await ask(undefined,1)).status,401);
  assert.equal((await ask(alice.cookie,0)).status,409);
  const evidence = [];
  f.env.generateLocal = async (messages, format) => {
    if (format) return JSON.stringify({topic:'delays',search:''});
    evidence.push(JSON.parse(messages.at(-1).content).firstMatches);
    return 'Review the matching commitments.';
  };
  const answer = await (await ask(alice.cookie,1)).json();
  assert.equal(answer.mode,'ai');
  assert.equal(answer.ids.length,3);
  assert.equal(evidence[0].length,3);
  assert.ok(!JSON.stringify(evidence).includes('SYNTHETIC EXAMPLE'));
  assert.deepEqual((await (await ask(bob.cookie,0)).json()).ids,[]);
  assert.deepEqual(evidence[1],[]);
  f.env.generateLocal = async () => { throw new Error('offline'); };
  const fallback = await (await ask(alice.cookie,1)).json();
  assert.equal(fallback.mode,'rules');
  assert.deepEqual(fallback.ids,answer.ids);
});

import { twilioVerify } from '../scripts/sms.mjs';

async function enrolled(t) {
  const f = fixture(t);
  const phone = '+12025550123';
  const credentials = {TWILIO_ACCOUNT_SID:'AC'+'a'.repeat(32),TWILIO_AUTH_TOKEN:'mock',TWILIO_VERIFY_SERVICE_SID:'VA'+'b'.repeat(32)};
  let sends = 0;
  const sms = twilioVerify(credentials, async (url, options) => {
    const fields = options.body;
    if (url.endsWith('/Verifications')) {
      assert.equal(fields.get('Channel'),'sms');
      assert.equal(fields.get('To'),phone);
      return Response.json({status:'pending',sid:'VE'+ ++sends,to:phone});
    }
    assert.ok(url.endsWith('/VerificationCheck'));
    assert.equal(fields.get('VerificationSid'),'VE'+sends);
    return Response.json({status:fields.get('Code') === '012345' ? 'approved':'pending',sid:'VE'+sends,to:phone});
  });
  f.env.AUTH = createLocalAuth({...f.settings,sms});
  const user = await f.register();
  const setup = await f.call('phone-enable',{phone:'+1 202 555 0123',password},user.cookie);
  assert.equal(setup.status,202);
  const {challenge} = await setup.json();
  const verify = (challenge,cookie,code='012345') => f.call('phone-verify',{challenge,code},cookie);
  assert.equal((await verify(challenge)).status,401);
  const enabled = await verify(challenge,user.cookie);
  assert.equal(enabled.status,200);
  assert.equal((await (await f.call('session',undefined,user.cookie)).json()).user,null);
  const login = () => f.call('login',{email:user.user.email,password,phone:'+12025559999'});
  return {...f,login,verify,cookie:enabled.headers.get('set-cookie').split(';')[0]};
}

test('Twilio login waits for approval, consumes once and requires verification to disable', async t => {
  const f = await enrolled(t);
  const pending = await f.login();
  assert.equal(pending.status,202);
  assert.equal(pending.headers.get('set-cookie'),null);
  const {challenge,phone} = await pending.json();
  assert.equal(phone,'••• ••• 0123');
  assert.equal((await f.verify(challenge,null,'123456')).status,400);
  const results = await Promise.all([f.verify(challenge),f.verify(challenge)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,400]);
  const cookie = results.find(r=>r.ok).headers.get('set-cookie').split(';')[0];
  assert.equal((await worker.fetch(f.request('/api/bootstrap',undefined,cookie),f.env)).status,200);
  assert.equal((await f.call('phone-disable',{password:'wrong'},cookie)).status,403);
  const disable = await (await f.call('phone-disable',{password},cookie)).json();
  assert.equal((await f.verify(disable.challenge,cookie)).status,200);
  assert.equal((await f.login()).status,200);
});
test('phone challenges expire, exhaust attempts, and fail closed after reset or missing configuration', async t => {
  const f = await enrolled(t);
  const first = await (await f.login()).json();
  f.advance(300001);
  assert.equal((await f.verify(first.challenge)).status,400);
  const second = await (await f.login()).json();
  for(let i=0;i<5;i++) assert.equal((await f.verify(second.challenge,null,'999999')).status,400);
  assert.equal((await f.verify(second.challenge)).status,400);
  const third = await (await f.login()).json();
  await f.call('forgot-password',{email:'alice@example.com'});
  assert.equal((await f.call('reset-password',{token:f.token(),password})).status,200);
  assert.equal((await f.verify(third.challenge)).status,400);
  f.env.AUTH = createLocalAuth(f.settings);
  assert.equal((await f.login()).status,503);
});

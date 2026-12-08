'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const TMP_DIR = path.join(ROOT, 'tmp');
const USERS_FILE = path.join(ROOT, 'tmp', 'auth-users-test.json');
const CREDIT_FILE = path.join(ROOT, 'tmp', 'auth-credits-test.json');
const REGISTRY_FILE = path.join(ROOT, 'tmp', 'auth-invite-registry-test.json');
const STATE_FILE = path.join(ROOT, 'tmp', 'auth-invite-state-test.json');
const SECRET = 'auth-test-secret-0123456789abcdef0123456789abcdef';

const CODE_ONE = 'JYH00001';
const CODE_TWO = 'JYH00002';
const CLIENT = 'client_auth_test_1234567890';

function hash(code) {
  return crypto.createHash('sha256').update(code.trim().toUpperCase()).digest('hex');
}
function writeRegistry() {
  const codes = [
    { id: '001', hash: hash(CODE_ONE), credits: 300 },
    { id: '002', hash: hash(CODE_TWO), credits: 300 }
  ];
  fs.writeFileSync(REGISTRY_FILE, JSON.stringify({ version: 1, batch: 'test', credits: 300, codes }), 'utf8');
}

function reservePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

let child;
let base;

function cookieFrom(response) {
  const raw = response.headers.getSetCookie ? response.headers.getSetCookie()[0] : response.headers.get('set-cookie');
  return String(raw || '').split(';')[0];
}

async function post(pathname, body, headers = {}) {
  return fetch(base + pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body)
  });
}

async function captcha() {
  const response = await fetch(base + '/api/auth/captcha');
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(body.id && body.background && body.piece, 'captcha payload missing image fields');
  assert.ok(Number.isInteger(body.answerX), 'CAPTCHA_DEBUG answerX missing');
  assert.ok(body.answerX >= 70 && body.answerX <= 185, `unexpected answerX: ${body.answerX}`);
  const bg = await fetch(base + body.background);
  assert.equal(bg.status, 200);
  assert.match(bg.headers.get('content-type') || '', /image\/svg\+xml/);
  return { captchaId: body.id, captchaAnswer: String(body.answerX) };
}

async function postRegister(body) {
  return post('/api/auth/register', { ...body, ...(await captcha()) });
}

test.before(async () => {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  for (const file of [USERS_FILE, CREDIT_FILE, REGISTRY_FILE, STATE_FILE]) {
    try { fs.unlinkSync(file); } catch { /* ignore */ }
  }
  writeRegistry();
  const port = await reservePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      AUTH_SECRET: SECRET,
      AUTH_USERS_FILE: USERS_FILE,
      AI_CREDIT_FILE: CREDIT_FILE,
      INVITE_REGISTRY_FILE: REGISTRY_FILE,
      INVITE_STATE_FILE: STATE_FILE,
      AI_API_KEY: '',
      AI_INVITE_CODE: 'legacy-invite-not-used',
      CAPTCHA_DEBUG: '1'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error(`server timeout: ${output}`)), 20000);
    child.stdout.on('data', (chunk) => {
      output += chunk.toString();
      if (output.includes('已启动')) { clearTimeout(timer); resolve(); }
    });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    child.on('exit', (code) => {
      if (code !== null) { clearTimeout(timer); reject(new Error(`server exited: ${output}`)); }
    });
  });
});

test.after(() => {
  if (child && !child.killed) child.kill('SIGTERM');
  for (const file of [USERS_FILE, CREDIT_FILE, REGISTRY_FILE, STATE_FILE]) {
    try { fs.unlinkSync(file); } catch { /* ignore */ }
  }
});

test('未登录时 /api/auth/me 返回空用户', async () => {
  const response = await fetch(base + '/api/auth/me');
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.user, null);
  assert.equal(body.aiToken, null);
});

test('未登录页面先跳登录页，访客 Cookie 可继续浏览', async () => {
  const blocked = await fetch(base + '/', { redirect: 'manual' });
  assert.equal(blocked.status, 302);
  assert.match(blocked.headers.get('location') || '', /^\/login\.html/);

  const guest = await fetch(base + '/', { redirect: 'manual', headers: { cookie: 'jyh_guest=2', referer: base + '/login.html' } });
  assert.equal(guest.status, 200);
  assert.match(await guest.text(), /家游汇/);

  const legacy = await fetch(base + '/', { redirect: 'manual', headers: { cookie: 'jyh_guest=1', referer: base + '/login.html' } });
  assert.equal(legacy.status, 302);
  const direct = await fetch(base + '/', { redirect: 'manual', headers: { cookie: 'jyh_guest=2' } });
  assert.equal(direct.status, 302);
});

test('注册校验邀请码，成功后账户正好 300 点并写入会话', async () => {
  const bad = await postRegister({
    inviteCode: 'JYH99999', username: '家庭测试员', password: 'family-pass-1', clientId: CLIENT
  });
  assert.equal(bad.status, 400);

  const response = await postRegister({
    inviteCode: ' ' + CODE_ONE.toLowerCase() + ' ',
    username: '家庭测试员',
    password: 'family-pass-1',
    clientId: CLIENT
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.user.username, '家庭测试员');
  assert.equal(body.usage.credits, 300);
  assert.ok(body.aiToken);
  const cookie = cookieFrom(response);
  assert.match(cookie, /^jyh_session=/);

  const me = await fetch(base + '/api/auth/me', {
    headers: { cookie, 'x-client-id': CLIENT }
  });
  assert.equal(me.status, 200);
  const meBody = await me.json();
  assert.equal(meBody.user.username, '家庭测试员');
  assert.equal(meBody.usage.credits, 300);
  assert.ok(meBody.aiToken);

  const status = await fetch(base + '/api/ai/status', {
    headers: { 'x-ai-token': body.aiToken, 'x-client-id': CLIENT }
  });
  assert.equal(status.status, 200);
  const statusBody = await status.json();
  assert.equal(statusBody.unlocked, true);
  assert.equal(statusBody.usage.credits, 300);

  const users = fs.readFileSync(USERS_FILE, 'utf8');
  assert.ok(users.includes('scrypt$'));
  assert.ok(!users.includes('family-pass-1'));
  const state = fs.readFileSync(STATE_FILE, 'utf8');
  assert.ok(!state.includes(CODE_ONE));
  assert.ok(state.includes(hash(CODE_ONE)));
});

test('邀请码一次性，重复用户名被拒绝', async () => {
  const reused = await postRegister({
    inviteCode: CODE_ONE, username: '另一个人', password: 'family-pass-2', clientId: CLIENT
  });
  assert.equal(reused.status, 400);

  const duplicate = await postRegister({
    inviteCode: CODE_TWO, username: '家庭测试员', password: 'family-pass-3', clientId: CLIENT
  });
  assert.equal(duplicate.status, 409);
  const body = await duplicate.json();
  assert.equal(body.code, 'username_taken');
});

test('不填邀请码注册赠送 15 点，人机验证必填', async () => {
  const missing = await post('/api/auth/register', {
    username: '无码用户', password: 'family-pass-4', clientId: CLIENT
  });
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).code, 'captcha_invalid');

  const response = await postRegister({
    username: '无码用户', password: 'family-pass-4', clientId: CLIENT
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.usage.credits, 15);
});

test('滑块位置偏差过大时拒绝注册', async () => {
  const challenge = await captcha();
  const response = await post('/api/auth/register', {
    username: '滑块错误',
    password: 'family-pass-x',
    clientId: CLIENT,
    captchaId: challenge.captchaId,
    captchaAnswer: String(Number(challenge.captchaAnswer) + 40)
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, 'captcha_invalid');
});

test('登录后可兑换邀请码并累加额度', async () => {
  const login = await post('/api/auth/login', {
    username: '无码用户', password: 'family-pass-4', clientId: CLIENT
  });
  assert.equal(login.status, 200);
  const cookie = cookieFrom(login);

  const redeemed = await post('/api/auth/redeem', { inviteCode: CODE_TWO }, { cookie });
  assert.equal(redeemed.status, 200);
  const body = await redeemed.json();
  assert.equal(body.added, 300);
  assert.equal(body.usage.credits, 315);

  const again = await post('/api/auth/redeem', { inviteCode: CODE_TWO }, { cookie });
  assert.equal(again.status, 400);
});

test('登录、会话篡改与登出失效', async () => {
  const wrong = await post('/api/auth/login', { username: '家庭测试员', password: 'wrong-pass', clientId: CLIENT });
  assert.equal(wrong.status, 401);
  assert.equal((await wrong.json()).code, 'login_failed');

  const login = await post('/api/auth/login', { username: '家庭测试员', password: 'family-pass-1', clientId: CLIENT });
  assert.equal(login.status, 200);
  const body = await login.json();
  assert.equal(body.usage.credits, 300);
  assert.ok(body.aiToken);
  const cookie = cookieFrom(login);

  const tampered = cookie.slice(0, -2) + (cookie.endsWith('aa') ? 'bb' : 'aa');
  const tamperedMe = await fetch(base + '/api/auth/me', { headers: { cookie: tampered } });
  assert.equal((await tamperedMe.json()).user, null);

  const logout = await fetch(base + '/api/auth/logout', { method: 'POST', headers: { cookie } });
  assert.equal(logout.status, 200);
  const after = await fetch(base + '/api/auth/me', { headers: { cookie } });
  assert.equal((await after.json()).user, null);
});

test('登录失败达到阈值后按 IP 限流', async () => {
  let last;
  for (let i = 0; i < 10; i++) {
    last = await post('/api/auth/login', { username: '家庭测试员', password: 'bad-pass-' + i, clientId: CLIENT });
    assert.equal(last.status, 401);
  }
  const limited = await post('/api/auth/login', { username: '家庭测试员', password: 'bad-pass-x', clientId: CLIENT });
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).code, 'rate_limited');
});

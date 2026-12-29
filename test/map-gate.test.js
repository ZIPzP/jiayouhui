'use strict';
/**
 * 高德地图“按需开启”闸门测试：
 * 1) 纯逻辑单测：配置解析、凭证 TTL、配置响应（关闭时绝不下发 Key）；
 * 2) 接口集成测试：真实启动 server.js，验证 auto / on / off 三种模式、
 *    心跳 Cookie、空闲 30 分钟规则（用 0.05 分钟加速）、跨站拒绝与限流。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const gate = require('../lib/map-gate');

const ROOT = path.join(__dirname, '..');

/* ---------- 纯逻辑单测 ---------- */

test('配置解析：默认 auto/30 分钟，环境变量优先，非法值回退', () => {
  assert.deepEqual(gate.resolveSettings({}, {}), { mode: 'auto', idleMinutes: 30, idleMs: 30 * 60 * 1000 });
  assert.deepEqual(gate.resolveSettings({ gate: { mode: 'off', idleMinutes: 10 } }, {}), { mode: 'off', idleMinutes: 10, idleMs: 10 * 60 * 1000 });
  assert.equal(gate.resolveSettings({ gate: { mode: 'OFF' } }, {}).mode, 'off');
  assert.equal(gate.resolveSettings({ gate: { mode: '乱写' } }, {}).mode, 'auto');
  assert.equal(gate.resolveSettings(null, {}).mode, 'auto');
  assert.deepEqual(
    gate.resolveSettings({ gate: { mode: 'on', idleMinutes: 10 } }, { AMAP_GATE_MODE: 'off', AMAP_GATE_IDLE_MINUTES: '5' }),
    { mode: 'off', idleMinutes: 5, idleMs: 5 * 60 * 1000 }
  );
  assert.equal(gate.resolveSettings({}, { AMAP_GATE_IDLE_MINUTES: '0' }).idleMinutes, 30);
  assert.equal(gate.resolveSettings({}, { AMAP_GATE_IDLE_MINUTES: '99999' }).idleMinutes, 1440);
  assert.equal(gate.resolveSettings({}, { AMAP_GATE_IDLE_MINUTES: '0.05' }).idleMs, 3000);
});

test('凭证表：发放/续期/过期/容量淘汰', () => {
  let t = 1000;
  const g = gate.createGate({ now: () => t, maxSessions: 2 });
  const a = g.touch('');
  assert.match(a.token, /^[a-f0-9]{32}$/);
  assert.equal(a.lastSeen, 1000);
  assert.equal(g.count(), 1);

  // 合法旧凭证续期，不换发新凭证
  t = 2000;
  const renewed = g.touch(a.token);
  assert.equal(renewed.token, a.token);
  assert.equal(renewed.lastSeen, 2000);
  assert.deepEqual(g.lease(a.token, 5000), { sid: a.token, lastSeen: 2000, openUntil: 7000 });

  // 超过空闲时间：过期即删除
  t = 7001;
  assert.equal(g.lease(a.token, 5000), null);
  assert.equal(g.count(), 0);

  // 非法凭证一律换新
  const forged = g.touch('not-a-valid-sid');
  assert.notEqual(forged.token, 'not-a-valid-sid');

  // 合法格式但未发放过的凭证不续期（防会话固定），一律换新
  t = 100;
  const madeUp = 'b'.repeat(32);
  const unknown = g.touch(madeUp);
  assert.notEqual(unknown.token, madeUp);
  assert.equal(g.lease(madeUp, 60000), null);

  // 已过期凭证不续期，重新发新凭证
  t = 200;
  const oldSession = g.touch('');
  t = 400;
  assert.equal(g.lease(oldSession.token, 100), null);
  const afterExpiry = g.touch(oldSession.token, 100);
  assert.notEqual(afterExpiry.token, oldSession.token);
  assert.equal(g.lease(oldSession.token, 100), null);

  // 容量上限：淘汰最久未活动的凭证
  const g2 = gate.createGate({ now: () => t, maxSessions: 2 });
  t = 100;
  const b = g2.touch('');
  t = 200;
  const c = g2.touch('');
  t = 300;
  const d = g2.touch('');
  assert.equal(g2.count(), 2);
  assert.equal(g2.lease(b.token, 999999), null, '最旧凭证应被淘汰');
  assert.ok(g2.lease(c.token, 999999));
  assert.ok(g2.lease(d.token, 999999));
  assert.equal(g2.sweepOlderThan(50), 1, '超过 maxAge 的凭证可被兜底清理');
  assert.equal(g2.count(), 1);
  t = 400;
  assert.equal(g2.sweepOlderThan(50), 1);
  assert.equal(g2.count(), 0);
});

test('配置响应：未配置/暂停/常开/自动（无凭证）都不泄露密钥', () => {
  const base = { mode: 'auto', idleMinutes: 30, key: 'k-123', securityCode: 's-456' };

  let r = gate.configResponse({ ...base, lease: null });
  assert.equal(r.enabled, false);
  assert.equal(r.reason, 'idle');
  assert.equal('key' in r, false);
  assert.equal('securityCode' in r, false);

  r = gate.configResponse({ ...base, lease: { openUntil: 1234567890000 } });
  assert.equal(r.enabled, true);
  assert.equal(r.key, 'k-123');
  assert.equal(r.securityCode, 's-456');
  assert.equal(r.gate.openUntil, new Date(1234567890000).toISOString());

  r = gate.configResponse({ ...base, mode: 'off', lease: { openUntil: 1234567890000 } });
  assert.equal(r.enabled, false);
  assert.equal(r.reason, 'closed');
  assert.equal('key' in r, false);
  assert.equal('securityCode' in r, false);

  r = gate.configResponse({ ...base, mode: 'on', lease: null });
  assert.equal(r.enabled, true);
  assert.equal(r.key, 'k-123');
  assert.equal(r.gate.openUntil, null);

  r = gate.configResponse({ ...base, key: '', securityCode: '', lease: { openUntil: 1 } });
  assert.equal(r.enabled, false);
  assert.equal(r.reason, 'not_configured');
  assert.equal('key' in r, false);
});

test('Cookie 与解析：HttpOnly + SameSite=Lax，HTTPS 追加 Secure', () => {
  const token = 'a'.repeat(32);
  const plain = gate.sessionCookie(token, { maxAgeSeconds: 1800 });
  assert.equal(plain, `jyh_map_sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800`);
  assert.match(gate.sessionCookie(token, { maxAgeSeconds: 1800, secure: true }), /; Secure$/);
  assert.deepEqual(gate.parseCookies('a=1; jyh_map_sid=abc; a=2; bad'), { a: '1', jyh_map_sid: 'abc' });
  assert.deepEqual(gate.parseCookies(''), {});
});

/* ---------- 接口集成测试 ---------- */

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

async function startServer(extraEnv) {
  const port = await reservePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      AMAP_JS_KEY: 'test-key',
      AMAP_SECURITY_CODE: 'test-secret',
      ...extraEnv
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('服务启动超时: ' + out)), 20000);
    child.stdout.on('data', (c) => {
      out += c.toString();
      if (out.includes('已启动')) { clearTimeout(timer); resolve(); }
    });
    child.stderr.on('data', (c) => { out += c.toString(); });
    child.on('exit', (code) => { if (code !== null) { clearTimeout(timer); reject(new Error('服务提前退出: ' + out)); } });
  });
  return { child, base };
}

function stopServer(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null) return resolve();
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } resolve(); }, 3000);
    timer.unref();
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    child.kill('SIGTERM');
  });
}

function sidFrom(res) {
  const raw = res.headers.get('set-cookie') || '';
  const m = raw.match(/jyh_map_sid=([a-f0-9]{32})/);
  return m ? m[1] : '';
}

let autoSrv;
let offSrv;
let onSrv;

test.before(async () => {
  autoSrv = await startServer({ AMAP_GATE_MODE: 'auto', AMAP_GATE_IDLE_MINUTES: '0.05' });
  offSrv = await startServer({ AMAP_GATE_MODE: 'off', AMAP_GATE_IDLE_MINUTES: '30' });
  onSrv = await startServer({ AMAP_GATE_MODE: 'on', AMAP_GATE_IDLE_MINUTES: '30' });
});

test.after(async () => {
  await Promise.all([stopServer(autoSrv && autoSrv.child), stopServer(offSrv && offSrv.child), stopServer(onSrv && onSrv.child)]);
});

test('auto 模式：无人访问时关闭，响应里没有任何密钥', async () => {
  const r = await fetch(autoSrv.base + '/api/map/config', { headers: { 'x-real-ip': '203.0.113.10' } });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.enabled, false);
  assert.equal(body.reason, 'idle');
  assert.equal(body.gate.mode, 'auto');
  assert.equal(body.gate.idleMinutes, 0.05);
  assert.equal('key' in body, false);
  assert.equal('securityCode' in body, false);
  const text = JSON.stringify(body);
  assert.ok(!text.includes('test-key'), '关闭态不应出现 Key');
  assert.ok(!text.includes('test-secret'), '关闭态不应出现安全密钥');
});

test('auto 模式：心跳领取凭证后自动开启，Cookie 具备安全属性', async () => {
  const r = await fetch(autoSrv.base + '/api/map/activity', {
    method: 'POST',
    headers: { 'sec-fetch-site': 'same-origin', 'x-real-ip': '203.0.113.11' }
  });
  assert.equal(r.status, 200);
  const cookie = r.headers.get('set-cookie') || '';
  assert.match(cookie, /jyh_map_sid=[a-f0-9]{32}/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Path=\//);
  const sid = sidFrom(r);
  assert.ok(sid);
  const beat = await r.json();
  assert.equal(beat.ok, true);
  assert.equal(beat.mode, 'auto');
  assert.equal(beat.idleMinutes, 0.05);
  assert.ok(!Number.isNaN(Date.parse(beat.openUntil)));

  const cr = await fetch(autoSrv.base + '/api/map/config', {
    headers: { cookie: 'jyh_map_sid=' + sid, 'x-real-ip': '203.0.113.11' }
  });
  const cfg = await cr.json();
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.key, 'test-key');
  assert.equal(cfg.securityCode, 'test-secret');
  assert.equal(cfg.gate.mode, 'auto');
  assert.ok(!Number.isNaN(Date.parse(cfg.gate.openUntil)));
});

test('auto 模式：空闲超时后自动关闭，再次心跳可恢复', async () => {
  const ip = { 'x-real-ip': '203.0.113.12' };
  const first = await fetch(autoSrv.base + '/api/map/activity', { method: 'POST', headers: ip });
  const sid = sidFrom(first);
  assert.ok(sid);

  let cfg = await (await fetch(autoSrv.base + '/api/map/config', { headers: { ...ip, cookie: 'jyh_map_sid=' + sid } })).json();
  assert.equal(cfg.enabled, true, '心跳后应立即开启');

  // 测试把空闲时间设为 0.05 分钟（3 秒）
  await new Promise((resolve) => setTimeout(resolve, 3300));

  cfg = await (await fetch(autoSrv.base + '/api/map/config', { headers: { ...ip, cookie: 'jyh_map_sid=' + sid } })).json();
  assert.equal(cfg.enabled, false, '超过空闲时间应自动关闭');
  assert.equal(cfg.reason, 'idle');
  assert.equal('key' in cfg, false);

  const again = await fetch(autoSrv.base + '/api/map/activity', {
    method: 'POST',
    headers: { ...ip, cookie: 'jyh_map_sid=' + sid }
  });
  assert.equal(again.status, 200);
  const newSid = sidFrom(again);
  assert.match(newSid, /^[a-f0-9]{32}$/);
  assert.notEqual(newSid, sid, '已过期的旧凭证不应被续期，应换发新凭证');
  cfg = await (await fetch(autoSrv.base + '/api/map/config', { headers: { ...ip, cookie: 'jyh_map_sid=' + newSid } })).json();
  assert.equal(cfg.enabled, true, '再次心跳后应重新开启');
  // 有效期内再次心跳应沿用同一凭证
  const renew = await fetch(autoSrv.base + '/api/map/activity', { method: 'POST', headers: { ...ip, cookie: 'jyh_map_sid=' + newSid } });
  assert.equal(sidFrom(renew), newSid, '有效期内心跳应沿用原凭证');
});

test('off 模式：有人心跳也保持暂停，且不下发密钥', async () => {
  const ip = { 'x-real-ip': '203.0.113.13' };
  const r = await fetch(offSrv.base + '/api/map/activity', { method: 'POST', headers: ip });
  const sid = sidFrom(r);
  const cfg = await (await fetch(offSrv.base + '/api/map/config', { headers: { ...ip, cookie: 'jyh_map_sid=' + sid } })).json();
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.reason, 'closed');
  assert.equal(cfg.gate.mode, 'off');
  assert.equal('key' in cfg, false);
  assert.equal('securityCode' in cfg, false);
});

test('on 模式：无需心跳直接开启（保留手动常开）', async () => {
  const cfg = await (await fetch(onSrv.base + '/api/map/config', { headers: { 'x-real-ip': '203.0.113.14' } })).json();
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.key, 'test-key');
  assert.equal(cfg.securityCode, 'test-secret');
  assert.equal(cfg.gate.mode, 'on');
});

test('来自第三方站点的跨站心跳被拒绝，不种 Cookie', async () => {
  const r = await fetch(autoSrv.base + '/api/map/activity', {
    method: 'POST',
    headers: { 'sec-fetch-site': 'cross-site', 'x-real-ip': '203.0.113.15' }
  });
  assert.equal(r.status, 403);
  assert.equal(r.headers.get('set-cookie'), null);
});

test('地图心跳与配置接口均有每 IP 限流', async () => {
  const beatHeaders = { 'x-real-ip': '203.0.113.16', 'sec-fetch-site': 'same-origin' };
  let lastBeat;
  for (let i = 0; i < 61; i++) {
    lastBeat = await fetch(autoSrv.base + '/api/map/activity', { method: 'POST', headers: beatHeaders });
  }
  assert.equal(lastBeat.status, 429, '心跳超过每分钟 60 次应返回 429');

  const cfgHeaders = { 'x-real-ip': '203.0.113.17' };
  let lastCfg;
  for (let i = 0; i < 61; i++) {
    lastCfg = await fetch(autoSrv.base + '/api/map/config', { headers: cfgHeaders });
  }
  assert.equal(lastCfg.status, 429, '配置接口超过每分钟 60 次应返回 429');
});

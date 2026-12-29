'use strict';
/**
 * 家游汇 · 家庭旅游推荐与攻略选择
 * 零依赖 Node.js 服务器：静态页面 + REST API
 *
 * 启动：node server.js   （默认 http://localhost:3000）
 */
const http = require('http');
const zlib = require('zlib');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const ai = require('./lib/ai');
const rec = require('./lib/recommend');
const planner = require('./lib/planner');
const auth = require('./lib/auth');
const weather = require('./lib/weather');
const collector = require('./lib/collector');
const train = require('./lib/train');
const travelSearch = require('./lib/travel-search');
const rag = require('./lib/rag');
const credits = require('./lib/credits');
const accounts = require('./lib/accounts');
const inviteCodes = require('./lib/invite-codes');
const discoveryNews = require('./lib/discovery-news');
const returnGuard = require('./lib/return-guard');
const mcpClient = require('./lib/mcp-client');
const mapGate = require('./lib/map-gate');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff2': 'font/woff2'
};

/* 首次访问先到登录页：未登录且未选择“立即体验”的访客，页面请求统一 302。
   AUTH_GATE=0 仅用于需要在无 Cookie 下直取页面的自动化测试。 */
const GATED_PAGES = new Set([
  '/', '/index.html', '/destinations.html', '/plan.html', '/packing.html',
  '/draw.html', '/draw-mobile.html', '/hot.html', '/about.html', '/profile.html', '/membership.html'
]);
const AUTH_GATE_ON = process.env.AUTH_GATE !== '0';

function hasGuestPass(req) {
  if (!/(?:^|;\s*)jyh_guest=2(?:;|$)/.test(String(req.headers.cookie || ''))) return false;
  // 只允许站内跳转进入访客体验；直接输入网址/书签/会话恢复时没有同源 Referer，重新要求登录。
  try {
    const ref = new URL(String(req.headers.referer || ''));
    return ref.host === req.headers.host;
  } catch { return false; }
}

function shouldGatePage(req, pathname) {
  if (!AUTH_GATE_ON || req.method !== 'GET' || !GATED_PAGES.has(pathname)) return false;
  if (hasGuestPass(req)) return false;
  try { return !accounts.fromRequest(req); } catch { return true; }
}

/** 同步读取并解析 JSON，失败返回 null（启动期加载数据用） */
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/* ---------- 安全防护：接口限流 / 邀请码锁定 / 任务表清理 ---------- */
const RATE = { windowMs: 60000, max: 30 };                    // AI 接口：每 IP 每分钟 30 次
const WEB_SEARCH = { windowMs: 10 * 60 * 1000, max: 20 };    // 免费全网搜索：每 IP 每 10 分钟 20 次
const INVITE = { windowMs: 60000, max: 5, lockMs: 5 * 60000 }; // 邀请码失败：每 IP 每分钟 5 次后锁 5 分钟
const CHEAP = { windowMs: 60000, max: 120 };                  // 只读接口：每 IP 每分钟 120 次
const OUTBOUND = { windowMs: 60000, max: 12 };                // 需要出网的接口（天气）：每 IP 每分钟 12 次
const AUTH = { windowMs: 10 * 60 * 1000, max: 10 };           // 登录/注册：每 IP 10 分钟 10 次
const MAP_ACTIVITY = { windowMs: 60000, max: 60 };            // 地图心跳：每 IP 每分钟 60 次（页面可见时每分钟 1 次）
const MAP_CONFIG = { windowMs: 60000, max: 60 };              // 地图配置：每 IP 每分钟 60 次
const JOB_TTL = 5 * 60 * 1000;                                // 任务结果保留 5 分钟
const MAX_JOBS = 20;                                          // 最大并发任务数
const MAX_PATCH_CHARS = 60000;                                // 局部修改补丁上限（防提示词膨胀）
const MAX_PLAN_CHARS = 120000;                                // 修正行程原文上限
const MAX_CHAT_CHARS = 2000;                                  // 单条问答最大字符数
const MAX_TRAINS = 400;                                       // 拉取完整一天的 12306 车次，避免只剩清晨班次
const MAX_TRAIN_DISPLAY = 12;                                 // 返回给前端/AI 的车次数（前端最多展示 6 条）
const HOT_DATA_TTL = 5 * 60 * 1000;                           // 平台热度数据缓存 5 分钟
let hotDataCache = null;
const hits = new Map();                                       // ip -> { n, reset }
const searchHits = new Map();                                 // ip -> { n, reset }
const cheapHits = new Map();                                  // ip -> { n, reset }（只读接口）
const outHits = new Map();                                    // ip -> { n, reset }（出网接口）
const mapActivityHits = new Map();                            // ip -> { n, reset }（地图心跳）
const mapConfigHits = new Map();                              // ip -> { n, reset }（地图配置）
const inviteFails = new Map();                                // ip -> { n, reset, lockedUntil }（邀请码爆破防护）
const authHits = new Map();                                   // ip -> { n, reset }（登录/注册限流）
const captchas = new Map();                                   // id -> { answer, expires }（注册人机验证）
// 仅信任来自本机 nginx 的代理头（remoteAddress 不可伪造）；直连请求一律忽略伪造头，防绕过限流/锁定
const TRUSTED_PROXY = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const IP_RE = /^[0-9a-fA-F:.]{2,45}$/;                          // 代理头格式校验：防止任意字符串撑爆 Map 键空间
/** 解析真实客户端 IP：仅信任本机 nginx 的代理头，且校验格式 */
function clientIp(req) {
  const socketIp = String(req.socket.remoteAddress || '');
  if (TRUSTED_PROXY.has(socketIp)) {
    const real = String(req.headers['x-real-ip'] || '').trim();
    if (real && IP_RE.test(real)) return real.replace(/^::ffff:/, '');
    const xff = req.headers['x-forwarded-for'];
    if (xff) {
      const list = String(xff).split(',').map((s) => s.trim()).filter((s) => IP_RE.test(s));
      if (list.length) return list[list.length - 1].replace(/^::ffff:/, '');
    }
  }
  return socketIp.replace(/^::ffff:/, '');
}
/** 取（或新建）某个 IP 在时间窗内的限流计数桶 */
function bucket(map, key, windowMs) {
  const now = Date.now();
  const rec = map.get(key) || { n: 0, reset: now + windowMs };
  if (now > rec.reset) { rec.n = 0; rec.reset = now + windowMs; }
  return rec;
}
/** AI 类接口限流：每 IP 每分钟上限 */
function allowAi(req) {
  const rec = bucket(hits, clientIp(req), RATE.windowMs);
  rec.n++; hits.set(clientIp(req), rec);
  return rec.n <= RATE.max;
}
/** 免费全网搜索限流：额度更紧，避免刷第三方配额 */
function allowTravelSearch(req) {
  const ip = clientIp(req);
  const rec = bucket(searchHits, ip, WEB_SEARCH.windowMs);
  rec.n++;
  searchHits.set(ip, rec);
  return rec.n <= WEB_SEARCH.max;
}
/** 通用限流：返回 true 表示放行 */
function allowBy(map, req, { windowMs, max }) {
  const ip = clientIp(req);
  const rec = bucket(map, ip, windowMs);
  rec.n++;
  map.set(ip, rec);
  return rec.n <= max;
}
const allowCheap = (req) => allowBy(cheapHits, req, CHEAP);
const allowOutbound = (req) => allowBy(outHits, req, OUTBOUND);

/* ---------- 高德地图按需开关 ----------
 * 平时关闭地图接口；有人打开网站/地图页时由前端心跳领取访问凭证并自动开启；
 * 无人使用（idleMinutes，默认 30 分钟）后凭证全部过期，接口自动关闭。
 * 手动总开关：config.json / config.local.json 的 map.gate.mode 或环境变量 AMAP_GATE_MODE
 *   auto（默认）= 按访问自动开关；on = 保持常开；off = 暂停（任何人拿不到 Key）。
 * 细节与边界见 lib/map-gate.js 顶部注释。
 */
const amapGate = mapGate.createGate();
/** 读取当前生效的闸门配置、高德 Key 与安全密钥（环境变量优先，改配置无需重启） */
function mapGateState() {
  const mapCfg = ai.loadConfig().map || {};
  return {
    settings: mapGate.resolveSettings(mapCfg),
    key: process.env.AMAP_JS_KEY || mapCfg.amapJsKey || '',
    securityCode: process.env.AMAP_SECURITY_CODE || mapCfg.amapSecurityCode || ''
  };
}
/** 从请求 Cookie 取地图访问凭证 */
function mapGateSid(req) {
  return mapGate.parseCookies(req.headers.cookie)[mapGate.COOKIE_NAME] || '';
}
/** 请求是否经由 HTTPS（nginx 终止 TLS 时看 X-Forwarded-Proto） */
function isSecureRequest(req) {
  if (req.socket && req.socket.encrypted) return true;
  return String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https';
}
// 定期清理限流/锁定记录，防止 Map 无限增长
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of hits) if (now > v.reset) hits.delete(k);
  for (const [k, v] of searchHits) if (now > v.reset) searchHits.delete(k);
  for (const [k, v] of cheapHits) if (now > v.reset) cheapHits.delete(k);
  for (const [k, v] of outHits) if (now > v.reset) outHits.delete(k);
  for (const [k, v] of mapActivityHits) if (now > v.reset) mapActivityHits.delete(k);
  for (const [k, v] of mapConfigHits) if (now > v.reset) mapConfigHits.delete(k);
  for (const [k, v] of inviteFails) if (now > v.reset && now > (v.lockedUntil || 0)) inviteFails.delete(k);
  for (const [k, v] of authHits) if (now > v.reset) authHits.delete(k);
  for (const [k, v] of captchas) if (now > v.expires) captchas.delete(k);
  // 地图访问凭证的真实过期由 lease() 按当前 idleMinutes 判断；这里按配置上限兜底清理，防止内存无限增长
  amapGate.sweepOlderThan(mapGate.MAX_IDLE_MINUTES * 60 * 1000);
  sweepJobFiles();
}, 5 * 60 * 1000).unref();

/* ---------- 响应安全头 ---------- */
// 仅行程地图页放行高德插件的动态执行；其他页面继续使用严格 CSP
const MAP_CSP = "default-src 'self'; img-src 'self' data: blob: https://*.amap.com https://*.autonavi.com; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-eval' 'unsafe-inline' https://webapi.amap.com https://*.amap.com; worker-src 'self' blob: data:; connect-src 'self' https://webapi.amap.com https://*.amap.com https://*.autonavi.com; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'";
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob: https://*.amap.com https://*.autonavi.com; style-src 'self' 'unsafe-inline'; script-src 'self' https://webapi.amap.com https://*.amap.com; connect-src 'self' https://webapi.amap.com https://*.amap.com https://*.autonavi.com; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'"
};
const GZIP_MIN_BYTES = 512;                                   // 响应小于此值不压缩（压缩反而更大）
/** 统一 JSON 响应：安全头、不缓存、二次写保护、较大响应 gzip */
function sendJson(res, status, obj) {
  // 防二次写：连接已被 destroy 或响应已结束时再写会抛 error 事件并拖垮进程
  if (res.headersSent || res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(obj);
  const headers = Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, SEC_HEADERS);
  const accept = (res.req && res.req.headers && res.req.headers['accept-encoding']) || '';
  if (body.length > GZIP_MIN_BYTES && /gzip/i.test(accept)) {
    headers['Content-Encoding'] = 'gzip';
    res.writeHead(status, headers);
    return res.end(zlib.gzipSync(body));
  }
  res.writeHead(status, headers);
  res.end(body);
}

/** 写一条 SSE 事件（客户端断开时安全返回 false） */
function writeSse(res, event, data) {
  if (res.writableEnded || res.destroyed) return false;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  return true;
}

/** 写一条 SSE 注释，用于心跳保活 */
function writeSseComment(res, text) {
  if (res.writableEnded || res.destroyed) return false;
  res.write(': ' + text + '\n\n');
  return true;
}

/** 后台任务：AI 生成在服务器后台继续，客户端可随时轮询结果 */
const jobs = new Map();
/** 队列容量不足：单独类型，便于返回 503 而不是 500 */
class CapacityError extends Error {}

/* ---------- 任务结果落盘 ----------
 * 内存任务有个真实缺陷：pm2 restart（包括自动部署）会把已生成但客户端还没取走的结果一起丢掉，
 * 用户看到的是「任务不存在或已过期」，只能重来一次、再烧一次额度。
 * 因此任务完成 / 失败时把结果写一份到 tmp/jobs/，重启后仍可取回；过期由清扫任务删除。
 * 注意：id 来自查询参数，必须严格校验格式后再拼路径，否则会变成任意文件读取。
 */
const JOBS_DIR = process.env.JOB_STORE_DIR || path.join(ROOT, 'tmp', 'jobs');
const SHUTDOWN_JOB_GRACE_MS = Math.max(1000, Number(process.env.SHUTDOWN_JOB_GRACE_MS || 7000));
const JOB_ID_RE = /^j[0-9a-f]{32}$/;
/** 任务结果落盘文件路径（id 已被严格校验，防路径穿越） */
function jobFile(id) { return path.join(JOBS_DIR, id + '.json'); }
/** 把已完成/失败的任务结果写到磁盘，服务重启后仍可取回 */
function persistJob(id, job) {
  try {
    fs.mkdirSync(JOBS_DIR, { recursive: true });
    const payload = {
      status: job.status,
      result: job.result === undefined ? null : job.result,
      error: job.error || null,
      createdAt: job.createdAt,
      owner: job.owner || '',
      charge: job.charge || null,
      refunded: !!job.refunded,
      expiresAt: Date.now() + JOB_TTL
    };
    const temp = `${jobFile(id)}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(payload), 'utf8');
    fs.renameSync(temp, jobFile(id));
  } catch (e) {
    console.error('[job persist]', e && e.message);
  }
}

/** 启动时恢复意外中断的 running 记录：标记失败并按原扣款金额幂等退款。 */
function recoverInterruptedJobs() {
  try {
    fs.mkdirSync(JOBS_DIR, { recursive: true });
    for (const name of fs.readdirSync(JOBS_DIR)) {
      if (!name.endsWith('.json')) continue;
      const file = path.join(JOBS_DIR, name);
      let data;
      try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
      if (!data || data.status !== 'running') continue;
      let refunded = false;
      const charge = data.charge;
      if (charge && charge.accountId && charge.chargeId && Number(charge.amount) > 0) {
        try {
          const result = credits.refund(charge.accountId, charge.action, charge.chargeId, charge.amount);
          refunded = !!(result && result.ok);
        } catch (error) {
          console.error('[job recover refund]', error && error.message);
        }
      }
      data.status = 'error';
      data.error = refunded
        ? '服务重启导致任务中断，已自动退回本次额度'
        : '服务重启导致任务中断';
      data.result = null;
      data.refunded = refunded;
      data.expiresAt = Date.now() + JOB_TTL;
      try {
        const temp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(temp, JSON.stringify(data), 'utf8');
        fs.renameSync(temp, file);
      } catch (error) {
        console.error('[job recover write]', error && error.message);
      }
    }
  } catch (error) {
    console.error('[job recover]', error && error.message);
  }
}
/** 从磁盘读取未过期的任务结果（含 id 格式校验） */
function loadJobFromDisk(id) {
  if (!JOB_ID_RE.test(String(id || ''))) return null;
  try {
    const data = JSON.parse(fs.readFileSync(jobFile(id), 'utf8'));
    if (!data || typeof data.expiresAt !== 'number' || data.expiresAt < Date.now()) return null;
    return data;
  } catch { return null; }
}
/** 删除超过 TTL 的落盘任务（防止 tmp/jobs 长期增长） */
function sweepJobFiles() {
  fs.readdir(JOBS_DIR, (err, names) => {
    if (err || !names) return;
    const now = Date.now();
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const file = path.join(JOBS_DIR, name);
      fs.stat(file, (e, st) => {
        if (e || !st.isFile()) return;
        if (now - st.mtimeMs > JOB_TTL * 2) fs.unlink(file, () => {});
      });
    }
  });
}

/** 只统计「正在生成」的任务；已完成待过期的任务不占用并发名额 */
function runningJobs() {
  let n = 0;
  for (const j of jobs.values()) if (j.status === 'running') n++;
  return n;
}
/** 提交一个后台任务并返回 jobId（限制并发，完成后落盘） */
const activeJobPromises = new Set();
function runJob(fn, owner, charge) {
  if (runningJobs() >= MAX_JOBS) throw new CapacityError('busy');
  // 任务 id 用密码学随机：避免被枚举后取走他人行程结果
  const id = 'j' + crypto.randomUUID().replace(/-/g, '');
  const job = {
    status: 'running',
    createdAt: Date.now(),
    owner: owner || '',
    charge: charge && charge.charged ? {
      accountId: charge.accountId,
      chargeId: charge.chargeId,
      action: charge.action,
      amount: charge.cost
    } : null,
    refunded: false
  };
  jobs.set(id, job);
  persistJob(id, job);
  const expire = () => { jobs.delete(id); };
  const task = Promise.resolve()
    .then(() => fn((event) => {
      const current = jobs.get(id);
      if (current && current.status === 'running') {
        current.progress = { ...event, at: Date.now() };
      }
    }))
    .then((result) => {
      const j = jobs.get(id);
      if (!j || j.status !== 'running') return;
      j.status = 'done';
      j.result = result;
      j.refunded = !!(charge && charge.refunded);
      persistJob(id, j);
      setTimeout(expire, JOB_TTL).unref();
    })
    .catch((e) => {
      const j = jobs.get(id);
      if (!j || j.status !== 'running') return;
      j.status = 'error';
      j.error = String((e && e.message) || e);
      j.refunded = !!(charge && charge.refunded);
      persistJob(id, j);
      setTimeout(expire, JOB_TTL).unref();
    });
  job.promise = task;
  activeJobPromises.add(task);
  task.then(() => activeJobPromises.delete(task), () => activeJobPromises.delete(task));
  // 兜底：卡死的 running 任务也按时清理
  setTimeout(() => { const j = jobs.get(id); if (j && j.status === 'running') jobs.delete(id); }, JOB_TTL * 4).unref();
  return id;
}

/** 标记中断中的任务为失败，并按持久化扣款记录执行幂等退款。 */
function interruptRunningJobs(reason) {
  for (const [id, job] of jobs) {
    if (job.status !== 'running') continue;
    job.status = 'error';
    job.error = reason;
    job.result = null;
    job.progress = null;
    if (job.charge && !job.refunded) {
      try {
        const result = credits.refund(job.charge.accountId, job.charge.action, job.charge.chargeId, job.charge.amount);
        job.refunded = !!(result && result.ok);
      } catch (error) {
        console.error('[job interrupt refund]', error && error.message);
      }
    }
    persistJob(id, job);
  }
}

/** 等待所有已提交的后台任务收尾；返回是否在时限内全部结束。 */
function waitForJobsToSettle(timeoutMs) {
  const pending = [...jobs.values()]
    .filter((job) => job.status === 'running' && job.promise)
    .map((job) => job.promise);
  if (!pending.length) return Promise.resolve(true);
  let timer;
  const timedOut = new Promise((resolve) => {
    timer = setTimeout(() => resolve(false), Math.max(1000, timeoutMs));
  });
  return Promise.race([
    Promise.allSettled(pending).then(() => true),
    timedOut
  ]).finally(() => clearTimeout(timer));
}

/** 统一的「提交后台任务」响应：队列已满时明确返回 503，不落成 500 服务器错误 */
function startJob(res, lang, fn, req, charge) {
  let jobId;
  try { jobId = runJob(fn, req ? clientIp(req) : '', charge); }
  catch (e) {
    if (e instanceof CapacityError) return sendJson(res, 503, { error: MSG(lang).busy });
    throw e;
  }
  return sendJson(res, 200, { jobId, status: 'running' });
}

/** 并发出网查询去程/返程 12306 车次与票价，并按出行时段筛选 */
async function fetchPlanTrainData(params, overrides) {
  const transport = String(params.transport || '');
  if (!['高铁', '火车', '未定', ''].includes(transport)) return null;
  if (!params.origin || !params.destination || !params.destination.name) return null;
  const stopover = Array.isArray(params.waypoints) && params.waypoints.length ? params.waypoints[params.waypoints.length - 1] : '';
  const returnFrom = stopover || params.destination.name;
  const returnDest = params.returnDest || params.origin;
  const [outbound, inbound] = await Promise.all([
    train.queryTrainsWithPrices(params.origin, params.destination.name, String(params.startDate || '').slice(0, 10), MAX_TRAINS),
    train.queryTrainsWithPrices(returnFrom, returnDest, String(params.endDate || '').slice(0, 10), MAX_TRAINS)
  ]);
  const en = overrides.lang === 'en';
  const timeEn = (value) => ({ '上午': 'morning', '中午': 'midday', '下午': 'afternoon' }[value] || value);
  const note = (result) => {
    if (!result || !result.ok) return en ? ('12306 lookup failed (' + ((result && result.error) || 'unknown') + ') — please confirm on the official 12306 website') : ('12306 查询失败（' + ((result && result.error) || '未知') + '），请到 12306 官网确认实际车次');
    if (!result.trains || !result.trains.length) return en ? 'No direct trains — a transfer is needed (check connections on 12306)' : '暂无直达，需中转（可到 12306 查询中转方案）';
    if (result.refNote) return en ? 'Your date is beyond the 12306 sales window; the services above are recent reference trains — confirm on 12306 for your travel date' : '出行日期超出预售期，以上为近期参考班次，车次基本每日固定，请以出行日 12306 实际为准';
    return '';
  };
  const hour = (trainItem) => {
    const match = /^(\d{1,2}):/.exec(String(trainItem.fromTime || ''));
    return match ? Number(match[1]) : -1;
  };
  const pickByTime = (items) => {
    if (!Array.isArray(items) || !items.length) return { trains: [], filtered: false, fellBack: false };
    const preferred = params.travelTime || '上午';
    if (preferred === '未定' || !preferred) return { trains: items, filtered: false, fellBack: false };
    const inWindow = (h) => preferred === '上午' ? (h >= 5 && h < 12) : preferred === '中午' ? (h >= 12 && h < 14) : (h >= 14);
    const hit = items.filter((item) => inWindow(hour(item)));
    if (hit.length) return { trains: hit, filtered: true, fellBack: false };
    const morning = items.filter((item) => hour(item) >= 5 && hour(item) < 12);
    return { trains: morning.length ? morning : items, filtered: false, fellBack: true };
  };
  // 均匀抽取时段内的车次，既保留清晨早班车，也让 AI 看到 7—11 点等家庭友好班次
  const spreadByTime = (items) => {
    if (items.length <= MAX_TRAIN_DISPLAY) return items;
    const out = [];
    for (let i = 0; i < MAX_TRAIN_DISPLAY; i++) {
      out.push(items[Math.round(i * (items.length - 1) / (MAX_TRAIN_DISPLAY - 1))]);
    }
    return out;
  };
  const outboundPick = pickByTime(outbound.ok ? outbound.trains : []);
  const inboundPick = pickByTime(inbound.ok ? inbound.trains : []);
  const timeNote = (item) => item.filtered ? (en ? ' (filtered to ' + timeEn(params.travelTime) + ' departures)' : '（已按「' + params.travelTime + '」时段筛选）') : '';
  params.realTrains = {
    outbound: spreadByTime(outboundPick.trains),
    inbound: spreadByTime(inboundPick.trains),
    display: {
      outboundLabel: (en ? 'Outbound (' : '去程（') + (en ? planner.cityEn(params.origin) : params.origin) + ' → ' + (en ? planner.cityEn(params.destination.name) : params.destination.name) + (en ? ')' : '）'),
      outboundNote: note(outbound) + timeNote(outboundPick),
      inboundLabel: (en ? 'Return' : '返程') + (en ? ' (' : '（') + (en ? planner.cityEn(returnFrom) : returnFrom) + ' → ' + (en ? planner.cityEn(returnDest) : returnDest) + (en ? ')' : '）'),
      inboundNote: note(inbound) + timeNote(inboundPick),
      outboundFellBack: outboundPick.fellBack,
      inboundFellBack: inboundPick.fellBack,
      outboundRef: !!(outbound.ok && outbound.refNote),
      inboundRef: !!(inbound.ok && inbound.refNote),
      refNote: !!((outbound.ok && outbound.refNote) || (inbound.ok && inbound.refNote)),
      timeFallbackNote: (outboundPick.fellBack || inboundPick.fellBack) && params.travelTime !== '未定'
        ? (en ? 'No trains in the chosen window — morning services suggested instead' : '所选「' + params.travelTime + '」时段暂无车次，自动推荐上午车次')
        : ''
    }
  };
  return params.realTrains;
}
const MAX_BODY_BYTES = 512 * 1024;                            // 请求体上限（字节，含中文多字节）
/** 读取请求体：按字节限长、预检 Content-Length、处理 aborted，避免慢速上传与半截数据 */
function readBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > limit) { reject(Object.assign(new Error('请求体过大'), { statusCode: 413 })); return req.destroy(); }
    const chunks = [];
    let size = 0;
    let done = false;
    const fail = (e) => { if (done) return; done = true; reject(e); req.destroy(); };
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) return fail(Object.assign(new Error('请求体过大'), { statusCode: 413 }));
      chunks.push(c);
    });
    req.on('aborted', () => fail(new Error('请求已中断')));
    req.on('error', fail);
    req.on('end', () => { if (done) return; done = true; resolve(Buffer.concat(chunks).toString('utf8')); });
  });
}

/** 清洗前端传来的对话历史：限定角色、长度与条数 */
function sanitizeChatHistory(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => item && (item.role === 'user' || item.role === 'assistant') && typeof item.content === 'string')
    .slice(-8)
    .map((item) => ({ role: item.role, content: item.content.slice(0, MAX_CHAT_CHARS) }));
}

const config = ai.loadConfig();
const destinations = (readJson(path.join(ROOT, 'data', 'destinations.json')) || { destinations: [] }).destinations || [];
// 中国城市名单（输入提示/城市自查用）
const cities = (readJson(path.join(ROOT, 'data', 'cities.json')) || { cities: [] }).cities || [];

/** 只接受严格 YYYY-MM-DD，并拒绝 2026-02-30 这类会被 Date 自动进位的日期。 */
function parseIsoDateOnly(value) {
  const text = String(value || '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date;
}

/** 计算含首尾两天的行程天数。 */
function inclusiveDays(start, end) {
  if (!start || !end) return 0;
  return Math.floor((end.getTime() - start.getTime()) / 86400000) + 1;
}
/* 接口错误文案（中英双语）：英文站点不返回中文 */
const API_MSG = {
  zh: {
    badJson: 'JSON 格式错误',
    rateLimited: '请求过于频繁，请稍后再试',
    needDest: '请选择目的地，或选择「自定义目的地」并填写城市名',
    needDestId: '请选择目的地 destinationId',
    needOrigin: '请填写出发城市后再生成行程',
    originNotFound: (x, g) => '未找到出发城市「' + x + '」' + (g ? '，你是不是想输入「' + g + '」？' : '') + ' 请修改后重新生成',
    destNotFound: (x, g) => '未找到该城市「' + x + '」' + (g ? '，你是不是想输入「' + g + '」？' : '') + ' 请修改后重新生成',
    cityPick: (x) => '未找到该城市「' + x + '」，请从提示中选择正确的城市名',
    sameCity: (x) => '出发城市和目的地是同一个城市「' + x + '」，行程没有参考价值，请换个目的地',
    returnNotFound: (x) => '未找到返回目的地「' + x + '」，请从提示中选择正确的城市名',
    returnSame: '返回目的地不能和目的地相同',
    needStart: '请选择去程日期',
    needEnd: '请选择返程日期',
    endBeforeStart: '返程日期不能早于去程日期',
    needQuestion: '请输入问题',
    busy: '当前排队的生成任务较多，请稍后再试',
    tooLarge: '提交内容过大，请精简后重试',
    badPath: '请求路径不合法',
    jobGone: '任务不存在或已过期',
    destGone: '未找到该目的地',
    inviteWrong: '邀请码错误',
    tooManyTries: '尝试过于频繁，请 1 分钟后再试',
    noCoord: '目的地不存在或缺少坐标',
    weatherFailed: (m) => '天气获取失败：' + m,
    apiGone: '接口不存在',
    serverError: '服务器内部错误'
  },
  en: {
    badJson: 'Invalid JSON',
    rateLimited: 'Too many requests — please try again shortly',
    needDest: 'Please choose a destination, or pick “custom destination” and enter a city',
    needDestId: 'Please provide a destinationId',
    needOrigin: 'Please enter your departure city before generating a plan',
    originNotFound: (x, g) => 'Departure city not found: “' + x + '”' + (g ? '. Did you mean “' + g + '”?' : '') + ' Please edit and try again.',
    destNotFound: (x, g) => 'City not found: “' + x + '”' + (g ? '. Did you mean “' + g + '”?' : '') + ' Please edit and try again.',
    cityPick: (x) => 'City not found: “' + x + '” — please pick one from the suggestions',
    sameCity: (x) => 'Your departure city and destination are both “' + x + '” — please choose a different destination',
    returnNotFound: (x) => 'Return destination not found: “' + x + '” — please pick one from the suggestions',
    returnSame: 'The return destination cannot be the same as the destination',
    needStart: 'Please choose a departure date',
    needEnd: 'Please choose a return date',
    endBeforeStart: 'The return date cannot be earlier than the departure date',
    needQuestion: 'Please enter a question',
    busy: 'Too many generation tasks queued — please try again shortly',
    tooLarge: 'The request payload is too large — please shorten it',
    badPath: 'Invalid request path',
    jobGone: 'This task no longer exists or has expired',
    destGone: 'Destination not found',
    inviteWrong: 'Wrong invite code',
    tooManyTries: 'Too many attempts — please try again in a minute',
    noCoord: 'Destination not found or missing coordinates',
    weatherFailed: (m) => 'Weather lookup failed: ' + m,
    apiGone: 'API not found',
    serverError: 'Server error'
  }
};
const MSG = (lang) => API_MSG[lang === 'en' ? 'en' : 'zh'];
/* 请求语言：优先 body.lang，其次 x-lang 头（解析请求体前也能用） */
const reqLang = (req) => { const h = String((req.headers && req.headers['x-lang']) || '').toLowerCase(); return h === 'en' ? 'en' : 'zh'; };

const CLIENT_ID_RE = /^[A-Za-z0-9_-]{16,80}$/;
/** 从邀请令牌里解析出账户标识：优先账户 acct，旧设备令牌回退 sub */
function aiAccountId(body, req) {
  const token = String((body && body.aiToken) || (req && req.headers && req.headers['x-ai-token']) || '');
  const data = ai.readAiToken(token);
  if (!data) return '';
  const acct = String(data.acct || '');
  if (CLIENT_ID_RE.test(acct)) return acct;
  return CLIENT_ID_RE.test(String(data.sub || '')) ? String(data.sub) : '';
}

/* ---------------- 账户登录：错误文案、Cookie、响应 ---------------- */
const AUTH_MSG = {
  zh: {
    username_required: '请输入用户名', username_length: '用户名需为 3-24 个字符',
    username_chars: '用户名只能包含中文、字母、数字、下划线和连字符',
    password_required: '请输入密码', password_length: '密码需为 8-128 位',
    username_taken: '该用户名已被注册', invite_invalid: '邀请码无效或已被使用',
    captcha_invalid: '人机验证未通过，请重新验证', login_required: '请先登录',
    login_failed: '用户名或密码错误', client_id: '客户端标识无效，请刷新页面重试',
    rate_limited: '尝试过于频繁，请稍后再试', bad_json: '请求格式错误',
    body_too_large: '请求内容过大', server_error: '服务器错误'
  },
  en: {
    username_required: 'Username is required', username_length: 'Username must be 3-24 characters',
    username_chars: 'Username may only contain letters, numbers, Chinese characters, _ and -',
    password_required: 'Password is required', password_length: 'Password must be 8-128 characters',
    username_taken: 'That username is already registered', invite_invalid: 'Invalid or already used invite code',
    captcha_invalid: 'Human verification failed — please try again', login_required: 'Please sign in first',
    login_failed: 'Incorrect username or password', client_id: 'Invalid client id — please refresh and try again',
    rate_limited: 'Too many attempts — please try again later', bad_json: 'Invalid request body',
    body_too_large: 'Request body is too large', server_error: 'Server error'
  }
};
function authMessage(req, code) {
  return (AUTH_MSG[reqLang(req)] || AUTH_MSG.zh)[code] || AUTH_MSG.zh.server_error;
}
function sendAuthError(res, req, code, status = 400) {
  return sendJson(res, status, { error: authMessage(req, code), code });
}
function requestClientId(body, req) {
  const raw = String((body && body.clientId) || (req.headers && req.headers['x-client-id']) || '').trim();
  return CLIENT_ID_RE.test(raw) ? raw : '';
}
/** 设置会话 Cookie 并返回带账户 acct 的 AI 令牌响应 */
function sendAuthSuccess(res, req, user, clientId, status = 200) {
  accounts.setSessionCookie(res, accounts.signSession(user), req);
  const aiToken = clientId ? ai.signAiToken(clientId, user.id) : null;
  return sendJson(res, status, {
    ok: true,
    user: accounts.publicUser(user),
    aiToken,
    usage: credits.getStatus(user.id)
  });
}

/** 服务端 Key 场景下按操作扣减额度，浏览器自带 Key 不计费 */
function chargeAiAction(res, body, action) {
  const overrides = {
    apiKey: body && body.apiKey,
    baseUrl: body && body.baseUrl,
    model: body && body.model,
    aiToken: (body && body.aiToken) || '',
    clientId: (body && body.clientId) || '',
    lang: body && body.lang === 'en' ? 'en' : 'zh'
  };
  const settings = ai.getSettings(overrides);
  if (settings.keySource !== 'server') return { ok: true, charged: false, settings };
  const tokenData = ai.readAiToken(overrides.aiToken);
  const claimedClient = String((body && body.clientId) || '').trim();
  if (!tokenData || !CLIENT_ID_RE.test(claimedClient) || tokenData.sub !== claimedClient) {
    return { ok: false, status: 401, error: 'AI token is invalid for this client.' };
  }
  const accountId = aiAccountId(body);
  if (!accountId) return { ok: false, status: 401, error: 'AI token is invalid.' };
  const chargeId = 'ch_' + crypto.randomUUID();
  const result = credits.consume(accountId, action, chargeId);
  if (!result.ok) {
    return {
      ok: false,
      status: 402,
      error: body.lang === 'en'
        ? `Not enough AI credits. This action needs ${result.required}; ${result.status.credits} remaining. Please top up.`
        : `AI 额度不足。本次操作需要 ${result.required} 点，当前剩余 ${result.status.credits} 点，请先充值。`,
      usage: result.status,
      code: 'AI_CREDITS_EXHAUSTED'
    };
  }
  if (Number.isFinite(result.status.credits)) res.setHeader('X-AI-Credits', String(result.status.credits));
  return { ok: true, charged: !!result.charged, chargeId, accountId, action, cost: result.cost, usage: result.status, settings };
}

/** AI 调用失败时退回额度（失败不扣次数） */
function refundAiAction(charge) {
  if (charge && charge.charged && charge.accountId && !charge.refunded) {
    const result = credits.refund(charge.accountId, charge.action, charge.chargeId, charge.cost);
    if (result && result.ok) charge.refunded = true;
    return result;
  }
  return null;
}
// 城市拼音别名（供英文/拼音输入匹配，构建时生成，无需运行时依赖）
const cityPinyin = readJson(path.join(ROOT, 'data', 'city-pinyin.json')) || {};
// 目的地数据英文映射（亮点/适老说明等）
const destI18n = readJson(path.join(ROOT, 'data', 'dest-i18n.json')) || {};
/** 用户输入的城市名容错匹配：含拼音、前缀与编辑距离近似，用于「你是不是想输入」提示 */
function guessCity(raw) {
  const n = String(raw || '').trim().replace(/[省市]$/, '');
  if (!n) return null;
  const all = (cities || []).map((c) => c.name);
  const hit = all.find((x) => x === n) || all.find((x) => x.includes(n)) || all.find((x) => n.includes(x));
  if (hit) return hit;
  // 拼音/英文输入：精确 → 前缀 → 包含（如 pingxiang / beijing / shangha）
  const k = cityKeyOf(n);
  if (/^[a-z]+$/.test(k)) {
    const py = all.filter((x) => cityPinyin[x]);
    const exactPy = py.find((x) => cityPinyin[x] === k);
    if (exactPy) return exactPy;
    const prefixPy = py.find((x) => cityPinyin[x].startsWith(k)) || py.find((x) => k.startsWith(cityPinyin[x]));
    if (prefixPy) return prefixPy;
    const partPy = py.find((x) => k.length >= 4 && cityPinyin[x].includes(k));
    if (partPy) return partPy;
    // 拼写容错：编辑距离最近且足够接近时给出建议（如 pingxing → 萍乡）
    const dist = (a, b) => {
      const m = a.length, n = b.length;
      const dp = Array.from({ length: m + 1 }, (_, i) => [i].concat(new Array(n).fill(0)));
      for (let j = 0; j <= n; j++) dp[0][j] = j;
      for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      return dp[m][n];
    };
    let near = null, nearD = 99;
    for (const x of py) { const d = dist(k, cityPinyin[x]); if (d < nearD) { nearD = d; near = x; } }
    if (near && nearD <= 2 && k.length >= 5) return near;
  }
  const score = (a, b) => {
    if (a === b) return 1;
    const sa = new Set(a), sb = new Set(b);
    let common = 0;
    for (const ch of sa) if (sb.has(ch)) common++;
    const charScore = common / Math.max(sa.size, sb.size, 1);
    const lenScore = 1 - Math.abs(a.length - b.length) / Math.max(a.length, b.length, 1);
    return charScore * 0.7 + lenScore * 0.3;
  };
  let best = null, bestScore = -1;
  for (const x of all) {
    let s = score(n, x);
    if (x[0] === n[0]) s = Math.min(1, s + 0.25);
    if (s > bestScore) { bestScore = s; best = x; }
  }
  return bestScore >= 0.55 ? best : null;
}
/* 城市键：忽略大小写与空格连字符，便于拼音/英文匹配 */
const cityKeyOf = (s) => String(s || '').trim().toLowerCase().replace(/[\s\-_\.]+/g, '');
/** 严格匹配城市库里的标准城市名（中文名、键或拼音） */
function findCity(raw) {
  const n = String(raw || '').trim().replace(/[省市]$/, '');
  if (!n) return null;
  const k = cityKeyOf(n);
  return cities.find((c) => c.name === n)
    || cities.find((c) => cityKeyOf(c.name) === k)
    || cities.find((c) => cityPinyin[c.name] && cityPinyin[c.name] === k)
    || null;
}
// 对象存储(OSS/COS)支持：config.imageBase 为空时用本地 /images，设置后自动给所有图片路径加前缀（如 https://cdn.xxx.com）
const IMAGE_BASE = String((config && config.imageBase) || '').replace(/\/+$/, '');
/** 给所有 /images/ 路径加 CDN 前缀（支持 OSS/COS 部署） */
function applyImageBase(node) {
  if (!IMAGE_BASE) return node;
  if (typeof node === 'string') return node.startsWith('/images/') ? IMAGE_BASE + node : node;
  if (Array.isArray(node)) return node.map(applyImageBase);
  if (node && typeof node === 'object') {
    const out = {};
    for (const k of Object.keys(node)) out[k] = applyImageBase(node[k]);
    return out;
  }
  return node;
}

/* ---------- 只读接口预计算 ----------
 * destinations / cities / images / dest-i18n 的响应在运行期不会变化（IMAGE_BASE 启动时确定），
 * 每次请求重新 map、去重、JSON.stringify、gzipSync 都是纯浪费，且这些工作全跑在事件循环上。
 * 这里在启动时算一次，并同时准备好 gzip 版本。
 */
const STATIC_JSON = (() => {
  const pack = (obj) => {
    const body = JSON.stringify(obj);
    return { body, gz: zlib.gzipSync(body) };
  };
  const list = applyImageBase(destinations.map(({ gallery, highlights, description, ...rest }) => {
    // description 是详情页大字段，显式排除以缩小列表响应体积。
    void description;
    return {
      ...rest,
      highlightCount: (highlights || []).length,
      galleryCount: (gallery || []).length
    };
  }));
  const seen = new Set();
  const images = [];
  destinations.forEach((d) => {
    [d.cover].concat(d.gallery || []).concat((d.highlights || []).map((h) => h.image)).forEach((u) => {
      if (u && !seen.has(u)) { seen.add(u); images.push(u); }
    });
  });
  const cityList = cities.map((c) => (cityPinyin[c.name] ? Object.assign({}, c, { py: cityPinyin[c.name] }) : c));
  return {
    destinations: pack({ count: list.length, destinations: list }),
    images: pack({ count: images.length, images: applyImageBase(images) }),
    cities: pack({ count: cityList.length, cities: cityList }),
    destI18n: pack({ map: destI18n })
  };
})();

/** 输出预计算好的 JSON（body 与 gz 都已备好，不再现场压缩） */
function sendPacked(res, entry) {
  if (res.headersSent || res.writableEnded || res.destroyed) return;
  const accept = (res.req && res.req.headers && res.req.headers['accept-encoding']) || '';
  const headers = Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Vary': 'Accept-Encoding' }, SEC_HEADERS);
  if (/gzip/i.test(accept)) {
    headers['Content-Encoding'] = 'gzip';
    res.writeHead(200, headers);
    return res.end(entry.gz);
  }
  res.writeHead(200, headers);
  res.end(entry.body);
}

/** REST 接口总入口：按路径分发并统一错误处理 */
async function handleApi(req, res, pathname) {
  /* ---------------- 账户：注册 / 登录 / 登出 / 当前用户 ---------------- */
  if (pathname === '/api/auth/captcha' && req.method === 'GET') {
    const id = crypto.randomBytes(12).toString('hex');
    captchas.set(id, { expires: Date.now() + 5 * 60 * 1000 });
    return sendJson(res, 200, { ok: true, id, expiresIn: 300 });
  }

  if (pathname === '/api/auth/register' && req.method === 'POST') {
    const ip = clientIp(req);
    const g = bucket(authHits, ip, AUTH.windowMs);
    if (g.n >= AUTH.max) return sendAuthError(res, req, 'rate_limited', 429);
    g.n++;
    authHits.set(ip, g);
    let body;
    try {
      body = JSON.parse(await readBody(req, 8 * 1024));
    } catch (error) {
      return sendAuthError(res, req, error && error.statusCode === 413 ? 'body_too_large' : 'bad_json', error && error.statusCode === 413 ? 413 : 400);
    }
    const clientId = requestClientId(body, req);
    if (!clientId) return sendAuthError(res, req, 'client_id', 400);
    const username = accounts.normalizeUsername(body && body.username);
    const usernameError = accounts.validateUsername(username);
    if (usernameError) return sendAuthError(res, req, usernameError, 400);
    const passwordError = accounts.validatePassword(body && body.password);
    if (passwordError) return sendAuthError(res, req, passwordError, 400);
    const captchaId = String((body && body.captchaId) || '');
    const captcha = captchas.get(captchaId);
    captchas.delete(captchaId);
    if (!captcha || captcha.expires < Date.now() || String((body && body.captchaAnswer) || '') !== 'end') {
      return sendAuthError(res, req, 'captcha_invalid', 400);
    }
    const code = inviteCodes.normalizeCode(body && body.inviteCode);
    let entry = null;
    if (code) {
      entry = inviteCodes.find(code);
      if (!entry || inviteCodes.isUsed(entry.hash)) return sendAuthError(res, req, 'invite_invalid', 400);
    }
    if (accounts.findByUsername(username)) return sendAuthError(res, req, 'username_taken', 409);
    let user;
    try {
      user = accounts.createUser(username, body.password);
    } catch (error) {
      const message = String((error && error.message) || '');
      const known = /^(username_taken|username_|password_)/.test(message);
      const status = message === 'username_taken' ? 409 : (known ? 400 : 500);
      return sendAuthError(res, req, known ? message : 'server_error', status);
    }
    if (entry) {
      const consumed = inviteCodes.consume(code, user.id);
      if (!consumed.ok) {
        accounts.deleteUser(user.id);
        return sendAuthError(res, req, 'invite_invalid', 400);
      }
      try {
        credits.grant(user.id, consumed.credits, 'gr_' + entry.hash);
      } catch (error) {
        inviteCodes.release(code, user.id);
        accounts.deleteUser(user.id);
        return sendAuthError(res, req, 'server_error', 500);
      }
    }
    g.n = 0; authHits.set(ip, g);
    return sendAuthSuccess(res, req, user, clientId, 201);
  }

  if (pathname === '/api/auth/login' && req.method === 'POST') {
    const ip = clientIp(req);
    const g = bucket(authHits, ip, AUTH.windowMs);
    if (g.n >= AUTH.max) return sendAuthError(res, req, 'rate_limited', 429);
    g.n++;
    authHits.set(ip, g);
    let body;
    try {
      body = JSON.parse(await readBody(req, 8 * 1024));
    } catch (error) {
      return sendAuthError(res, req, error && error.statusCode === 413 ? 'body_too_large' : 'bad_json', error && error.statusCode === 413 ? 413 : 400);
    }
    const user = accounts.authenticate(body && body.username, body && body.password);
    if (!user) return sendAuthError(res, req, 'login_failed', 401);
    const clientId = requestClientId(body, req);
    g.n = 0; authHits.set(ip, g);
    return sendAuthSuccess(res, req, user, clientId);
  }

  if (pathname === '/api/auth/redeem' && req.method === 'POST') {
    const user = accounts.fromRequest(req);
    if (!user) return sendAuthError(res, req, 'login_required', 401);
    const ip = clientIp(req);
    const g = bucket(authHits, ip, AUTH.windowMs);
    if (g.n >= AUTH.max) return sendAuthError(res, req, 'rate_limited', 429);
    g.n++;
    authHits.set(ip, g);
    let body;
    try {
      body = JSON.parse(await readBody(req, 8 * 1024));
    } catch (error) {
      return sendAuthError(res, req, error && error.statusCode === 413 ? 'body_too_large' : 'bad_json', error && error.statusCode === 413 ? 413 : 400);
    }
    const code = inviteCodes.normalizeCode(body && body.inviteCode);
    const entry = code ? inviteCodes.find(code) : null;
    if (!entry || inviteCodes.isUsed(entry.hash)) return sendAuthError(res, req, 'invite_invalid', 400);
    const consumed = inviteCodes.consume(code, user.id);
    if (!consumed.ok) return sendAuthError(res, req, 'invite_invalid', 400);
    try {
      credits.grant(user.id, consumed.credits, 'gr_' + entry.hash);
    } catch (error) {
      inviteCodes.release(code, user.id);
      return sendAuthError(res, req, 'server_error', 500);
    }
    g.n = 0; authHits.set(ip, g);
    return sendJson(res, 200, { ok: true, added: consumed.credits, usage: credits.getStatus(user.id) });
  }

  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    const user = accounts.fromRequest(req);
    if (user) accounts.bumpSessionVersion(user.id);
    accounts.clearSessionCookie(res);
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/auth/me' && req.method === 'GET') {
    const user = accounts.fromRequest(req);
    if (!user) return sendJson(res, 200, { ok: true, user: null, aiToken: null, usage: null });
    const clientId = String(req.headers['x-client-id'] || '').trim();
    return sendJson(res, 200, {
      ok: true,
      user: accounts.publicUser(user),
      aiToken: CLIENT_ID_RE.test(clientId) ? ai.signAiToken(clientId, user.id) : null,
      usage: credits.getStatus(user.id)
    });
  }

  // GET /api/auth/credits —— 当前登录账户的额度变动明细（仅本人）
  if (pathname === '/api/auth/credits' && req.method === 'GET') {
    const user = accounts.fromRequest(req);
    if (!user) return sendAuthError(res, req, 'login_required', 401);
    const history = credits.getHistory(user.id, { limit: 40 });
    return sendJson(res, 200, {
      ok: true,
      usage: history.status,
      events: history.events,
      summary: history.summary
    });
  }

  // POST /api/ai/invite —— 邀请码解锁服务端 AI（换长期设备令牌；服务端 Key 永不下发）
  if (pathname === '/api/ai/invite' && req.method === 'POST') {
    if (!allowAi(req)) return sendJson(res, 429, { error: MSG(reqLang(req)).rateLimited });
    const L = MSG(reqLang(req));
    const ip = clientIp(req);
    const g = bucket(inviteFails, ip, INVITE.windowMs);
    // 邀请码等同额度凭证：失败次数超限即锁定，防在线爆破
    if (g.lockedUntil && Date.now() < g.lockedUntil) return sendJson(res, 429, { error: L.tooManyTries });
    let body;
    try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: L.badJson }); }
    const code = typeof (body && body.code) === 'string' ? body.code.trim() : '';
    if (!code || code.length > 64) return sendJson(res, 400, { error: L.inviteWrong });
    const clientId = typeof (body && body.clientId) === 'string' ? body.clientId.trim() : '';
    if (!CLIENT_ID_RE.test(clientId)) return sendJson(res, 400, { error: 'A valid client id is required' });
    if (ai.verifyInvite(code)) {
      g.n = 0; g.lockedUntil = 0; inviteFails.set(ip, g);
      // 已登录用户用旧单码解锁时，额度记到账户；未登录仍按设备
      const account = accounts.fromRequest(req);
      return sendJson(res, 200, {
        ok: true,
        aiToken: ai.signAiToken(clientId, account ? account.id : ''),
        usage: credits.getStatus(account ? account.id : clientId)
      });
    }
    g.n++;
    if (g.n >= INVITE.max) { g.lockedUntil = Date.now() + INVITE.lockMs; g.n = 0; }
    inviteFails.set(ip, g);
    return sendJson(res, 401, { error: L.inviteWrong });
  }
  // GET /api/ai/status —— 查询是否配置了邀请码、当前令牌是否有效
  if (pathname === '/api/ai/status' && req.method === 'GET') {
    const token = String(req.headers['x-ai-token'] || '');
    const clientId = String(req.headers['x-client-id'] || '');
    const unlocked = ai.verifyAiToken(token, clientId);
    const accountId = unlocked ? aiAccountId({ aiToken: token }, req) : '';
    return sendJson(res, 200, {
      hasInvite: ai.hasInvite(),
      unlocked,
      usage: accountId ? credits.getStatus(accountId) : null
    });
  }
  // GET /api/ai/usage —— 查询当前令牌对应的 AI 额度
  if (pathname === '/api/ai/usage' && req.method === 'GET') {
    const token = String(req.headers['x-ai-token'] || '');
    const clientId = String(req.headers['x-client-id'] || '');
    if (!ai.verifyAiToken(token, clientId)) return sendJson(res, 401, { error: 'AI token is invalid.' });
    const accountId = aiAccountId({ aiToken: token }, req);
    return sendJson(res, 200, credits.getStatus(accountId));
  }
  // POST /api/billing/webhook —— 由支付服务在支付成功后调用；签名防止伪造加额度
  if (pathname === '/api/billing/webhook' && req.method === 'POST') {
    const secret = String(process.env.BILLING_WEBHOOK_SECRET || '');
    if (!secret) return sendJson(res, 503, { error: 'Billing webhook is not configured' });
    let raw;
    try { raw = await readBody(req, 16 * 1024); } catch { return sendJson(res, 400, { error: 'Invalid webhook body' }); }
    const supplied = String(req.headers['x-billing-signature'] || '');
    const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex');
    const a = Buffer.from(supplied);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return sendJson(res, 401, { error: 'Invalid webhook signature' });
    let body;
    try { body = JSON.parse(raw); } catch { return sendJson(res, 400, { error: 'Invalid JSON' }); }
    if (!CLIENT_ID_RE.test(String(body.accountId || ''))) return sendJson(res, 400, { error: 'Invalid account id' });
    try {
      const result = credits.topUp(body.accountId, body.credits, body.orderId);
      return sendJson(res, 200, result);
    } catch (error) {
      return sendJson(res, 400, { error: String(error.message || error) });
    }
  }
  // POST /api/map/activity —— 浏览器心跳：记录“有人正在使用网站”，领取/续期地图访问凭证
  // 页面可见时前端每分钟调用一次；响应种下 HttpOnly Cookie，作为 auto 模式下发 Key 的依据。
  if (pathname === '/api/map/activity' && req.method === 'POST') {
    // 拒绝第三方页面跨站触发心跳，避免别的站点替访客“续命”地图开关
    const fetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
    if (fetchSite === 'cross-site') return sendJson(res, 403, { error: 'Cross-site requests are not allowed' });
    if (!allowBy(mapActivityHits, req, MAP_ACTIVITY)) return sendJson(res, 429, { error: MSG(reqLang(req)).rateLimited });
    const { settings } = mapGateState();
    const { token, lastSeen } = amapGate.touch(mapGateSid(req), settings.idleMs);
    const openUntil = lastSeen + settings.idleMs;
    res.setHeader('Set-Cookie', mapGate.sessionCookie(token, {
      maxAgeSeconds: settings.idleMs / 1000,
      secure: isSecureRequest(req)
    }));
    return sendJson(res, 200, {
      ok: true,
      mode: settings.mode,
      idleMinutes: settings.idleMinutes,
      openUntil: new Date(openUntil).toISOString()
    });
  }
  // GET /api/map/config —— 前端地图配置（高德 JS API Key / 安全密钥）
  // 仅在开关开启且（auto 模式下）请求方持有未过期访问凭证时下发；关闭时不下发任何密钥。
  if (pathname === '/api/map/config' && req.method === 'GET') {
    if (!allowBy(mapConfigHits, req, MAP_CONFIG)) return sendJson(res, 429, { error: MSG(reqLang(req)).rateLimited });
    const { settings, key, securityCode } = mapGateState();
    const lease = settings.mode === 'auto' ? amapGate.lease(mapGateSid(req), settings.idleMs) : null;
    return sendJson(res, 200, mapGate.configResponse({
      mode: settings.mode,
      idleMinutes: settings.idleMinutes,
      key,
      securityCode,
      lease
    }));
  }
    // GET /api/destinations —— 列表（不含超大字段）
  if (pathname === '/api/destinations' && req.method === 'GET') {
    return sendPacked(res, STATIC_JSON.destinations);
  }

  // GET /api/cities —— 中国城市名单（输入提示 / 城市自查）
  if (pathname === '/api/cities' && req.method === 'GET') {
    return sendPacked(res, STATIC_JSON.cities);
  }

  // GET /api/dest-i18n —— 目的地数据（亮点/适老说明等）英文映射，供前端 i18n 使用
  if (pathname === '/api/dest-i18n' && req.method === 'GET') {
    return sendPacked(res, STATIC_JSON.destI18n);
  }

  // GET /api/images —— 全部实景照片（封面/画廊/亮点，去重，供首页轮播使用）
  if (pathname === '/api/images' && req.method === 'GET') {
    return sendPacked(res, STATIC_JSON.images);
  }

  // GET /api/destinations/:id —— 详情
  const dm = pathname.match(/^\/api\/destinations\/([^/]+)$/);
  if (dm && req.method === 'GET') {
    const d = destinations.find((x) => x.id === decodeURIComponent(dm[1]));
    if (!d) return sendJson(res, 404, { error: MSG(reqLang(req)).destGone });
    return sendJson(res, 200, { destination: applyImageBase(d) });
  }

  // GET /api/hot-data —— 平台热门数据（只读且结果可短时缓存，避免每次请求都读盘解析）
  if (pathname === '/api/hot-data' && req.method === 'GET') {
    if (!allowCheap(req)) return sendJson(res, 429, { error: MSG(reqLang(req)).rateLimited });
    const now = Date.now();
    if (!hotDataCache || now - hotDataCache.at > HOT_DATA_TTL) {
      const data = await collector.collect(config);
      const month = new Date().getMonth() + 1;
      const items = collector.monthlyRank(collector.merge(data.results), month);
      hotDataCache = { at: now, payload: { collectedAt: data.collectedAt, sources: data.results, month, monthLabel: month + '月', items } };
    }
    return sendJson(res, 200, hotDataCache.payload);
  }

  // GET /api/discovery/news —— 发现页文旅资讯（每周采集，缓存读取）
  if (pathname === '/api/discovery/news' && req.method === 'GET') {
    if (!allowCheap(req)) return sendJson(res, 429, { error: MSG(reqLang(req)).rateLimited });
    return sendJson(res, 200, { ok: true, ...discoveryNews.getNews() });
  }

  // GET /api/travel-search?q=xxx —— 本地无结果时使用 Tavily 免费额度补充全网文旅文章
  if (pathname === '/api/travel-search' && req.method === 'GET') {
    const q = new URL(req.url, 'http://localhost').searchParams;
    const keyword = String(q.get('q') || '').trim();
    if (!keyword) return sendJson(res, 400, { enabled: travelSearch.isEnabled(), error: reqLang(req) === 'en' ? 'Please enter a search keyword' : '请输入搜索关键词' });
    if (!allowTravelSearch(req)) {
      return sendJson(res, 429, { enabled: travelSearch.isEnabled(), error: reqLang(req) === 'en' ? 'Too many web searches — please try again later' : '免费全网搜索次数过多，请稍后再试' });
    }
    try {
      const result = await travelSearch.searchWeb(keyword, reqLang(req));
      return sendJson(res, 200, result);
    } catch (e) {
      console.error('[Travel Search Error]', e);
      return sendJson(res, e.statusCode || 502, {
        enabled: true,
        results: [],
        error: reqLang(req) === 'en' ? 'Free web search is temporarily unavailable' : '免费全网搜索暂时不可用，请稍后再试'
      });
    }
  }

  // POST /api/recommend —— AI/规则 出行打包清单
  if (pathname === '/api/recommend' && req.method === 'POST') {
    if (!allowAi(req)) return sendJson(res, 429, { error: MSG(reqLang(req)).rateLimited });
    let body;
    try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: MSG(reqLang(req)).badJson }); }
    const dest = destinations.find((d) => d.id === body.destinationId)
      || (body.destinationId === 'custom' && String((body.customDest || {}).name || '').trim()
          ? planner.customDestination(String((body.customDest || {}).name || '').trim(), String((body.customDest || {}).note || '').trim())
          : null);
    if (!dest) return sendJson(res, 400, { error: MSG(body.lang).needDest });
    if (body.destinationId === 'custom') {
      const customName = String((body.customDest || {}).name || '').trim();
      if (!findCity(customName)) return sendJson(res, 400, { error: MSG(body.lang).cityPick(customName) });
    }
    const params = {
      destination: dest,
      month: Number(body.month) || new Date().getMonth() + 1,
      durationDays: Number(body.durationDays) || 3,
      durationLabel: String(body.durationLabel || '').trim(),
      tripContext: body.tripContext && typeof body.tripContext === 'object' ? body.tripContext : null,
      elderly: Number(body.elderly) || 0,
      adults: Number(body.adults) || 2,
      children: Number(body.children) || 0,
      interests: Array.isArray(body.interests) ? body.interests : [],
      mode: String(body.mode || '简略').trim(),
      notes: String(body.notes || '').trim(),
    };
    const overrides = { apiKey: body.apiKey, baseUrl: body.baseUrl, model: body.model, aiToken: body.aiToken || '', clientId: body.clientId || '', lang: body.lang === 'en' ? 'en' : 'zh' };
    const charge = chargeAiAction(res, body, 'packing');
    if (!charge.ok) return sendJson(res, charge.status, { error: charge.error, code: charge.code, usage: charge.usage });
    if (runningJobs() >= MAX_JOBS) {
      refundAiAction(charge);
      return sendJson(res, 503, { error: MSG(body.lang).busy });
    }
    return startJob(res, body.lang, async () => {
      try {
        const result = await rec.recommend(params, overrides);
        if (result && result.provider !== 'ai') refundAiAction(charge);
        return result;
      } catch (error) {
        refundAiAction(charge);
        throw error;
      }
    }, req, charge);
  }

  // POST /api/ai-guide —— AI 生成目的地攻略
  if (pathname === '/api/ai-guide' && req.method === 'POST') {
    if (!allowAi(req)) return sendJson(res, 429, { error: MSG(reqLang(req)).rateLimited });
    let body;
    try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: MSG(reqLang(req)).badJson }); }
    const dest = destinations.find((d) => d.id === body.destinationId);
    if (!dest) return sendJson(res, 400, { error: MSG(body.lang).needDestId });
    const overrides = { apiKey: body.apiKey, baseUrl: body.baseUrl, model: body.model, aiToken: body.aiToken || '', clientId: body.clientId || '', lang: body.lang === 'en' ? 'en' : 'zh' };
    const charge = chargeAiAction(res, body, 'guide');
    if (!charge.ok) return sendJson(res, charge.status, { error: charge.error, code: charge.code, usage: charge.usage });
    try {
      const result = await rec.aiGuide(dest, overrides);
      if (result && result.provider !== 'ai') refundAiAction(charge);
      return sendJson(res, 200, result);
    } catch (error) {
      refundAiAction(charge);
      throw error;
    }
  }

  // POST /api/plan —— AI 主理人：生成逐日详细行程规划
  if (pathname === '/api/plan' && req.method === 'POST') {
    if (!allowAi(req)) return sendJson(res, 429, { error: MSG(reqLang(req)).rateLimited });
    let body;
    try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: MSG(reqLang(req)).badJson }); }
    const customName = String((body.customDest || {}).name || '').trim();
    const dest = destinations.find((d) => d.id === body.destinationId)
      || (body.destinationId === 'custom' && customName
          ? planner.customDestination(customName, String((body.customDest || {}).note || '').trim())
          : null);
    if (!dest) return sendJson(res, 400, { error: MSG(body.lang).needDest });
    // 防浪费：出发城市必填；用户输入的城市须为中国真实城市
    const L = MSG(body.lang);
    // 参数上界：天数与人数都会被写进提示词，必须与规则引擎口径一致（规则引擎最多 14 天）
    const clampInt = (v, lo, hi, dflt) => {
      const n = Math.trunc(Number(v));
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
    };
    const origin = String(body.origin || '').trim();
    if (!origin) return sendJson(res, 400, { error: L.needOrigin });
    if (!findCity(origin)) {
      const g = guessCity(origin);
      return sendJson(res, 400, { error: L.originNotFound(origin, g) });
    }
    // 拼音/英文输入 → 规范成标准中文城市名（供 12306 查站与提示词使用）
    if (body.destinationId === 'custom') {
      const cc = findCity(customName);
      if (cc && dest && dest.id === 'custom') dest.name = cc.name;
    }
    if (body.destinationId === 'custom' && !findCity(customName)) {
      const g = guessCity(customName);
      return sendJson(res, 400, { error: L.destNotFound(customName, g) });
    }
    // 出发城市与目的地不能相同（否则行程无参考价值）
    const originCity = findCity(origin);
    const destRealName = String(dest.name || '').trim();
    const destinationCity = findCity(destRealName);
    const destinationKey = cityKeyOf((destinationCity || {}).name || destRealName);
    if (originCity && destinationKey && cityKeyOf(originCity.name) === destinationKey) {
      return sendJson(res, 400, { error: L.sameCity(destRealName) });
    }
    const returnDest = String(body.returnDest || '').trim();
    if (returnDest) {
      const returnCity = findCity(returnDest);
      if (!returnCity) return sendJson(res, 400, { error: L.returnNotFound(returnDest) });
      if (cityKeyOf(returnCity.name) === destinationKey) {
        return sendJson(res, 400, { error: L.returnSame });
      }
    }
    // 途经游玩城市（可选，最多 2 个）：目的地玩完后再去这些城市，最后返程
    const samePlace = (a, b) => String(a || '').replace(/[省市]$/, '') === String(b || '').replace(/[省市]$/, '');
    const waypoints = [];
    const rawWaypoints = Array.isArray(body.waypoints) ? body.waypoints : [];
    if (rawWaypoints.filter((x) => String(x || '').trim()).length > 2) {
      return sendJson(res, 400, { error: body.lang === 'en' ? 'You can add up to 2 stopover cities.' : '途经城市最多 2 个。' });
    }
    for (const raw of rawWaypoints) {
      const name = String(raw || '').trim().slice(0, 20);
      if (!name) continue;
      const city = findCity(name);
      if (!city) {
        return sendJson(res, 400, { error: body.lang === 'en' ? `Stopover city “${name}” was not recognised.` : `途经城市「${name}」没有找到，请检查城市名。` });
      }
      if (samePlace(city.name, destRealName)) {
        return sendJson(res, 400, { error: body.lang === 'en' ? `“${city.name}” is already the destination.` : `「${city.name}」已经是目的地，请从途经城市里删掉。` });
      }
      if (samePlace(city.name, origin)) {
        return sendJson(res, 400, { error: body.lang === 'en' ? `“${city.name}” is your departure city — choose another stopover.` : `「${city.name}」是出发城市，请换一个途经城市。` });
      }
      if (!waypoints.includes(city.name)) waypoints.push(city.name);
    }
    // 必填项：去程/返程日期（减少 AI 猜测、节省 token）
    const startDateText = String(body.startDate || '').trim();
    const endDateText = String(body.endDate || '').trim();
    if (!startDateText) return sendJson(res, 400, { error: L.needStart });
    if (!endDateText) return sendJson(res, 400, { error: L.needEnd });
    const startDateValue = parseIsoDateOnly(startDateText);
    const endDateValue = parseIsoDateOnly(endDateText);
    if (!startDateValue || !endDateValue) {
      return sendJson(res, 400, {
        error: body.lang === 'en' ? 'Dates must be valid and use YYYY-MM-DD' : '日期必须是有效日期，格式为 YYYY-MM-DD'
      });
    }
    const spanDays = inclusiveDays(startDateValue, endDateValue);
    if (spanDays < 1) return sendJson(res, 400, { error: L.endBeforeStart });
    if (spanDays > 14) {
      return sendJson(res, 400, {
        error: body.lang === 'en' ? 'Trips are limited to 14 days' : '单次行程最多支持 14 天'
      });
    }
    const requestedDays = body.days === undefined || body.days === null || body.days === '' ? spanDays : Number(body.days);
    if (!Number.isInteger(requestedDays) || requestedDays < 1 || requestedDays > 14) {
      return sendJson(res, 400, {
        error: body.lang === 'en' ? 'Trip length must be an integer from 1 to 14 days' : '行程天数必须是 1–14 之间的整数'
      });
    }
    if (requestedDays !== spanDays) {
      return sendJson(res, 400, {
        error: body.lang === 'en'
          ? `The selected dates cover ${spanDays} days, but the trip length is ${requestedDays} days`
          : `所选日期共 ${spanDays} 天，与填写的 ${requestedDays} 天不一致`
      });
    }
    const params = {
      destination: dest,
      origin: (findCity(origin) || {}).name || origin,
      returnDest: returnDest ? ((findCity(returnDest) || {}).name || returnDest) : '',
      startDate: startDateText,
      endDate: endDateText,
      days: requestedDays,
      transport: String(body.transport || '').trim(),
      travelTime: String(body.travelTime || '上午').trim(),
      elderly: clampInt(body.elderly, 0, 20, 0),
      adults: clampInt(body.adults, 1, 20, 2),
      children: clampInt(body.children, 0, 20, 0),
      dietary: Array.isArray(body.dietary) ? body.dietary.slice(0, 12) : [],
      budget: ['经济型', '舒适型', '豪华型'].includes(body.budget) ? body.budget : '舒适型',
      pace: ['轻松慢游', '标准', '紧凑'].includes(body.pace) ? body.pace : '标准',
      accommodation: String(body.accommodation || '').trim().slice(0, 40),
      interests: Array.isArray(body.interests) ? body.interests.slice(0, 12) : [],
      notes: String(body.notes || '').trim().slice(0, 500),
      waypoints,
    };
    const overrides = { apiKey: body.apiKey, baseUrl: body.baseUrl, model: body.model, aiToken: body.aiToken || '', clientId: body.clientId || '', lang: body.lang === 'en' ? 'en' : 'zh' };
    // 防成本炸弹：局部修改补丁携带的原文不允许无限大（否则单次请求可推出几十万 token）
    if (body.patch && JSON.stringify(body.patch).length > MAX_PATCH_CHARS) {
      return sendJson(res, 413, { error: L.tooLarge });
    }
    const charge = chargeAiAction(res, body, 'plan');
    if (!charge.ok) return sendJson(res, charge.status, { error: charge.error, code: charge.code, usage: charge.usage });
    if (runningJobs() >= MAX_JOBS) {
      refundAiAction(charge);
      return sendJson(res, 503, { error: L.busy });
    }
    return startJob(res, body.lang, async (updateJob) => {
      let mcpRuntime = null;
      try {
        const settings = ai.getSettings(overrides);
        let trainPromise = null;
        let weatherPromise = null;
        const railwayTrip = ['高铁', '火车', '未定', ''].includes(String(params.transport || ''));
        // 所有铁路计划都先查 12306，让首轮提示词、工具结果和最终行程使用同一份实时车次。
        if (railwayTrip) {
          try {
            trainPromise = fetchPlanTrainData(params, overrides);
            await trainPromise;
          } catch {
            trainPromise = null;
            params.realTrains = undefined;
          }
        }
        const weatherCities = new Map(); // 城市名 → Promise，本次规划最多 3 个
        const localExecuteTool = async (name, args) => {
          // 工具一：只检索本次目的地范围内的本地家庭旅行知识，避免跨城市污染。
          if (name === 'search_travel_knowledge') {
            const query = String(args.query || '').trim().slice(0, 300);
            if (!query) throw new Error('检索词为空');
            const raw = rag.retrieve(query, { destinationId: params.destination.id, limit: 6 });
            const citations = rag.publicCitations(raw);
            return {
              summary: `检索到 ${citations.length} 条本地依据`,
              citations,
              context: rag.promptBlock(raw)
            };
          }
          // 工具二：仅在铁路出行时查询 12306；同一次行程复用 Promise，避免重复出网。
          if (name === 'get_transport_options') {
            if (!['高铁', '火车', '未定', ''].includes(String(params.transport || ''))) {
              return { summary: '用户已选择非铁路交通，跳过 12306', trains: [] };
            }
            if (!trainPromise) trainPromise = fetchPlanTrainData(params, overrides);
            const data = await trainPromise;
            return {
              summary: `已获取 ${(data && data.outbound || []).length} 趟去程和 ${(data && data.inbound || []).length} 趟返程车次${data && data.display && data.display.refNote ? '（含预售期外参考班次）' : '（12306 官方查询）'}`,
              rail: data ? {
                outbound: (data.outbound || []).slice(0, 12),
                inbound: (data.inbound || []).slice(0, 12),
                display: data.display
              } : null
            };
          }
          // 工具三：默认只查当前行程目的地，也允许模型按城市名查（定制目的地没有经纬度时靠它）。
          // 同一次行程最多 3 个不同城市，避免被提示词牵着反复出网。
          if (name === 'get_weather_forecast') {
            const wantCity = String(args.city || '').trim();
            if (wantCity) {
              if (!weather.isCityName(wantCity)) throw new Error('城市名不合法');
              if (weatherCities.size >= 3 && !weatherCities.has(wantCity)) {
                throw new Error('本次规划最多查询 3 个城市的天气');
              }
              if (!weatherCities.has(wantCity)) weatherCities.set(wantCity, weather.getForecastByCity(wantCity));
              const cityData = await weatherCities.get(wantCity);
              const cityDays = (cityData.days || []).slice(0, 8);
              return {
                summary: `已获取 ${cityData.name || wantCity} 未来 ${cityDays.length} 天天气`,
                days: cityDays,
                source: cityData.source || '天气预报数据源'
              };
            }
            const requestedId = String(args.destinationId || params.destination.id);
            if (requestedId !== params.destination.id) throw new Error('只能查询当前行程目的地天气');
            if (!weatherPromise) weatherPromise = weather.getForecastFor(params.destination);
            const data = await weatherPromise;
            const days = (data.days || []).slice(0, 8);
            return {
              summary: `已获取未来 ${days.length} 天天气`,
              days,
              source: data.source || '天气预报数据源'
            };
          }
          throw new Error('未知工具：' + name);
        };

        // 真实 MCP 接入：模型仍走函数调用，但工具执行由 stdio MCP Server 完成；
        // 子进程不可用或协议调用失败时，才回退到同一进程内的本地执行器。
        let executeTool = null;
        if (settings.apiKey) {
          const mcpContext = {
            origin: params.origin,
            destinationId: params.destination.id,
            destinationName: params.destination.name,
            returnFrom: Array.isArray(params.waypoints) && params.waypoints.length
              ? params.waypoints[params.waypoints.length - 1]
              : params.destination.name,
            returnDest: params.returnDest || params.origin,
            startDate: params.startDate,
            endDate: params.endDate,
            waypoints: Array.isArray(params.waypoints) ? params.waypoints : [],
            transport: params.transport,
            travelTime: params.travelTime,
            realTrains: params.realTrains || null,
            lang: overrides.lang
          };
          mcpRuntime = mcpClient.createClient();
          executeTool = async (name, args) => {
            try {
              const fromMcp = await mcpRuntime.callTool(name, args, mcpContext);
              // 最终工作台、MCP 工具结果和模型提示词共用预查得到的 12 趟车次。
              if (name === 'get_transport_options' && params.realTrains) {
                const data = params.realTrains;
                const direction = args && args.direction === 'inbound' ? 'inbound' : 'outbound';
                fromMcp.trains = Array.isArray(data[direction]) ? data[direction] : [];
                fromMcp.rail = {
                  outbound: Array.isArray(data.outbound) ? data.outbound : [],
                  inbound: Array.isArray(data.inbound) ? data.inbound : [],
                  display: data.display
                };
                fromMcp.summary = `已获取 ${fromMcp.rail.outbound.length} 趟去程和 ${fromMcp.rail.inbound.length} 趟返程车次（12306 官方查询）`;
              }
              return fromMcp;
            } catch (error) {
              const fallback = await localExecuteTool(name, args);
              if (fallback && typeof fallback === 'object') fallback.fallbackFromMcp = true;
              return fallback;
            }
          };
        }

        updateJob({ stage: 'planning', message: settings.apiKey ? 'AI 正在规划并选择工具' : '规则引擎正在生成行程' });
        const result = await planner.buildPlan(params, overrides, body.patch || null, {
          executeTool: settings.apiKey ? executeTool : null,
          onEvent: (event) => updateJob({ stage: 'agent', ...event })
        });
        if (!params.realTrains && ['高铁', '火车', '未定', ''].includes(String(params.transport || ''))) {
          const started = Date.now();
          await fetchPlanTrainData(params, overrides);
          result.toolTrace = Array.isArray(result.toolTrace) ? result.toolTrace : [];
          result.toolTrace.push({
            name: 'get_transport_options',
            ok: !!params.realTrains,
            durationMs: Date.now() - started,
            args: {},
            summary: '模型未选择铁路工具，系统执行可靠性兜底',
            source: 'system-fallback'
          });
        }
        if (result.provider !== 'ai') refundAiAction(charge);
        result.realTrains = params.realTrains;
        returnGuard.applyReturnDayGuard(result, {
          lang: overrides.lang,
          inbound: params.realTrains && params.realTrains.inbound
        });
        return result;
      } catch (error) {
        refundAiAction(charge);
        throw error;
      } finally {
        if (mcpRuntime) {
          try { await mcpRuntime.close(); } catch {}
        }
      }
    }, req, charge);
  }

  // POST /api/plan/revise —— AI 行程管家：预览式局部修改
  if (pathname === '/api/plan/revise' && req.method === 'POST') {
    if (!allowAi(req)) return sendJson(res, 429, { error: MSG(reqLang(req)).rateLimited });
    let body;
    try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: MSG(reqLang(req)).badJson }); }
    const message = String(body.message || '').trim();
    if (!message) return sendJson(res, 400, { error: MSG(body.lang).needQuestion });
    if (message.length > 600) return sendJson(res, 400, { error: body.lang === 'en' ? 'Revision request is too long.' : '修改要求过长，请精简到 600 字以内。' });
    if (!body.currentPlan || !Array.isArray(body.currentPlan.days) || !body.currentPlan.days.length) {
      return sendJson(res, 400, { error: body.lang === 'en' ? 'Generate an itinerary before revising it.' : '请先生成完整行程，再修改其中的安排。' });
    }
    // 防成本炸弹：只接受体积合理的原行程
    if (JSON.stringify(body.currentPlan).length > MAX_PLAN_CHARS) {
      return sendJson(res, 413, { error: MSG(body.lang).tooLarge });
    }
    const overrides = { apiKey: body.apiKey, baseUrl: body.baseUrl, model: body.model, aiToken: body.aiToken || '', clientId: body.clientId || '', lang: body.lang === 'en' ? 'en' : 'zh' };
    const charge = chargeAiAction(res, body, 'revision');
    if (!charge.ok) return sendJson(res, charge.status, { error: charge.error, code: charge.code, usage: charge.usage });
    if (runningJobs() >= MAX_JOBS) {
      refundAiAction(charge);
      return sendJson(res, 503, { error: MSG(body.lang).busy });
    }
    return startJob(res, body.lang, async () => {
      try {
        const result = await planner.revisePlan(message, body.currentPlan, overrides, body.tripContext || null);
        if (result.provider !== 'ai') refundAiAction(charge);
        if (result && result.plan) {
          returnGuard.applyReturnDayGuard(result.plan, {
            lang: overrides.lang,
            inbound: result.plan.realTrains && result.plan.realTrains.inbound
          });
          const lastDay = result.plan.days[result.plan.days.length - 1];
          if (result.afterDay && lastDay && Number(result.afterDay.day) === Number(lastDay.day)) {
            result.afterDay = lastDay;
          }
          if (result.plan.returnGuard) result.returnGuard = result.plan.returnGuard;
        }
        return result;
      } catch (error) {
        refundAiAction(charge);
        throw error;
      }
    }, req, charge);
  }

  // POST /api/chat/stream —— AI 主理人 SSE：阶段状态 + 逐字输出 + 引用
  if (pathname === '/api/chat/stream' && req.method === 'POST') {
    if (!allowAi(req)) return sendJson(res, 429, { error: MSG(reqLang(req)).rateLimited });
    let body;
    try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: MSG(reqLang(req)).badJson }); }
    const message = String(body.message || '').trim();
    if (!message) return sendJson(res, 400, { error: MSG(reqLang(req)).needQuestion });
    if (message.length > MAX_CHAT_CHARS) return sendJson(res, 400, { error: MSG(body.lang).tooLarge });
    const overrides = { apiKey: body.apiKey, baseUrl: body.baseUrl, model: body.model, aiToken: body.aiToken || '', clientId: body.clientId || '', lang: body.lang === 'en' ? 'en' : 'zh' };
    const history = sanitizeChatHistory(body.history);
    const prepared = planner.prepareChat(message, history, overrides, body.tripContext || null);
    const settings = ai.getSettings(overrides);
    const charge = chargeAiAction(res, body, 'chat');
    if (!charge.ok) return sendJson(res, charge.status, { error: charge.error, code: charge.code, usage: charge.usage });
    const citations = rag.publicCitations(prepared.citations);
    const controller = new AbortController();
    let streamedChars = 0;
    let heartbeat = null;
    res.on('close', () => {
      if (heartbeat) clearInterval(heartbeat);
      if (!res.writableEnded) controller.abort(new Error('client disconnected'));
    });
    res.writeHead(200, Object.assign({}, SEC_HEADERS, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    }));
    res.flushHeaders?.();
    heartbeat = setInterval(() => writeSseComment(res, 'keep-alive'), 15000);
    heartbeat.unref?.();
    writeSse(res, 'stage', {
      phase: 'retrieval',
      label: overrides.lang === 'en' ? 'Local knowledge retrieved' : '本地知识检索完成',
      detail: overrides.lang === 'en' ? citations.length + ' sources' : citations.length + ' 条依据'
    });

    const streamFallback = async () => {
      if (heartbeat) clearInterval(heartbeat);
      writeSse(res, 'stage', {
        phase: 'fallback',
        label: overrides.lang === 'en' ? 'Using reliable fallback' : '已切换到可靠降级回答'
      });
      const text = prepared.fallback;
      for (let i = 0; i < text.length; i += 18) {
        if (!writeSse(res, 'delta', { text: text.slice(i, i + 18) })) return;
        await new Promise((resolve) => setTimeout(resolve, 8));
      }
      writeSse(res, 'done', { provider: 'rule', citations });
      res.end();
    };

    if (!settings.apiKey) return streamFallback();
    try {
      writeSse(res, 'stage', {
        phase: 'thinking',
        label: overrides.lang === 'en' ? 'AI is thinking' : 'AI 正在思考',
        detail: overrides.lang === 'en' ? 'Reading family constraints and retrieved sources' : '正在结合家庭约束与检索依据'
      });
      let first = true;
      let reasoningStageSent = false;
      const result = await ai.chatStream(settings, prepared.messages, {
        signal: controller.signal,
        thinking: 'enabled',
        temperature: 0.7,
        onReasoning: () => {
          if (!reasoningStageSent) {
            reasoningStageSent = true;
            writeSse(res, 'stage', { phase: 'reasoning', label: overrides.lang === 'en' ? 'Reasoning' : '正在推理' });
          }
        },
        onDelta: (text) => {
          streamedChars += text.length;
          if (first) {
            first = false;
            writeSse(res, 'stage', { phase: 'generating', label: overrides.lang === 'en' ? 'Writing answer' : '正在生成回答' });
          }
          writeSse(res, 'delta', { text });
        }
      });
      if (!result.content && !res.writableEnded) throw new Error('empty stream');
      if (heartbeat) clearInterval(heartbeat);
      writeSse(res, 'done', { provider: 'ai', citations });
      res.end();
    } catch (error) {
      if (!res.writableEnded && !res.destroyed) {
        console.error('[AI Stream Error]', error && error.message);
        if (streamedChars > 0) {
          if (heartbeat) clearInterval(heartbeat);
          writeSse(res, 'stage', {
            phase: 'error',
            label: overrides.lang === 'en' ? 'Connection interrupted' : '回答中断，请重试',
            detail: overrides.lang === 'en' ? 'Partial answer kept; no fallback was appended' : '已保留部分回答，未混入完整兜底文本'
          });
          res.end();
        } else {
          refundAiAction(charge);
          await streamFallback();
        }
      }
    }
    return;
  }

  // POST /api/vision —— 攻略截图结构化：图片只在本次请求中转发，不落盘
  if (pathname === '/api/vision' && req.method === 'POST') {
    if (!allowAi(req)) return sendJson(res, 429, { error: MSG(reqLang(req)).rateLimited });
    let raw;
    try {
      raw = await readBody(req, 700 * 1024);
    } catch (error) {
      return sendJson(res, error && error.statusCode === 413 ? 413 : 400, {
        error: error && error.statusCode === 413
          ? MSG(reqLang(req)).tooLarge
          : (reqLang(req) === 'en' ? 'The image request was interrupted' : '图片请求不完整')
      });
    }
    let body;
    try { body = JSON.parse(raw); } catch { return sendJson(res, 400, { error: MSG(reqLang(req)).badJson }); }
    const lang = body.lang === 'en' ? 'en' : 'zh';
    const image = String(body.image || '');
    const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(image);
    if (!match) return sendJson(res, 400, { error: lang === 'en' ? 'Please upload a JPEG, PNG or WebP image' : '请上传 JPEG、PNG 或 WebP 图片' });
    const bytes = Buffer.from(match[2], 'base64');
    if (!bytes.length || bytes.length > 480 * 1024) {
      return sendJson(res, 413, { error: lang === 'en' ? 'The compressed image must be under 480 KB' : '压缩后的图片需小于 480 KB' });
    }
    const overrides = { apiKey: body.apiKey, baseUrl: body.baseUrl, model: body.model, aiToken: body.aiToken || '', clientId: body.clientId || '', lang };
    const settings = ai.getSettings(overrides);
    if (!settings.apiKey) {
      return sendJson(res, 503, { error: lang === 'en' ? 'Screenshot recognition needs an AI key' : '攻略截图识别需要配置 AI Key' });
    }
    if (/deepseek\.com/i.test(settings.baseUrl || '')) settings.model = process.env.AI_VISION_MODEL || 'deepseek-flash';
    const charge = chargeAiAction(res, body, 'vision');
    if (!charge.ok) return sendJson(res, charge.status, { error: charge.error, code: charge.code, usage: charge.usage });
    const prompt = lang === 'en'
      ? 'Read this travel guide screenshot and extract only what is visibly supported. Return JSON with keys destination, origin, startDate, endDate, adults, elderly, children, dietary, interests, notes, confidence, warnings. Dates use YYYY-MM-DD only if explicit; otherwise empty. Dietary/interests are short arrays. Do not invent details.'
      : '读取这张旅行攻略截图，只提取图片明确显示的信息。输出 JSON，键为 destination、origin、startDate、endDate、adults、elderly、children、dietary、interests、notes、confidence、warnings。日期只有明确出现时才用 YYYY-MM-DD，否则留空。dietary 和 interests 为简短数组。不得补造信息。';
    try {
      const content = await ai.chat(settings, [{
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: image, detail: 'high' } }
        ]
      }], { jsonMode: true, thinking: 'disabled', temperature: 0.1, maxTokens: 1600 });
      const parsed = ai.extractJson(content);
      if (!parsed || typeof parsed !== 'object') {
        refundAiAction(charge);
        return sendJson(res, 502, { error: lang === 'en' ? 'The image result was not valid JSON' : '图片识别结果不是有效 JSON' });
      }
      const clampPeople = (value) => {
        const number = Math.trunc(Number(value));
        return Number.isFinite(number) ? Math.min(9, Math.max(0, number)) : null;
      };
      const text = (value, max = 300) => String(value || '').trim().slice(0, max);
      const list = (value) => (Array.isArray(value) ? value : []).map((item) => text(item, 40)).filter(Boolean).slice(0, 12);
      return sendJson(res, 200, {
        provider: 'vision',
        model: settings.model,
        fields: {
          destination: text(parsed.destination, 40),
          origin: text(parsed.origin, 40),
          startDate: /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.startDate || '')) ? parsed.startDate : '',
          endDate: /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.endDate || '')) ? parsed.endDate : '',
          adults: clampPeople(parsed.adults),
          elderly: clampPeople(parsed.elderly),
          children: clampPeople(parsed.children),
          dietary: list(parsed.dietary),
          interests: list(parsed.interests),
          notes: text(parsed.notes, 500),
          confidence: Math.min(1, Math.max(0, Number(parsed.confidence) || 0)),
          warnings: list(parsed.warnings)
        }
      });
    } catch (error) {
      refundAiAction(charge);
      console.error('[Vision Error]', error && error.message);
      return sendJson(res, 502, { error: lang === 'en' ? 'Image recognition is temporarily unavailable' : '图片识别暂时不可用，请稍后再试' });
    }
  }

  // GET /api/job?id=xxx —— 轮询后台任务结果（仅提交者本人可读；重启后仍可从落盘结果取回）
  if (pathname === '/api/job' && req.method === 'GET') {
    if (!allowCheap(req)) return sendJson(res, 429, { error: MSG(reqLang(req)).rateLimited });
    const q = new URL(req.url, 'http://localhost').searchParams;
    const id = String(q.get('id') || '');
    const job = jobs.get(id) || loadJobFromDisk(id);
    if (!job || (job.owner && job.owner !== clientIp(req))) return sendJson(res, 404, { error: MSG(reqLang(req)).jobGone });
    return sendJson(res, 200, { jobId: id, status: job.status, result: job.result || null, error: job.error || null, progress: job.progress || null });
  }

  // GET /api/weather?id=xxx —— 目的地未来 15 天天气预报（出网接口，单独限流）
  if (pathname === '/api/weather' && req.method === 'GET') {
    if (!allowOutbound(req)) return sendJson(res, 429, { error: MSG(reqLang(req)).rateLimited });
    const q = new URL(req.url, 'http://localhost').searchParams;
    // 支持两种查法：?id=<内置目的地 id>（带经纬度，走中国天气网优先）
    //              ?city=<任意城市名>（地理编码后取预报，覆盖定制目的地）
    const cityParam = String(q.get('city') || '').trim();
    if (cityParam) {
      if (!weather.isCityName(cityParam)) return sendJson(res, 400, { error: MSG(reqLang(req)).noCoord });
      try {
        const data = await weather.getForecastByCity(cityParam);
        return sendJson(res, 200, data);
      } catch (e) {
        if (e && e.code === 'CITY_NOT_FOUND') {
          return sendJson(res, 404, {
            error: reqLang(req) === 'en'
              ? `City "${cityParam}" was not found. Check the spelling.`
              : `没有找到城市「${cityParam}」，请检查城市名。`
          });
        }
        console.error('[Weather Error] city', cityParam, e);
        return sendJson(res, 502, { error: MSG(reqLang(req)).weatherFailed(reqLang(req) === 'en' ? 'please try again later' : '请稍后再试') });
      }
    }
    const dest = destinations.find((d) => d.id === String(q.get('id') || ''));
    if (!dest || !dest.lat) return sendJson(res, 400, { error: MSG(reqLang(req)).noCoord });
    try {
      const data = await weather.getForecast(dest);
      return sendJson(res, 200, data);
    } catch (e) {
      // 细节只进日志，不把上游内部错误下发给浏览器
      console.error('[Weather Error]', dest.id, e);
      return sendJson(res, 502, { error: MSG(reqLang(req)).weatherFailed(reqLang(req) === 'en' ? 'please try again later' : '请稍后再试') });
    }
  }

  // GET /api/health —— 健康检查
  // 匿名外网访问只返回 ok；hasServerKey 属部署信息，仅「本机直连（无代理头）」时返回。
  // 注意：经 nginx 转发的请求 remoteAddress 也是 127.0.0.1，所以必须用代理头区分内外网。
  if (pathname === '/api/health') {
    const proxied = Boolean(req.headers['x-real-ip'] || req.headers['x-forwarded-for']);
    const trusted = !proxied && auth.isLoopback(req);
    return sendJson(res, 200, Object.assign({ ok: true, time: new Date().toISOString() }, trusted ? { hasServerKey: ai.hasServerKey() && ai.hasInvite() } : {}));
  }


  return sendJson(res, 404, { error: MSG(reqLang(req)).apiGone });
}

const gzipCache = new Map(); // 静态文件 gzip 缓存（按 mtime 失效）
/** 按文件返回安全响应头（地图页需放宽 CSP 以兼容高德） */
function secHeaders(filePath) {
  return filePath && /plan\.html$/i.test(filePath) ? Object.assign({}, SEC_HEADERS, { 'Content-Security-Policy': MAP_CSP }) : SEC_HEADERS;
}

/** 静态文件服务：路径穿越防护、ETag/304、gzip 缓存 */
function serveStatic(req, res, pathname) {
  // 二次防线：NUL 字节会让 path/fs 抛同步异常（进程级崩溃），必须在进入文件系统前拦住
  if (pathname.includes('\0')) {
    res.writeHead(400, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, SEC_HEADERS));
    return res.end('Bad Request');
  }
  let filePath;
  try {
    filePath = pathname === '/' ? path.join(PUBLIC, 'index.html') : path.normalize(path.join(PUBLIC, pathname));
  } catch {
    res.writeHead(400, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, SEC_HEADERS));
    return res.end('Bad Request');
  }
  const relativePath = path.relative(PUBLIC, filePath);
  if (!relativePath || relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
    res.writeHead(403, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, SEC_HEADERS));
    return res.end('Forbidden');
  }
  res.on('error', () => { /* 客户端提前断开：忽略，避免 unhandled 'error' 拖垮进程 */ });
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, SEC_HEADERS));
      return res.end('404 Not Found');
    }
    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME[ext] || 'application/octet-stream';
    const cacheCtrl = ext === '.html' ? 'public, max-age=30, stale-while-revalidate=120'
      : (ext === '.js' || ext === '.css' || ext === '.json' || ext === '.svg') ? 'public, max-age=31536000, immutable'
      : 'public, max-age=604800';
    const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const lastModified = st.mtime.toUTCString();
    const inm = String(req.headers['if-none-match'] || '').split(',').map((x) => x.trim());
    const ims = Date.parse(String(req.headers['if-modified-since'] || ''));
    const notModified = inm.includes(etag) || (Number.isFinite(ims) && Math.floor(st.mtimeMs / 1000) <= Math.floor(ims / 1000));
    const commonHeaders = { 'Cache-Control': cacheCtrl, 'ETag': etag, 'Last-Modified': lastModified, 'Vary': 'Accept-Encoding' };
    if (notModified) {
      res.writeHead(304, Object.assign(commonHeaders, secHeaders(filePath)));
      return res.end();
    }
    const accept = (req.headers['accept-encoding'] || '');
    const compressible = ['.html', '.css', '.js', '.json', '.svg', '.txt'].includes(ext);
    if (compressible && /gzip/i.test(accept)) {
      let gz = gzipCache.get(filePath);
      if (!gz || gz.mtime !== st.mtimeMs) {
        gz = { mtime: st.mtimeMs, data: zlib.gzipSync(fs.readFileSync(filePath)) };
        gzipCache.set(filePath, gz);
      }
      res.writeHead(200, Object.assign({ 'Content-Type': mime, 'Content-Encoding': 'gzip' }, commonHeaders, secHeaders(filePath)));
      return res.end(gz.data);
    }
    res.writeHead(200, Object.assign({ 'Content-Type': mime }, commonHeaders, secHeaders(filePath)));
    fs.createReadStream(filePath).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  // 整个请求处理包在 try 内：静态分支里 fs.stat 等同步调用抛错时不能让进程直接退出
  // （实测 GET /%00 会让 path.join + fs.stat 抛 ERR_INVALID_ARG_VALUE，曾导致整个服务崩溃）
  try {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname || '/');
    } catch {
      return sendJson(res, 400, { error: MSG(reqLang(req)).badPath });
    }
    // 拒绝含 NUL 字节的路径：Node 的 path/fs 会直接抛异常，属无效请求
    if (pathname.includes('\0')) {
      return sendJson(res, 400, { error: MSG(reqLang(req)).badPath });
    }
    if (pathname.startsWith('/api/')) {
      try {
        await handleApi(req, res, pathname);
      } catch (e) {
        console.error('[API Error]', e);
        if (!res.headersSent) sendJson(res, 500, { error: MSG(reqLang(req)).serverError });
      }
    } else {
      if (shouldGatePage(req, pathname)) {
        res.writeHead(302, { Location: '/login.html?gate=1' });
        return res.end();
      }
      serveStatic(req, res, pathname);
    }
  } catch (e) {
    // 兜底：任何未预料的异常都只影响当前请求，不拖垮进程
    console.error('[Request Error]', e);
    try {
      if (!res.headersSent) sendJson(res, 500, { error: MSG(reqLang(req)).serverError });
      else res.end();
    } catch { /* 响应已断开，忽略 */ }
  }
});

/* ---------- 进程级兜底与优雅关闭 ---------- */
// 单次请求的异常已在上面捕获；这里接住其余零散异常（如未处理的 Promise），避免 pm2 重启丢掉进行中的生成任务
process.on('uncaughtException', (e) => { console.error('[uncaughtException]', e); });
process.on('unhandledRejection', (e) => { console.error('[unhandledRejection]', e); });

let shuttingDown = false;
/** 优雅关闭：停止接收新连接，等待后台任务；超时任务明确失败并退款。 */
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[shutdown] 收到 ${signal}，停止接收新连接…`);
  const closed = new Promise((resolve) => server.close(resolve));
  const hardTimer = setTimeout(() => {
    interruptRunningJobs('服务停止超时，任务已中断并退回额度');
    server.closeAllConnections?.();
    console.log('[shutdown] 超时，强制退出');
    process.exit(1);
  }, SHUTDOWN_JOB_GRACE_MS + 3000);
  try {
    const drained = await waitForJobsToSettle(SHUTDOWN_JOB_GRACE_MS);
    if (!drained) interruptRunningJobs('服务正在重启，任务已中断并退回额度');
    await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 1500))]);
    server.closeAllConnections?.();
    clearTimeout(hardTimer);
    console.log('[shutdown] 已正常退出');
    process.exit(0);
  } catch (error) {
    clearTimeout(hardTimer);
    interruptRunningJobs('服务关闭失败，任务已中断并退回额度');
    console.error('[shutdown]', error && error.message);
    process.exit(1);
  }
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
if (process.env.SHUTDOWN_TEST_MODE === '1' && typeof process.send === 'function') {
  process.on('message', (message) => {
    if (message === 'shutdown') shutdown('test-ipc');
  });
}

recoverInterruptedJobs();

// 发现页文旅资讯：启动后检查一次，之后每 7 天刷新。缓存写入 data/discovery-news.json。
const DISCOVERY_REFRESH_MS = 7 * 24 * 60 * 60 * 1000;
if (process.env.DISCOVERY_NEWS_AUTO !== '0') {
  const warmTimer = setTimeout(() => {
    discoveryNews.refresh().catch((error) => console.error('[discovery-news]', error && error.message));
  }, 20000);
  warmTimer.unref();
  const discoveryTimer = setInterval(() => {
    discoveryNews.refresh({ force: true }).catch((error) => console.error('[discovery-news]', error && error.message));
  }, DISCOVERY_REFRESH_MS);
  discoveryTimer.unref();
}

const port = Number(process.env.PORT || config.port || 3000);
const host = process.env.HOST || '0.0.0.0';
server.listen(port, host, () => {
  const aiCfg = (config.ai || {});
  console.log('🏡 家游汇 · 家庭旅游推荐已启动');
  console.log(`   ➜ 打开: http://localhost:${port}`);
  console.log(`   ➜ AI: ${aiCfg.apiKey ? '已配置 (' + (aiCfg.model || '') + ')' : '未配置 Key → 使用内置规则引擎（页面右上角可填写）'}`);
  console.log(`   ➜ 数据源: ${((config.collector || {}).enabled || []).join(', ')}`);
});

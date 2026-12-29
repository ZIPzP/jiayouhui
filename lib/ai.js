'use strict';
/**
 * AI 客户端：兼容 OpenAI Chat Completions 接口（DeepSeek / OpenAI / 通义 / Moonshot 等）
 *
 * Key 来源优先级（安全设计）：
 *   1. 环境变量 AI_API_KEY
 *   2. config.local.json 中的 ai.apiKey（服务端内置 Key，已 .gitignore，不入 git）
 *   3. config.json 中的 ai.apiKey
 *   4. 浏览器传入的 apiKey（仅在前三者都为空时使用，存于 localStorage）
 * 当服务端已内置 Key 时，浏览器 Key 会被忽略——确保 Key 只属于你、只在服务器上。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');
const http = require('http');
const https = require('https');

const CFG = path.join(__dirname, '..', 'config.json');
const CFG_LOCAL = path.join(__dirname, '..', 'config.local.json');
const TOKEN_CLIENT_RE = /^[A-Za-z0-9_-]{16,80}$/;

/* 配置读盘缓存：loadConfig() 在请求链路上会被调用 5-10 次，每次都同步读 2 个文件很浪费。
 * 按 mtime + size 失效，因此手工改配置文件后无需重启即可生效。 */
const cfgCache = new Map();
/** 读取 JSON 配置文件（按 mtime + size 缓存，改配置免重启生效） */
function readJson(file) {
  let st;
  try { st = fs.statSync(file); } catch { cfgCache.delete(file); return null; }
  const hit = cfgCache.get(file);
  if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.data;
  let data = null;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { data = null; }
  cfgCache.set(file, { mtime: st.mtimeMs, size: st.size, data });
  return data;
}
/** 写配置后主动失效缓存（同一毫秒内写入时 mtime 可能不变） */
function invalidateConfig() { cfgCache.delete(CFG); cfgCache.delete(CFG_LOCAL); }

/** 合并 config.json 与 config.local.json（后者覆盖前者，且不入 git） */
function loadConfig() {
  const base = readJson(CFG) || {};
  const local = readJson(CFG_LOCAL) || {};
  return {
    ...base,
    ...local,
    ai: { ...(base.ai || {}), ...(local.ai || {}) },
    map: { ...(base.map || {}), ...(local.map || {}) },
    collector: { ...(base.collector || {}), ...(local.collector || {}) },
    travelSearch: { ...(base.travelSearch || {}), ...(local.travelSearch || {}) },
    access: { ...(base.access || {}), ...(local.access || {}) }
  };
}

/** 安全：限制浏览器传入的 AI baseUrl，避免把服务端当作内网探测跳板。 */
function isPrivateHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h === '0.0.0.0') return true;
  // IPv4-mapped IPv6（::ffff:127.0.0.1 / ::ffff:7f00:1）等价于对应 IPv4 地址
  const mapped = mappedIPv4(h);
  if (mapped) return isPrivateHost(mapped);
  if (h.includes(':')) return h === '::1' || /^f[cd]/.test(h) || /^fe80:/.test(h);
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
  const m = h.match(/^172\.(\d+)\./);
  return !!m && Number(m[1]) >= 16 && Number(m[1]) <= 31;
}
/** ::ffff:a.b.c.d 或 ::ffff:xxxx:yyyy → 点分 IPv4；非映射地址返回 '' */
function mappedIPv4(h) {
  const s = String(h || '').toLowerCase();
  const dotted = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return dotted[1];
  const hex = s.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (!hex) return '';
  const hi = parseInt(hex[1], 16);
  const lo = parseInt(hex[2], 16);
  return [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
}
/** 内网/保留网段黑名单（DNS 解析后校验，防御 DNS rebinding 与「解析到内网的域名」） */
let privateBlockList = null;
/** 构造内网/保留网段黑名单（IPv4 + IPv6），用于出口地址校验 */
function blockList() {
  if (privateBlockList) return privateBlockList;
  const list = new net.BlockList();
  const v4 = ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16', '198.18.0.0/15', '224.0.0.0/4'];
  const v6 = ['::/128', '::1/128', 'fc00::/7', 'fe80::/10'];
  v4.forEach((c) => { const [a, p] = c.split('/'); list.addSubnet(a, Number(p), 'ipv4'); });
  v6.forEach((c) => { const [a, p] = c.split('/'); list.addSubnet(a, Number(p), 'ipv6'); });
  privateBlockList = list;
  return list;
}
/** 校验目标主机解析结果全部是公网地址；浏览器自定义接口在发请求前必须过这一关 */
async function assertPublicHost(hostname, lookup = dns.lookup) {
  const h = String(hostname || '').replace(/^\[|\]$/g, '');
  if (!h) throw new Error('empty host');
  let addrs;
  if (net.isIP(h)) addrs = [{ address: h, family: net.isIPv6(h) ? 6 : 4 }];
  else addrs = await lookup(h, { all: true, verbatim: true });
  if (!addrs || !addrs.length) throw new Error('host not resolvable');
  const list = blockList();
  for (const item of addrs) {
    let addr = String(item.address || '');
    let family = item.family;
    const mapped = mappedIPv4(addr);
    if (mapped) { addr = mapped; family = 4; }
    if (list.check(addr, family === 6 ? 'ipv6' : 'ipv4')) throw new Error('private address not allowed');
  }
  return { address: String(addrs[0].address), family: Number(addrs[0].family) || 4 };
}
/** 校验浏览器传入的 AI 接口地址，阻断内网探测（SSRF 防护第一层） */
function safeBrowserBaseUrl(raw, allowPrivate) {
  const value = String(raw || '').trim();
  if (!value) return '';
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    if (!allowPrivate && (u.protocol !== 'https:' || isPrivateHost(u.hostname))) return '';
    return u.toString().replace(/\/+$/, '');
  } catch { return ''; }
}

/** 解析本次调用要用的模型、Key、接口地址与语言（服务端 Key 优先，浏览器 Key 兜底） */
function getSettings(overrides = {}) {
  const cfg = loadConfig().ai || {};
  const serverKey = process.env.AI_API_KEY || cfg.apiKey || '';
  // 安全：服务端 Key 仅在持有有效「邀请码解锁令牌」时可用；否则只能用浏览器自带 Key
  const canUseServer = serverKey && verifyAiToken(overrides.aiToken || '', overrides.clientId || '');
  let apiKey, keySource;
  if (canUseServer) { apiKey = serverKey; keySource = 'server'; }
  else if (overrides.apiKey) { apiKey = overrides.apiKey; keySource = 'browser'; }
  else { apiKey = ''; keySource = 'none'; }
  // 用服务端 Key 时必须配套服务端的接口地址与模型：浏览器里可能残留别的服务商预设（如阿里云地址），
  // 否则会把服务端 Key 发到错误的服务商（DeepSeek Key 发到阿里云 → 401 invalid_api_key）
  const serverBaseUrl = (process.env.AI_BASE_URL || cfg.baseUrl || 'https://api.deepseek.com/v1').replace(/\/+$/, '');
  const serverModel = process.env.AI_MODEL || cfg.model || 'deepseek-flash';
  const allowPrivateBaseUrl = process.env.AI_ALLOW_PRIVATE_BASE_URL === '1' || cfg.allowPrivateBaseUrl === true;
  const browserBaseUrl = overrides.baseUrl ? safeBrowserBaseUrl(overrides.baseUrl, allowPrivateBaseUrl) : '';
  const baseUrl = keySource === 'server'
    ? serverBaseUrl
    : (overrides.baseUrl ? browserBaseUrl : (process.env.AI_BASE_URL || cfg.baseUrl || 'https://api.deepseek.com/v1').replace(/\/+$/, ''));
  const model = keySource === 'server'
    ? serverModel
    : (overrides.model || process.env.AI_MODEL || cfg.model || 'deepseek-flash');
  return {
    apiKey, keySource, baseUrl, model,
    lang: overrides.lang === 'en' ? 'en' : 'zh',
    temperature: overrides.temperature ?? cfg.temperature ?? 0.7,
    allowPrivateBaseUrl
  };
}

// 邀请码解锁默认有效期 365 天；可在 config 的 ai.tokenTtlDays 调整。
// 换邀请码会因 HMAC 密钥变化使全部旧令牌失效；改 ai.tokenVersion 可单独吊销全部令牌。
const AI_TOKEN_TTL_DAYS_DEFAULT = 365;
/** 读取邀请令牌的有效期与版本号（改版本号可一次性吊销全部令牌） */
function aiTokenCfg() {
  const cfg = loadConfig().ai || {};
  const days = Number(cfg.tokenTtlDays);
  const version = Number(cfg.tokenVersion);
  return {
    ttlMs: (Number.isFinite(days) && days > 0 ? days : AI_TOKEN_TTL_DAYS_DEFAULT) * 86400000,
    version: Number.isFinite(version) ? version : 1
  };
}
/** 服务端邀请码（仅服务器持有：config.local.json 的 ai.inviteCode，不入 git） */
function getInviteCode() { return String(process.env.AI_INVITE_CODE || (loadConfig().ai || {}).inviteCode || '').trim(); }
/** 是否配置了服务端邀请码 */
function hasInvite() { return !!getInviteCode(); }
/** 常量时间比对邀请码，避免计时侧信道 */
function verifyInvite(input) {
  const code = getInviteCode();
  if (!code || !input) return false;
  const a = Buffer.from(String(input).trim());
  const b = Buffer.from(code);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
/** 用邀请码派生 HMAC 密钥签发设备令牌（只下发给浏览器，服务端 Key 不下发） */
function signAiToken(clientId = '', accountId = '') {
  const cfg = aiTokenCfg();
  const subject = String(clientId || '').trim();
  if (!TOKEN_CLIENT_RE.test(subject)) throw new Error('valid client id is required');
  const claim = { exp: Date.now() + cfg.ttlMs, v: cfg.version };
  claim.sub = subject;
  const acct = String(accountId || '').trim();
  // 账户令牌额外带 acct：额度记到账户，而不是设备；旧设备令牌没有 acct，行为不变
  if (acct) {
    if (!TOKEN_CLIENT_RE.test(acct)) throw new Error('valid account id is required');
    claim.acct = acct;
  }
  const payload = Buffer.from(JSON.stringify(claim)).toString('base64url');
  const sig = crypto.createHmac('sha256', getInviteCode()).update(payload).digest('base64url');
  return payload + '.' + sig;
}
/** 解析邀请令牌内容（不做签名校验，仅取字段；校验见 verifyAiToken） */
function readAiToken(token) {
  const code = getInviteCode();
  if (!code || !token) return null;
  const parts = String(token).split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expect = crypto.createHmac('sha256', code).update(payload).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return typeof data.exp === 'number' && data.exp > Date.now() && Number(data.v || 1) === aiTokenCfg().version
      ? data
      : null;
  } catch { return null; }
}
/** 校验邀请令牌的签名、有效期与版本 */
function verifyAiToken(token, expectedClientId = '') {
  const data = readAiToken(token);
  if (!data) return false;
  const expected = String(expectedClientId || '').trim();
  return TOKEN_CLIENT_RE.test(expected) && TOKEN_CLIENT_RE.test(String(data.sub || '')) && data.sub === expected;
}
/** 服务端是否配置了模型 Key（不返回 Key 本身） */
function hasServerKey() {
  return Boolean(process.env.AI_API_KEY || (loadConfig().ai || {}).apiKey);
}

/** 保存/清除服务端高德地图配置（写入 config.local.json，该文件不入 git）
 *  注意：保留 map.gate（按需开关）设置，避免更新/清除 Key 时把开关配置覆盖掉。
 */
function saveMapConfig(amapJsKey, amapSecurityCode) {
  const existing = readJson(CFG_LOCAL) || {};
  const key = String(amapJsKey || '').trim();
  const code = String(amapSecurityCode || '').trim();
  const prevGate = existing.map && existing.map.gate;
  if (!key && !code) {
    if (prevGate) existing.map = { provider: 'amap', amapJsKey: '', amapSecurityCode: '', gate: prevGate };
    else delete existing.map;
  } else {
    existing.map = { ...(existing.map || {}), provider: 'amap', amapJsKey: key, amapSecurityCode: code };
  }
  if (!Object.keys(existing).length) {
    try { fs.unlinkSync(CFG_LOCAL); } catch { /* ignore */ }
    invalidateConfig();
    return;
  }
  fs.writeFileSync(CFG_LOCAL, JSON.stringify(existing, null, 2), 'utf8');
  try { fs.chmodSync(CFG_LOCAL, 0o600); } catch { /* 权限收紧失败可忽略 */ }
  invalidateConfig();
}

/** 保存高德地图按需开关模式（auto / on / off）到 config.local.json，保留 Key 与空闲分钟数 */
function saveMapGate(mode) {
  const m = String(mode || '').trim().toLowerCase();
  if (!['auto', 'on', 'off'].includes(m)) throw new Error('开关模式只能是 auto / on / off');
  const existing = readJson(CFG_LOCAL) || {};
  const map = { ...(existing.map || {}) };
  const gate = map.gate && typeof map.gate === 'object' ? { ...map.gate } : {};
  gate.mode = m;
  if (gate.idleMinutes === undefined) gate.idleMinutes = 30;
  map.gate = gate;
  existing.map = map;
  fs.writeFileSync(CFG_LOCAL, JSON.stringify(existing, null, 2), 'utf8');
  try { fs.chmodSync(CFG_LOCAL, 0o600); } catch { /* 权限收紧失败可忽略 */ }
  invalidateConfig();
}

/** 保存/清除服务端内置 Key（写入 config.local.json，该文件已被 .gitignore 排除） */
function saveServerKey(apiKey) {
  const existing = readJson(CFG_LOCAL) || {};
  const ai = { ...(existing.ai || {}) };
  if (apiKey) ai.apiKey = String(apiKey).trim();
  else delete ai.apiKey;
  const next = { ...existing, ai };
  if (!Object.keys(ai).length) delete next.ai;
  if (!Object.keys(next).length) {
    try { fs.unlinkSync(CFG_LOCAL); } catch { /* ignore */ }
    invalidateConfig();
    return;
  }
  fs.writeFileSync(CFG_LOCAL, JSON.stringify(next, null, 2), 'utf8');
  try { fs.chmodSync(CFG_LOCAL, 0o600); } catch { /* 权限收紧失败可忽略 */ }
  invalidateConfig();
}

/* ---------- 上游 AI 并发闸门 ----------
 * 服务器只有 2 核，若 20 个任务同时打模型，每个请求都会变慢、还容易一起超时。
 * 这里做一个进程内信号量：同时在飞的上游请求不超过 N 个，其余排队；
 * 排队过长直接拒绝，避免用户无限等待。
 */
const AI_MAX_CONCURRENT = Math.max(1, Number(process.env.AI_MAX_CONCURRENT || 3));
const AI_MAX_QUEUE = Math.max(1, Number(process.env.AI_MAX_QUEUE || 40));
let aiActive = 0;
const aiWaiters = [];
/** 获取一个上游并发名额，超限排队，队列也满则直接拒绝 */
function acquireSlot() {
  if (aiActive < AI_MAX_CONCURRENT) { aiActive++; return Promise.resolve(); }
  if (aiWaiters.length >= AI_MAX_QUEUE) return Promise.reject(new Error('busy'));
  return new Promise((resolve) => aiWaiters.push(resolve));
}
/** 归还并发名额并唤醒排队请求 */
function releaseSlot() {
  const next = aiWaiters.shift();
  if (next) next();
  else if (aiActive > 0) aiActive--;
}

/** 判断当前接口是否为 DeepSeek，用于按厂商调整参数与错误提示 */
function isDeepSeek(settings) {
  try {
    const host = new URL(settings.baseUrl || '').hostname.toLowerCase();
    return host === 'deepseek.com' || host.endsWith('.deepseek.com') || host === 'api.deepseek.com';
  } catch {
    return false;
  }
}

/** 组合超时信号与外部取消信号，保证请求可被主动中断 */
function requestSignal(externalSignal, timeoutMs) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error('timeout')), Number(timeoutMs || process.env.AI_TIMEOUT_MS || 120000));
  timeout.unref?.();
  const onAbort = () => controller.abort(externalSignal.reason || new Error('aborted'));
  if (externalSignal) {
    if (externalSignal.aborted) onAbort();
    else externalSignal.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timeout);
      if (externalSignal) externalSignal.removeEventListener('abort', onAbort);
    }
  };
}

/** 把上游错误响应整理成对外文案（不泄漏内部地址与原始报文） */
async function apiError(settings, resp) {
  const en = settings.lang === 'en';
  const text = await resp.text().catch(() => '');
  const host = (() => { try { return new URL(settings.baseUrl).host; } catch { return settings.baseUrl; } })();
  const hint = resp.status === 401
    ? (en
      ? ` (requested host: ${host} | key source: ${settings.keySource === 'server' ? 'server' : 'browser'}; make sure the key and base URL belong to the same provider)`
      : `（实际请求地址：${host}｜Key 来源：${settings.keySource === 'server' ? '服务端内置' : '浏览器设置'}；请到 AI 设置里核对 Key 与接口地址是否为同一服务商）`)
    : '';
  return new Error(`${en ? 'AI API error' : 'AI 接口错误'} ${resp.status}: ${String(text).slice(0, 300)}${hint}`);
}

/** 在并发闸门内执行一次上游调用，结束时必定归还名额 */
async function withAiSlot(settings, fn) {
  try {
    await acquireSlot();
  } catch {
    throw new Error(settings.lang === 'en'
      ? 'The AI service is busy — please try again shortly'
      : '当前使用 AI 的用户较多，请稍后再试');
  }
  try {
    return await fn();
  } finally {
    releaseSlot();
  }
}

/** 组装 /chat/completions 请求体（含 json_object、tools、stream 等可选参数） */
function buildBody(settings, messages, options = {}) {
  const {
    temperature,
    jsonMode = true,
    tools,
    toolChoice,
    maxTokens,
    thinking,
    stream = false
  } = options;
  const body = {
    model: settings.model,
    messages,
    temperature: temperature ?? settings.temperature ?? 0.7,
    max_tokens: Number(maxTokens || process.env.AI_MAX_TOKENS || 8000)
  };
  if (jsonMode) body.response_format = { type: 'json_object' };
  if (Array.isArray(tools) && tools.length) {
    body.tools = tools;
    if (toolChoice) body.tool_choice = toolChoice;
  }
  if (stream) {
    body.stream = true;
  }
  if (isDeepSeek(settings) && thinking) body.thinking = { type: thinking };
  return body;
}

/** 上游请求前的安全准备（接口地址校验、鉴权头、超时信号） */
function pinnedLookup(address, family) {
  const addr = String(address || '');
  const fam = Number(family) || (net.isIPv6(addr) ? 6 : 4);
  return (_hostname, options, callback) => {
    if (options && options.all) callback(null, [{ address: addr, family: fam }]);
    else callback(null, addr, fam);
  };
}

/** 校验浏览器自定义端点，并返回实际请求 URL 与绑定到已验证 IP 的 lookup。 */
async function prepareFetch(settings, lookup = dns.lookup) {
  const en = settings.lang === 'en';
  if (!settings.baseUrl) throw new Error(en ? 'Invalid or disallowed AI API URL' : 'AI 接口地址无效或不被允许');
  const url = new URL(`${settings.baseUrl}/chat/completions`);
  let pinned = null;
  // 浏览器自定义接口：DNS 只解析一次，并把实际连接绑定到这次验证过的地址，防 DNS rebinding。
  if (settings.keySource !== 'server' && !settings.allowPrivateBaseUrl) {
    try {
      const resolved = await assertPublicHost(url.hostname, lookup);
      pinned = pinnedLookup(resolved.address, resolved.family);
    } catch {
      throw new Error(en
        ? 'The AI endpoint must resolve to a public host (private addresses are not allowed)'
        : 'AI 接口地址必须指向公网主机（不允许内网地址）');
    }
  }
  return { url, lookup: pinned };
}

/** 上游请求封装：不跟随重定向，并允许 HTTP/HTTPS 自定义连接 lookup。 */
function upstreamRequest(target, options = {}) {
  const url = target.url;
  const transport = url.protocol === 'https:' ? https : http;
  const body = options.body == null ? '' : String(options.body);
  const headers = { ...(options.headers || {}) };
  if (body) headers['Content-Length'] = Buffer.byteLength(body);
  return new Promise((resolve, reject) => {
    let settled = false;
    let cleaned = false;
    let request;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (options.signal) options.signal.removeEventListener('abort', onAbort);
    };
    const finish = (fn, value, cleanupNow = true) => {
      if (settled) return;
      settled = true;
      if (cleanupNow) cleanup();
      fn(value);
    };
    const onAbort = () => {
      const error = options.signal.reason instanceof Error ? options.signal.reason : new Error('aborted');
      request?.destroy(error);
      finish(reject, error);
    };
    const requestOptions = {
      protocol: url.protocol,
      hostname: url.hostname.replace(/^\[|\]$/g, ''),
      port: url.port || undefined,
      path: url.pathname + url.search,
      method: options.method || 'GET',
      headers
    };
    if (target.lookup) requestOptions.lookup = target.lookup;
    if (url.protocol === 'https:' && !net.isIP(requestOptions.hostname)) requestOptions.servername = requestOptions.hostname;
    request = transport.request(requestOptions, (res) => {
      res.once('end', cleanup);
      res.once('close', cleanup);
      if (res.statusCode >= 300 && res.statusCode < 400) {
        res.resume();
        finish(reject, new Error('AI endpoint redirect is not allowed'));
        return;
      }
      let textPromise = null;
      const text = () => {
        if (!textPromise) {
          textPromise = new Promise((resolveText, rejectText) => {
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => resolveText(Buffer.concat(chunks).toString('utf8')));
            res.on('error', rejectText);
          });
        }
        return textPromise;
      };
      finish(resolve, {
        ok: res.statusCode >= 200 && res.statusCode < 300,
        status: res.statusCode,
        headers: res.headers,
        body: res,
        text,
        json: async () => JSON.parse(await text())
      }, false);
    });
    request.on('error', (error) => finish(reject, error));
    if (options.signal) {
      if (options.signal.aborted) return onAbort();
      options.signal.addEventListener('abort', onAbort, { once: true });
    }
    if (body) request.write(body);
    request.end();
  });
}

/** 调用模型并返回原始响应，供需要读取 tool_calls / 流式内容的上层使用 */
async function chatRaw(settings, messages, options = {}) {
  const target = await prepareFetch(settings, options.dnsLookup);
  const body = buildBody(settings, messages, options);
  return withAiSlot(settings, async () => {
    const reqSignal = requestSignal(options.signal, options.timeoutMs);
    try {
      const resp = await upstreamRequest(target, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${settings.apiKey}`
        },
        body: JSON.stringify(body),
        signal: reqSignal.signal
      });
      if (!resp.ok) throw await apiError(settings, resp);
      const data = await resp.json();
      const choice = data && data.choices && data.choices[0];
      const message = (choice && choice.message) || {};
      return {
        data,
        message,
        content: message.content || '',
        reasoning: message.reasoning_content || '',
        finishReason: choice && choice.finish_reason,
        usage: data && data.usage
      };
    } finally {
      reqSignal.cleanup();
    }
  });
}

/** 调用 chat/completions，返回 assistant 的纯文本内容 */
async function chat(settings, messages, options = {}) {
  const result = await chatRaw(settings, messages, options);
  return result.content;
}

/**
 * 解析上游 OpenAI 兼容 SSE。只在对话场景使用，结构化行程继续走后台 JSON 任务。
 */
async function chatStream(settings, messages, options = {}) {
  const target = await prepareFetch(settings, options.dnsLookup);
  const body = buildBody(settings, messages, { ...options, jsonMode: false, stream: true, thinking: options.thinking || 'enabled' });
  return withAiSlot(settings, async () => {
    const reqSignal = requestSignal(options.signal, options.timeoutMs);
    let resp;
    try {
      resp = await upstreamRequest(target, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${settings.apiKey}`
        },
        body: JSON.stringify(body),
        signal: reqSignal.signal
      });
    } catch (e) {
      reqSignal.cleanup();
      throw e;
    }
    if (!resp.ok) {
      reqSignal.cleanup();
      throw await apiError(settings, resp);
    }

    const onDelta = typeof options.onDelta === 'function' ? options.onDelta : () => {};
    const onReasoning = typeof options.onReasoning === 'function' ? options.onReasoning : () => {};
    const decoder = new TextDecoder();
    let buffer = '';
    let full = '';
    let reasoning = '';
    try {
      for await (const chunk of resp.body) {
        buffer += decoder.decode(chunk, { stream: true });
        buffer = buffer.replace(/\r\n/g, '\n');
        let split;
        while ((split = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, split);
          buffer = buffer.slice(split + 2);
          for (const line of block.split('\n')) {
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === '[DONE]') continue;
            let item;
            try { item = JSON.parse(payload); } catch { continue; }
            const delta = item && item.choices && item.choices[0] && item.choices[0].delta;
            if (!delta) continue;
            if (delta.reasoning_content) {
              reasoning += delta.reasoning_content;
              onReasoning(delta.reasoning_content);
            }
            if (delta.content) {
              full += delta.content;
              onDelta(delta.content);
            }
          }
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        const payload = buffer.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).join('\n');
        if (payload && payload !== '[DONE]') {
          try {
            const item = JSON.parse(payload);
            const delta = item && item.choices && item.choices[0] && item.choices[0].delta;
            if (delta && delta.reasoning_content) {
              reasoning += delta.reasoning_content;
              onReasoning(delta.reasoning_content);
            }
            if (delta && delta.content) {
              full += delta.content;
              onDelta(delta.content);
            }
          } catch { /* incomplete tail */ }
        }
      }
    } finally {
      reqSignal.cleanup();
    }
    return { content: full, reasoning };
  });
}

/** 英文站点：要求模型用英文输出内容（JSON 键名不变，只换内容语言） */
function langDirective(overrides) {
  return String((overrides || {}).lang || 'zh') === 'en'
    ? '\n\n【OUTPUT LANGUAGE / 输出语言】Write ALL text values in natural, friendly English suitable for international visitors travelling in China (keep every JSON key exactly as specified). Use English place names (e.g. "Beijing", "West Lake", "Terracotta Army") and write dates as "Feb 10 (Wed)". Do NOT output any Chinese characters.'
    : '';
}
/** 从模型返回文本中稳健地提取 JSON */
function extractJson(text) {
  if (!text) return null;
  let candidate = String(text).trim();
  const fence = candidate.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) candidate = fence[1].trim();
  try { return JSON.parse(candidate); } catch { /* continue */ }
  try {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(candidate.slice(start, end + 1));
  } catch { /* continue */ }
  return null;
}

module.exports = {
  loadConfig, getSettings, hasServerKey, saveServerKey, saveMapConfig, saveMapGate, chat, chatRaw, chatStream, extractJson, langDirective,
  getInviteCode, hasInvite, verifyInvite, signAiToken, readAiToken, verifyAiToken,
  // 配置读盘缓存：其它 lib 模块复用同一份实现，改配置后无需重启即可生效
  readConfigFile: readJson, invalidateConfig,
  // 安全工具函数：导出以便单元测试覆盖（内网地址判定 / DNS 解析校验）
  isPrivateHost, mappedIPv4, assertPublicHost, pinnedLookup, isDeepSeek
};

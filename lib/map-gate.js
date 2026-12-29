'use strict';
/**
 * 高德地图接口“按需开启”闸门（零依赖、纯内存）。
 *
 * 背景：高德提示 Key 调用量/K 值偏高，希望暂时停用接口。产品要求：
 *   - 平时关闭，不向任何人下发高德 Key；
 *   - 有人打开网站/地图页时自动开启；
 *   - 无人使用 30 分钟后自动关闭；
 *   - 保留手动总开关（auto / on / off），方便高德要求紧急停用时立即关闭。
 *
 * 工作方式：
 *   1. 浏览器打开网站任意页面时，前端心跳 POST /api/map/activity 领取一个
 *      HttpOnly 的访问凭证（cookie jyh_map_sid），并在页面可见期间每分钟续期；
 *   2. GET /api/map/config 只有在 mode=auto 且客户端持有未过期凭证时才返回
 *      高德 Key 与安全密钥；否则返回 enabled:false + reason，不携带任何密钥；
 *   3. 所有凭证在 idleMinutes（默认 30 分钟）无心跳后自动失效——没人用就自动关。
 *
 * 边界（必须如实告知使用者）：
 *   - 只控制“是否下发 Key / 新客户端能否加载高德 SDK”，无法让已经加载到
 *     浏览器里的高德 JS SDK 失效，也不能减少真实用户打开地图时产生的调用量；
 *   - 如果 K 值高是 Key 被泄露/盗用，必须到高德控制台轮换 Key、配置域名白名单，
 *     必要时再配合服务端代理或限流。
 */
const crypto = require('crypto');

/** 前端访问凭证的 Cookie 名 */
const COOKIE_NAME = 'jyh_map_sid';
/** 凭证格式：16 字节随机数的 hex（32 位） */
const SID_RE = /^[a-f0-9]{32}$/;
const MODES = ['auto', 'on', 'off'];
const DEFAULT_IDLE_MINUTES = 30;
const MAX_IDLE_MINUTES = 24 * 60;          // 上限 24 小时，避免配置成无限期
const MIN_IDLE_MINUTES = 0.01;             // 下限 0.6 秒，仅用于自动化测试
const MAX_SESSIONS = 20000;                // 内存凭证上限，防恶意刷爆内存

/** 归一化开关模式：非法值回退 auto（最安全的默认） */
function normalizeMode(value) {
  const mode = String(value == null ? '' : value).trim().toLowerCase();
  return MODES.includes(mode) ? mode : 'auto';
}

/** 归一化空闲分钟数：非法值回退 30 分钟，范围 0.01 ~ 1440 */
function normalizeIdleMinutes(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_IDLE_MINUTES;
  return Math.min(MAX_IDLE_MINUTES, Math.max(MIN_IDLE_MINUTES, n));
}

/**
 * 解析闸门配置：环境变量优先于 config.map.gate。
 * @param {object} mapCfg config.map
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{mode:'auto'|'on'|'off', idleMinutes:number, idleMs:number}}
 */
function resolveSettings(mapCfg, env = process.env) {
  const gate = mapCfg && typeof mapCfg === 'object' && mapCfg.gate && typeof mapCfg.gate === 'object' ? mapCfg.gate : {};
  const envMode = env ? env.AMAP_GATE_MODE : '';
  const envIdle = env ? env.AMAP_GATE_IDLE_MINUTES : '';
  const mode = normalizeMode(envMode != null && String(envMode).trim() !== '' ? envMode : gate.mode);
  const idleMinutes = normalizeIdleMinutes(envIdle != null && String(envIdle).trim() !== '' ? envIdle : gate.idleMinutes);
  return { mode, idleMinutes, idleMs: Math.round(idleMinutes * 60 * 1000) };
}

/** 解析请求的 Cookie 头为对象（同名 Cookie 取第一个） */
function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i < 0) return;
    const key = part.slice(0, i).trim();
    if (!key || key in out) return;
    const raw = part.slice(i + 1).trim();
    try { out[key] = decodeURIComponent(raw); } catch { out[key] = raw; }
  });
  return out;
}

/**
 * 创建内存凭证表：sid -> 最近一次心跳时间（毫秒）。
 * 用 Map 插入顺序做简单的容量淘汰；每次 touch 会删旧再插，保持活跃凭证在后。
 * @param {{now?: () => number, maxSessions?: number}} [options]
 */
function createGate({ now = () => Date.now(), maxSessions = MAX_SESSIONS } = {}) {
  const sessions = new Map();
  /**
   * 记录一次心跳：只有“已存在且未过期”的凭证才续期，否则一律发新凭证。
   * 不续期未知/过期/伪造的 sid，避免会话固定；过期凭证按当前 idleMs 判断。
   */
  function touch(sid, idleMs) {
    const at = now();
    const provided = String(sid || '');
    const seen = SID_RE.test(provided) ? sessions.get(provided) : undefined;
    const reusable = seen !== undefined && (idleMs === undefined || at - seen <= idleMs);
    const token = reusable ? provided : crypto.randomBytes(16).toString('hex');
    if (sessions.has(token)) sessions.delete(token);
    sessions.set(token, at);
    while (sessions.size > maxSessions) {
      const oldest = sessions.keys().next().value;
      if (oldest === undefined) break;
      sessions.delete(oldest);
    }
    return { token, lastSeen: at };
  }
  /** 读取凭证：不存在或超过 idleMs 未心跳则返回 null（过期即删除） */
  function lease(sid, idleMs = DEFAULT_IDLE_MINUTES * 60 * 1000) {
    const token = String(sid || '');
    if (!SID_RE.test(token)) return null;
    const seen = sessions.get(token);
    if (seen === undefined) return null;
    if (now() - seen > idleMs) {
      sessions.delete(token);
      return null;
    }
    return { sid: token, lastSeen: seen, openUntil: seen + idleMs };
  }
  /** 清理超过 maxAgeMs 未心跳的凭证（实际过期由 lease 按当前 idleMs 判断，这里只防内存增长） */
  function sweepOlderThan(maxAgeMs) {
    const cutoff = now() - Math.max(0, Number(maxAgeMs) || 0);
    let removed = 0;
    for (const [sid, seen] of sessions) {
      if (seen <= cutoff) { sessions.delete(sid); removed++; }
    }
    return removed;
  }
  return { touch, lease, sweepOlderThan, count: () => sessions.size };
}

/** 生成 Set-Cookie 头：HttpOnly + SameSite=Lax，HTTPS 下追加 Secure */
function sessionCookie(token, { maxAgeSeconds, secure = false } = {}) {
  const parts = [
    COOKIE_NAME + '=' + token,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=' + Math.max(1, Math.floor(Number(maxAgeSeconds) || 0))
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

/**
 * 计算 GET /api/map/config 的响应（纯函数，便于单测）。
 * 关闭/未配置时不携带 key 与 securityCode。
 * @param {{mode:string, idleMinutes:number, key:string, securityCode:string, lease:({openUntil:number}|null), now?:number}} p
 */
function configResponse({ mode, idleMinutes, key, securityCode, lease }) {
  const openUntil = lease ? new Date(lease.openUntil).toISOString() : null;
  if (!key) {
    return { provider: 'amap', enabled: false, reason: 'not_configured', gate: { mode, idleMinutes, openUntil: null } };
  }
  if (mode === 'off') {
    return { provider: 'amap', enabled: false, reason: 'closed', gate: { mode, idleMinutes, openUntil: null } };
  }
  if (mode === 'on') {
    return { provider: 'amap', enabled: true, key, securityCode, gate: { mode, idleMinutes, openUntil: null } };
  }
  // auto：必须持有未过期的访问凭证，否则视为无人使用（idle），不下发 Key
  if (!lease) {
    return { provider: 'amap', enabled: false, reason: 'idle', gate: { mode, idleMinutes, openUntil: null } };
  }
  return { provider: 'amap', enabled: true, key, securityCode, gate: { mode, idleMinutes, openUntil } };
}

module.exports = {
  COOKIE_NAME,
  MODES,
  DEFAULT_IDLE_MINUTES,
  MAX_IDLE_MINUTES,
  normalizeMode,
  normalizeIdleMinutes,
  resolveSettings,
  parseCookies,
  createGate,
  sessionCookie,
  configResponse
};

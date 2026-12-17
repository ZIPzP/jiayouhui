'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { loadConfig } = require('./ai');

const DEFAULT_FILE = path.join(__dirname, '..', 'tmp', 'ai-credits.json');
const ACCOUNT_RE = /^[A-Za-z0-9_-]{16,80}$/;
const ORDER_RE = /^[A-Za-z0-9_.:-]{8,120}$/;
const CHARGE_RE = /^ch_[A-Za-z0-9_-]{8,80}$/;
const GRANT_RE = /^gr_[A-Za-z0-9_-]{8,120}$/;

function boundedInt(value, fallback, min, max) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

/** 把 billing.credits 配置规范化；0 是有效值，不能按 falsy 覆盖成默认值 */
function normalizeSettings(raw = {}) {
  const costs = raw.costs && typeof raw.costs === 'object' ? raw.costs : {};
  return {
    enabled: raw.enabled !== false,
    initialCredits: boundedInt(raw.initialCredits, 15, 0, 1000),
    lowBalanceThreshold: boundedInt(raw.lowBalanceThreshold, 5, 0, 100),
    costs: {
      plan: boundedInt(costs.plan, 3, 1, 100),
      revision: boundedInt(costs.revision, 1, 1, 100),
      chat: boundedInt(costs.chat, 1, 1, 100),
      vision: boundedInt(costs.vision, 1, 1, 100),
      packing: boundedInt(costs.packing, 1, 1, 100),
      guide: boundedInt(costs.guide, 1, 1, 100)
    }
  };
}

/** 读取 AI 额度与定价配置（单价、初始赠送等） */
function settings() {
  const raw = (loadConfig().billing || {}).credits || {};
  return normalizeSettings(raw);
}

/** 额度账本文件路径 */
function ledgerFile() {
  return process.env.AI_CREDIT_FILE || DEFAULT_FILE;
}

/** 读取额度账本（损坏或缺失时返回空账本，不影响调用） */
function readLedger() {
  const file = ledgerFile();
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || !parsed.accounts || typeof parsed.accounts !== 'object') {
      throw new Error('invalid credit ledger');
    }
    if (!parsed.orders || typeof parsed.orders !== 'object') parsed.orders = {};
    if (!parsed.charges || typeof parsed.charges !== 'object') parsed.charges = {};
    if (!parsed.grants || typeof parsed.grants !== 'object') parsed.grants = {};
    // 兼容旧账本：把每账户保留的订单号迁移到全局订单表，旧订单仍参与幂等判断。
    for (const [account, record] of Object.entries(parsed.accounts)) {
      if (!Array.isArray(record.orders)) record.orders = [];
      for (const order of record.orders) {
        if (!parsed.orders[order]) parsed.orders[order] = { accountKey: account, migrated: true };
      }
    }
    return parsed;
  } catch (error) {
    if (error && error.code === 'ENOENT') return { version: 2, accounts: {}, orders: {}, charges: {} };
    throw error;
  }
}

/** 原子写回额度账本并收紧文件权限 */
function writeLedger(data) {
  const file = ledgerFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data), 'utf8');
  fs.renameSync(temp, file);
  try { fs.chmodSync(file, 0o600); } catch { /* Windows / restricted FS */ }
}

/** 把账户标识规范化为账本键（避免空值互相覆盖） */
function accountKey(value) {
  const id = String(value || '').trim();
  if (!id) throw new Error('account id is required');
  if (ACCOUNT_RE.test(id)) return 'c_' + id;
  return 'h_' + crypto.createHash('sha256').update(id).digest('hex');
}

/** 取某账户的账本记录，不存在则按初始赠送额度创建；initial=0 用于邀请码账户 */
function accountRecord(data, accountId, initial = settings().initialCredits) {
  const key = accountKey(accountId);
  const existing = data.accounts[key];
  if (existing && Number.isFinite(existing.credits)) {
    if (!Array.isArray(existing.orders)) existing.orders = [];
    return { key, record: existing };
  }
  const startCredits = Number.isFinite(Number(initial)) ? Math.max(0, Math.trunc(Number(initial))) : settings().initialCredits;
  const record = {
    credits: startCredits,
    spent: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    orders: []
  };
  data.accounts[key] = record;
  return { key, record };
}

/** 对外可见的额度状态（不含内部账本细节） */
function publicStatus(record) {
  const cfg = settings();
  const remaining = Math.max(0, Number(record.credits) || 0);
  return {
    enabled: cfg.enabled,
    credits: remaining,
    spent: Math.max(0, Number(record.spent) || 0),
    lowBalance: remaining <= cfg.lowBalanceThreshold,
    exhausted: remaining <= 0,
    lowBalanceThreshold: cfg.lowBalanceThreshold,
    costs: cfg.costs
  };
}

/** 查询某账户的剩余额度、是否低额与是否耗尽 */
function getStatus(accountId) {
  const data = readLedger();
  const cfg = settings();
  if (!cfg.enabled) return { enabled: false, credits: null, spent: 0, lowBalance: false, exhausted: false, costs: cfg.costs };
  const { record } = accountRecord(data, accountId);
  writeLedger(data);
  return publicStatus(record);
}

/** 按操作扣减额度，余额不足则拒绝 */
function consume(accountId, action, chargeId = '') {
  const cfg = settings();
  if (!cfg.enabled) return { ok: true, charged: false, status: { enabled: false, credits: null, costs: cfg.costs } };
  const cost = cfg.costs[action] || 1;
  const data = readLedger();
  const { key, record } = accountRecord(data, accountId);
  const chargeKey = String(chargeId || '').trim();
  if (chargeKey && !CHARGE_RE.test(chargeKey)) throw new Error('invalid charge id');
  if (chargeKey && data.charges[chargeKey]) {
    const prior = data.charges[chargeKey];
    if (prior.accountKey !== key) throw new Error('charge id belongs to another account');
    return { ok: true, charged: false, duplicate: true, cost: prior.amount, action, status: publicStatus(record) };
  }
  if (record.credits < cost) {
    return {
      ok: false,
      charged: false,
      required: cost,
      action,
      status: publicStatus(record)
    };
  }
  record.credits -= cost;
  record.spent += cost;
  record.updatedAt = Date.now();
  if (chargeKey) data.charges[chargeKey] = { accountKey: key, action, amount: cost, status: 'charged', createdAt: Date.now() };
  writeLedger(data);
  return { ok: true, charged: true, cost, action, status: publicStatus(record) };
}

/** 调用失败时退回已扣额度（保证失败不扣次数） */
function refund(accountId, action, chargeId = '', amount = null) {
  const cfg = settings();
  if (!cfg.enabled) return { ok: true, charged: false };
  const data = readLedger();
  const { key, record } = accountRecord(data, accountId);
  const chargeKey = String(chargeId || '').trim();
  if (chargeKey && !CHARGE_RE.test(chargeKey)) throw new Error('invalid charge id');
  const hasAmount = amount !== undefined && amount !== null && amount !== '';
  let cost = hasAmount && Number.isFinite(Number(amount)) ? Math.max(0, Math.trunc(Number(amount))) : (cfg.costs[action] || 1);
  if (chargeKey) {
    const prior = data.charges[chargeKey];
    if (!prior) return { ok: false, refunded: 0, error: 'charge not found' };
    if (prior.accountKey !== key) throw new Error('charge id belongs to another account');
    if (prior.status === 'refunded') return { ok: true, duplicate: true, refunded: 0, status: publicStatus(record) };
    cost = Number(prior.amount) || cost;
    prior.status = 'refunded';
    prior.refundedAt = Date.now();
  }
  record.credits += cost;
  record.spent = Math.max(0, record.spent - cost);
  record.updatedAt = Date.now();
  writeLedger(data);
  return { ok: true, refunded: cost, status: publicStatus(record) };
}

/** 某账户的额度变动流水（倒序）；金额正数表示入账，负数表示扣点。 */
function getHistory(accountId, options = {}) {
  const data = readLedger();
  const key = accountKey(accountId);
  const record = data.accounts[key] || null;
  const events = [];
  const pushEvent = (event) => {
    if (event && Number.isFinite(Number(event.amount))) events.push(event);
  };
  for (const [id, charge] of Object.entries(data.charges || {})) {
    if (!charge || charge.accountKey !== key) continue;
    const amount = Math.max(0, Number(charge.amount) || 0);
    pushEvent({
      id,
      type: 'charge',
      action: charge.action || '',
      amount: -amount,
      status: charge.status === 'refunded' ? 'refunded' : 'completed',
      at: Number(charge.createdAt) || 0,
      refundedAt: Number(charge.refundedAt) || null
    });
    if (charge.status === 'refunded') {
      pushEvent({
        id: id + ':refund',
        type: 'refund',
        action: charge.action || '',
        amount: amount,
        status: 'completed',
        at: Number(charge.refundedAt) || Number(charge.createdAt) || 0,
        refundedAt: null
      });
    }
  }
  for (const [id, grant] of Object.entries(data.grants || {})) {
    if (!grant || grant.accountKey !== key) continue;
    pushEvent({ id, type: 'grant', action: 'grant', amount: Number(grant.credits) || 0, status: 'completed', at: Number(grant.at) || 0, refundedAt: null });
  }
  for (const [id, order] of Object.entries(data.orders || {})) {
    if (!order || order.accountKey !== key) continue;
    pushEvent({ id, type: 'topup', action: 'topup', amount: Number(order.credits) || 0, status: 'completed', at: Number(order.at) || 0, refundedAt: null });
  }
  events.sort((a, b) => (b.at - a.at) || String(b.id).localeCompare(String(a.id)));
  const limit = Math.max(1, Math.min(100, Math.trunc(Number(options.limit) || 40)));
  const page = events.slice(0, limit);
  // 以当前余额反推每条变动的发生前/后余额，便于界面直接展示。
  let running = Math.max(0, Number(record && record.credits) || 0);
  for (const event of events) {
    event.balanceAfter = running;
    running -= event.amount;
  }
  const refunds = events.filter((event) => event.type === 'refund').length;
  return {
    status: publicStatus(record || { credits: 0, spent: 0 }),
    events: page,
    summary: {
      balance: Math.max(0, Number(record && record.credits) || 0),
      spent: Math.max(0, Number(record && record.spent) || 0),
      refunds,
      total: events.length
    }
  };
}

/** 充值入账（按订单号幂等，回调重复不重复加钱） */
function topUp(accountId, amount, orderId) {
  const credits = Math.trunc(Number(amount));
  const order = String(orderId || '').trim();
  if (!Number.isFinite(credits) || credits < 1 || credits > 10000) throw new Error('invalid top-up amount');
  if (!ORDER_RE.test(order)) throw new Error('invalid order id');
  const data = readLedger();
  const { key, record } = accountRecord(data, accountId);
  if (data.orders[order]) {
    if (data.orders[order].accountKey && data.orders[order].accountKey !== key) throw new Error('order id already used');
    return { ok: true, duplicate: true, status: publicStatus(record) };
  }
  record.credits += credits;
  record.orders.push(order);
  record.orders = record.orders.slice(-100);
  data.orders[order] = { accountKey: key, credits, at: Date.now() };
  record.updatedAt = Date.now();
  writeLedger(data);
  return { ok: true, duplicate: false, added: credits, status: publicStatus(record) };
}

/** 注册赠送/运营发放：按 grantId 幂等，新账户不叠加默认 15 点 */
function grant(accountId, amount, grantId) {
  const credits = Math.trunc(Number(amount));
  const id = String(grantId || '').trim();
  if (!Number.isFinite(credits) || credits < 1 || credits > 10000) throw new Error('invalid grant amount');
  if (!GRANT_RE.test(id)) throw new Error('invalid grant id');
  const data = readLedger();
  if (!data.grants || typeof data.grants !== 'object') data.grants = {};
  const { key, record } = accountRecord(data, accountId, 0);
  const prior = data.grants[id];
  if (prior) {
    if (prior.accountKey !== key) throw new Error('grant id belongs to another account');
    return { ok: true, duplicate: true, status: publicStatus(record) };
  }
  record.credits += credits;
  record.updatedAt = Date.now();
  data.grants[id] = { accountKey: key, credits, at: Date.now() };
  writeLedger(data);
  return { ok: true, duplicate: false, added: credits, status: publicStatus(record) };
}

module.exports = { settings, normalizeSettings, getStatus, getHistory, consume, refund, topUp, grant };

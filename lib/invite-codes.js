'use strict';
/**
 * 一次性注册邀请码。
 *
 * - data/invite-codes.json 只保存 SHA-256 哈希与额度，不保存明文；
 *   明文清单生成在 tmp/invite-codes-*.txt（gitignored），仅管理员可见。
 * - tmp/invite-redemptions.json 记录已使用哈希、账户与时间，重启后仍有效。
 * - 每个码只能注册一次；兑换与账户创建由 server.js 在同一同步段内完成。
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DEFAULT_REGISTRY = path.join(ROOT, 'data', 'invite-codes.json');
const DEFAULT_STATE = path.join(ROOT, 'tmp', 'invite-redemptions.json');
const CODE_RE = /^JYH-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/;

function registryFile() {
  return process.env.INVITE_REGISTRY_FILE || DEFAULT_REGISTRY;
}
function stateFile() {
  return process.env.INVITE_STATE_FILE || DEFAULT_STATE;
}

function readJsonStrict(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error && error.code === 'ENOENT') return fallback;
    throw error;
  }
}

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data), 'utf8');
  fs.renameSync(temp, file);
  try { fs.chmodSync(file, 0o600); } catch { /* Windows / restricted FS */ }
}

/** 用户输入归一化：去空白、转大写；不自动补连字符，避免哈希与展示不一致 */
function normalizeCode(value) {
  return String(value == null ? '' : value).trim().toUpperCase().replace(/\s+/g, '');
}
function hashCode(value) {
  return crypto.createHash('sha256').update(normalizeCode(value)).digest('hex');
}

function readRegistry() {
  const data = readJsonStrict(registryFile(), { version: 1, codes: [] });
  if (!data || typeof data !== 'object' || !Array.isArray(data.codes)) {
    throw new Error('invalid invite code registry');
  }
  return data;
}

function readState() {
  const data = readJsonStrict(stateFile(), { version: 1, used: {} });
  if (!data || typeof data !== 'object' || !data.used || typeof data.used !== 'object') {
    throw new Error('invalid invite redemption state');
  }
  return data;
}

function find(value) {
  const code = normalizeCode(value);
  if (!CODE_RE.test(code)) return null;
  const hash = hashCode(code);
  return readRegistry().codes.find((entry) => entry && entry.hash === hash) || null;
}

function isUsed(hash) {
  const key = String(hash || '');
  return !!readState().used[key];
}

/** 标记已使用；调用前必须已经通过 find/isUsed 校验 */
function consume(value, accountId) {
  const entry = find(value);
  if (!entry) return { ok: false, reason: 'invalid', credits: 0 };
  const state = readState();
  if (state.used[entry.hash]) return { ok: false, reason: 'used', credits: 0 };
  state.used[entry.hash] = { accountId: String(accountId || ''), at: new Date().toISOString() };
  writeJsonAtomic(stateFile(), state);
  return { ok: true, credits: Number(entry.credits) || 0, id: entry.id };
}

/** 注册失败时回滚（只允许原账户释放） */
function release(value, accountId) {
  const entry = find(value);
  if (!entry) return false;
  const state = readState();
  const used = state.used[entry.hash];
  if (!used || used.accountId !== String(accountId || '')) return false;
  delete state.used[entry.hash];
  writeJsonAtomic(stateFile(), state);
  return true;
}

module.exports = {
  CODE_RE,
  normalizeCode,
  hashCode,
  find,
  isUsed,
  consume,
  release,
  readRegistry
};

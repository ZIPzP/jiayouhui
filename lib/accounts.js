'use strict';
/**
 * 账户与会话：零依赖用户名/密码登录。
 *
 * - 用户文件只在服务端：tmp/users.json（AUTH_USERS_FILE 可覆盖），不入 git。
 * - 密码用 scrypt + 随机盐，绝不保存明文；校验用 timingSafeEqual。
 * - 会话是无状态 HMAC Cookie（jyh_session），密钥优先取 AUTH_SECRET，
 *   否则首次启动生成 tmp/auth-secret；登出时递增 sessionVersion 使旧 Cookie 失效。
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DEFAULT_USERS_FILE = path.join(ROOT, 'tmp', 'users.json');
const DEFAULT_SECRET_FILE = path.join(ROOT, 'tmp', 'auth-secret');
const SESSION_COOKIE = 'jyh_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const USERNAME_RE = /^[\p{L}\p{N}_-]{3,24}$/u;
const ACCOUNT_ID_RE = /^u_[0-9a-f]{24}$/;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64, saltBytes: 16 };

function usersFile() {
  return process.env.AUTH_USERS_FILE || DEFAULT_USERS_FILE;
}
function secretFile() {
  return process.env.AUTH_SECRET_FILE || DEFAULT_SECRET_FILE;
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

function loadUsers() {
  const data = readJsonStrict(usersFile(), { version: 1, users: {} });
  if (!data || typeof data !== 'object' || !data.users || typeof data.users !== 'object') {
    throw new Error('invalid users file');
  }
  return data;
}
function saveUsers(data) {
  writeJsonAtomic(usersFile(), data);
}

/** 用户名规范化：去首尾空格、NFKC，大小写不敏感用于查重 */
function normalizeUsername(value) {
  return String(value == null ? '' : value).normalize('NFKC').trim();
}
function usernameKey(value) {
  return normalizeUsername(value).toLowerCase();
}

/** 返回错误码（空字符串表示合法），由路由层翻译成中英文 */
function validateUsername(value) {
  const name = normalizeUsername(value);
  if (!name) return 'username_required';
  if (name.length < 3 || name.length > 24) return 'username_length';
  if (!USERNAME_RE.test(name)) return 'username_chars';
  return '';
}
function validatePassword(value) {
  const password = String(value == null ? '' : value);
  if (!password) return 'password_required';
  if (password.length < 8 || password.length > 128) return 'password_length';
  return '';
}

/** scrypt$N$r$p$salt$hash（均为 base64url） */
function hashPassword(password) {
  const salt = crypto.randomBytes(SCRYPT.saltBytes);
  const hash = crypto.scryptSync(String(password), salt, SCRYPT.keylen, {
    N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024
  });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64url'), hash.toString('base64url')].join('$');
}
function verifyPassword(password, stored) {
  try {
    const parts = String(stored || '').split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
    const salt = Buffer.from(parts[4], 'base64url');
    const expected = Buffer.from(parts[5], 'base64url');
    const actual = crypto.scryptSync(String(password), salt, expected.length, {
      N, r, p, maxmem: 64 * 1024 * 1024
    });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function publicUser(user) {
  return user ? { id: user.id, username: user.username, createdAt: user.createdAt } : null;
}

function findByUsername(username) {
  const key = usernameKey(username);
  if (!key) return null;
  const data = loadUsers();
  return Object.values(data.users).find((user) => user && user.usernameKey === key) || null;
}
function findById(id) {
  if (!ACCOUNT_ID_RE.test(String(id || ''))) return null;
  const data = loadUsers();
  return data.users[id] || null;
}

function createUser(username, password) {
  const name = normalizeUsername(username);
  const nameError = validateUsername(name);
  if (nameError) throw Object.assign(new Error(nameError), { code: 'INVALID_USERNAME' });
  const passwordError = validatePassword(password);
  if (passwordError) throw Object.assign(new Error(passwordError), { code: 'INVALID_PASSWORD' });
  const data = loadUsers();
  const key = usernameKey(name);
  if (Object.values(data.users).some((user) => user && user.usernameKey === key)) {
    throw Object.assign(new Error('username_taken'), { code: 'USERNAME_TAKEN' });
  }
  const user = {
    id: 'u_' + crypto.randomBytes(12).toString('hex'),
    username: name,
    usernameKey: key,
    passwordHash: hashPassword(password),
    createdAt: new Date().toISOString(),
    sessionVersion: 1
  };
  data.users[user.id] = user;
  saveUsers(data);
  return user;
}

function deleteUser(id) {
  if (!ACCOUNT_ID_RE.test(String(id || ''))) return false;
  const data = loadUsers();
  if (!data.users[id]) return false;
  delete data.users[id];
  saveUsers(data);
  return true;
}

function authenticate(username, password) {
  const user = findByUsername(username);
  if (!user) {
    // 即使账号不存在也跑一次 scrypt，避免用响应时间枚举用户名
    hashPassword(String(password || ''));
    return null;
  }
  return verifyPassword(password, user.passwordHash) ? user : null;
}

/** 读取/创建会话签名密钥；AUTH_SECRET 必须至少 32 字符 */
function sessionSecret() {
  const fromEnv = String(process.env.AUTH_SECRET || '');
  if (fromEnv) {
    if (fromEnv.length < 32) throw new Error('AUTH_SECRET must be at least 32 characters');
    return Buffer.from(fromEnv, 'utf8');
  }
  const file = secretFile();
  try {
    const raw = fs.readFileSync(file, 'utf8').trim();
    if (raw.length >= 32) return Buffer.from(raw, 'utf8');
  } catch { /* create below */ }
  const generated = crypto.randomBytes(32).toString('base64url');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, generated, { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch { /* ignore */ }
  return Buffer.from(generated, 'utf8');
}

function signSession(user) {
  const payload = Buffer.from(JSON.stringify({
    uid: user.id,
    v: Number(user.sessionVersion) || 1,
    exp: Date.now() + SESSION_TTL_MS
  })).toString('base64url');
  const sig = crypto.createHmac('sha256', sessionSecret()).update(payload).digest('base64url');
  return payload + '.' + sig;
}

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((pair) => {
    const index = pair.indexOf('=');
    if (index < 0) return;
    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (!name) return;
    try { out[name] = decodeURIComponent(value); } catch { out[name] = value; }
  });
  return out;
}

function readSessionToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = crypto.createHmac('sha256', sessionSecret()).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let claim;
  try {
    claim = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!claim || typeof claim.uid !== 'string' || typeof claim.exp !== 'number' || claim.exp <= Date.now()) return null;
  const user = findById(claim.uid);
  if (!user || Number(user.sessionVersion) !== Number(claim.v)) return null;
  return user;
}

function fromRequest(req) {
  const cookies = parseCookies(req && req.headers && req.headers.cookie);
  return readSessionToken(cookies[SESSION_COOKIE]);
}

function isSecureRequest(req) {
  const proto = String((req && req.headers && req.headers['x-forwarded-proto']) || '').split(',')[0].trim();
  return proto === 'https' || !!(req && req.socket && req.socket.encrypted);
}

function setSessionCookie(res, token, req) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function bumpSessionVersion(id) {
  if (!ACCOUNT_ID_RE.test(String(id || ''))) return false;
  const data = loadUsers();
  const user = data.users[id];
  if (!user) return false;
  user.sessionVersion = (Number(user.sessionVersion) || 1) + 1;
  saveUsers(data);
  return true;
}

module.exports = {
  SESSION_COOKIE,
  ACCOUNT_ID_RE,
  normalizeUsername,
  validateUsername,
  validatePassword,
  publicUser,
  createUser,
  deleteUser,
  findByUsername,
  findById,
  authenticate,
  signSession,
  readSessionToken,
  fromRequest,
  setSessionCookie,
  clearSessionCookie,
  bumpSessionVersion,
  verifyPassword
};

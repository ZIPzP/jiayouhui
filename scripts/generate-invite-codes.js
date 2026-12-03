'use strict';
/**
 * 生成一次性注册邀请码：
 *   node scripts/generate-invite-codes.js --count 100 --credits 300 --batch 2026-12-national
 *
 * - 注册表只写入 data/invite-codes.json（SHA-256 哈希，可提交）
 * - 明文写入 tmp/invite-codes-<batch>.txt（gitignored，仅本地/服务器管理员可见）
 * - 默认拒绝覆盖已有注册表；确需重新生成时加 --force
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const invite = require('../lib/invite-codes');

const ROOT = path.join(__dirname, '..');
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function arg(name, fallback) {
  const index = process.argv.indexOf('--' + name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}
function hasFlag(name) {
  return process.argv.includes('--' + name);
}
function randomCode() {
  const bytes = crypto.randomBytes(16);
  const chars = [...bytes].map((byte) => ALPHABET[byte % ALPHABET.length]);
  return 'JYH-' + [0, 4, 8, 12].map((start) => chars.slice(start, start + 4).join('')).join('-');
}
function writeAtomic(file, content, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temp, content, { encoding: 'utf8', mode });
  fs.renameSync(temp, file);
  try { fs.chmodSync(file, mode); } catch { /* Windows / restricted FS */ }
}

const count = Math.max(1, Math.min(1000, Number(arg('count', '100')) || 100));
const credits = Math.max(1, Math.min(10000, Number(arg('credits', '300')) || 300));
const batch = String(arg('batch', '2026-12-national')).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 40);
const registryPath = path.join(ROOT, 'data', 'invite-codes.json');
const plaintextPath = path.join(ROOT, 'tmp', `invite-codes-${batch}.txt`);

if (fs.existsSync(registryPath) && !hasFlag('force')) {
  console.error(`拒绝覆盖已有注册表：${registryPath}（确需重新生成请加 --force）`);
  process.exit(1);
}

const used = new Set();
const codes = [];
while (codes.length < count) {
  const code = randomCode();
  if (used.has(code)) continue;
  used.add(code);
  codes.push(code);
}

const registry = {
  version: 1,
  batch,
  credits,
  algorithm: 'sha256',
  createdAt: new Date().toISOString(),
  codes: codes.map((code, index) => ({
    id: String(index + 1).padStart(3, '0'),
    hash: invite.hashCode(code),
    credits
  }))
};

writeAtomic(registryPath, JSON.stringify(registry, null, 2) + '\n', 0o644);
const header = [
  '# 家游汇一次性注册邀请码（明文，仅本地保存，请勿提交/外传）',
  `# 批次：${batch}`,
  `# 数量：${count}    每个额度：${credits}`,
  `# 生成时间：${registry.createdAt}`,
  '# 注册表（哈希）：data/invite-codes.json',
  ''
].join('\n');
writeAtomic(plaintextPath, header + codes.map((code, index) => `${String(index + 1).padStart(3, '0')}. ${code}`).join('\n') + '\n', 0o600);

console.log(JSON.stringify({
  ok: true,
  count,
  credits,
  batch,
  registry: path.relative(ROOT, registryPath),
  plaintext: path.relative(ROOT, plaintextPath)
}, null, 2));

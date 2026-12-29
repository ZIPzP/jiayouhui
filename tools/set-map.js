'use strict';
/**
 * 命令行工具：管理高德地图 Key 与“按需开关”
 *
 * 用法：
 *   node tools/set-map.js 高德JSKey 高德安全密钥   保存/更新 Key（写入 config.local.json，不入 git）
 *   node tools/set-map.js --clear                 清除 Key（保留开关设置）
 *   node tools/set-map.js --status                查看当前开关状态与生效配置
 *   node tools/set-map.js --gate                  查看当前开关状态
 *   node tools/set-map.js --gate auto|on|off      切换开关：
 *       auto = 有人打开网站/地图页时开启，无人使用 30 分钟后自动关闭（默认）
 *       on   = 保持常开（任何人访问都可加载高德地图）
 *       off  = 暂停（不向任何访客下发高德 Key，地图显示暂停提示）
 *
 * 修改后立即生效（服务每次请求都会读取最新配置，无需重启）；
 * 如果设置了环境变量 AMAP_GATE_MODE / AMAP_GATE_IDLE_MINUTES，则以环境变量为准。
 */
const ai = require('../lib/ai');
const { resolveSettings, MODES } = require('../lib/map-gate');

const args = process.argv.slice(2).map((s) => String(s || '').trim());
const first = args[0] || '';
const MODE_TEXT = {
  auto: '自动：有人打开网站/地图页时开启，无人使用 30 分钟后自动关闭',
  on: '常开：任何人访问都可加载地图',
  off: '暂停：不向任何访客下发高德 Key'
};

function usage() {
  console.log('用法:');
  console.log('  node tools/set-map.js 高德JSKey 高德安全密钥');
  console.log('  node tools/set-map.js --clear');
  console.log('  node tools/set-map.js --status');
  console.log('  node tools/set-map.js --gate [auto|on|off]');
}

/** 打印当前生效设置（不打印任何密钥） */
function status() {
  const mapCfg = ai.loadConfig().map || {};
  const settings = resolveSettings(mapCfg);
  const key = process.env.AMAP_JS_KEY || mapCfg.amapJsKey || '';
  const code = process.env.AMAP_SECURITY_CODE || mapCfg.amapSecurityCode || '';
  console.log('高德地图当前状态：');
  console.log(`  开关模式：${settings.mode}（${MODE_TEXT[settings.mode]}）`);
  console.log(`  无人自动关闭：${settings.idleMinutes} 分钟`);
  console.log(`  JS Key：${key ? '已配置（隐藏显示）' : '未配置'}`);
  console.log(`  安全密钥：${code ? '已配置（隐藏显示）' : '未配置'}`);
  if (String(process.env.AMAP_GATE_MODE || '').trim()) {
    console.log(`  ⚠️ 环境变量 AMAP_GATE_MODE=${process.env.AMAP_GATE_MODE} 优先生效，会覆盖配置文件里的开关。`);
  }
  if (String(process.env.AMAP_GATE_IDLE_MINUTES || '').trim()) {
    console.log(`  ⚠️ 环境变量 AMAP_GATE_IDLE_MINUTES=${process.env.AMAP_GATE_IDLE_MINUTES} 优先生效，会覆盖空闲分钟数。`);
  }
}

if (!first) {
  usage();
  process.exit(0);
}
if (first === '--help' || first === '-h') {
  usage();
  process.exit(0);
}
if (first === '--status') {
  status();
  process.exit(0);
}
if (first === '--clear') {
  ai.saveMapConfig('', '');
  console.log('已清除高德地图 Key 与安全密钥（开关设置保留）。');
  console.log('注意：清除本地配置不会让已经泄露出去的 Key 失效，也不会让已加载到访客浏览器里的高德 SDK 立刻停止；');
  console.log('      若 Key 被泄露/盗用，请到高德控制台删除或轮换 Key，并检查域名白名单。');
  process.exit(0);
}
if (first === '--gate' || first.startsWith('--gate=')) {
  const next = (first.startsWith('--gate=') ? first.slice('--gate='.length) : (args[1] || '')).trim().toLowerCase();
  if (!next) {
    status();
    console.log('用法: node tools/set-map.js --gate auto|on|off');
    process.exit(0);
  }
  if (!MODES.includes(next)) {
    console.log(`不支持的开关模式：${next}（只能是 auto / on / off）`);
    process.exit(1);
  }
  ai.saveMapGate(next);
  const effective = resolveSettings(ai.loadConfig().map);
  console.log(`✅ 地图开关已设为 ${next}：${MODE_TEXT[next]}。立即生效，无需重启服务。`);
  if (effective.mode !== next) {
    console.log(`⚠️ 但环境变量 AMAP_GATE_MODE=${process.env.AMAP_GATE_MODE} 优先生效，实际模式为 ${effective.mode}。`);
  }
  process.exit(0);
}
const key = first;
const securityCode = (args[1] || '').trim();
if (!securityCode) {
  console.log('缺少高德安全密钥。用法: node tools/set-map.js 高德JSKey 高德安全密钥');
  process.exit(1);
}
ai.saveMapConfig(key, securityCode);
console.log('✅ 高德地图配置已写入 config.local.json（不会提交到 git），开关设置已保留。');
console.log('   配置按请求读取，通常无需重启；如页面仍显示旧 Key，可执行：sudo pm2 restart jiayouhui');

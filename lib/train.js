'use strict';
/** 12306 真实车次/票价查询（免费，无需 Key）。车次/时刻基本固定，可缓存；票价为 12306 实时官方价。
 * 依赖：大陆服务器可访问 kyfw.12306.cn；需先访问 init 页建立会话 cookie。
 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
const STATION_URL = 'https://kyfw.12306.cn/otn/resources/js/framework/station_name.js';
const INIT_URL = 'https://kyfw.12306.cn/otn/leftTicket/init';
const QUERY_URL = 'https://kyfw.12306.cn/otn/leftTicket/query';
const PRICE_URL = 'https://kyfw.12306.cn/otn/leftTicketPrice/queryAllPublicPrice';
// 12306 票价字段 → 中文席别（queryAllPublicPrice 返回，原值单位：分）
const PRICE_FIELDS = [
  ['ze_price', '二等座'],
  ['zy_price', '一等座'],
  ['swz_price', '商务座'],
  ['tdz_price', '特等座'],
  ['wz_price', '无座'],
  ['yz_price', '硬座'],
  ['yw_price', '硬卧'],
  ['rw_price', '软卧'],
  ['gr_price', '高级软卧'],
  ['dw_price', '动卧']
];

let stationMap = null;
let stationNameByCode = {};
let cookie = '';
let cookieAt = 0;

/* 车次/票价结果缓存 + 简易熔断
 * 车次时刻基本按日固定，同一 (出发, 到达, 日期) 重复查询没有意义；
 * 12306 被限流时会连续失败，此时继续重试只会让用户白等，故短暂熔断。 */
const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX = 300;
const cache = new Map();
const BREAKER = { fails: 0, until: 0 };

/** 下载并缓存 12306 车站名与电报码映射 */
async function loadStations() {
  if (stationMap) return stationMap;
  const r = await fetch(STATION_URL, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) });
  const text = await r.text();
  const map = {};
  const names = {};
  const start = text.indexOf("='");
  const body = start >= 0 ? text.slice(start + 2) : text;
  for (const part of body.split('@')) {
    const f = part.split('|');
    if (f.length >= 3 && f[1] && f[2]) {
      map[f[1]] = f[2];
      names[f[2]] = f[1];
    }
  }
  stationMap = map;
  stationNameByCode = names;
  return map;
}
/** 去掉城市名末尾的「省/市」，便于与车站名匹配 */
function norm(name) { return String(name || '').replace(/[省市]$/, ''); }
/** 获取 12306 会话 Cookie（约 20 分钟有效，过期重建） */
async function sessionCookie() {
  // 会话 cookie 约 20 分钟内有效，过期重建
  if (cookie && Date.now() - cookieAt < 20 * 60 * 1000) return cookie;
  const r = await fetch(INIT_URL, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) });
  const setc = (r.headers.get('set-cookie') || '').split(',').map((s) => s.split(';')[0].trim()).filter(Boolean);
  cookie = setc.join('; ');
  cookieAt = Date.now();
  return cookie;
}
/** 查询某天 出发→到达 的真实车次（最多返回前 n 趟） */
async function queryTrains(fromCity, toCity, date, n = 8) {
  try {
    const map = await loadStations();
    const from = map[norm(fromCity)];
    const to = map[norm(toCity)];
    if (!from || !to) return { ok: false, error: '车站代码缺失：' + norm(fromCity) + '→' + norm(toCity) };
    const ck = await sessionCookie();
    const url = QUERY_URL + '?leftTicketDTO.train_date=' + date +
      '&leftTicketDTO.from_station=' + from + '&leftTicketDTO.to_station=' + to + '&purpose_codes=ADULT';
    const r = await fetch(url, { headers: { 'User-Agent': UA, 'Referer': INIT_URL, 'Cookie': ck }, signal: AbortSignal.timeout(12000) });
    const text = await r.text();
    const j = JSON.parse(text);
    if (!j.data || !Array.isArray(j.data.result)) return { ok: false, error: '12306 无返回数据' };
    const trains = j.data.result.slice(0, n).map((line) => {
      const t = line.split('|');
      return {
        no: t[3] || '',
        from: t[6] || '',
        to: t[7] || '',
        /* 12306 的车次结果用电报码表示发到站，这里同时保留可读站名，避免用户误以为都是“虹桥→杭州东”。 */
        fromName: stationNameByCode[t[6]] || t[6] || '',
        toName: stationNameByCode[t[7]] || t[7] || '',
        fromTime: t[8] || '',
        toTime: t[9] || '',
        duration: t[10] || '',
        biz: t[32] || '',   // 商务座
        first: t[30] || '', // 一等座
        second: t[31] || '' // 二等座
      };
    }).filter((x) => x.no);
    return { ok: true, trains };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}
/** 12306 票价原值（单位：分，如 "00545"）→ 元字符串（"54.5"），无法解析返回空串 */
function fmtPrice(raw) {
  if (raw == null) return '';
  const s = String(raw).trim();
  if (!/^\d+$/.test(s)) return '';
  const i = s.replace(/^0+/, '');
  if (!i) return '';
  return i.length === 1 ? '0.' + i : i.slice(0, -1) + '.' + i.slice(-1);
}
/** 查询某天 出发→到达 的 12306 官方实时票价（一次返回全部车次） */
async function queryPrices(fromCity, toCity, date) {
  try {
    const map = await loadStations();
    const from = map[norm(fromCity)];
    const to = map[norm(toCity)];
    if (!from || !to) return { ok: false, error: '车站代码缺失：' + norm(fromCity) + '→' + norm(toCity) };
    const ck = await sessionCookie();
    const url = PRICE_URL + '?leftTicketDTO.train_date=' + date +
      '&leftTicketDTO.from_station=' + from + '&leftTicketDTO.to_station=' + to + '&purpose_codes=ADULT';
    const r = await fetch(url, { headers: { 'User-Agent': UA, 'Referer': INIT_URL, 'Cookie': ck }, signal: AbortSignal.timeout(12000) });
    const j = JSON.parse(await r.text());
    if (!j.data || !Array.isArray(j.data)) return { ok: false, error: '12306 票价无返回数据' };
    const trains = j.data.map((item) => {
      const d = (item && item.queryLeftNewDTO) || {};
      const prices = {};
      for (const [key, label] of PRICE_FIELDS) {
        const v = fmtPrice(d[key]);
        if (v) prices[label] = v;
      }
      return {
        no: d.station_train_code || '',
        from: d.from_station_name || '',
        to: d.to_station_name || '',
        fromTime: d.start_time || '',
        toTime: d.arrive_time || '',
        duration: d.lishi || '',
        prices
      };
    }).filter((x) => x.no);
    return { ok: true, trains };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}
/** 查询某天 出发→到达 的真实车次并附上官方实时票价（按车次号合并） */
async function queryTrainsWithPrices(fromCity, toCity, date, n = 8) {
  // 熔断中：直接返回失败，避免每次请求都白等 12 秒超时
  if (Date.now() < BREAKER.until) {
    return { ok: false, error: '12306 暂时不可用（已熔断）', trains: [] };
  }
  const key = [norm(fromCity), norm(toCity), date, n].join('|');
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.data;

  const data = await queryTrainsWithPricesUncached(fromCity, toCity, date, n);
  if (!data.ok) {
    BREAKER.fails++;
    if (BREAKER.fails >= 3) { BREAKER.until = Date.now() + 60 * 1000; BREAKER.fails = 0; }
  } else {
    BREAKER.fails = 0;
    // 只缓存成功结果；LRU 上限 300 条，防止长期运行无限增长
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(key, { at: Date.now(), data });
  }
  return data;
}

/** 不带缓存的完整查询：车次 + 票价合并，超预售期自动改用近期参考班次 */
async function queryTrainsWithPricesUncached(fromCity, toCity, date, n = 8) {
  let base = await queryTrains(fromCity, toCity, date, n);
  let usedDate = date;
  let refNote = false;
  // 超出 12306 预售期（约15天）会查询失败：改用近期可查日期，作为参考班次（车次基本每日固定）
  if (!base.ok || !base.trains.length) {
    const fd = new Date();
    fd.setDate(fd.getDate() + 7);
    const fallback = fd.toISOString().slice(0, 10);
    const b2 = await queryTrains(fromCity, toCity, fallback, n);
    if (b2.ok && b2.trains.length) { base = b2; usedDate = fallback; refNote = true; }
  }
  if (!base.ok) return { ok: false, error: base.error, trains: [] };
  const price = await queryPrices(fromCity, toCity, usedDate);
  const trains = mergeTrainPrices(base.trains, price.ok ? price.trains : []);
  return { ok: true, trains, date: usedDate, refNote };
}

/** 合并车次与票价数据：同一车次可能有多个到达站，必须按“车次+发到站”精确匹配 */
function mergeTrainPrices(trains, priceTrains) {
  const key = (no, from, to) => [no, String(from || '').trim(), String(to || '').trim()].join('|');
  const exact = new Map();
  for (const p of priceTrains || []) {
    if (p && p.no) exact.set(key(p.no, p.from, p.to), p);
  }
  return (trains || []).map((x) => {
    let p = exact.get(key(x.no, x.fromName, x.toName));
    if (!p) {
      p = (priceTrains || []).find((q) => q.no === x.no && q.fromTime === x.fromTime && q.toTime === x.toTime);
    }
    return {
      ...x,
      prices: (p && p.prices) || {},
      fromName: (p && p.from) || x.fromName || '',
      toName: (p && p.to) || x.toName || ''
    };
  });
}

/** 仅供测试/运维：清空缓存与熔断状态 */
function clearCache() { cache.clear(); BREAKER.fails = 0; BREAKER.until = 0; }

module.exports = { queryTrains, queryPrices, queryTrainsWithPrices, loadStations, norm, clearCache, mergeTrainPrices };
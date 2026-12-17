'use strict';
/** 15 天天气预报
 * 主数据源：中国天气网 weather.com.cn（中国气象局数据，与手机天气基本一致）
 * 备用：Open-Meteo（国际模型）
 * 服务端缓存 1 小时
 */
const cache = new Map();
const TTL = 60 * 60 * 1000;
const CODES = (() => { try { return require('../data/weather-codes.json'); } catch (e) { return {}; } })();
const DESTINATIONS = (() => { try { return require('../data/destinations.json').destinations || []; } catch (e) { return []; } })();
/** 按城市名查找内置目的地，保证同一城市在页面与 AI 工具中使用同一份天气数据。 */
function builtinDestinationByName(raw) {
  const name = String(raw == null ? '' : raw).trim().replace(/[省市]$/, '');
  if (!name) return null;
  return DESTINATIONS.find((d) => d && d.name === name) ||
    DESTINATIONS.find((d) => d && (String(d.enName || '').toLowerCase() === name.toLowerCase() || String(d.name || '').includes(name) || name.includes(String(d.name || '')))) ||
    null;
}

const WMO = {
  0: ['晴', '☀️'], 1: ['晴间多云', '🌤️'], 2: ['多云', '⛅'], 3: ['阴', '☁️'],
  45: ['雾', '🌫️'], 48: ['雾凇', '🌫️'],
  51: ['毛毛雨', '🌦️'], 53: ['毛毛雨', '🌦️'], 55: ['毛毛雨', '🌦️'],
  56: ['冻毛毛雨', '🌧️'], 57: ['冻毛毛雨', '🌧️'],
  61: ['小雨', '🌧️'], 63: ['中雨', '🌧️'], 65: ['大雨', '🌧️'],
  66: ['冻雨', '🌧️'], 67: ['冻雨', '🌧️'],
  71: ['小雪', '🌨️'], 73: ['中雪', '🌨️'], 75: ['大雪', '❄️'], 77: ['雪粒', '🌨️'],
  80: ['阵雨', '🌦️'], 81: ['阵雨', '🌦️'], 82: ['强阵雨', '⛈️'],
  85: ['阵雪', '🌨️'], 86: ['强阵雪', '❄️'],
  95: ['雷暴', '⛈️'], 96: ['雷暴冰雹', '⛈️'], 99: ['雷暴冰雹', '⛈️']
};
/** WMO 天气码转中文描述与图标 */
function wmo(code) { return WMO[code] || WMO[3]; }
/** 日期字符串转中文星期 */
function weekday(dateStr) {
  const w = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  return w[new Date(dateStr + 'T00:00:00').getDay()];
}
/* 中国时区的"今天"（YYYY-MM-DD），避免服务器时区导致日期偏移 */
function chinaNow() { return new Date(Date.now() + 8 * 3600 * 1000); }
/** 按中国时区取「今天」，避免服务器时区导致日期偏移 */
function chinaToday() { return chinaNow().toISOString().slice(0, 10); }
/** 按天气文字推断图标 */
function iconFor(t) {
  if (!t) return '🌤️';
  if (t.indexOf('雷') >= 0) return '⛈️';
  if (t.indexOf('雪') >= 0) return '❄️';
  if (t.indexOf('雨') >= 0) return '🌧️';
  if (t.indexOf('阴') >= 0) return '☁️';
  if (t.indexOf('多云') >= 0) return '⛅';
  if (t.indexOf('晴') >= 0) return '☀️';
  if (t.indexOf('雾') >= 0) return '🌫️';
  return '🌤️';
}

/* 中国天气网：逐日预报（含未来 15 天） */
async function fetchChina(dest, code) {
  const now = chinaNow();
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const today = chinaToday().replace(/-/g, '');
  const url = 'http://d1.weather.com.cn/calendar_new/' + yyyy + '/' + code + '_' + yyyy + mm + '.html';
  const r = await fetch(url, { headers: { Referer: 'http://www.weather.com.cn/', 'User-Agent': 'Mozilla/5.0 (jiayouhui)' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('天气接口 ' + r.status);
  const text = new TextDecoder('utf-8').decode(await r.arrayBuffer());
  const idx = text.indexOf('var fc40 = ');
  if (idx < 0) throw new Error('天气数据格式异常');
  const start = idx + 'var fc40 = '.length;
  const last = text.lastIndexOf(']');
  const arr = JSON.parse(text.slice(start, last + 1));
  const days = arr
    .filter((x) => String(x.date) >= today)
    .slice(0, 15)
    .map((x) => {
      const d = String(x.date);
      const dateStr = d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8);
      return {
        date: dateStr,
        weekday: weekday(dateStr),
        label: x.w1 || '未知',
        icon: iconFor(x.w1),
        tmax: Math.round(Number(x.max) || Number(x.hmax) || 0),
        tmin: Math.round(Number(x.min) || Number(x.hmin) || 0)
      };
    });
  if (!days.length) throw new Error('暂无预报');
  return { name: dest.name, source: 'weather.com.cn', updatedAt: new Date().toISOString(), days };
}

/* Open-Meteo（备用） */
async function fetchOpenMeteo(dest) {
  const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + dest.lat + '&longitude=' + dest.lon +
    '&daily=weathercode,temperature_2m_max,temperature_2m_min&timezone=Asia%2FShanghai&forecast_days=16';
  const r = await fetch(url, { headers: { 'User-Agent': 'jiayouhui/0.1' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('天气接口 ' + r.status);
  const j = await r.json();
  const days = (j.daily.time || []).slice(0, 15).map((t, i) => {
    const [label, icon] = wmo(j.daily.weathercode[i]);
    return {
      date: t,
      weekday: weekday(t),
      label,
      icon,
      tmax: Math.round(j.daily.temperature_2m_max[i]),
      tmin: Math.round(j.daily.temperature_2m_min[i])
    };
  });
  return { name: dest.name, source: 'open-meteo', updatedAt: new Date().toISOString(), days };
}

/** 获取目的地未来 15 天预报：中国天气网为主、Open-Meteo 为备，缓存 1 小时 */
async function getForecast(dest) {
  const now = Date.now();
  const c = cache.get(dest.id);
  if (c && now - c.at < TTL) return c.data;
  const code = CODES[dest.id];
  try {
    const data = code ? await fetchChina(dest, code) : await fetchOpenMeteo(dest);
    cache.set(dest.id, { at: now, data });
    return data;
  } catch (e) {
    // 中国天气网失败时回退 Open-Meteo
    const data = await fetchOpenMeteo(dest);
    cache.set(dest.id, { at: now, data });
    return data;
  }
}

/* ---------------- 任意城市：地理编码 + 兜底预报 ----------------
   内置的 44 个目的地自带经纬度，但用户填「定制目的地」时只有城市名。
   这里用 Open-Meteo 的免费地理编码把城市名换成经纬度，再复用同一套预报逻辑，
   天气查询不再局限于内置目的地。 */
const GEO_TTL = 7 * 24 * 60 * 60 * 1000; // 城市坐标基本不变，缓存 7 天
const geoCache = new Map();

/** 城市名合法性：中文/拉丁字母开头，允许空格、中点、连字符、点；长度 1–40 */
function isCityName(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s.length > 40) return false;
  if (/[\u0000-\u001f\u007f/\\<>"']/.test(s)) return false;
  return /^[\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z\s·.\-]*$/.test(s);
}

/** 城市名 → { name, lat, lon }；找不到或不合法返回 null */
async function geocodeCity(raw) {
  const name = String(raw == null ? '' : raw).trim();
  if (!isCityName(name)) return null;
  const hit = geoCache.get(name);
  if (hit && Date.now() - hit.at < GEO_TTL) return hit.data;
  const url = 'https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(name) +
    '&count=1&language=zh&format=json';
  const r = await fetch(url, { headers: { 'User-Agent': 'jiayouhui/0.1' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('地理编码接口 ' + r.status);
  const j = await r.json();
  const one = (j.results || [])[0];
  if (!one || !Number.isFinite(Number(one.latitude)) || !Number.isFinite(Number(one.longitude))) return null;
  const data = {
    name: one.name || name,
    admin1: one.admin1 || '',
    country: one.country_code || '',
    lat: Number(one.latitude),
    lon: Number(one.longitude)
  };
  geoCache.set(name, { at: Date.now(), data });
  return data;
}

/** 按城市名取预报（任意城市）；查不到时抛 code=CITY_NOT_FOUND */
async function getForecastByCity(raw) {
  const name = String(raw == null ? '' : raw).trim();
  if (!isCityName(name)) {
    const e = new Error('INVALID_CITY');
    e.code = 'INVALID_CITY';
    throw e;
  }
  const key = 'city:' + name;
  const c = cache.get(key);
  if (c && Date.now() - c.at < TTL) return c.data;
  // 内置目的地优先复用「中国天气网 → Open-Meteo 备用」的同一路径，避免页面与 AI 工具显示不同预报。
  const builtin = builtinDestinationByName(name);
  if (builtin) {
    try {
      const data = await getForecast(builtin);
      cache.set(key, { at: Date.now(), data });
      return data;
    } catch (e) { /* 内置目的地取数失败时，继续走地理编码兜底 */ }
  }
  const geo = await geocodeCity(name);
  if (!geo) {
    const e = new Error('CITY_NOT_FOUND');
    e.code = 'CITY_NOT_FOUND';
    throw e;
  }
  const data = await fetchOpenMeteo({ name: geo.name || name, lat: geo.lat, lon: geo.lon });
  cache.set(key, { at: Date.now(), data });
  return data;
}

/** 统一入口：有经纬度走原逻辑；没有经纬度（定制目的地）按城市名兜底 */
async function getForecastFor(dest) {
  const lat = Number(dest && dest.lat);
  const lon = Number(dest && dest.lon);
  if (Number.isFinite(lat) && Number.isFinite(lon) && lat !== 0 && lon !== 0) return getForecast(dest);
  return getForecastByCity(dest && (dest.name || dest.id));
}

module.exports = { getForecast, getForecastFor, getForecastByCity, geocodeCity, isCityName, builtinDestinationByName };

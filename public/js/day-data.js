(() => {
  'use strict';

  const LAST_KEY = 'jyh_last_plan_v2';
  const WEATHER_KEY = 'jyh_day_weather_v1';
  const WEATHER_TTL = 6 * 60 * 60 * 1000;
  const ALT_CLAUSE = /(若|如果|备选|如选|可选|也可|改选|alternative|if\s+you|optional)/i;
  const TRAIN_ONE = /\b([GCDKTZ]\d{1,5})\b/i;

  function parseJson(raw) {
    try { return JSON.parse(raw || 'null'); } catch (e) { return null; }
  }

  function loadLastPlan() {
    const candidates = [];
    try {
      const local = parseJson(localStorage.getItem(LAST_KEY));
      const session = parseJson(sessionStorage.getItem(LAST_KEY));
      if (local) candidates.push(local);
      if (session) candidates.push(session);
    } catch (e) { /* private mode or storage disabled */ }
    const valid = candidates.filter((x) => x && x.result && Array.isArray(x.result.days) && x.result.days.length);
    valid.sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0));
    return valid[0] || null;
  }

  function parseDateOnly(value) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || '').trim());
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) return null;
    return d;
  }

  function startOfDay(d) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }

  function dateKey(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function addDays(d, n) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  }

  function formatDate(d, en) {
    if (!d) return '';
    const weekZh = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    const weekEn = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const monthEn = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    if (en) return `${monthEn[d.getMonth()]} ${d.getDate()}, ${weekEn[d.getDay()]}`;
    return `${d.getMonth() + 1}月${d.getDate()}日 ${weekZh[d.getDay()]}`;
  }

  function dayDate(data, index) {
    const days = data && data.result && data.result.days;
    const day = Array.isArray(days) ? days[index] : null;
    const start = parseDateOnly(data && data.vals && data.vals.startDate);
    if (start) return addDays(start, index);
    if (day && day.date) return parseDateOnly(day.date);
    return null;
  }

  function pickDay(data, now = new Date()) {
    const days = data && data.result && Array.isArray(data.result.days) ? data.result.days : [];
    if (!days.length) return { index: 0, mode: 'unknown', daysUntil: 0, date: null };
    const start = parseDateOnly(data.vals && data.vals.startDate);
    const date = (i) => (start ? addDays(start, i) : dayDate(data, i));
    if (!start) return { index: 0, mode: 'unknown', daysUntil: 0, date: date(0) };
    const today = startOfDay(now);
    const diff = Math.round((today.getTime() - start.getTime()) / 86400000);
    if (diff < 0) return { index: 0, mode: 'before', daysUntil: -diff, date: date(0) };
    if (diff >= days.length) return { index: days.length - 1, mode: 'after', daysUntil: 0, date: date(days.length - 1) };
    return { index: diff, mode: 'during', daysUntil: 0, date: date(diff) };
  }

  function clipText(value, max = 110) {
    const s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    if (s.length <= max) return s;
    return s.slice(0, Math.max(0, max - 1)).replace(/[，。；、\s]+$/, '') + '…';
  }

  function guardForDay(data, index) {
    const guard = data && data.result && data.result.returnGuard;
    if (!guard || !guard.applied) return null;
    return Number(guard.day) === index + 1 ? guard : null;
  }

  function readablePart(text) {
    return String(text || '').split(/[。；;\n]/).filter((part) => part && !ALT_CLAUSE.test(part)).join('。');
  }

  function trainForDay(data, index) {
    const plan = data && data.result;
    if (!plan || !Array.isArray(plan.days) || !plan.days[index]) return null;
    const real = plan.realTrains || {};
    const rows = [].concat(Array.isArray(real.outbound) ? real.outbound : [], Array.isArray(real.inbound) ? real.inbound : []);
    if (!rows.length) return null;
    const day = plan.days[index];
    const transport = plan.transportPlan || {};
    const sources = [];
    if (index === plan.days.length - 1 && transport.inbound) sources.push(transport.inbound);
    if (index === 0 && transport.outbound) sources.push(transport.outbound);
    if (day.transport) sources.push(day.transport);
    sources.push((day.schedule || []).map((it) => [it.activity, it.detail].filter(Boolean).join(' ')).join('。'));
    for (const source of sources) {
      const m = TRAIN_ONE.exec(readablePart(source));
      if (!m) continue;
      const row = rows.find((r) => String(r.no || '').toUpperCase() === m[1].toUpperCase());
      if (row) return row;
    }
    return null;
  }

  function readWeatherCache() {
    try { return parseJson(localStorage.getItem(WEATHER_KEY)) || {}; } catch (e) { return {}; }
  }

  function writeWeatherCache(cache) {
    try { localStorage.setItem(WEATHER_KEY, JSON.stringify(cache)); } catch (e) { /* ignore quota */ }
  }

  async function weatherFor(data, index) {
    const vals = (data && data.vals) || {};
    const date = dayDate(data, index);
    if (!date) return null;
    const key = `${vals.destinationId || vals.destinationName || 'destination'}:${dateKey(date)}`;
    const cache = readWeatherCache();
    const cached = cache[key];
    if (cached && cached.value && Date.now() - Number(cached.at || 0) < WEATHER_TTL) return cached.value;
    const city = vals.destinationName || '';
    const destinationId = vals.destinationId && vals.destinationId !== 'custom' ? vals.destinationId : '';
    const query = destinationId ? `id=${encodeURIComponent(destinationId)}` : (city ? `city=${encodeURIComponent(city)}` : '');
    if (!query) return cached && cached.value ? cached.value : null;
    try {
      const res = await fetch(`/api/weather?${query}`, { credentials: 'same-origin', cache: 'no-store' });
      if (!res.ok) throw new Error('weather unavailable');
      const json = await res.json();
      const days = Array.isArray(json.days) ? json.days : [];
      const value = days.find((d) => String(d.date) === dateKey(date)) || null;
      if (value) {
        cache[key] = { at: Date.now(), value };
        writeWeatherCache(cache);
        return value;
      }
    } catch (e) { /* offline fallback below */ }
    return cached && cached.value ? cached.value : null;
  }

  function hotelName(data, index) {
    const day = data && data.result && data.result.days && data.result.days[index];
    if (!day) return '';
    const value = String(day.accommodation || '').trim();
    if (!value || /^无(（|\(|$)/.test(value)) return '';
    const m = /[^，。；]*?(?:酒店|宾馆|民宿|客栈)[^，。；]*/.exec(value);
    return clipText(m ? m[0] : value, 56);
  }

  window.DayView = {
    loadLastPlan,
    parseDateOnly,
    dateKey,
    formatDate,
    dayDate,
    pickDay,
    clipText,
    guardForDay,
    trainForDay,
    weatherFor,
    hotelName
  };
})();

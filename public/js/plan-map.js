(() => {
  'use strict';
  const DAY_COLORS = ['#0d9488', '#f97316', '#2563eb', '#9333ea', '#dc2626', '#0891b2', '#65a30d', '#c2410c', '#7c3aed', '#db2777'];
  const TYPE_EN = { '主题': 'Theme', '行程': 'Itinerary', '餐饮': 'Food', '自由活动': 'Free time', '交通': 'Transit' };
  const FOOD_SUFFIX = /(农家菜馆|农家菜|餐厅|饭店|餐馆|酒楼|菜馆|面馆|粉店|米线|食府|饭馆|餐吧|食肆|烧烤店|串串店|火锅店|小吃店|茶馆|咖啡馆|农家乐|斋)$/;
  const GENERIC = /^(抵达|返回|返程|入住|退房|早餐|午餐|晚餐|自由活动|休息|出发|前往|市区|酒店|民宿|客栈|附近|当地|美食|城市漫步|市区漫步|夜景|行程结束|收拾行李|办理入住|回酒店|逛市区|途中简餐|沿途简餐|服务区简餐)$/;
  const GENERIC_PREFIX = /^(抵达|返回|返程|入住|退房|出发|前往|自由活动|休息|收拾行李|办理入住|回酒店|逛市区|市区|夜景|附近|当地|美食|特色晚餐|享用早餐|就近午餐|整理行李|途中简餐|沿途简餐|服务区简餐)/;
  const GENERIC_MEAL_PLACE = /^(就近|附近|周边|当地|市区|城区|特色|简餐|随便|自行|途中|沿途|服务区)(?:吃|用|用餐|就餐|解决|午餐|晚餐|简餐)?$/;
  let amapPromise = null;
  let map = null;
  let infoWindow = null;
  let focusAnchor = null;
  let hotelMarker = null;
  let currentStops = [];
  let buildToken = 0;
  const POI_CACHE_KEY = 'jyh_map_poi_cache_v2';
  const POI_CACHE_MAX = 300;
  const GENERIC_ONLY = /^(古城|古镇|老街|步行街|美食街|夜市|观景台|湿地|公园|广场|湖|山|夜景|商圈|酒店|民宿|客栈|车站|机场|博物馆|景区|景点|市区|城区|中心|附近|周边|自由|深度|自由活动|休息|抵达|返程|早餐|午餐|晚餐|睡到自然醒|城市慢游|周边漫步)$/;
  const PLACE_SUFFIX = /(宫|寺|塔|山|湖|江|河|海|岛|湾|滩|园|馆|城|街|巷|镇|村|峡|峰|洞|泉|瀑|陵|庙|桥|遗址|古镇|古城|景区|公园|广场|湿地|博物院|博物馆|美术馆|展览馆|大剧院|步行街|老街)$/;

  const t = (zh, en) => ((window.i18n && window.i18n.lang === 'en') ? en : zh);
  const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const escapeHtml = (s) => clean(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  function status(text, kind) {
    const el = document.getElementById('planMapStatus');
    if (!el) return;
    el.textContent = text;
    el.className = 'plan-map-status' + (kind ? ' ' + kind : '');
  }

  function destinationFor(vals, data) {
    const hit = window.app && window.app.state && window.app.state.destinations
      ? window.app.state.destinations.find((d) => d.id === (vals || {}).destinationId)
      : null;
    if (hit) return hit;
    const fallbackName = clean((vals || {}).destinationName || (data && data.title) || '').split('·')[0].trim();
    return fallbackName ? { name: fallbackName } : null;
  }

  function keywordFrom(text) {
    let s = clean(text);
    if (!s) return '';
    s = s.replace(/^第?[一二三四五六七八九十\d]+天[·:：\s]*/, '');
    s = s.replace(/^Day\s*\d+[·:：\s]*/i, '');
    s = s.replace(/^[（(].*?[）)]\s*/g, '').replace(/^[·•\-–—]\s*/, '');
    // 反复去掉句首的时间/动作词与分隔符，兼容「上午：游览」「午餐后自由活动」等写法
    s = s.replace(/^(?:(?:上午|中午|下午|晚上|清晨|早上|推荐|安排|前往|游览|参观|打卡|体验|品尝|享用|乘坐|乘|去|到|逛|观|看|游|漫步|出发去|午餐后|早餐后|晚餐后|午饭后|早饭后|晚饭后|早餐|午餐|晚餐)[：:\s]*)+/, '');
    s = s.replace(/^从(.+?(?:站|机场))(?:乘|坐|飞往|前往|乘坐)?.*$/, '$1');
    s = s.replace(/^(.+?(?:站|机场))(?:乘|坐|飞往|前往|乘坐).*$/, '$1');
    s = s.replace(/[·・].*$/, '').trim();
    s = s.replace(/(慢逛|漫步|打卡|游玩|观光|体验|活动|安排|初体验)$/g, '').trim();
    // 「丽江古城石板路」保留古城，去掉尾部描述
    s = s.replace(/^(.*(?:古城|古镇|老街|街|巷).*?)(石板路)$/, '$1').trim();
    // 去掉尾部的补充说明，如「故宫博物院（建议提前预约）」
    s = s.replace(/[（(][^）)]*[）)]\s*$/, '').trim();
    // 未闭合的括号说明（如「海口（建议高铁或包车」）整段丢弃
    s = s.replace(/[（(][^）)]*$/, '').trim();
    s = s.split(/\s\+\s/)[0].trim();
    s = s.split(/[，,。；;:：\/、→]|->/)[0].trim();
    // 从「玉龙雪山乘大索道」「丽江古城石板路」这类描述中取地点主体
    s = s.replace(/(.{1,})(乘|登|住|感受|品尝|享用|前往|到达|游览|体验|自由活动|漫步|慢逛|参观|打卡|拍照|游船|游园|高原湖泊|湖泊|小桥流水|湿地观鸟|骑马划船|特色客栈|特色晚餐).*$/, '$1').trim();
    if (/(?:出发|启程|离开)$/.test(s)) return '';
    if (/(?:上午|下午|晚上)(?:漫步|游览|自由活动)?$/.test(s)) return '';
    if (/(?:自由活动|市区|城区)$/.test(s)) return '';
    if (/^[\u4e00-\u9fa5]{2,4}市$/.test(s)) return '';
    if (/^(?:[\u4e00-\u9fa5]{2,8})(?:省|自治区)[\u4e00-\u9fa5]{2,4}市$/.test(s)) return '';
    if (/[与和及、]$/.test(s)) return '';
    if (/(老街|步行街|美食街|小吃街)/.test(s) && s.length >= 6) return '';
    if (/(途中简餐|沿途简餐|服务区简餐)/.test(s)) return '';
    if (s.length > 18) s = s.slice(0, 18);
    if (/周边$|附近$/.test(s)) return '';
    if (!s || GENERIC.test(s) || GENERIC_ONLY.test(s) || GENERIC_MEAL_PLACE.test(s) || (GENERIC_PREFIX.test(s) && s.length < 20)) return '';
    return s;
  }
  function looksLikePlace(text) {
    const s = clean(text);
    return s.length >= 3 && PLACE_SUFFIX.test(s);
  }
  function itineraryDays(data) {
    const out = [];
    const globalSeen = {};
    (data && data.days || []).forEach((day) => {
      const stops = [];
      const seen = new Set();
      const dayCityName = clean(day.city);
      const add = (text, time, type) => {
        const raw = clean(text);
        const meal = raw.match(/^(早餐|午餐|晚餐|用餐)[：:]\s*(.+)$/);
        const enMeal = !meal && raw.match(/^(breakfast|lunch|dinner|meal)[:\s]\s*(.+)$/i);
        const foodPlace = !meal && !enMeal && FOOD_SUFFIX.test(raw);
        const mealName = meal ? meal[2].trim() : (enMeal ? enMeal[2].trim() : (foodPlace ? raw : ''));
        const kind = (meal || enMeal || foodPlace) ? '餐饮' : (type || '行程');
        const foodSpecific = !!(mealName && (FOOD_SUFFIX.test(mealName) || /(街|巷|村|镇|广场|楼|店|斋)/.test(mealName)));
        const transportText = /(乘高铁|乘火车|高铁|动车|航班|飞机|机场|车站|南站|东站|西站|北站|乘车|自驾|大巴)/.test(raw);
        const hubMatches = [...raw.split(/[；;。]/)[0].matchAll(/([\u4e00-\u9fa5A-Za-z]{2,12}?(?:南站|东站|西站|北站|站|机场))(?!路)/g)]
          .map((match) => {
            let hub = match[1].trim();
            let prev;
            do { prev = hub; hub = hub.replace(/^(?:从|到|在|前往|抵达|乘|坐|飞往|飞至|高铁|动车|火车|航班|飞机|去|打车|乘车|乘坐|驾车|自驾)+/, '').trim(); } while (hub !== prev);
            return hub;
          })
          .filter((hub) => hub && !/^(?:出发机场|到达机场|机场|机场路)$/.test(hub) && !/区机场$/.test(hub));
        const push = (kw, k, specific = foodSpecific) => {
          if (!kw) return;
          if (k !== '餐饮') kw = kw.replace(/(?:出发|启程|离开)$/, '').trim();
          if (/^从/.test(kw) && /(?:站|机场)$/.test(kw)) kw = kw.replace(/^从/, '');
          if (/^南宁机场$/.test(kw)) kw = '南宁吴圩国际机场';
          if (/^三亚机场$/.test(kw)) kw = '三亚凤凰国际机场';
          if (k !== '餐饮' && (kw === dayCityName || /^(?:周边|附近|市区|城区|市中心|市内)$/.test(kw) || /^(?:.{2,8})(?:市区|城区|市中心)$/.test(kw))) return;
          const key = kw.toLowerCase();
          const typeSeen = globalSeen[k] || (globalSeen[k] = new Set());
          const dupGlobal = k === '餐饮' ? false : [...typeSeen].some((x) => x === key || (x.length >= 2 && key.length >= 2 && (x.includes(key) || key.includes(x))));
          if (seen.has(k + ':' + key) || dupGlobal || stops.some((item) => item.type === k && (item.keyword.includes(kw) || kw.includes(item.keyword)))) return;
          seen.add(k + ':' + key);
          if (k !== '餐饮') typeSeen.add(key);
          stops.push({ keyword: kw, name: kw, time: clean(time), type: k, foodSpecific: k === '餐饮' && specific });
        };
        if (/(途中简餐|沿途简餐|服务区简餐)/.test(raw)) return;
        if (!meal && !enMeal && !foodPlace) {
          if (transportText && hubMatches.length) {
            hubMatches.slice(0, 4).forEach((hub) => push(hub, '交通'));
            return;
          }
          const restMatch = raw.match(/^(.*?)(?:早餐|午餐|晚餐|用餐|早休息|休息|回酒店|入住|退房)/);
          if (restMatch) {
            const place = restMatch[1]
              .replace(/^(在|于|到|去)/, '')
              .replace(/[+＋、，,。；;：\/\s]+$/, '')
              .replace(/(吃|品尝|享用|逛)$/, '')
              .trim();
            if (place && !/^(酒店|民宿|客栈|房间|住处|市区|城区|附近|周边)$/.test(place) && !GENERIC_MEAL_PLACE.test(place)) {
              push(keywordFrom(place), '餐饮', true);
            }
            return;
          }
          if (transportText) {
            const dest = raw.match(/(?:前往|到达|去)\s*([^\s，。；;:：]+)/);
            if (dest) push(keywordFrom(dest[1]), '行程');
            return;
          }
        }
        // 泛化的餐食行不标点；具体菜名/店名保留
        if (mealName && /^(当地|本地|特色|推荐|美食|小吃|家常菜|餐厅|酒店|素食餐厅|清真餐厅|food|local|restaurant|a local|vegetarian restaurant|halal restaurant)/i.test(mealName)) return;
        push(keywordFrom(mealName || raw), kind);
      };
      (day.schedule || []).forEach((item) => {
        add(item.activity, item.time, '行程');
      });
      const scheduleHasDinner = (day.schedule || []).some((item) => /晚餐|dinner/i.test(item.activity || ''));
      const isReturnDay = (day.schedule || []).some((item) => /返程|返家|travel home|heading home/i.test(item.activity || ''));
      if (!isReturnDay) {
        (day.meals || []).forEach((meal) => {
          if (!meal || !meal.recommend) return;
          const mealType = meal.type || '用餐';
          if (/早餐|breakfast/i.test(mealType)) return;
          if (/晚餐|dinner/i.test(mealType) && scheduleHasDinner) return;
          add(mealType + '：' + meal.recommend, mealType, '餐饮');
        });
      }
      // 只有当天没有任何具体活动时，才用标题兜底，避免把「山城夜景」这类文案当地点
      if (!stops.length && looksLikePlace(day.title)) add(day.title, '', '主题');
      // 每天都保留，哪怕当天只有自由活动，避免 5–6 天行程地图只显示 2–3 天
      out.push({
        day: Number(day.day) || out.length + 1,
        title: day.title || '',
        city: clean(day.city || ''),
        isReturn: isReturnDay,
        stops: stops.slice(0, 5)
      });
    });
    return out.slice(0, 14);
  }

  function scorePoi(poi, keyword, city, kind) {
    const name = clean(poi.name);
    const typecode = String(poi.typecode || '');
    const addr = clean([poi.pname, poi.cityname, poi.adname, poi.address].filter(Boolean).join(''));
    const foodKeyword = kind === '餐饮' || /咖啡|茶|餐厅|美食|小吃|火锅|面|饭|烧烤|甜品|早餐|午餐|晚餐|菜馆|面馆|农家菜|茶楼|菜/.test(keyword);
    const area = keyword.replace(FOOD_SUFFIX, '').replace(/(竹筏|漂流|游船|索道|缆车|表演|演出|温泉|乐园)$/,'').trim();
    const areaHit = area && area !== keyword && (name.includes(area) || addr.includes(area));
    const nameScore = name === keyword ? 60 : name.includes(keyword) ? 40 : keyword.includes(name) ? 20 : 0;
    // 名称对不上但地址属于关键词所在片区（如梅家坞农家菜馆 → 梅家坞某餐馆）也接受
    if (!nameScore && !areaHit) return -100;
    let score = nameScore || 20;
    if (areaHit) score += 30;
    if (typecode.startsWith('11')) score += 40;       // 风景名胜
    else if (typecode.startsWith('14')) score += 25;  // 科教文化
    else if (typecode.startsWith('10')) score -= 35;  // 住宿
    else if (typecode.startsWith('05')) score -= 25;  // 餐饮
    else if (typecode.startsWith('06')) score -= 15;  // 购物
    // 用户找景点时排除同名的酒店/餐饮/商店；用户本身找咖啡/餐厅时不误伤
    if (!foodKeyword && /酒店|宾馆|民宿|客栈|公寓|停车场|售票处|超市|便利店|餐厅|饭店|小吃|咖啡|茶楼|茶馆|酒吧|甜品|商场|购物中心|百货|文创店|纪念品|地铁站|公交站|售票/.test(name)) score -= 50;
    // 主景点优先于北站、游客中心、售票处等子 POI
    if (!foodKeyword && kind !== '交通' && /(北站|南站|东站|西站|游客中心|售票处|停车场|码头|入口|出口|服务中心|导览中心|北门|南门|东门|西门)$/.test(name)) score -= 25;
    // 门牌号地址不要抢过片区/景点本体
    if (/\d+号$/.test(name)) score -= 15;
    const cityName = clean(city).replace(/[省市]$/, '');
    if (cityName && addr.includes(cityName)) score += 15;
    return score;
  }

  function searchPlace(AMap, city, keyword, kind, retried = false) {
    return new Promise((resolve) => {
      AMap.plugin(['AMap.PlaceSearch'], () => {
        const search = new AMap.PlaceSearch({ city: city || '全国', citylimit: !!city, pageSize: 10, pageIndex: 1, extensions: 'base' });
        const handle = (state, result, isRetry) => {
          if (state === 'error' && !isRetry) {
            setTimeout(() => search.search(keyword, (s, r) => handle(s, r, true)), 250);
            return;
          }
          if (state !== 'complete') return resolve(null);
          const rawPois = (result && result.poiList && result.poiList.pois) || [];
          if (!rawPois.length) return resolve(null);
          const parsed = rawPois.filter((poi) => {
            const name = poi.name || '';
            if (/(?:市区|城区)$/.test(name)) return false;
            if (/^[\u4e00-\u9fa5]{2,4}市$/.test(name)) return false;
            if (/^(?:[\u4e00-\u9fa5]{2,8})(?:省|自治区)[\u4e00-\u9fa5]{2,4}市$/.test(name)) return false;
            if (kind === '交通' && /公交站|地铁站|停车场|大巴|专线|公安|分局|派出所/.test(name)) return false;
            return true;
          });
          if (!parsed.length) return resolve(null);
          const pois = parsed;
          const best = pois
            .map((poi) => ({ poi, score: scorePoi(poi, keyword, city, kind) }))
            .sort((a, b) => b.score - a.score)[0];
          if (!best || best.score < 20) return resolve(null);
          const poi = best.poi;
          const location = poi && poi.location;
          const lng = Number(location && (location.lng != null ? location.lng : location.getLng && location.getLng()));
          const lat = Number(location && (location.lat != null ? location.lat : location.getLat && location.getLat()));
          if (!poi || !Number.isFinite(lng) || !Number.isFinite(lat)) return resolve(null);
          resolve({ name: poi.name || keyword, address: poi.address || poi.district || '', lng, lat, typecode: poi.typecode || '' });
        };
        search.search(keyword, (state, result) => handle(state, result, retried));
      });
    });
  }

  // 途径城市没有内置经纬度时，用地理编码取城市中心，保证点位不会全部堆在主城市
  const cityCenterCache = {};
  function geocodeCity(AMap, name) {
    const key = clean(name).replace(/[省市]$/, '');
    if (!key) return Promise.resolve(null);
    if (cityCenterCache[key] !== undefined) return Promise.resolve(cityCenterCache[key]);
    return new Promise((resolve) => {
      AMap.plugin(['AMap.Geocoder'], () => {
        const geocoder = new AMap.Geocoder({ city: key });
        geocoder.getLocation(key, (state, result) => {
          const geo = state === 'complete' && result && result.geocodes && result.geocodes[0];
          const loc = geo && geo.location;
          if (!loc) { cityCenterCache[key] = null; return resolve(null); }
          const point = { lng: Number(loc.lng), lat: Number(loc.lat) };
          cityCenterCache[key] = Number.isFinite(point.lng) && Number.isFinite(point.lat) ? point : null;
          resolve(cityCenterCache[key]);
        });
      });
    });
  }

  // 宽松搜索：不限城市，但只接受地址属于当前城市的 POI，主要用于村/片区/餐馆名
  function searchPlaceLoose(AMap, city, keyword, kind) {
    return new Promise((resolve) => {
      AMap.plugin(['AMap.PlaceSearch'], () => {
        const search = new AMap.PlaceSearch({ city: '', citylimit: false, pageSize: 10, pageIndex: 1, extensions: 'base' });
        search.search(keyword, (state, result) => {
          if (state !== 'complete') return resolve(null);
          const pois = (result && result.poiList && result.poiList.pois) || [];
          if (!pois.length) return resolve(null);
          const cityName = clean(city).replace(/[省市]$/, '');
          const best = pois
            .filter((poi) => {
              const addr = clean([poi.pname, poi.cityname, poi.adname, poi.address].filter(Boolean).join(''));
              return !cityName || addr.includes(cityName);
            })
            .map((poi) => ({ poi, score: scorePoi(poi, keyword, city, kind) }))
            .sort((a, b) => b.score - a.score)[0];
          if (!best || best.score < 20) return resolve(null);
          const poi = best.poi;
          const location = poi.location;
          const lng = Number(location && (location.lng != null ? location.lng : location.getLng && location.getLng()));
          const lat = Number(location && (location.lat != null ? location.lat : location.getLat && location.getLat()));
          if (!Number.isFinite(lng) || !Number.isFinite(lat)) return resolve(null);
          resolve({ name: poi.name || keyword, address: poi.address || poi.district || '', lng, lat, typecode: poi.typecode || '' });
        });
      });
    });
  }

  function readPoiCache() {
    try { const value = JSON.parse(localStorage.getItem(POI_CACHE_KEY) || '{}'); return value && typeof value === 'object' ? value : {}; } catch (e) { return {}; }
  }
  function writePoiCache(cache) {
    try {
      const keys = Object.keys(cache);
      while (keys.length > POI_CACHE_MAX) delete cache[keys.shift()];
      localStorage.setItem(POI_CACHE_KEY, JSON.stringify(cache));
    } catch (e) { /* localStorage 不可用时忽略 */ }
  }
  function geocodePlace(AMap, keyword, city = '') {
    return new Promise((resolve) => {
      AMap.plugin(['AMap.Geocoder'], () => {
        const geocoder = new AMap.Geocoder({ city: city || '' });
        geocoder.getLocation(keyword, (state, result) => {
          const geo = state === 'complete' && result && result.geocodes && result.geocodes[0];
          const loc = geo && geo.location;
          if (!loc) return resolve(null);
          const lng = Number(loc.lng);
          const lat = Number(loc.lat);
          if (!Number.isFinite(lng) || !Number.isFinite(lat)) return resolve(null);
          resolve({ name: keyword, address: geo.formattedAddress || '', lng, lat, typecode: '交通枢纽' });
        });
      });
    });
  }

  async function searchPlaceWithFallbacks(AMap, city, keyword, kind) {
    if (/^(乘|坐|搭|乘坐)/.test(keyword)) return null;
    if (kind === '交通' || /机场$|站$/.test(keyword)) {
      let hubKeyword = String(keyword || '').trim();
      // 行程句可能把动作和地点写在一起（如“打车前往杭州东站”），只取地点部分。
      hubKeyword = hubKeyword
        .replace(/^(?:打车|乘车|乘坐(?:地铁|公交|大巴|出租车)?|驾车|自驾)?(?:前往|到达|到|去往|去|抵达)/, '')
        .replace(/^从.+?(?:到|前往|去往)/, '')
        .trim();
      const hub = hubKeyword.match(/[\u4e00-\u9fa5A-Za-z]{2,12}?(?:南站|东站|西站|北站|站|机场)/);
      if (hub) hubKeyword = hub[0];
      if (!hubKeyword) return null;
      // 交通枢纽优先在目的地城市内搜索，找不到再允许全国匹配。
      const localPoi = await searchPlace(AMap, city, hubKeyword, kind);
      if (localPoi) return localPoi;
      const globalPoi = await searchPlace(AMap, '', hubKeyword, kind);
      if (globalPoi) return globalPoi;
      const geo = await geocodePlace(AMap, hubKeyword, city);
      if (geo) return geo;
      return null;
    }
    let poi = await searchPlace(AMap, city, keyword, kind);
    if (poi) return poi;
    let fallback = keyword;
    if (kind === '餐饮') {
      const area = keyword.replace(FOOD_SUFFIX, '').trim();
      if (area && area !== keyword) fallback = area;
    } else if (kind !== '自由活动' && kind !== '交通') {
      const base = keyword.replace(/(竹筏|漂流|游船|索道|缆车|表演|演出|温泉|乐园)$/,'').trim();
      if (base && base !== keyword) fallback = base;
      else if (/十景$/.test(keyword)) fallback = keyword.replace(/十景$/, '');
      else fallback = keyword + '景区';
    }
    if (fallback && fallback !== keyword) {
      poi = await searchPlace(AMap, city, fallback, kind);
      if (poi) return poi;
    }
    // 仍然找不到时，逐步截短关键词，在当前城市内找相近位置
    const prefixes = [];
    if (keyword.length > 6) prefixes.push(keyword.slice(0, 6));
    if (keyword.length > 4) prefixes.push(keyword.slice(0, 4));
    if (keyword.length > 3) prefixes.push(keyword.slice(0, 3));
    for (const p of prefixes) {
      if (p === keyword || p === fallback) continue;
      poi = await searchPlace(AMap, city, p, kind);
      if (poi) return poi;
    }
    return searchPlaceLoose(AMap, city, fallback || keyword, kind);
  }
  function searchPlaceCached(AMap, city, keyword, kind) {
    const cache = readPoiCache();
    const cacheKey = clean(city) + '|' + clean(keyword) + '|' + clean(kind);
    if (cache[cacheKey]) return Promise.resolve(cache[cacheKey]);
    return searchPlaceWithFallbacks(AMap, city, keyword, kind).then((poi) => {
      if (poi) { cache[cacheKey] = poi; writePoiCache(cache); }
      return poi;
    });
  }

  function routeModeFor(group, vals) {
    const text = [vals && vals.transport, group && group.title, ...(group && group.items ? group.items.map((x) => x.name) : [])].filter(Boolean).join(' ').toLowerCase();
    return /步行|漫步|徒步|walk|hiking|trail/.test(text) ? 'walking' : 'driving';
  }
  function routeSegment(AMap, from, to, mode) {
    return new Promise((resolve) => {
      const plugin = mode === 'walking' ? 'AMap.Walking' : 'AMap.Driving';
      AMap.plugin([plugin], () => {
        const Router = mode === 'walking' ? AMap.Walking : AMap.Driving;
        const router = new Router({ hideMarkers: true });
        router.search(from, to, (status, result) => {
          if (status !== 'complete' || !result || !result.routes || !result.routes[0]) return resolve(null);
          const route = result.routes[0];
          const path = [];
          (route.steps || []).forEach((step) => (step.path || []).forEach((point) => path.push([point.lng, point.lat])));
          if (!path.length) return resolve(null);
          resolve({ path, distance: Number(route.distance) || 0, time: Number(route.time) || 0 });
        });
      });
    });
  }
  function fmtDistance(meters) {
    return meters >= 1000 ? (meters / 1000).toFixed(1) + ' km' : Math.round(meters) + ' m';
  }
  function fmtDuration(seconds) {
    const minutes = Math.max(1, Math.round(seconds / 60));
    return minutes >= 60 ? Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm' : minutes + 'm';
  }

  async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let cursor = 0;
    async function worker() {
      while (cursor < items.length) {
        const index = cursor++;
        out[index] = await fn(items[index], index);
      }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return out;
  }

  // 地图按需开启：先上报一次使用中，让服务端打开地图接口并种下访问凭证 cookie
  async function touchMapGate() {
    try {
      const response = await fetch('/api/map/activity', {
        method: 'POST',
        credentials: 'same-origin',
        keepalive: true,
        headers: { Accept: 'application/json' }
      });
      return !!(response && response.ok);
    } catch (e) {
      return false;
    }
  }

  async function loadConfig() {
    // config 需要同源 cookie 判断访问凭证，所以必须先 activity 再 config
    await touchMapGate();
    const response = await fetch('/api/map/config', {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      credentials: 'same-origin'
    });
    if (response.status === 429) throw new Error('MAP_BUSY');
    if (!response.ok) throw new Error('map config unavailable');
    return response.json();
  }

  function loadAmap(config) {
    if (window.AMap) return Promise.resolve(window.AMap);
    if (amapPromise) return amapPromise;
    if (!config || !config.key) return Promise.reject(new Error('NO_KEY'));
    if (config.securityCode) window._AMapSecurityConfig = { securityJsCode: config.securityCode };
    amapPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://webapi.amap.com/maps?v=2.0&key=' + encodeURIComponent(config.key);
      script.async = true;
      script.onload = () => (window.AMap ? resolve(window.AMap) : reject(new Error('AMap unavailable')));
      script.onerror = () => reject(new Error('AMap network error'));
      document.head.appendChild(script);
    });
    return amapPromise;
  }

  /* ---------------- 地图加载骨架 / 失败兜底 ----------------
     未配置 Key、脚本下载慢、瓦片首屏慢时，地图区会有一段空白。
     这里先铺一层骨架，地图 complete 后移除；超过 8 秒仍未就绪则换成可读的兜底提示，
     避免用户以为地图坏了。 */
  let mapOverlay = null;
  let mapOverlayTimer = null;

  function clearMapOverlay() {
    if (mapOverlayTimer) { clearTimeout(mapOverlayTimer); mapOverlayTimer = null; }
    if (mapOverlay && mapOverlay.parentNode) mapOverlay.parentNode.removeChild(mapOverlay);
    mapOverlay = null;
  }

  function mountMapOverlay(canvas, kind, title, desc) {
    if (!canvas) return null;
    if (!mapOverlay || mapOverlay.parentNode !== canvas) {
      clearMapOverlay();
      mapOverlay = document.createElement('div');
      canvas.appendChild(mapOverlay);
    }
    if (kind === 'fail') {
      mapOverlay.className = 'plan-map-skeleton is-fail';
      mapOverlay.innerHTML = '<b>' + escapeHtml(title) + '</b><span>' + escapeHtml(desc) + '</span>';
    } else {
      mapOverlay.className = 'plan-map-skeleton';
      mapOverlay.innerHTML = '<i></i><span>' + escapeHtml(title) + '</span>';
    }
    return mapOverlay;
  }

  function showLoadingOverlay(canvas) {
    mountMapOverlay(canvas, 'loading', t('地图加载中…', 'Loading map…'), '');
    if (mapOverlayTimer) clearTimeout(mapOverlayTimer);
    mapOverlayTimer = setTimeout(() => {
      mapOverlayTimer = null;
      if (!mapOverlay || !mapOverlay.parentNode) return;
      mountMapOverlay(canvas, 'fail', t('地图加载超时', 'The map is taking too long'),
        t('日程、天气与清单不受影响；刷新页面可重试，或到在线演示查看地图。',
          'Schedule, weather and packing list are unaffected. Refresh to retry, or view the map on the live demo.'));
    }, 8000);
  }

  function renderStopList(container, groups, markers) {
    const foodLegend = groups.some((group) => group.items.some((item) => item.type === '餐饮')) ? `<span>🍜 ${t('餐饮', 'Food')}</span>` : '';
    const transitLegend = groups.some((group) => group.items.some((item) => item.type === '交通')) ? `<span>🚄 ${t('交通', 'Transit')}</span>` : '';
    const approxLegend = groups.some((group) => group.items.some((item) => item.approx)) ? `<span>≈ ${t('近似位置', 'Approximate')}</span>` : '';
    const legend = `<div class="plan-map-legend">${groups.map((group) => `<span><i style="background:${group.color}"></i>${t('第 ' + group.day + ' 天', 'Day ' + group.day)}</span>`).join('')}${foodLegend}${transitLegend}${approxLegend}</div>`;
    container.innerHTML = legend + groups.map((group) => {
      const summary = group.summary && group.summary.routed ? ' · ' + fmtDistance(group.summary.distance) + ' · ' + fmtDuration(group.summary.time) : '';
      const emptyText = /返程|返家|travel home|heading home/i.test(group.title || '')
        ? t('返程日 · 无固定景点', 'Return day · no fixed stop')
        : t('自由活动 · 无可定位景点', 'Free time · no fixed stop');
      return `<div class="plan-map-day">
        <div class="plan-map-day-title" data-map-day="${group.day}"><i style="background:${group.color}"></i><span>${t('第 ' + group.day + ' 天', 'Day ' + group.day)}</span><em>${summary}</em></div>
        ${group.items.map((item) => item.unlocated
          ? `<span class="plan-map-stop unlocated"><b>?</b><span>${escapeHtml(item.name)} · ${t('未定位', 'not located')}</span></span>`
          : `<button class="plan-map-stop" type="button" data-map-index="${item.index}"><b>${item.index + 1}</b><span>${item.approx ? '≈ ' : ''}${escapeHtml(item.name)}</span></button>`).join('') || `<p class="plan-map-foot">${emptyText}</p>`}
      </div>`;
    }).join('');
    container.querySelectorAll('[data-map-day]').forEach((title) => {
      title.addEventListener('click', () => {
        const group = groups.find((item) => item.day === Number(title.dataset.mapDay));
        if (group && group.markers && group.markers.length) map.setFitView(group.markers, false, [40, 40, 40, 40], 16);
      });
    });
    container.querySelectorAll('[data-map-index]').forEach((button) => {
      button.addEventListener('click', () => {
        const item = markers[Number(button.dataset.mapIndex)];
        if (!item || !map) return;
        map.setZoomAndCenter(15, [item.lng, item.lat]);
        if (infoWindow) {
          if (item.popup) infoWindow.setContent(item.popup);
          infoWindow.open(map, [item.lng, item.lat]);
        }
      });
    });
  }
  function prepareMapDays(data, vals, destination) {
    const days = itineraryDays(data);
    const dest = destination || destinationFor(vals, data);
    if (!dest || !clean(dest.name)) return days;
    const city = clean(dest.name);
    const cityHighlights = (Array.isArray(dest.highlights) ? dest.highlights : [])
      .map((h) => clean(typeof h === 'string' ? h : (h && (h.name || h.title) || '')))
      .filter(Boolean);
    const fallbackHighlights = [];
    if (!cityHighlights.length) {
      (data.days || []).forEach((day) => {
        (day.schedule || []).forEach((item) => {
          const key = keywordFrom(item.activity || '');
          if (key && !fallbackHighlights.includes(key)) fallbackHighlights.push(key);
        });
      });
    }
    const anchorHighlights = cityHighlights.length ? cityHighlights : fallbackHighlights;
    // 多城市行程：每天用 day.city 指定检索城市；没有该字段时退回主目的地
    const knownCities = [city].concat((Array.isArray(vals && vals.waypoints) ? vals.waypoints : []).map((name) => clean(name)).filter(Boolean));
    const pickCity = (value) => {
      const name = clean(value);
      if (!name) return city;
      const hit = knownCities.find((item) => item === name || item.includes(name) || name.includes(item));
      return hit || name;
    };
    const isFlight = /飞机|航班|flight|air/i.test(String((vals || {}).transport || ''));
    // 老数据/AI 漏填 city 时按行程文本推断城市，仍有缺口的按天数比例分配
    const normCity = (s) => clean(s).replace(/[省市]$/, '');
    const dayText = (i) => {
      const src = (data && data.days || [])[i];
      if (!src) return '';
      const parts = [src.title || ''];
      (src.schedule || []).forEach((s) => parts.push(s.activity || ''));
      (src.meals || []).forEach((m) => parts.push(m.recommend || ''));
      return parts.join(' ');
    };
    const totalDays = days.length;
    const perCity = Math.max(1, Math.floor(totalDays / Math.max(1, knownCities.length)));
    const mainCount = Math.max(1, totalDays - perCity * Math.max(0, knownCities.length - 1));
    const cityByIndex = (i) => {
      if (knownCities.length <= 1 || i < mainCount) return city;
      const k = Math.min(knownCities.length - 1, 1 + Math.floor((i - mainCount) / perCity));
      return knownCities[k];
    };
    const resolveDayCity = (day, i) => {
      const direct = clean(day.city);
      if (direct) return pickCity(direct);
      const text = dayText(i);
      let best = '';
      let bestPos = -1;
      knownCities.forEach((name) => {
        const key = normCity(name);
        if (!key) return;
        const pos = text.lastIndexOf(key);
        if (pos > bestPos) { bestPos = pos; best = name; }
      });
      return bestPos >= 0 ? best : cityByIndex(i);
    };
    days.forEach((day, i) => {
      const dayCity = resolveDayCity(day, i);
      day.city = dayCity;
      const isMain = dayCity === city;
      // 主目的地用经纬度做近似兜底；途经城市没有坐标，只能走地名检索
      const cityAnchor = (name, offsetLng = 0, offsetLat = 0) => (isMain
        ? { keyword: name, name, time: '', type: '自由活动', free: true, lng: Number(dest.lon) + offsetLng, lat: Number(dest.lat) + offsetLat }
        : { keyword: name, name, time: '', type: '自由活动', free: false });
      const addAnchor = (stop, prepend = false) => {
        const key = clean(stop.keyword || stop.name).toLowerCase();
        if (!key || day.stops.some((item) => clean(item.keyword || item.name).toLowerCase() === key)) return;
        if (prepend) day.stops.unshift(stop);
        else day.stops.push(stop);
      };
      const hubLabels = isFlight
        ? { '三亚': '三亚凤凰国际机场', '南宁': '南宁吴圩国际机场' }
        : { '三亚': '三亚站', '南宁': '南宁东站' };
      // 行程数据若已给出返程枢纽（规则引擎会写入 returnHub），优先使用完整官方名称；
      // 否则从 transportPlan.inbound 中提取出发枢纽，避免把其他城市退化成“成都站”“北京机场”这类短名。
      const inboundText = String((data && data.transportPlan && (data.transportPlan.inbound || data.transportPlan.outbound)) || '');
      let inboundHub = (inboundText.match(/([\u4e00-\u9fa5A-Za-z]{2,12}?(?:南站|东站|西站|北站|站|机场))(?!路)/) || [])[1] || '';
      let inboundPrev;
      do { inboundPrev = inboundHub; inboundHub = inboundHub.replace(/^(?:从|到|在|前往|抵达|乘|坐|飞往|飞至|高铁|动车|火车|航班|飞机|去)+/, '').trim(); } while (inboundHub !== inboundPrev);
      const returnHub = day.returnHub || inboundHub || hubLabels[dayCity] || (dayCity + (isFlight ? '机场' : '站'));
      const isReturn = !!day.isReturn || /返程|返家|travel home|heading home/i.test(day.title || '');
      const drawableCount = () => day.stops.filter((stop) => stop.type !== '餐饮' || stop.foodSpecific).length;
      const addSpecificAnchors = (need) => {
        let added = 0;
        const have = new Set(day.stops.map((stop) => clean(stop.keyword || stop.name).toLowerCase()));
        for (const highlight of anchorHighlights) {
          const key = highlight.toLowerCase();
          if (!highlight || have.has(key)) continue;
          addAnchor({ keyword: highlight, name: highlight, time: '', type: '自由活动', free: true });
          have.add(key);
          added += 1;
          if (added >= need) break;
        }
      };
      if (isReturn) {
        if (!day.stops.some((stop) => stop.type === '交通')) {
          addAnchor({ keyword: returnHub, name: returnHub, time: '返程', type: '交通' });
        }
        if (isMain && drawableCount() < 2) addSpecificAnchors(2 - drawableCount());
      } else if (drawableCount() === 0) {
        if (isMain) addSpecificAnchors(2);
      } else if (drawableCount() < 2) {
        if (isMain) addSpecificAnchors(1);
      }
      day.stops.forEach((stop) => { stop.city = dayCity; });
    });
    return days;
  }

  async function build(data, vals) {
    const shell = document.getElementById('planMapShell');
    const canvas = document.getElementById('planMap');
    const stopList = document.getElementById('planMapStops');
    if (!shell || !canvas || !stopList) return;
    const token = ++buildToken;
    currentStops = [];
    shell.hidden = false;
    // 先销毁旧实例再清空 DOM：反过来会让 AMap 在清理图层时找不到节点而抛错
    if (map) { try { map.destroy(); } catch (e) { /* ignore */ } map = null; }
    canvas.innerHTML = '';
    clearMapOverlay();
    showLoadingOverlay(canvas);
    stopList.innerHTML = '';
    status(t('正在解析行程地点并生成地图…', 'Resolving itinerary places and generating the map…'));
    try {
      const config = await loadConfig();
      // 地图服务关闭时按原因区分：未配置 Key / 手动关闭 / 按需休眠
      if (config.enabled === false) {
        if (config.reason === 'not_configured') throw new Error('NO_KEY');
        if (config.reason === 'closed') throw new Error('MAP_CLOSED');
        throw new Error('MAP_IDLE');
      }
      const AMap = await loadAmap(config);
      if (token !== buildToken) return;
      const dest = destinationFor(vals, data);
      const city = dest ? dest.name : '';
      const initialCenter = dest && Number.isFinite(Number(dest.lon)) && Number.isFinite(Number(dest.lat))
        ? [Number(dest.lon), Number(dest.lat)]
        : [116.397, 39.908];
      map = new AMap.Map(canvas, { zoom: 11, center: initialCenter, viewMode: '2D', resizeEnable: true, scrollWheel: true, doubleClickZoom: true, lang: (window.i18n && window.i18n.lang === 'en') ? 'en' : 'zh_cn' });
      focusAnchor = (dest && Number.isFinite(Number(dest.lon)) && Number.isFinite(Number(dest.lat)))
        ? [Number(dest.lon), Number(dest.lat)]
        : initialCenter;
      // 显式打开滚轮/双击缩放，并放宽缩放级别，方便放大看街道与周边 POI
      if (map && typeof map.setStatus === 'function') {
        map.setStatus({ scrollWheel: true, doubleClickZoom: true, dragEnable: true, zoomEnable: true, keyboardEnable: false });
      }
      if (map && typeof map.setZooms === 'function') map.setZooms([4, 20]);
      infoWindow = new AMap.InfoWindow({ offset: new AMap.Pixel(0, -28) });
      // 地图渲染完成（首屏瓦片可见）后再撤掉骨架
      if (map && typeof map.on === 'function') map.on('complete', clearMapOverlay);
      await new Promise((resolve) => requestAnimationFrame(resolve));
      if (token !== buildToken) return;
      const days = prepareMapDays(data, vals, dest);
      const items = [];
      days.forEach((day, dayIndex) => day.stops.forEach((stop) => items.push({ ...stop, day: day.day, dayIndex, color: DAY_COLORS[dayIndex % DAY_COLORS.length] })));
      if (!items.length) {
        clearMapOverlay();
        status(t('暂时无法从行程中识别可定位地点。', 'No locatable places were found in this itinerary.'), 'empty');
        return;
      }
      status(t('正在搜索地点坐标…', 'Looking up place coordinates…'));
      const searchKeyword = (item) => {
        if (!(window.i18n && window.i18n.lang === 'en' && window.i18n.toZh)) return item.keyword;
        const zh = String(window.i18n.toZh(item.keyword) || '').split('·')[0].trim();
        return zh || item.keyword;
      };
      const located = await mapLimit(items, 2, async (item) => {
        const itemCity = clean(item.city) || city;
        const mainCity = itemCity === city;
        if (item.free && mainCity && dest && Number.isFinite(Number(dest.lon)) && Number.isFinite(Number(dest.lat))) {
          return {
            ...item,
            poi: {
              name: item.name || dest.name,
              address: '',
              lng: Number.isFinite(Number(item.lng)) ? Number(item.lng) : Number(dest.lon),
              lat: Number.isFinite(Number(item.lat)) ? Number(item.lat) : Number(dest.lat)
            }
          };
        }
        return { ...item, poi: await searchPlaceCached(AMap, itemCity, searchKeyword(item), item.type) };
      });
      if (token !== buildToken) return;
      const valid = located.filter((item) => item.poi);
      const unlocated = located.filter((item) => !item.poi);
      const approxBase = dest && Number.isFinite(Number(dest.lon)) && Number.isFinite(Number(dest.lat))
        ? { lng: Number(dest.lon), lat: Number(dest.lat) }
        : null;
      // 主城市直接用目的地坐标；途经城市实时地理编码取城市中心
      const centers = {};
      if (approxBase) centers[city] = approxBase;
      const pendingCities = [...new Set(unlocated.map((item) => clean(item.city) || city))]
        .filter((name) => name && !centers[name]);
      await Promise.all(pendingCities.map(async (name) => {
        const point = await geocodeCity(AMap, name);
        if (point) centers[name] = point;
      }));
      if (token !== buildToken) return;
      const seenApprox = new Set();
      const approxCandidates = unlocated.filter((item) => {
        if (!centers[clean(item.city) || city]) return false;
        if (item.type === '交通' || item.type === '自由活动') return false;
        if (item.type === '餐饮' && !item.foodSpecific) return false;
        const key = (clean(item.city) || city) + '|' + clean(item.keyword).toLowerCase();
        if (seenApprox.has(key)) return false;
        seenApprox.add(key);
        return true;
      });
      const approximate = approxCandidates.map((item, i) => {
        const base = centers[clean(item.city) || city];
        const angle = i * 2.399963;
        const radius = 0.02 + (i % 3) * 0.009;
        return {
          ...item,
          approx: true,
          poi: {
            name: item.keyword,
            address: '',
            lng: base.lng + Math.cos(angle) * radius,
            lat: base.lat + Math.sin(angle) * radius * 0.75,
            typecode: ''
          }
        };
      });
      const approxItems = approxCandidates;
      const unlocatedShown = unlocated.filter((item) => !approxItems.includes(item)).filter((item) => item.type !== '餐饮' || item.foodSpecific);
      const mapped = valid.concat(approximate);
      const markerItems = [];
      const markerObjects = [];
      const groupsByDay = new Map();
      days.forEach((day, dayIndex) => {
        groupsByDay.set(day.day, { day: day.day, title: day.title || '', city: day.city || '', color: DAY_COLORS[dayIndex % DAY_COLORS.length], path: [], cityPath: [], transferSegments: [], markers: [], items: [] });
      });
      mapped.forEach((item, index) => {
        const poiName = clean(item.poi.name || '');
        if (/(?:市区|城区|市中心)$/.test(poiName)) return;
        if (/周边$|附近$/.test(poiName) || /周边$|附近$/.test(item.keyword || '')) return;
        if (/^[\u4e00-\u9fa5]{2,4}市$/.test(poiName)) return;
        if (/^(?:[\u4e00-\u9fa5]{2,8})(?:省|自治区)[\u4e00-\u9fa5]{2,4}市$/.test(poiName)) return;
        const position = [item.poi.lng, item.poi.lat];
        const enNow = !!(window.i18n && window.i18n.lang === 'en');
        const isApprox = !!item.approx;
        const popupName = item.keyword || item.poi.name;
        const matchedName = isApprox
          ? (enNow ? 'Approximate location (city centre)' : '近似位置（城市中心）')
          : (!enNow && item.poi.name && item.poi.name !== popupName ? item.poi.name : '');
        const popupAddress = isApprox || enNow ? '' : (item.poi.address || '');
        const matchLabel = enNow ? 'Map match: ' : '地图匹配：';
        const popup = '<b>' + escapeHtml(popupName) + '</b><br>' + escapeHtml(item.time || '')
          + (matchedName ? '<br><span class="plan-map-match">' + matchLabel + escapeHtml(matchedName) + '</span>' : '')
          + (popupAddress ? '<br>' + escapeHtml(popupAddress) : '');
        const typeLabel = isApprox ? (enNow ? 'Approx.' : '近似') : (enNow ? (TYPE_EN[item.type] || item.type || '') : (item.type || ''));
        const isFood = item.type === '餐饮';
        const isFree = item.type === '自由活动';
        const isTransit = item.type === '交通';
        const marker = new AMap.Marker({
          position,
          title: (item.keyword && /机场$|站$/.test(item.keyword)) ? item.keyword : item.poi.name,
          content: `<div class="plan-map-pin${isApprox ? ' approx' : ''}${isFood ? ' food' : ''}${isFree ? ' free' : ''}${isTransit ? ' transit' : ''}" style="--c:${item.color}">${isApprox ? '≈' : (isTransit ? '🚄' : (isFree ? '☕' : (isFood ? '🍜' : item.day)))}</div>`,
          offset: new AMap.Pixel(-13, -13),
          label: { content: `<span class="plan-map-label">D${item.day} · ${typeLabel}</span>`, direction: 'top' }
        });
        marker.on('click', () => { infoWindow.setContent(popup); infoWindow.open(map, position); });
        map.add(marker);
        markerObjects.push(marker);
        markerItems[index] = { ...item, ...item.poi, lng: item.poi.lng, lat: item.poi.lat, position, popup, approx: item.approx };
        const group = groupsByDay.get(item.day);
        group.path.push(position);
        group.cityPath.push(clean(item.city) || clean(group.city));
        group.markers.push(marker);
        group.items.push({ ...item, index, name: (window.i18n && window.i18n.lang === 'en') ? (item.keyword || item.poi.name) : item.poi.name, approx: item.approx });
      });
      unlocatedShown.forEach((item) => {
        const group = groupsByDay.get(item.day);
        if (group) group.items.push({ ...item, index: -1, name: item.keyword, unlocated: true });
      });
      const groups = [...groupsByDay.values()];
      groups.forEach((group) => {
        group.summary = { routed: false, distance: 0, time: 0 };
      });
      renderStopList(stopList, groups, markerItems);
      currentStops = markerItems;
      if (markerObjects.length) map.setFitView(markerObjects, false, [120, 70, 110, 70], 15);
      const routeTasks = [];
      groups.forEach((group) => {
        for (let i = 0; i < group.path.length - 1; i++) {
          // 跨城移动用虚线直连（不当作市内驾驶路线，避免里程/耗时被算成几十小时）
          if (group.cityPath[i] && group.cityPath[i + 1] && group.cityPath[i] !== group.cityPath[i + 1]) {
            group.transferSegments.push([group.path[i], group.path[i + 1]]);
            continue;
          }
          routeTasks.push({ group, from: group.path[i], to: group.path[i + 1], mode: routeModeFor(group, vals) });
        }
      });
      if (routeTasks.length) status(t('正在计算每日路线…', 'Calculating daily routes…'));
      const routeResults = await mapLimit(routeTasks, 3, async (task) => ({ task, route: await routeSegment(AMap, task.from, task.to, task.mode) }));
      groups.forEach((group) => { group.routePath = []; });
      routeResults.forEach(({ task, route }) => {
        if (route && route.path.length) {
          task.group.routePath.push(...route.path);
          task.group.summary.distance += route.distance;
          task.group.summary.time += route.time;
          task.group.summary.routed = true;
        } else {
          task.group.routePath.push(task.from, task.to);
        }
      });
      groups.forEach((group) => {
        if (group.routePath.length > 1) {
          const lineStyle = group.summary.routed ? 'solid' : 'dashed';
          map.add(new AMap.Polyline({ path: group.routePath, strokeColor: '#ffffff', strokeWeight: 7, strokeOpacity: 0.95, strokeStyle: lineStyle, lineJoin: 'round' }));
          map.add(new AMap.Polyline({ path: group.routePath, strokeColor: group.color, strokeWeight: 4, strokeOpacity: 0.95, strokeStyle: lineStyle, lineJoin: 'round' }));
        }
        (group.transferSegments || []).forEach((segment) => {
          map.add(new AMap.Polyline({ path: segment, strokeColor: '#94a3b8', strokeWeight: 3, strokeOpacity: 0.9, strokeStyle: 'dashed', lineJoin: 'round' }));
        });
      });
      // 跨天换城（如第 3 天三亚 → 第 4 天海口）用一条浅灰虚线连起来，让整条路线一眼可见
      for (let i = 0; i < groups.length - 1; i++) {
        const from = groups[i].path[groups[i].path.length - 1];
        const to = groups[i + 1].path[0];
        if (!from || !to) continue;
        if (!groups[i].city || !groups[i + 1].city || groups[i].city === groups[i + 1].city) continue;
        map.add(new AMap.Polyline({ path: [from, to], strokeColor: '#94a3b8', strokeWeight: 2, strokeOpacity: 0.85, strokeStyle: 'dashed', lineJoin: 'round' }));
      }
      renderStopList(stopList, groups, markerItems);
      const drawableDays = groups.filter((group) => group.path.length > 1);
      const routedDays = drawableDays.filter((group) => group.summary.routed).length;
      const noRouteDays = groups.length - drawableDays.length;
      const hiddenFood = unlocated.length - approximate.length - unlocatedShown.length;
      const unlocatedText = unlocatedShown.length ? (t(' · ' + unlocatedShown.length + ' 个未定位', ' · ' + unlocatedShown.length + ' not located')) : '';
      const approxText = approximate.length ? (t(' · ' + approximate.length + ' 个近似位置', ' · ' + approximate.length + ' approximate locations')) : '';
      const hiddenText = hiddenFood ? (t(' · ' + hiddenFood + ' 条餐饮推荐未定位', ' · ' + hiddenFood + ' food recommendations not located')) : '';
      const noRouteText = noRouteDays ? t('；其余 ' + noRouteDays + ' 天无可连线地点', '; ' + noRouteDays + ' days have no connectable stops') : '';
      clearMapOverlay();
      const stamp = new Date();
      const stampText = ('0' + stamp.getHours()).slice(-2) + ':' + ('0' + stamp.getMinutes()).slice(-2);
      status(t('已标记 ' + mapped.length + '/' + items.length + ' 个地点' + unlocatedText + approxText + hiddenText + '；已绘制 ' + routedDays + '/' + drawableDays.length + ' 条每日路线' + noRouteText + '。', 'Marked ' + mapped.length + '/' + items.length + ' places' + unlocatedText + approxText + hiddenText + '; drew ' + routedDays + '/' + drawableDays.length + ' daily routes' + noRouteText + '.') + ' · ' + stampText + (t(' 已同步', ' synced')));
    } catch (error) {
      clearMapOverlay();
      const code = error && error.message;
      if (code === 'NO_KEY') {
        status(t('地图服务尚未配置，暂时无法生成地图；日程、天气与清单不受影响。', 'The map service is not configured, so the map cannot be generated right now. Schedule, weather and packing list are unaffected.'));
      } else if (code === 'MAP_CLOSED') {
        mountMapOverlay(canvas, 'fail', t('地图暂时关闭', 'The map is temporarily closed'),
          t('当前地图服务已暂停，日程、天气与清单不受影响。',
            'Map service is paused. Schedule, weather and packing list are unaffected.'));
        status(t('地图服务暂时关闭中。', 'The map service is temporarily paused.'));
      } else if (code === 'MAP_IDLE') {
        mountMapOverlay(canvas, 'fail', t('地图暂未开启', 'The map is not active yet'),
          t('请刷新页面重试；日程、天气与清单不受影响。',
            'Refresh the page to retry. Schedule, weather and packing list are unaffected.'));
        status(t('地图服务当前处于休眠状态，刷新页面即可恢复。', 'The map service is idle. Refresh the page to resume it.'));
      } else if (code === 'MAP_BUSY') {
        mountMapOverlay(canvas, 'fail', t('操作太频繁', 'Too many requests'),
          t('请稍等片刻再试；日程、天气与清单不受影响。',
            'Please wait a moment and try again. Schedule, weather and packing list are unaffected.'));
        status(t('操作太频繁，请稍等片刻后再试。', 'Too many requests. Please wait a moment and try again.'));
      } else {
        mountMapOverlay(canvas, 'fail', t('地图加载失败', 'The map failed to load'),
          t('请检查网络后刷新重试；日程、天气与清单不受影响。',
            'Check your network and refresh to retry. Schedule, weather and packing list are unaffected.'));
        status(t('高德地图加载失败，请检查地图 Key、安全密钥和网络。', 'AMap failed to load. Check the map key, security code and network.'));
      }
    }
  }

  function focusHotel(lng, lat, name) {
    const x = Number(lng), y = Number(lat);
    if (!map || !window.AMap || !Number.isFinite(x) || !Number.isFinite(y)) return;
    if (hotelMarker) { try { map.remove(hotelMarker); } catch (e) { /* ignore */ } }
    hotelMarker = new AMap.Marker({
      position: [x, y],
      content: '<div class="map-hotel">🏨</div>',
      offset: new AMap.Pixel(-17, -17),
      title: name || '酒店'
    });
    map.add(hotelMarker);
    map.setZoomAndCenter(15, [x, y]);
    if (infoWindow) {
      infoWindow.setContent('<b>' + escapeHtml(name || '酒店') + '</b><br>' + t('酒店', 'Hotel'));
      infoWindow.open(map, [x, y]);
    }
  }

  function focusStop(day, activity) {
    if (!map || !currentStops.length) return;
    const dayNumber = Number(day);
    const text = String(activity || '').trim().toLowerCase();
    const target = currentStops.find((item) => Number(item.day) === dayNumber && text && (
      String(item.keyword || '').toLowerCase().includes(text) || text.includes(String(item.keyword || '').toLowerCase())
    )) || currentStops.find((item) => Number(item.day) === dayNumber);
    if (!target) return;
    map.setZoomAndCenter(16, target.position);
    if (infoWindow) {
      infoWindow.setContent(target.popup || ('<b>' + escapeHtml(target.keyword || target.name || '') + '</b>'));
      infoWindow.open(map, target.position);
    }
  }

  function zoomIn() {
    if (!map) return;
    const z = Number(map.getZoom && map.getZoom()) || 11;
    // 全省视野时直接放大落在山里；先回到主目的地再逐级放大
    if (z <= 10.5 && focusAnchor && typeof map.setZoomAndCenter === 'function') {
      map.setZoomAndCenter(Math.min(20, z + 1), focusAnchor);
      return;
    }
    if (typeof map.zoomIn === 'function') map.zoomIn();
  }
  function zoomOut() { if (map && typeof map.zoomOut === 'function') map.zoomOut(); }
  function getZoom() { return map && typeof map.getZoom === 'function' ? map.getZoom() : null; }

  const api = { build, focusHotel, focusStop, itineraryDays, prepareMapDays, zoomIn, zoomOut, getZoom };
  if (typeof window !== 'undefined') window.planMap = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();

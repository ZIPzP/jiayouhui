'use strict';

// 返程日服务端硬校准：不依赖模型是否遵守提示词。
// 返程车早于中午时，最后一天只保留退房、用餐和前往车站等必要安排。
const TRAIN_RE = /\b([GCDKTZ]\d{1,5})\b/gi;
const ESSENTIAL_RE = /(退房|退宿|早餐|午餐|晚餐|用餐|酒店|民宿|客栈|车站|机场|打车|出租|网约车|地铁|公交|高铁|动车|火车|航班|飞机|值机|安检|检票|候车|返程|返沪|返京|返家|出发|前往|抵达|check.?out|breakfast|lunch|dinner|hotel|station|airport|taxi|train|flight|check.?in|security|boarding|depart|return)/i;
const HUB_OR_STAY_RE = /(车站|机场|高铁站|火车站|地铁站|汽车站|航站楼|酒店|民宿|客栈|station|airport|hotel)/i;
const TOUR_ACTION_RE = /(游览|参观|游玩|漫步|逛街|喝茶|打卡|观景|看景|游船|游湖|散步|购物|演出|夜游|祈福|拜佛|烧香|景区|景点|公园|博物馆|纪念馆|古镇|古村|湿地|植物园|动物园|乐园|茶园|茶山|步行街|老街|古街|码头|touring|visit|sightseeing|museum|park|temple|tea|garden|market|show|shopping)/i;
const PLACE_HINT_RE = /(湖|山|街|村|岛|园|馆|塔|峰|寺|庙|桥|堤|泉|瀑|洞|谷|峡|海|江|河|溪|湾|滩|road|street|lake|mountain|village|island|garden|museum|pagoda)/i;
const STRONG_ESSENTIAL_RE = /(退房|退宿|早餐|午餐|晚餐|用餐|寄存|取行李|值机|安检|检票|候车|返程|返沪|返京|返家|返回|check.?out|breakfast|lunch|dinner|meal|check.?in|boarding)/i;

function parseClock(value) {
  const m = String(value || '').match(/(\d{1,2})[:：](\d{2})/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return { h, min, minutes: h * 60 + min, label: `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}` };
}

function uniqueTrainNumbers(text) {
  const out = [];
  for (const m of String(text || '').matchAll(TRAIN_RE)) {
    const no = m[1].toUpperCase();
    if (!out.includes(no)) out.push(no);
  }
  return out;
}

function selectedTrainNumbers(text) {
  // “若选上午班次（如 G7686）”“备选 G7640”只是可选说明，不能当成已选择的返程。
  const clauses = String(text || '').split(/[。；;，,\n]/);
  const selected = clauses.filter((clause) => !/(若|如果|备选|如选|可选|也可|改选|alternative|if\s+you|optional)/i.test(clause));
  return uniqueTrainNumbers(selected.join(' '));
}

function isEssentialItem(item) {
  const activity = String(item && item.activity || '').trim();
  const detail = String(item && item.detail || '').trim();
  const text = `${activity} ${detail}`.trim();
  if (!activity || !ESSENTIAL_RE.test(text)) return false;
  // 只根据计划动作判断游览：说明里的“不再安排任何景点”是约束，不是游览安排。
  if (TOUR_ACTION_RE.test(activity)) return false;
  if (HUB_OR_STAY_RE.test(text) || STRONG_ESSENTIAL_RE.test(text)) return true;
  return !PLACE_HINT_RE.test(text);
}

function findInbound(plan, fallbackTrains) {
  const list = Array.isArray(plan && plan.realTrains && plan.realTrains.inbound)
    ? plan.realTrains.inbound
    : (Array.isArray(fallbackTrains) ? fallbackTrains : []);
  if (!list.length) return null;
  const text = [
    plan && plan.transportPlan && plan.transportPlan.inbound,
    ...((plan && plan.days || []).slice(-1)[0]?.schedule || []).map((item) => [item && item.activity, item && item.detail].filter(Boolean).join(' '))
  ].filter(Boolean).join(' ');
  const mentioned = selectedTrainNumbers(text);
  for (const no of mentioned) {
    const row = list.find((item) => String(item.no || '').toUpperCase() === no);
    if (row) return { row, mentioned: true };
  }
  return null;
}

function formatGuard(plan, row, departure, removed, dayNo, lang) {
  const no = String(row.no || '').trim();
  const reason = lang === 'en'
    ? `Return train ${no} departs at ${departure.label}; day ${dayNo} only keeps checkout, meals and station transfers.`
    : `按返程车次 ${no} ${departure.label} 倒推，第 ${dayNo} 天仅保留退房、用餐和前往车站；不再安排景点。`;
  return {
    applied: true,
    day: dayNo,
    trainNo: no,
    departure: departure.label,
    from: row.fromName || row.from || '',
    to: row.toName || row.to || '',
    reason,
    removed: removed.map((item) => ({ time: item.time || '', activity: item.activity || '' }))
  };
}

/**
 * 对 plan 做原地校准并返回 plan。只处理最后一天、且能识别到明确返程车次的情况。
 * options: { lang, inbound }。inbound 可作为 plan.realTrains 缺失时的后备。
 */
function applyReturnDayGuard(plan, options = {}) {
  if (!plan || !Array.isArray(plan.days) || !plan.days.length) return plan;
  const day = plan.days[plan.days.length - 1];
  if (!day || !Array.isArray(day.schedule) || !day.schedule.length) return plan;
  // 一天游的“去程/返程”往往混在同一天，避免把全部安排删空。
  if (plan.days.length < 2) return plan;
  const found = findInbound(plan, options.inbound);
  if (!found || !found.row) return plan;
  const dep = parseClock(found.row.fromTime);
  if (!dep || dep.minutes >= 12 * 60) return plan;

  const removed = [];
  const kept = [];
  for (const item of day.schedule) {
    if (isEssentialItem(item)) kept.push(item);
    else removed.push(item);
  }
  // 若模型已经自行尊重提示词（没有冲突），仍写入校准标记，但不重写当天内容。
  if (!removed.length) {
    plan.returnGuard = {
      applied: true,
      day: Number(day.day) || plan.days.length,
      trainNo: String(found.row.no || ''),
      departure: dep.label,
      from: found.row.fromName || found.row.from || '',
      to: found.row.toName || found.row.to || '',
      reason: options.lang === 'en'
        ? `Return train ${found.row.no} departs at ${dep.label}; day ${day.day} keeps only checkout, meals and station transfers.`
        : `按返程车次 ${found.row.no} ${dep.label} 倒推，第 ${day.day} 天仅保留退房、用餐和前往车站；不再安排景点。`,
      removed: []
    };
    return plan;
  }
  day.schedule = kept;
  if (!day.schedule.length) {
    day.schedule.push({
      time: options.lang === 'en' ? 'Morning' : '上午',
      activity: options.lang === 'en'
        ? `Check out and head to the station for return train ${found.row.no} (${dep.label}).`
        : `退房、前往车站，乘 ${found.row.no}（${dep.label}）返程。`,
      detail: ''
    });
  }
  day.title = options.lang === 'en'
    ? `Check out and take return train ${found.row.no}`
    : `退房·出发去车站，乘 ${found.row.no} 返程`;
  day.transport = options.lang === 'en'
    ? `Return by train ${found.row.no} at ${dep.label}; only checkout, meals and station transfer today.`
    : `返程车 ${found.row.no} ${dep.label}；当天只保留退房、用餐和前往车站。`;
  plan.returnGuard = formatGuard(plan, found.row, dep, removed, Number(day.day) || plan.days.length, options.lang);
  return plan;
}

module.exports = { applyReturnDayGuard, parseClock, findInbound };

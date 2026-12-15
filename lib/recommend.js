'use strict';
/**
 * 出行推荐引擎：
 * - 配置了 AI Key 时，调用大模型根据“目的地 + 出行月份 + 时长 + 人群”生成个性化打包清单与攻略；
 * - 未配置或调用失败时，自动降级为内置规则引擎（packing-db.json），保证开箱即用。
 */
const fs = require('fs');
const path = require('path');
const ai = require('./ai');

const DATA_DIR = path.join(__dirname, '..', 'data');
/* 英文翻译表：打包物品与目的地数据（构建时生成，无运行时依赖） */
function loadI18n(file) { try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf8')); } catch (e) { return {}; } }
const PACK_I18N = loadI18n('packing-i18n.json');
const DEST_I18N = loadI18n('dest-i18n.json');
const trP = (s) => (PACK_I18N[String(s)] || s);
const trD = (s) => (DEST_I18N[String(s)] || s);
const SEASON_EN = { '春': 'spring', '夏': 'summer', '秋': 'autumn', '冬': 'winter' };
const MONTH_EN = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const SEASON_ADVICE_EN = {
  '春': 'Spring warms up quickly but day-night temperature gaps are wide and it can be misty — layer up and carry an umbrella.',
  '夏': 'Hot and rainy with strong UV — use sun protection, drink plenty of water and pack rain gear for afternoon thunderstorms.',
  '秋': 'Clear skies but wider day-night gaps — add a light jacket in the evening and moisturise in the dry air.',
  '冬': 'Cold, and damper regions feel colder — warm clothing is essential.'
};
const daysEn = (s) => String(s || '').replace(/(\d+)\s*-\s*(\d+)\s*天/, '$1–$2 days').replace(/(\d+)\s*天/, '$1 days');

/** 把「行程规划」压缩成安全、可提示的上下文，避免把任意大对象直接塞给模型 */
function ctxText(v, max) {
  const s = Array.isArray(v) ? v.join('；') : String(v == null ? '' : v);
  return s.replace(/\s+/g, ' ').trim().slice(0, max || 240);
}
/** 把前端传来的行程上下文规范成固定结构 */
function normalizeTripContext(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const days = (Array.isArray(raw.days) ? raw.days : []).slice(0, 14).map((d, i) => ({
    day: Number(d && d.day) || i + 1,
    title: ctxText(d && d.title, 120),
    schedule: ctxText(d && d.schedule, 500),
    meals: ctxText(d && d.meals, 220),
    transport: ctxText(d && d.transport, 120),
    accommodation: ctxText(d && d.accommodation, 120)
  }));
  const out = {
    title: ctxText(raw.title, 160),
    summary: ctxText(raw.summary, 500),
    notes: ctxText(raw.notes, 300),
    transportPlan: ctxText(raw.transportPlan, 500),
    dietaryNotes: ctxText(raw.dietaryNotes, 300),
    tips: ctxText(raw.tips, 500),
    days
  };
  return (out.title || out.summary || out.notes || out.transportPlan || out.dietaryNotes || out.tips || days.length) ? out : null;
}
/** 把行程上下文拼成可读文本，供装备匹配与提示词使用 */
function tripContextText(ctx) {
  const c = normalizeTripContext(ctx);
  if (!c) return '';
  const out = [];
  if (c.title) out.push(c.title);
  if (c.summary) out.push(c.summary);
  if (c.notes) out.push(c.notes);
  if (c.transportPlan) out.push(c.transportPlan);
  if (c.dietaryNotes) out.push(c.dietaryNotes);
  out.push(...c.days.map((d) => ['D' + d.day, d.title, d.schedule, d.transport, d.accommodation].filter(Boolean).join(' ')));
  return out.join(' | ');
}
/** 把行程上下文转成提示词片段 */
function tripContextPrompt(ctx) {
  const c = normalizeTripContext(ctx);
  if (!c) return '';
  const lines = [];
  if (c.title) lines.push('- 行程标题：' + c.title);
  if (c.summary) lines.push('- 行程概述：' + c.summary);
  if (c.notes) lines.push('- 用户其他需求：' + c.notes);
  if (c.transportPlan) lines.push('- 交通安排：' + c.transportPlan);
  if (c.dietaryNotes) lines.push('- 忌口与用餐：' + c.dietaryNotes);
  c.days.forEach((d) => lines.push('- D' + d.day + (d.title ? ' ' + d.title : '') + '：' + [d.schedule, d.meals, d.transport, d.accommodation].filter(Boolean).join('；')));
  if (c.tips) lines.push('- 原行程提醒：' + c.tips);
  return '\n\n【已有行程规划，生成打包清单时必须结合】\n' + lines.join('\n') + '\n请重点根据逐日活动补充对应装备（如徒步→登山鞋/护膝/雨衣，海边→泳衣/防水袋，高原→防高反，夜间活动→照明等），并在 tips 中用一句话呼应这次行程。';
}
let destCache = null;
let packCache = null;

/** 加载目的地数据（带缓存） */
function loadDestinations() {
  if (destCache) return destCache;
  destCache = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'destinations.json'), 'utf8')).destinations || [];
  return destCache;
}

/** 加载打包清单规则库（带缓存） */
function loadPackingDb() {
  if (packCache) return packCache;
  packCache = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'packing-db.json'), 'utf8'));
  return packCache;
}

/* 超详细·懒人配套：带了某物，就补上配套小物 */
const COMPANION = [
  { key: '防晒', extra: [ { category: '洗护防晒', name: '面部清洁乳/卸妆', reason: '涂了防晒/化了妆，晚上要彻底清洁', priority: 2 }, { category: '洗护防晒', name: '洗面奶', reason: '配合防晒霜日常清洁', priority: 2 } ] },
  { key: '湿巾', extra: [ { category: '出行装备', name: '小包纸巾', reason: '湿巾配纸巾，擦手擦嘴都方便', priority: 2 }, { category: '出行装备', name: '垃圾袋', reason: '收纳湿巾等随身垃圾', priority: 2 } ] },
  { key: '墨镜', extra: [ { category: '出行装备', name: '眼镜盒/眼镜布', reason: '墨镜收纳防刮', priority: 2 } ] },
  { key: '泳衣', extra: [ { category: '出行装备', name: '速干毛巾', reason: '游泳后擦干不感冒', priority: 2 }, { category: '出行装备', name: '防水袋', reason: '装湿泳衣/手机防水', priority: 2 } ] },
  { key: '驱蚊', extra: [ { category: '药品健康', name: '止痒膏/风油精', reason: '被咬后及时止痒', priority: 2 } ] },
  { key: '相机', extra: [ { category: '电子设备', name: '备用电池/存储卡', reason: '拍照不停电、不爆卡', priority: 2 } ] },
  { key: '充电', extra: [ { category: '电子设备', name: '多口充电头', reason: '一家人设备一起充', priority: 2 } ] },
  { key: '药', extra: [ { category: '药品健康', name: '小药盒', reason: '分装常用药，随身带一份', priority: 2 } ] },
  { key: '运动鞋', extra: [ { category: '药品健康', name: '创可贴/防磨脚贴', reason: '新鞋磨脚救急', priority: 2 } ] }
];
/* 行程规划上下文补充物品 */
const CONTEXT_ITEMS = {
  hike: [
    { category: '出行装备', name: '护膝', reason: '徒步/登山日保护膝盖', priority: 2 },
    { category: '出行装备', name: '头灯/手电', reason: '清晨或夜间户外活动照明', priority: 2 },
    { category: '衣物鞋帽', name: '速干衣裤', reason: '徒步出汗后保持干爽', priority: 2 },
    { category: '出行装备', name: '能量棒/电解质水', reason: '长时间户外及时补充体力', priority: 2 }
  ],
  longTravel: [
    { category: '出行装备', name: 'U型枕+眼罩', reason: '长途飞机/高铁休息', priority: 1 }
  ],
  drive: [
    { category: '药品健康', name: '晕车贴', reason: '盘山路、大巴或自驾防晕车', priority: 2 }
  ]
};
/* 超详细·懒人补充包 */
const DETAILED_EXTRA = [
  { category: '证件财务', name: '现金零钱', reason: '部分小摊只收现金', priority: 1 },
  { category: '洗护防晒', name: '便携洗漱包', reason: '牙膏牙刷毛巾梳子一包搞定', priority: 2 },
  { category: '洗护防晒', name: '棉签/指甲刀', reason: '小物救急', priority: 1 },
  { category: '电子设备', name: '数据线×2+移动电源', reason: '设备多，充电不排队', priority: 2 },
  { category: '电子设备', name: '耳机', reason: '路上解闷、不打扰别人', priority: 1 },
  { category: '出行装备', name: '密封袋', reason: '装湿毛巾/脏衣物/零食', priority: 2 },
  { category: '出行装备', name: '便携衣架', reason: '挂晾洗过的衣物', priority: 1 },
  { category: '出行装备', name: 'U型枕+眼罩', reason: '长途交通休息', priority: 1 },
  { category: '药品健康', name: '碘伏棉签', reason: '小磕碰即时处理', priority: 2 },
  { category: '药品健康', name: '晕车贴', reason: '老人孩子长途更安心', priority: 2 },
  { category: '药品健康', name: '肠胃药/退烧药', reason: '水土不服应急', priority: 3 },
  { category: '衣物鞋帽', name: '一次性内裤', reason: '懒人免洗', priority: 2 }
];

/** 按月份推出季节（春/夏/秋/冬），用于季节装备 */
function seasonFromMonth(month) {
  const m = Number(month) || new Date().getMonth() + 1;
  if ([3, 4, 5].includes(m)) return '春';
  if ([6, 7, 8].includes(m)) return '夏';
  if ([9, 10, 11].includes(m)) return '秋';
  return '冬';
}

/** 月份数字转中文月份标签 */
function monthName(month) {
  return `${Number(month) || new Date().getMonth() + 1}月`;
}

/** 规则引擎：合并通用 + 季节 + 人群 + 目的地特色 */
function buildRuleBased(params, lang) {
  const en = lang === 'en';
  const { destination, month, durationDays, mode, notes, tripContext } = params;
  const ctx = normalizeTripContext(tripContext);
  const season = seasonFromMonth(month);
  const db = loadPackingDb();
  const seen = new Set();
  const items = [];
  const add = (it) => {
    if (!it || seen.has(it.name)) return;
    seen.add(it.name);
    const o = Object.assign({}, it);
    o._zh = it.name; // 保留中文名用于「超详细配套」匹配
    if (en) { o.name = trP(it.name); o.reason = trP(it.reason); o.category = trP(it.category); }
    items.push(o);
  };

  (db.generic || []).forEach(add);
  (db.seasons[season] || []).forEach(add);
  if (Number(params.elderly) > 0) (db.travelers.elderly || []).forEach(add);
  if (Number(params.adults) > 0) (db.travelers.adult || []).forEach(add);
  if (Number(params.children) > 0) (db.travelers.child || []).forEach(add);

  const tagMap = { '海滨': '海滨', '高原': '高原', '山地': '山地', '古城': '古城', '都市': '都市', '探险': '山地' };
  (destination.tags || []).forEach((t) => {
    if (tagMap[t]) (db.destination[tagMap[t]] || []).forEach(add);
  });

  // 按当地气候特征补充物品（结合当月天气）
  const climate = String(destination.climate || '');
  const climateItems = [];
  if (/雨|梅雨|湿润/.test(climate)) climateItems.push({ category: '出行装备', name: '雨伞/雨衣', reason: '当地多雨，随身携带', priority: 2 });
  if (/紫外|高原|日照/.test(climate)) climateItems.push({ category: '洗护防晒', name: '高倍防晒霜/墨镜', reason: '当地紫外线强', priority: 3 });
  if (/温差/.test(climate)) climateItems.push({ category: '衣物鞋帽', name: '薄外套（洋葱式叠穿）', reason: '昼夜温差大', priority: 2 });
  if (/湿冷/.test(climate)) climateItems.push({ category: '衣物鞋帽', name: '防潮保暖衣物', reason: '当地湿冷', priority: 2 });
  if (/高原/.test(climate)) climateItems.push({ category: '药品健康', name: '红景天/氧气瓶', reason: '高原反应预防与应急', priority: 3 });
  climateItems.forEach(add);

  // 行程规划里的具体活动优先影响装备；没有行程上下文时完全不改变原结果
  const planText = ctx ? tripContextText(ctx) : '';
  if (planText) {
    if (/徒步|登山|爬山|trek|hiking|trail|mountain/i.test(planText)) {
      (db.destination['山地'] || []).forEach(add);
      CONTEXT_ITEMS.hike.forEach(add);
    }
    if (/海边|海滩|海岛|游泳|浮潜|潜水|beach|island|snorkel|swim/i.test(planText)) {
      (db.destination['海滨'] || []).forEach(add);
    }
    if (/高原|海拔|高反|珠峰|拉萨|香格里拉|稻城|altitude|plateau/i.test(planText)) {
      (db.destination['高原'] || []).forEach(add);
    }
    if (/古城|古镇|寺庙|步行街|old town|ancient town|temple/i.test(planText)) {
      (db.destination['古城'] || []).forEach(add);
    }
    if (/飞机|航班|高铁|火车|动车|flight|plane|train|rail/i.test(planText)) {
      CONTEXT_ITEMS.longTravel.forEach(add);
    }
    if (/大巴|包车|自驾|盘山|bus|drive|road trip/i.test(planText)) {
      CONTEXT_ITEMS.drive.forEach(add);
    }
  }

  items.sort((a, b) => (b.priority || 0) - (a.priority || 0));

  // 超详细模式：懒人配套 + 补充包
  if (String(mode) === '超详细') {
    const names = items.map((i) => i._zh || i.name);
    COMPANION.forEach(({ key, extra }) => { if (names.some((n) => n.includes(key))) extra.forEach(add); });
    DETAILED_EXTRA.forEach(add);
    items.sort((a, b) => (b.priority || 0) - (a.priority || 0));
  }

  const m = Number(month) || new Date().getMonth() + 1;
  const destLabel = en ? (destination.enName || destination.name) : destination.name;
  const seasonAdvice = en
    ? (SEASON_ADVICE_EN[season] || 'Check the local forecast before you travel.')
    : ({ '春': '气温回升但昼夜温差大，多雨雾，建议“洋葱式”叠穿并随身带伞。',
         '夏': '炎热多雨，紫外线强，注意防晒、补水、防中暑，并备雨具应对午后雷阵雨。',
         '秋': '天高气爽但昼夜温差增大，早晚加薄外套，空气干燥注意保湿。',
         '冬': '寒冷（湿冷地区体感更冷），务必做好保暖，注意防寒防冻。' }[season] || '出行前请查询当地天气预报。');
  const weatherAdvice = en
    ? `${MONTH_EN[m - 1]} in ${destLabel}: ${seasonAdvice}${climate ? ' (Local climate: ' + trD(climate) + ')' : ''}`
    : `${m}月去${destination.name}：${seasonAdvice}${climate ? '（当地气候：' + climate + '）' : ''}`;

  const tips = [
    notes ? (en ? '✍️ Your request: ' + notes : '✍️ 用户特别要求：' + notes) : null,
    en ? `Suggested length: ${daysEn(destination.suggestDays)} — keep the pace slow and leave half a day flexible.` : `建议游玩 ${destination.suggestDays}，行程放慢，每天留半天机动时间。`,
    en ? 'Keep copies of your ID and medicine in both your daypack and your suitcase.' : '证件、药品分别放随身包与行李箱各一份，以防丢失。',
    en ? (trD(destination.elderlyFriendly) || 'Balance activity with rest.') : (destination.elderlyFriendly || '注意劳逸结合。'),
    Number(durationDays) >= 5 ? (en ? 'It is a long trip — plan one easy day to rest and avoid rushing.' : '行程较长，中途安排一天轻松休整，避免连续奔波。') : null,
    ctx ? (en ? 'This list follows your latest itinerary.' : '本清单已结合你的最新行程规划。') : null
  ].filter(Boolean);

  items.forEach((i) => { delete i._zh; });
  return {
    provider: 'rule',
    season: en ? SEASON_EN[season] : season,
    monthLabel: en ? MONTH_EN[m - 1] : monthName(month),
    weatherAdvice,
    tips,
    items,
    generatedAt: new Date().toISOString()
  };
}

/** 规则引擎生成目的地攻略（AI 不可用时兜底） */
function ruleBasedGuide(destination, lang) {
  const en = lang === 'en';
  const destLabel = en ? (destination.enName || destination.name) : destination.name;
  const hl = (destination.highlights || []).map((h) => `· ${en ? trD(h.title) : h.title}：${en ? trD(h.text) : h.text}`);
  if (en) {
    return {
      provider: 'rule',
      title: `${destLabel} · Family travel guide`,
      summary: trD(destination.description),
      sections: [
        { heading: 'Overview', content: `Suggested length: ${daysEn(destination.suggestDays)}. ${trD(destination.description)}` },
        { heading: 'Highlights', content: hl.join('\n') },
        { heading: 'Tips for seniors', content: trD(destination.elderlyFriendly) },
        { heading: 'Before you go', content: trD(destination.packingNote) }
      ],
      tips: ['Book tickets through official channels and avoid peak times', 'Bring ID (and the child’s household register) for elders and children', 'Check the local weather and adjust your plans'],
      generatedAt: new Date().toISOString()
    };
  }
  return {
    provider: 'rule',
    title: `${destination.name} · 家庭旅行攻略`,
    summary: destination.description,
    sections: [
      { heading: '行程概览', content: `建议游玩 ${destination.suggestDays}。${destination.description}` },
      { heading: '必玩亮点', content: hl.join('\n') },
      { heading: '带长辈的提示', content: destination.elderlyFriendly },
      { heading: '出行准备', content: destination.packingNote }
    ],
    tips: ['提前在官方渠道预约门票，热门景点建议错峰', '给老人和孩子备好身份证/户口本', '关注当地天气，及时调整行程'],
    generatedAt: new Date().toISOString()
  };
}

const SYSTEM_PROMPT = `你是一位资深的家庭旅行规划师，擅长为“老人+成人+孩子”的混合家庭设计旅行方案。
请始终用简体中文回答，语气亲切、建议具体、考虑安全与体力。`;

/** 组装出行清单生成的提示词 */
function buildRecommendPrompt(params) {
  const { destination, month, durationDays, durationLabel, elderly, adults, children, interests, mode, notes, tripContext } = params;
  return `请为以下家庭旅行生成“出行打包清单”，输出 JSON（不要输出其他文字）：
{
  "season": "季节",
  "monthLabel": "X月",
  "weatherAdvice": "一句话当地该时段天气与穿衣建议",
  "items": [ { "category": "分类(证件财务/衣物鞋帽/药品健康/洗护防晒/电子设备/出行装备/其他)", "name": "物品名", "reason": "为什么带", "priority": 1-3 } ],
  "tips": [ "3-5 条出行小贴士" ]
}

旅行信息：
- 目的地：${destination.name}（${destination.province}），特点：${destination.tags.join('、')}
- 当地气候：${destination.climate}
- 出行月份：${monthName(month)}
- 出行时长：${durationLabel || durationDays + " 天"}
- 同行人：老人 ${elderly} 人、成人 ${adults} 人、儿童 ${children} 人
- 兴趣偏好：${interests.length ? interests.join('、') : '无特别偏好'}
- 模式：${mode === '超详细' ? '超详细（懒人攻略）' : '简略（精选必备）'}
- 用户要求：${notes || '无'}
- 目的地出行备注：${destination.packingNote}${tripContextPrompt(tripContext)}
请重点覆盖：
① **当月天气分析**：结合 ${monthName(month)} 在该目的地的大致天气（当地气候：${destination.climate || '未知'}），决定衣物厚度、雨具、防晒、防寒/防潮等物品；
② 老人常用药与适老装备；
③ 儿童用品；
④ 目的地特色（如海滨防水/高原防高反）。
⑤ 若为「超详细」模式：做成懒人超细清单（35-50 项），并做配套补充——带防晒霜→补面部清洁乳/卸妆+洗面奶；带湿巾→补小包纸巾+垃圾袋；带墨镜→补眼镜盒；带泳衣→补速干毛巾+防水袋；带驱蚊→补止痒膏；带相机→补备用电池/存储卡……把容易漏的配套小物系统补全。
⑥ 用户要求（如有）务必纳入清单，并在对应物品的 reason 里说明。
物品总数量：简略 18-28 项；超详细 35-50 项。并在 weatherAdvice 里明确说明该月天气与穿衣建议。`;
}

/** 组装攻略生成的提示词 */
function buildGuidePrompt(destination) {
  return `请为“${destination.name}”生成一份适合全家（含老人孩子）的旅行攻略，输出 JSON（不要输出其他文字）：
{
  "title": "攻略标题",
  "summary": "一句话总览",
  "sections": [ { "heading": "小节标题", "content": "该小节内容（可包含换行，2-4 句）" } ],
  "tips": [ "3-5 条实用提醒" ]
}

目的地资料：
- 简介：${destination.description}
- 亮点：${destination.highlights.map((h) => h.title + '：' + h.text).join('；')}
- 适老提示：${destination.elderlyFriendly}
- 出行准备：${destination.packingNote}
请包含：行程安排建议（${destination.suggestDays}）、适合老人孩子的玩法、美食推荐、注意事项。sections 建议 4-6 个小节。`;
}

/** 生成出行清单：优先 AI，失败回落规则引擎（按季节/人群/目的地/行程上下文组包） */
async function recommend(params, aiOverrides) {
  const settings = ai.getSettings(aiOverrides);
  const fallback = buildRuleBased(params, (aiOverrides || {}).lang);
  if (!settings.apiKey) return fallback;
  try {
    const timeoutMs = Math.max(5000, Math.min(60000, Number(process.env.AI_PACK_TIMEOUT_MS) || 12000));
    const content = await ai.chat(
      settings,
      [
        { role: 'system', content: SYSTEM_PROMPT + ai.langDirective(aiOverrides) },
        { role: 'user', content: buildRecommendPrompt(params) }
      ],
      { temperature: 0.6, timeoutMs }
    );
    const parsed = ai.extractJson(content);
    const rawItems = Array.isArray(parsed)
      ? parsed
      : (parsed && (parsed.items || parsed.list || parsed.packingList));
    const items = Array.isArray(rawItems)
      ? rawItems.map((item) => {
        if (!item || typeof item !== 'object') return null;
        const name = String(item.name || item.title || item.item || '').trim();
        const category = String(item.category || item.type || '其他').trim() || '其他';
        return name ? { ...item, name, category } : null;
      }).filter(Boolean)
      : [];
    if (!items.length) return { ...fallback, aiError: 'AI 返回的打包清单为空或结构不完整，已使用规则引擎' };
    return {
      ...fallback,
      ...(parsed && !Array.isArray(parsed) ? parsed : {}),
      items,
      provider: 'ai',
      model: settings.model,
      generatedAt: new Date().toISOString()
    };
  } catch (e) {
    return { ...fallback, aiError: e.message };
  }
}

/** 生成目的地攻略（AI 优先，失败回落内置攻略） */
async function aiGuide(destination, aiOverrides) {
  const settings = ai.getSettings(aiOverrides);
  const fallback = ruleBasedGuide(destination, (aiOverrides || {}).lang);
  if (!settings.apiKey) return fallback;
  try {
    const content = await ai.chat(
      settings,
      [
        { role: 'system', content: SYSTEM_PROMPT + ai.langDirective(aiOverrides) },
        { role: 'user', content: buildGuidePrompt(destination) }
      ],
      { temperature: 0.7 }
    );
    const parsed = ai.extractJson(content);
    const validSections = parsed && Array.isArray(parsed.sections)
      && parsed.sections.length > 0
      && parsed.sections.every((section) => section && String(section.heading || '').trim() && String(section.content || '').trim());
    if (!validSections) return { ...fallback, aiError: 'AI 返回的攻略为空或结构不完整，已使用规则引擎' };
    return { ...fallback, ...parsed, provider: 'ai', model: settings.model, generatedAt: new Date().toISOString() };
  } catch (e) {
    return { ...fallback, aiError: e.message };
  }
}

module.exports = { recommend, aiGuide, seasonFromMonth, loadDestinations };

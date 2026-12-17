'use strict';
const test = require('node:test');
const assert = require('node:assert');

const { applyReturnDayGuard, parseClock, findInbound } = require('../lib/return-guard');

function planWithLastDay(schedule, inboundText = '返程推荐 G7686（杭州东 09:07 → 上海虹桥 10:16），建议提前 45 分钟到站。', trains = null) {
  return {
    days: [
      { day: 1, title: '抵达杭州', schedule: [{ time: '上午', activity: '高铁抵达杭州东站', detail: '乘 G1371 到站' }, { time: '下午', activity: '西湖游船', detail: '湖滨码头' }] },
      { day: 2, title: '灵隐寺和博物馆', schedule: [{ time: '上午', activity: '浙江省博物馆', detail: '孤山馆区' }] },
      { day: 3, title: '杭州返程', schedule, transport: '' }
    ],
    transportPlan: { inbound: inboundText },
    realTrains: trains === null
      ? { inbound: [{ no: 'G7686', from: 'HGH', to: 'AOH', fromName: '杭州东', toName: '上海虹桥', fromTime: '09:07', toTime: '10:16' }] }
      : trains
  };
}

test('parseClock 解析时间和跨日边界', () => {
  assert.deepEqual(parseClock('09:07 出发'), { h: 9, min: 7, minutes: 547, label: '09:07' });
  assert.equal(parseClock('14：30').label, '14:30');
  assert.equal(parseClock('24:00'), null);
  assert.equal(parseClock('没有时刻'), null);
});

test('早班返程会删掉最后一天的景点，保留退房、早餐和去车站', () => {
  const plan = planWithLastDay([
    { time: '07:30', activity: '酒店早餐', detail: '吃完回房整理行李' },
    { time: '08:00', activity: '打车前往龙井茶园', detail: '喝茶看茶山' },
    { time: '08:20', activity: '退房、打车前往杭州东站', detail: '预留进站时间' },
    { time: '09:07', activity: '乘 G7686 返沪', detail: '杭州东到上海虹桥' }
  ]);

  const result = applyReturnDayGuard(plan);
  assert.equal(result, plan);
  const day = result.days[2];
  assert.equal(day.schedule.some((item) => /茶园/.test(item.activity)), false);
  assert.equal(day.schedule.some((item) => /早餐/.test(item.activity)), true);
  assert.equal(day.schedule.some((item) => /杭州东站/.test(item.activity)), true);
  assert.equal(day.schedule.some((item) => /G7686/.test(item.activity)), true);
  assert.equal(result.returnGuard.applied, true);
  assert.equal(result.returnGuard.day, 3);
  assert.equal(result.returnGuard.trainNo, 'G7686');
  assert.equal(result.returnGuard.departure, '09:07');
  assert.equal(result.returnGuard.removed.length, 1);
  assert.match(result.returnGuard.removed[0].activity, /茶园/);
  assert.match(day.title, /G7686/);
  assert.match(day.transport, /09:07/);
});

test('模型已排干净时仍写入校准标记，不重写当天', () => {
  const plan = planWithLastDay([
    { time: '07:30', activity: '酒店早餐', detail: '' },
    { time: '08:00', activity: '退房并前往杭州东站', detail: '' }
  ]);
  const titleBefore = plan.days[2].title;
  const result = applyReturnDayGuard(plan);
  assert.equal(result.returnGuard.applied, true);
  assert.deepEqual(result.returnGuard.removed, []);
  assert.equal(result.days[2].title, titleBefore);
  assert.equal(result.days[2].schedule.length, 2);
});

test('只剩景点时会补一条退房去车站的兜底安排', () => {
  const plan = planWithLastDay([
    { time: '上午', activity: '龙井茶园喝茶', detail: '看茶山' },
    { time: '下午', activity: '西湖散步', detail: '湖边走走' }
  ]);
  applyReturnDayGuard(plan);
  assert.equal(plan.days[2].schedule.length, 1);
  assert.match(plan.days[2].schedule[0].activity, /退房/);
  assert.match(plan.days[2].schedule[0].activity, /G7686/);
  assert.equal(plan.returnGuard.removed.length, 2);
});

test('备选车次说明不会被当成已选返程', () => {
  const plan = planWithLastDay(
    [{ time: '上午', activity: '龙井茶园喝茶', detail: '看茶山' }],
    '建议选下午班次；若选上午班次（如 G7686 09:07→10:16），需提前退房。'
  );
  const before = JSON.stringify(plan);
  applyReturnDayGuard(plan);
  assert.equal(JSON.stringify(plan), before);
  assert.equal(plan.returnGuard, undefined);
});

test('返程车 12 点后、一天游或无车时不改动', () => {
  const later = planWithLastDay(
    [{ time: '上午', activity: '龙井茶园', detail: '' }],
    '推荐 G7686（14:07 → 15:16）。',
    [{ no: 'G7686', fromName: '杭州东', toName: '上海虹桥', fromTime: '14:07' }]
  );
  const laterBefore = JSON.stringify(later);
  applyReturnDayGuard(later);
  assert.equal(JSON.stringify(later), laterBefore);

  const oneDay = {
    days: [{ day: 1, title: '一日游', schedule: [{ time: '上午', activity: '龙井茶园', detail: '' }] }],
    transportPlan: { inbound: 'G7686 09:07' },
    realTrains: { inbound: [{ no: 'G7686', fromTime: '09:07' }] }
  };
  assert.equal(applyReturnDayGuard(oneDay), oneDay);
  assert.equal(oneDay.returnGuard, undefined);

  const noTrain = planWithLastDay(
    [{ time: '上午', activity: '龙井茶园', detail: '' }],
    '下午高铁返程，建议 14:00 后出发。',
    []
  );
  const noTrainBefore = JSON.stringify(noTrain);
  applyReturnDayGuard(noTrain);
  assert.equal(JSON.stringify(noTrain), noTrainBefore);
  assert.equal(findInbound(noTrain, []), null);
});

test('无 plan.realTrains 时可以用 options.inbound 后备车次', () => {
  const plan = planWithLastDay(
    [{ time: '上午', activity: '龙井茶园', detail: '' }],
    '返程 G7686 09:07。',
    null
  );
  plan.realTrains = null;
  applyReturnDayGuard(plan, {
    inbound: [{ no: 'G7686', fromName: '杭州东', toName: '上海虹桥', fromTime: '09:07' }]
  });
  assert.equal(plan.returnGuard.applied, true);
  assert.equal(plan.returnGuard.trainNo, 'G7686');
  assert.match(plan.days[2].schedule[0].activity, /退房/);
});

test('早餐退房的否定说明不会被误判成游览安排', () => {
  const plan = planWithLastDay([
    {
      time: '07:30',
      activity: '酒店早餐+退房',
      detail: '7:00左右起床，酒店吃早餐，7:40前办理退房、整理行李。因返程车次较早，当天不再安排任何景点。'
    },
    { time: '08:00', activity: '打车前往杭州东站', detail: '预留进站时间' },
    { time: '09:07', activity: '乘 G7686 返沪', detail: '杭州东到上海虹桥' }
  ]);

  applyReturnDayGuard(plan);
  assert.equal(plan.returnGuard.applied, true);
  assert.equal(plan.returnGuard.removed.length, 0);
  assert.equal(plan.days[2].schedule.length, 3);
  assert.match(plan.days[2].schedule[0].activity, /早餐/);
  assert.match(plan.days[2].schedule[0].activity, /退房/);
});

test('带景点名的行程仍被清理，带地名的正餐和交通保留', () => {
  const plan = planWithLastDay([
    { time: '07:30', activity: '酒店早餐', detail: '' },
    { time: '08:00', activity: '打车前往灵隐寺', detail: '去祈福' },
    { time: '08:10', activity: '灵隐寺祈福', detail: '烧香' },
    { time: '08:20', activity: '湖滨片区午餐', detail: '不吃辣' },
    { time: '08:30', activity: '打车前往杭州东站', detail: '预留进站时间' }
  ]);

  applyReturnDayGuard(plan);
  const kept = plan.days[2].schedule.map((item) => item.activity);
  assert.equal(plan.returnGuard.removed.length, 2);
  assert.equal(kept.some((activity) => /灵隐寺/.test(activity)), false);
  assert.equal(kept.some((activity) => /午餐/.test(activity)), true);
  assert.equal(kept.some((activity) => /杭州东站/.test(activity)), true);
  assert.equal(kept.some((activity) => /早餐/.test(activity)), true);
});

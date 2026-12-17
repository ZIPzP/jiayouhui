'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { planTrainConsistencyError } = require('../lib/planner');

const realTrains = {
  outbound: [{ no: 'G1371' }, { no: 'G1631' }],
  inbound: [{ no: 'G7686' }, { no: 'G7640' }]
};

test('车次事实校验：允许本次 12306 返回的去返程车次', () => {
  const plan = {
    title: '上海到杭州',
    summary: '去程 G1371，返程 G7686',
    days: [{ day: 1, schedule: [{ activity: '乘 G7640 返回', detail: '去程 G1631' }] }]
  };
  assert.equal(planTrainConsistencyError(plan, { realTrains }), '');
});

test('车次事实校验：未知车次会被报告并忽略大小写差异', () => {
  const plan = {
    title: '上海到杭州',
    days: [{ day: 3, schedule: [{ activity: '乘 d914 返回', detail: '上午 05:40 出发' }] }]
  };
  assert.equal(planTrainConsistencyError(plan, { realTrains }), 'D914');
});

test('车次事实校验：无真实车次时不允许编造车次号', () => {
  const plan = { summary: '返程 G7686', days: [{ day: 1, schedule: [] }] };
  assert.equal(planTrainConsistencyError(plan, { realTrains: null }), 'G7686');
  assert.equal(planTrainConsistencyError(plan, { realTrains: { outbound: [], inbound: [] } }), 'G7686');
});

test('车次事实校验：不把工具轨迹、引用来源或真实车次字段当作用户行程文本', () => {
  const plan = {
    title: '无具体车次的计划',
    days: [{ day: 1, schedule: [{ activity: '上午出发', detail: '车次以 12306 为准' }] }],
    citations: [{ snippet: 'D914' }],
    toolTrace: [{ summary: 'D914' }],
    realTrains: { inbound: [{ no: 'D914' }] }
  };
  assert.equal(planTrainConsistencyError(plan, { realTrains }), '');
});

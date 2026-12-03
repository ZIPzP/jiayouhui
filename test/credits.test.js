'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const file = path.join(__dirname, '..', 'tmp', 'credits-test.json');
process.env.AI_CREDIT_FILE = file;
const credits = require('../lib/credits');

test.before(() => {
  try { fs.unlinkSync(file); } catch { /* ignore */ }
});
test.after(() => {
  try { fs.unlinkSync(file); } catch { /* ignore */ }
  delete process.env.AI_CREDIT_FILE;
});

test('AI 额度按操作扣减，余额不足时拒绝并支持退款', () => {
  const accountId = 'client_test_1234567890';
  const initial = credits.getStatus(accountId);
  assert.equal(initial.credits, 15);
  assert.equal(initial.lowBalanceThreshold, 5);
  assert.equal(initial.costs.plan, 3);
  assert.equal(initial.costs.revision, 1);

  const first = credits.consume(accountId, 'plan');
  assert.equal(first.ok, true);
  assert.equal(first.cost, 3);
  assert.equal(first.status.credits, 12);

  assert.equal(credits.refund(accountId, 'plan').status.credits, 15);
  for (let i = 0; i < 5; i++) assert.equal(credits.consume(accountId, 'plan').ok, true);
  const exhausted = credits.consume(accountId, 'chat');
  assert.equal(exhausted.ok, false);
  assert.equal(exhausted.status.credits, 0);
});

test('充值回调按订单号幂等入账', () => {
  const accountId = 'client_test_abcdefghij';
  const first = credits.topUp(accountId, 10, 'order-20261104-0001');
  assert.equal(first.added, 10);
  assert.equal(first.status.credits, 25);

  const duplicate = credits.topUp(accountId, 10, 'order-20261104-0001');
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.status.credits, 25);
});

test('零值与非法额度配置按语义区分', () => {
  const zero = credits.normalizeSettings({ initialCredits: 0, lowBalanceThreshold: 0 });
  assert.equal(zero.initialCredits, 0);
  assert.equal(zero.lowBalanceThreshold, 0);

  const invalid = credits.normalizeSettings({ initialCredits: 'bad', lowBalanceThreshold: null });
  assert.equal(invalid.initialCredits, 15);
  assert.equal(invalid.lowBalanceThreshold, 5);
});

test('超过 100 笔充值后旧订单仍然幂等', () => {
  const accountId = 'client_order_retention_test';
  const firstOrder = 'order-retention-0001';
  assert.equal(credits.topUp(accountId, 1, firstOrder).duplicate, false);
  for (let i = 2; i <= 101; i++) {
    assert.equal(credits.topUp(accountId, 1, `order-retention-${String(i).padStart(4, '0')}`).duplicate, false);
  }
  const beforeReplay = credits.getStatus(accountId).credits;
  const replay = credits.topUp(accountId, 1, firstOrder);
  assert.equal(replay.duplicate, true);
  assert.equal(replay.status.credits, beforeReplay);
});

test('退款按 chargeId 幂等且使用实际扣款金额', () => {
  const accountId = 'client_refund_idempotency';
  const chargeId = 'ch_refund_test_123456';
  const charged = credits.consume(accountId, 'plan', chargeId);
  assert.equal(charged.ok, true);
  assert.equal(charged.status.credits, 12);

  const first = credits.refund(accountId, 'plan', chargeId, charged.cost);
  assert.equal(first.refunded, 3);
  assert.equal(first.status.credits, 15);

  const replay = credits.refund(accountId, 'plan', chargeId, charged.cost);
  assert.equal(replay.duplicate, true);
  assert.equal(replay.refunded, 0);
  assert.equal(replay.status.credits, 15);
});

test('注册赠送从 0 起算且 grantId 幂等，不叠加默认 15 点', () => {
  const accountId = 'u_0123456789abcdef01234567';
  const grantId = 'gr_credits_test_0001';
  const first = credits.grant(accountId, 300, grantId);
  assert.equal(first.added, 300);
  assert.equal(first.status.credits, 300);
  const duplicate = credits.grant(accountId, 300, grantId);
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.status.credits, 300);
  const second = credits.grant(accountId, 20, 'gr_credits_test_0002');
  assert.equal(second.status.credits, 320);
});

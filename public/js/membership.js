// 家庭 AI 年卡：只记录购买意向，不发起真实支付。
(() => {
  'use strict';

  const status = document.getElementById('membershipStatus');
  const button = document.getElementById('membershipIntent');

  function recordIntent() {
    const selected = document.querySelector('input[name="membershipPlan"]:checked');
    if (!selected) {
      if (status) status.textContent = '请先选择一个方案。';
      return;
    }
    const intent = { plan: selected.value, recordedAt: new Date().toISOString() };
    try {
      localStorage.setItem('jyh_profile_billing_intent', JSON.stringify(intent));
    } catch { /* 本机存储不可用时仍给出提示 */ }
    const message = '已记录购买意向；付款功能还在测试，不会扣款。';
    if (status) status.textContent = message;
    if (window.app && typeof window.app.toast === 'function') window.app.toast(message);
  }

  button?.addEventListener('click', recordIntent);
})();

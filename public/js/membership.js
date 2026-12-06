// 家庭 AI 年卡：只记录购买意向，不发起真实支付。
(() => {
  'use strict';

  const status = document.getElementById('membershipStatus');
  const button = document.getElementById('membershipIntent');
  const usageText = document.getElementById('membershipUsageText');

  function renderUsage() {
    if (!usageText) return;
    const account = window.app && window.app.state && window.app.state.account;
    const usage = window.app && window.app.state && window.app.state.aiUsage;
    if (!account) {
      usageText.textContent = '';
      const link = document.createElement('a');
      link.href = '/login.html';
      link.textContent = '登录';
      usageText.append(link, document.createTextNode(' 后查看剩余额度、充值记录与用量明细。'));
      return;
    }
    const credits = usage && Number.isFinite(Number(usage.credits)) ? Number(usage.credits) : null;
    usageText.textContent = `${account.username} · 当前剩余 ${credits == null ? '—' : credits} 点 · 完整行程 3 点，修改、问答和清单各 1 点。`;
  }

  async function loadUsage() {
    if (!window.app || typeof window.app.refreshAccount !== 'function') return;
    await window.app.refreshAccount();
    renderUsage();
  }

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
  loadUsage();
})();

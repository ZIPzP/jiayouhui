// 家庭 AI 年卡：只记录购买意向，不发起真实支付。
(() => {
  'use strict';

  const status = document.getElementById('membershipStatus');
  const button = document.getElementById('membershipIntent');
  const usageText = document.getElementById('membershipUsageText');
  const redeemCode = document.getElementById('redeemCode');
  const redeemBtn = document.getElementById('redeemBtn');
  const redeemToggle = document.getElementById('redeemToggle');
  const redeemPanel = document.getElementById('redeemPanel');
  const redeemStatus = document.getElementById('redeemStatus');
  let currentUser = null;

  function clearStrayRedeemValue() {
    if (!redeemCode) return;
    const value = String(redeemCode.value || '').trim().toUpperCase();
    if (value && !/^JYH\d{5}$/.test(value)) redeemCode.value = '';
  }

  function setRedeemOpen(open) {
    if (!redeemPanel || !redeemToggle) return;
    redeemPanel.hidden = !open;
    redeemToggle.setAttribute('aria-expanded', String(open));
    if (open) {
      clearStrayRedeemValue();
      redeemCode?.focus();
    }
  }

  function renderUsage() {
    if (!usageText) return;
    const account = window.app && window.app.state && window.app.state.account;
    const usage = window.app && window.app.state && window.app.state.aiUsage;
    currentUser = account || null;
    if (!account) {
      usageText.textContent = '';
      const link = document.createElement('a');
      link.href = '/login.html';
      link.textContent = '登录';
      usageText.append(link, document.createTextNode('后查看剩余额度、充值记录与用量明细。'));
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

  function applyPlanTheme() {
    const selected = document.querySelector('input[name="membershipPlan"]:checked');
    const selectedCard = selected ? selected.closest('.plan-option') : null;
    const theme = selectedCard && selectedCard.dataset.plan ? selectedCard.dataset.plan : 'annual';
    document.body.classList.remove('membership-gold', 'plan-theme-annual', 'plan-theme-p45', 'plan-theme-p150', 'plan-theme-p450');
    document.body.classList.add(`plan-theme-${theme}`);
    document.querySelectorAll('.plan-option').forEach((card) => {
      const radio = card.querySelector('input[name="membershipPlan"]');
      const select = card.querySelector('.plan-select');
      const isSelected = Boolean(radio && radio.checked);
      card.classList.toggle('is-selected', isSelected);
      if (select) {
        select.classList.toggle('is-selected', isSelected);
        select.setAttribute('aria-pressed', String(isSelected));
        select.textContent = isSelected ? '已选择' : '选择此方案';
      }
    });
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

  async function redeemInvite() {
    const code = String(redeemCode && redeemCode.value || '').trim();
    if (!currentUser) {
      if (redeemStatus) redeemStatus.textContent = '请先登录后再兑换邀请码。';
      return;
    }
    if (!code) {
      if (redeemStatus) redeemStatus.textContent = '请输入邀请码。';
      return;
    }
    if (redeemBtn) redeemBtn.disabled = true;
    if (redeemStatus) redeemStatus.textContent = '正在兑换…';
    try {
      const response = await fetch('/api/auth/redeem', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-client-id': (window.app && window.app.state && window.app.state.clientId) || ''
        },
        body: JSON.stringify({ inviteCode: code })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const error = new Error(data.error || '兑换失败，请稍后重试。');
        error.code = data.code || '';
        throw error;
      }
      if (redeemStatus) redeemStatus.textContent = `兑换成功，账户增加 ${data.added || 0} 点。`;
      if (redeemCode) redeemCode.value = '';
      if (window.app && typeof window.app.refreshAccount === 'function') await window.app.refreshAccount();
      renderUsage();
    } catch (error) {
      if (redeemStatus) redeemStatus.textContent = error.message || '兑换失败，请稍后重试。';
    } finally {
      if (redeemBtn) redeemBtn.disabled = false;
    }
  }

  button?.addEventListener('click', recordIntent);
  document.querySelectorAll('.plan-select').forEach((select) => {
    select.addEventListener('click', () => {
      const card = select.closest('.plan-option');
      const radio = card && card.querySelector('input[name="membershipPlan"]');
      if (!radio) return;
      if (!radio.checked) {
        radio.checked = true;
        radio.dispatchEvent(new Event('change', { bubbles: true }));
      }
      applyPlanTheme();
    });
  });
  document.querySelectorAll('input[name="membershipPlan"]').forEach((radio) => {
    radio.addEventListener('change', applyPlanTheme);
  });
  redeemBtn?.addEventListener('click', redeemInvite);
  redeemToggle?.addEventListener('click', () => {
    setRedeemOpen(!redeemPanel || redeemPanel.hidden);
  });
  redeemCode?.addEventListener('focus', clearStrayRedeemValue);
  redeemCode?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); redeemInvite(); }
  });
  window.addEventListener('pageshow', clearStrayRedeemValue);
  applyPlanTheme();
  loadUsage();
  window.setTimeout(clearStrayRedeemValue, 500);
})();

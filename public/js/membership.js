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
  const ledgerTabs = [...document.querySelectorAll('[data-ledger-tab]')];
  const plansView = document.getElementById('membershipPlansView');
  const ledgerView = document.getElementById('membershipLedgerView');
  const ledgerRows = document.getElementById('ledgerRows');
  const ledgerState = document.getElementById('ledgerState');
  const ledgerRefresh = document.getElementById('ledgerRefresh');
  let currentUser = null;
  let ledgerLoading = false;
  let ledgerLoaded = false;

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

  function ledgerIsEn() {
    return !!(window.i18n && window.i18n.lang === 'en');
  }

  function ledgerLabel(pair) {
    return ledgerIsEn() ? pair[1] : pair[0];
  }

  const LEDGER_TYPES = {
    charge: ['扣点', 'Charge'],
    refund: ['退款', 'Refund'],
    grant: ['赠送', 'Grant'],
    topup: ['充值', 'Top-up']
  };
  const LEDGER_ACTIONS = {
    plan: ['完整行程规划', 'Trip planning'],
    revision: ['修改行程', 'Itinerary revision'],
    chat: ['旅行问答', 'Trip Q&A'],
    vision: ['攻略识别', 'Guide scan'],
    packing: ['打包清单', 'Packing list'],
    guide: ['出行指引', 'Travel guide'],
    grant: ['注册赠送 / 运营发放', 'Sign-up / promotional grant'],
    topup: ['额度充值', 'Credit top-up']
  };

  function ledgerTime(value) {
    const ms = Number(value);
    if (!Number.isFinite(ms) || ms <= 0) return '—';
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function setMembershipTab(tab) {
    const isLedger = tab === 'ledger';
    ledgerTabs.forEach((btn) => {
      const active = btn.dataset.ledgerTab === tab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    if (plansView) plansView.hidden = isLedger;
    if (ledgerView) ledgerView.hidden = !isLedger;
    if (isLedger && !ledgerLoaded) loadLedger();
  }

  function ledgerEmpty(message) {
    if (!ledgerRows) return;
    ledgerRows.innerHTML = '';
    if (ledgerState) ledgerState.textContent = message;
  }

  function renderLedger(data) {
    if (!ledgerRows || !data) return;
    const usage = data.usage || {};
    const summary = data.summary || {};
    const balance = Number.isFinite(Number(summary.balance)) ? Number(summary.balance) : Number(usage.credits || 0);
    const spent = Number.isFinite(Number(summary.spent)) ? Number(summary.spent) : Number(usage.spent || 0);
    const refunds = Number.isFinite(Number(summary.refunds)) ? Number(summary.refunds) : 0;
    const setText = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = String(value); };
    setText('ledgerBalance', balance);
    setText('ledgerEstimate', Math.floor(balance / 3));
    setText('ledgerSpent', spent);
    setText('ledgerRefunds', refunds);
    const events = Array.isArray(data.events) ? data.events : [];
    if (!events.length) { ledgerEmpty(ledgerIsEn() ? 'No credit activity yet.' : '还没有额度流水，生成一次行程后会显示在这里。'); return; }
    ledgerRows.innerHTML = events.map((event) => {
      const typePair = LEDGER_TYPES[event.type] || [event.type || '记录', event.type || 'Record'];
      const actionPair = LEDGER_ACTIONS[event.action] || [event.action || '', event.action || ''];
      let description = ledgerLabel(actionPair);
      if (event.type === 'charge' && event.status === 'refunded') {
        description += ledgerIsEn() ? ' (refunded)' : '（已退款）';
      }
      if (event.type === 'charge' && Number(event.amount) < 0) description = description || ledgerLabel(['扣点', 'Charge']);
      const amount = Number(event.amount) || 0;
      const amountText = `${amount > 0 ? '+' : ''}${amount}`;
      const balanceAfter = Number.isFinite(Number(event.balanceAfter)) ? Number(event.balanceAfter) : '—';
      return `<div class="ledger-row" role="row">
        <span>${ledgerTime(event.at)}</span>
        <span>${window.app.esc(ledgerLabel(typePair))}</span>
        <span>${window.app.esc(description)}</span>
        <span class="ledger-amount ${amount > 0 ? 'is-plus' : amount < 0 ? 'is-minus' : ''}">${window.app.esc(amountText)}</span>
        <span>${window.app.esc(balanceAfter)}</span>
      </div>`;
    }).join('');
    if (ledgerState) ledgerState.textContent = '';
    if (window.i18n && window.i18n.lang === 'en') window.i18n.apply();
  }

  async function loadLedger() {
    if (!ledgerRows || ledgerLoading) return;
    ledgerLoading = true;
    try {
      if (!(window.app && window.app.state && window.app.state.account)) {
        if (window.app && typeof window.app.refreshAccount === 'function') await window.app.refreshAccount();
      }
      if (!(window.app && window.app.state && window.app.state.account)) {
        ledgerEmpty(ledgerIsEn() ? 'Sign in to view credit activity.' : '登录后查看额度明细。');
        return;
      }
      if (ledgerState) ledgerState.textContent = ledgerIsEn() ? 'Loading credit activity…' : '正在加载额度明细…';
      const data = await window.app.api('/api/auth/credits');
      renderLedger(data || {});
      ledgerLoaded = true;
    } catch (error) {
      ledgerEmpty((ledgerIsEn() ? 'Could not load credit activity: ' : '额度明细加载失败：') + (error && error.message ? error.message : (ledgerIsEn() ? 'please retry.' : '请稍后重试。')));
    } finally {
      ledgerLoading = false;
    }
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
      ledgerLoaded = false;
      if (ledgerView && !ledgerView.hidden) loadLedger();
    } catch (error) {
      if (redeemStatus) redeemStatus.textContent = error.message || '兑换失败，请稍后重试。';
    } finally {
      if (redeemBtn) redeemBtn.disabled = false;
    }
  }

  ledgerTabs.forEach((btn) => {
    btn.addEventListener('click', () => setMembershipTab(btn.dataset.ledgerTab));
  });
  ledgerRefresh?.addEventListener('click', () => {
    ledgerLoaded = false;
    loadLedger();
  });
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

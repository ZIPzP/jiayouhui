(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const D = () => window.DayView;

  function isEn() { return !!(window.i18n && window.i18n.lang === 'en'); }
  function L(zh, en) { return isEn() ? en : zh; }
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function setupLanguage() {
    const btn = $('dayLangSwitch');
    if (!btn) return;
    btn.textContent = isEn() ? '🌏 中文' : '🌏 English';
    btn.title = isEn() ? '切换到中文' : 'Switch to English';
    btn.addEventListener('click', () => {
      const next = isEn() ? 'zh' : 'en';
      if (window.i18n) window.i18n.setLang(next);
      else { try { localStorage.setItem('jyh_lang', next); } catch (e) { /* ignore */ } }
      window.location.reload();
    });
  }

  function setChrome() {
    const planLink = $('todayPlanLink');
    if (planLink) planLink.textContent = L('完整行程', 'Full itinerary');
    const footer = $('dayFooter');
    if (footer) footer.textContent = L(
      '家游汇 · 行程保存在本机；离线时显示最近一次保存的行程。出行信息请以官方最新公告为准。',
      'Family Trip Hub · Plans stay on this device; offline view shows the last saved plan. Always check official updates before travel.'
    );
  }

  function showLoading() {
    const el = $('todayLoading');
    if (el) el.innerHTML = '<span class="day-spinner" aria-hidden="true"></span>' + esc(L('正在读取本地行程…', 'Loading your saved itinerary…'));
  }

  function showEmpty(message) {
    const loading = $('todayLoading');
    if (loading) loading.hidden = true;
    const content = $('todayContent');
    if (content) content.hidden = true;
    const empty = $('todayEmpty');
    if (empty) empty.hidden = false;
    const title = $('todayTitle');
    if (title) title.textContent = L('今天', 'Today');
    const eyebrow = $('todayEyebrow');
    if (eyebrow) eyebrow.textContent = L('今天模式', 'Today');
    const date = $('todayDate');
    if (date) date.textContent = '';
    const note = $('todayNote');
    if (note) note.textContent = '';
    const emptyTitle = $('todayEmptyTitle');
    if (emptyTitle) emptyTitle.textContent = L('还没有可用的行程', 'No itinerary yet');
    const emptyText = $('todayEmptyText');
    if (emptyText) emptyText.textContent = message || L('先生成一份完整行程，再回来查看今天的安排。', 'Generate a complete itinerary first, then come back for today’s plan.');
    const emptyLink = $('todayEmptyLink');
    if (emptyLink) emptyLink.textContent = L('开始规划行程', 'Plan a trip');
    document.title = L('今天看行程 · 家游汇', 'Today · Family Trip Hub');
  }

  function guardHtml(guard) {
    if (!guard) return '';
    const removed = Array.isArray(guard.removed) ? guard.removed.length : 0;
    const detail = L(
      `按返程车 ${guard.trainNo || ''}${guard.departure ? '，' + guard.departure + ' 发车' : ''}；第 ${guard.day || ''} 天只保留退房、早餐和前往车站，不再安排景点。`,
      `Return train ${guard.trainNo || ''}${guard.departure ? ' at ' + guard.departure : ''} leaves before noon: Day ${guard.day || ''} keeps checkout, breakfast and the station trip only.`
    );
    return `<div class="return-guard" role="status">
      <span class="return-guard-icon" aria-hidden="true">✓</span>
      <div class="return-guard-copy"><strong>${esc(L('返程日已校准', 'Return day adjusted'))}</strong><p>${esc(detail)}</p></div>
      ${removed ? `<span class="return-guard-count">${esc(L('已调整 ' + removed + ' 项', removed + ' removed'))}</span>` : ''}
    </div>`;
  }

  function durationText(value) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(value || ''));
    if (m) {
      const mins = Number(m[1]) * 60 + Number(m[2]);
      return L(`约 ${mins} 分钟`, `about ${mins} min`);
    }
    return value ? String(value) : '';
  }

  function priceText(prices) {
    const entries = Object.entries(prices || {}).filter(([, v]) => v);
    const pick = entries.find(([k]) => /二等|硬座/.test(k)) || entries[0];
    return pick ? `${pick[0]} ¥${pick[1]}` : '';
  }

  function checkoutText(day) {
    const text = [day.accommodation || '', ...(day.schedule || []).map((it) => [it.activity, it.detail].filter(Boolean).join(' '))].join(' ');
    const m = /(\d{1,2}[:：]\d{2})\s*前?\s*退房/.exec(text);
    return m ? `${m[1].replace('：', ':')} ${L('前退房', 'checkout')}` : '';
  }

  function renderPrimary(day, index, plan, train) {
    if (train) {
      const label = index === plan.days.length - 1 ? L('返程班次', 'Return train') : L('当日班次', 'Train today');
      const from = train.fromName || train.from || '';
      const to = train.toName || train.to || '';
      const meta = [durationText(train.duration), priceText(train.prices)].filter(Boolean).join(' · ');
      return `<div class="primary-card-head"><span>${esc(label)}</span><span class="primary-train-no">${esc(train.no || '')}</span></div>
        <div class="train-times">
          <div class="train-endpoint"><strong>${esc(train.fromTime || '')}</strong><span>${esc(from)}</span></div>
          <span class="train-arrow" aria-hidden="true">→</span>
          <div class="train-endpoint train-endpoint-right"><strong>${esc(train.toTime || '')}</strong><span>${esc(to)}</span></div>
        </div>
        ${meta ? `<p class="train-meta">${esc(meta)}</p>` : ''}`;
    }
    const first = (day.schedule || []).find((it) => it && it.activity);
    return `<div class="primary-card-head"><span>${esc(L('今日安排', 'Today’s plan'))}</span></div>
      <h2 class="primary-title">${esc(day.title || '')}</h2>
      ${first ? `<p class="primary-text">${esc([first.time, first.activity].filter(Boolean).join(' · '))}</p>` : ''}`;
  }

  function renderWeather(wx, data, day) {
    const icon = (wx && wx.icon) || '☁️';
    const label = (wx && (wx.label || wx.weather)) || L('天气未更新', 'Weather unavailable');
    const temps = wx && wx.tmin != null && wx.tmax != null ? `${wx.tmin}~${wx.tmax}℃` : '';
    const city = (data.vals && data.vals.destinationName) || (day && day.city) || '';
    const note = wx
      ? L('以当地最新预报为准', 'Check the latest local forecast')
      : L('离线时显示上次缓存的天气', 'Shows the last cached forecast offline');
    return `<span class="mini-icon" aria-hidden="true">${esc(icon)}</span>
      <div><h3>${esc(city ? (isEn() ? city + ' weather' : city + '天气') : L('目的地天气', 'Weather'))}</h3>
      <p class="mini-value">${esc([label, temps].filter(Boolean).join(' '))}</p>
      <p class="mini-note">${esc(note)}</p></div>`;
  }

  function renderStay(stayName, day, guard) {
    const text = stayName || (guard ? L('返程日', 'Return day') : L('以实际预订为准', 'See your booking'));
    const check = guard
      ? L('退房后前往车站', 'Checkout, then head to the station')
      : (checkoutText(day) || L('住宿以实际预订为准', 'Hotel details from your booking'));
    return `<span class="mini-icon" aria-hidden="true">🏨</span>
      <div><h3>${esc(L('住宿', 'Stay'))}</h3>
      <p class="mini-value">${esc(text)}</p>
      <p class="mini-note">${esc(check)}</p></div>`;
  }

  function renderTimeline(day) {
    const items = (day.schedule || []).filter(Boolean);
    if (!items.length) return `<li class="timeline-empty">${esc(L('这份行程没有分时安排。', 'This day has no timed schedule.'))}</li>`;
    return items.map((it) => {
      const detail = String(it.detail || '');
      return `<li class="timeline-item">
        <span class="timeline-time">${esc(it.time || '')}</span>
        <span class="timeline-dot" aria-hidden="true"></span>
        <div class="timeline-copy"><strong>${esc(it.activity || '')}</strong>${detail ? `<p class="timeline-detail" title="${esc(detail)}">${esc(D().clipText(detail, 150))}</p>` : ''}</div>
      </li>`;
    }).join('');
  }

  function showCacheBadge() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.ready.then(() => {
      const badge = $('todayCache');
      if (badge) { badge.hidden = false; badge.textContent = L('已缓存', 'Cached'); }
    }).catch(() => { /* the page stays usable without a worker */ });
  }

  async function init() {
    setupLanguage();
    setChrome();
    showLoading();
    const data = D() ? D().loadLastPlan() : null;
    if (!data) {
      showEmpty();
      showCacheBadge();
      return;
    }
    try {
      const plan = data.result;
      const pick = D().pickDay(data);
      const index = pick.index;
      const day = plan.days && plan.days[index];
      if (!day) throw new Error('day not found');
      const dateText = D().formatDate(pick.date, isEn());
      const eyebrow = pick.mode === 'before'
        ? L(`距出发还有 ${pick.daysUntil} 天`, `${pick.daysUntil} day${pick.daysUntil === 1 ? '' : 's'} to go`)
        : pick.mode === 'during' ? L('今天模式', 'Today') : pick.mode === 'after' ? L('行程回顾', 'Trip recap') : L('最近一次行程', 'Latest itinerary');
      const heading = pick.mode === 'before' ? L('行程预览', 'Trip preview') : pick.mode === 'during' ? L('今天', 'Today') : pick.mode === 'after' ? L('最近行程', 'Latest trip') : L('行程', 'Itinerary');
      $('todayEyebrow').textContent = eyebrow;
      $('todayTitle').textContent = heading;
      const dayLabel = L(`第 ${index + 1} 天`, `Day ${index + 1}`);
      const returnLabel = index === plan.days.length - 1 ? L(' · 返程日', ' · Return day') : '';
      $('todayDate').textContent = dateText ? `${dateText} · ${dayLabel}${returnLabel}` : `${dayLabel}${returnLabel}`;
      $('todayNote').textContent = day.title || '';
      const guard = D().guardForDay(data, index);
      $('todayGuard').innerHTML = guardHtml(guard);
      const train = D().trainForDay(data, index);
      $('todayPrimary').innerHTML = renderPrimary(day, index, plan, train);
      const weather = await D().weatherFor(data, index);
      $('todayWeather').innerHTML = renderWeather(weather, data, day);
      $('todayStay').innerHTML = renderStay(D().hotelName(data, index), day, guard);
      $('todayTimelineTitle').textContent = L('今天的时间轴', 'Today’s timeline');
      $('todayTimelineHint').textContent = guard ? L('按返程车次校准备', 'Adjusted for the return train') : '';
      $('todayTimeline').innerHTML = renderTimeline(day);
      $('todayMap').textContent = L('打开地图', 'Open map');
      $('todayQuick').textContent = L('改一下今天', 'Quick edit');
      $('todayQuick').href = `/plan.html?quickmod=1&day=${index + 1}`;
      $('todayElderLink').textContent = L('长辈极简', 'Elder view');
      $('todayFullLink').textContent = L('查看完整行程', 'Open full itinerary');
      $('todayMap').href = `/plan.html?map=1&day=${index + 1}`;
      const loading = $('todayLoading');
      if (loading) loading.hidden = true;
      $('todayContent').hidden = false;
      $('todayEmpty').hidden = true;
      document.title = pick.mode === 'during'
        ? L('今天看行程 · 家游汇', 'Today · Family Trip Hub')
        : pick.mode === 'before' ? L('行程预览 · 家游汇', 'Trip preview · Family Trip Hub') : L('最近行程 · 家游汇', 'Latest trip · Family Trip Hub');
      showCacheBadge();
    } catch (error) {
      console.error('[today]', error);
      showEmpty(L('读取本地行程失败，请回到规划页重新打开行程。', 'Could not read the saved itinerary. Open it again from the planner.'));
      showCacheBadge();
    }
  }

  window.pageInit = init;
})();

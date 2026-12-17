(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const D = () => window.DayView;
  const isEn = () => !!(window.i18n && window.i18n.lang === 'en');
  const L = (zh, en) => (isEn() ? en : zh);
  const esc = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const clean = (value) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  let current = null;

  function firstSentence(value) {
    return clean(value).split(/[。；;\n]/).map((s) => s.trim()).find(Boolean) || '';
  }

  function setText(id, value) {
    const el = $(id);
    if (el) el.textContent = value || '';
  }

  function placeText(day) {
    const skip = /早餐|午餐|晚餐|用餐|退房|返程|车站|机场|高铁|抵达|回酒店休息/;
    const names = [];
    for (const item of (day && day.schedule) || []) {
      const activity = clean(item && item.activity);
      if (!activity || skip.test(activity)) continue;
      names.push(D().clipText(activity, 28));
      if (names.length >= 2) break;
    }
    return names.length ? names.join(' → ') : clean(day && day.title) || L('按行程安排', 'Follow the itinerary');
  }

  function transportText(day, plan) {
    const sources = [day && day.transport, plan && plan.transportPlan && plan.transportPlan.local];
    for (const source of sources) {
      const sentence = firstSentence(source);
      if (sentence) return D().clipText(sentence, 44);
    }
    return L('以地图实时路线为准', 'Check the live route in the map');
  }

  function cautionText(plan, guard) {
    if (guard) {
      return {
        value: L('今天只退房、早餐和去车站，不再安排景点', 'Checkout, breakfast and the station only today'),
        note: (guard.trainNo || '') + (guard.departure ? ' · ' + guard.departure : '')
      };
    }
    const notes = []
      .concat(Array.isArray(plan && plan.dietaryNotes) ? plan.dietaryNotes : [])
      .concat(Array.isArray(plan && plan.tips) ? plan.tips : [])
      .concat([plan && plan.paceNote])
      .map(firstSentence)
      .filter(Boolean);
    return {
      value: D().clipText(notes[0] || L('按照家人的节奏慢慢走', 'Take it at the family’s pace'), 40),
      note: D().clipText(notes[1] || L('累了就休息，不用赶路', 'Rest when tired — no need to rush'), 54)
    };
  }

  function stayText(data, index, day, guard) {
    const hotel = D().hotelName(data, index);
    if (guard) {
      return {
        value: L('返程日', 'Return day'),
        note: L('退房后前往车站', 'Checkout, then head to the station')
      };
    }
    return {
      value: hotel || L('住宿以实际预订为准', 'See your booking'),
      note: D().clipText(firstSentence(day && day.accommodation) || L('住宿以实际预订为准', 'Hotel details from your booking'), 52)
    };
  }

  function renderCards(data, index, day, plan, guard) {
    const box = $('elderCards');
    if (!box) return;
    const stay = stayText(data, index, day, guard);
    const caution = cautionText(plan, guard);
    const firstDetail = firstSentence(day && day.schedule && day.schedule[0] && day.schedule[0].detail);
    const cards = [
      { icon: '📍', label: L('今天去哪', 'Where to go'), value: placeText(day), note: D().clipText(firstDetail, 50) },
      { icon: '🚕', label: L('怎么走', 'Getting around'), value: transportText(day, plan), note: L('以地图实时路线为准', 'Check the live route in the map') },
      { icon: '🏨', label: L('住在哪里', 'Where to stay'), value: stay.value, note: stay.note },
      { icon: '💗', label: L('要注意', 'Keep in mind'), value: caution.value, note: caution.note }
    ];
    box.innerHTML = cards.map((card) => `<article class="elder-card">
      <span class="elder-icon" aria-hidden="true">${esc(card.icon)}</span>
      <div><p class="elder-label">${esc(card.label)}</p><p class="elder-value">${esc(card.value)}</p>${card.note ? `<p class="elder-note">${esc(card.note)}</p>` : ''}</div>
    </article>`).join('');
  }

  function showEmpty(message) {
    current = null;
    setText('elderEyebrow', L('长辈极简模式', 'Simple view'));
    setText('elderTitle', L('还没有行程', 'No itinerary yet'));
    setText('elderDate', '');
    setText('elderSub', message || L('先做一份行程，再回来看看今天怎么走。', 'Make a trip plan first, then come back for a simple view.'));
    const cards = $('elderCards');
    if (cards) { cards.innerHTML = ''; cards.hidden = true; }
    const actions = $('elderActions');
    if (actions) actions.hidden = true;
    const hint = $('elderHint');
    if (hint) hint.hidden = true;
    const empty = $('elderEmpty');
    if (empty) empty.hidden = false;
    setText('elderEmptyTitle', L('还没有可看的行程', 'No plan to show yet'));
    setText('elderEmptyText', message || L('先做一份完整行程，再回来用大字查看今天的安排。', 'Create a complete trip plan first, then come back to see today’s plan in large text.'));
    const link = $('elderEmptyLink');
    if (link) link.textContent = L('去规划行程', 'Plan a trip');
    document.title = L('长辈极简 · 家游汇', 'Simple view · Family Trip Hub');
  }

  function setAddressSheet(data, index, day, guard) {
    const list = $('elderAddressList');
    const note = $('elderAddressNote');
    const title = $('elderAddressTitle');
    const close = $('elderAddressClose');
    if (title) title.textContent = L('给司机看地点', 'Places for the driver');
    if (note) note.textContent = L('请把下面的地点给司机看；具体路线以地图实时导航为准。', 'Show these places to the driver; follow live map navigation for the route.');
    if (close) close.textContent = L('关闭', 'Close');
    if (!list) return;
    const items = [];
    const hotel = D().hotelName(data, index);
    if (guard) {
      items.push({ label: L('返程', 'Return'), value: L('退房后前往车站', 'Checkout, then head to the station') });
    } else if (hotel) {
      items.push({ label: L('住宿', 'Stay'), value: hotel });
    }
    for (const item of day.schedule || []) {
      const activity = clean(item && item.activity);
      if (activity) items.push({ label: clean(item.time) || L('行程', 'Stop'), value: activity });
      if (items.length >= 7) break;
    }
    if (!items.length) items.push({ label: L('行程', 'Itinerary'), value: L('今天没有可展示的地点。', 'No places to show today.') });
    list.innerHTML = items.map((item) => `<li><small>${esc(item.label)}</small><b>${esc(item.value)}</b></li>`).join('');
  }

  function openAddress() {
    const sheet = $('elderAddressSheet');
    if (!sheet || !current) return;
    setAddressSheet(current.data, current.index, current.day, current.guard);
    sheet.hidden = false;
    document.body.classList.add('elder-sheet-open');
    const close = $('elderAddressClose');
    if (close) close.focus();
  }

  function closeAddress() {
    const sheet = $('elderAddressSheet');
    if (sheet) sheet.hidden = true;
    document.body.classList.remove('elder-sheet-open');
    const btn = $('elderAddressBtn');
    if (btn) btn.focus();
  }

  function bindSheet() {
    const backdrop = $('elderAddressSheet');
    const openBtn = $('elderAddressBtn');
    const closeBtn = $('elderAddressClose');
    if (openBtn) openBtn.addEventListener('click', openAddress);
    if (closeBtn) closeBtn.addEventListener('click', closeAddress);
    if (backdrop) {
      backdrop.addEventListener('click', (event) => {
        if (event.target === backdrop) closeAddress();
      });
    }
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && backdrop && !backdrop.hidden) closeAddress();
    });
  }

  function setChrome() {
    setText('elderExit', L('退出', 'Exit'));
    const footer = $('elderFooter');
    if (footer) footer.textContent = L('家游汇 · 只保留出行必需的信息；行程保存在本机。', 'Family Trip Hub · Only the essentials stay visible; your plan is saved on this device.');
    const hint = $('elderHint');
    if (hint) hint.textContent = L('只保留出行必需信息 · 退出后回到今天页', 'Only the essentials · Exit to return to Today');
  }

  async function init() {
    bindSheet();
    setChrome();
    const data = D() ? D().loadLastPlan() : null;
    if (!data) { showEmpty(); return; }
    try {
      const plan = data.result;
      const pick = D().pickDay(data);
      const index = pick.index;
      const day = plan.days && plan.days[index];
      if (!day) throw new Error('day not found');
      const guard = D().guardForDay(data, index);
      current = { data, index, day, guard };
      setText('elderEyebrow', L('长辈极简模式', 'Simple view'));
      setText('elderTitle', L('今天慢慢走', 'Today, take it slow'));
      const dateText = D().formatDate(pick.date, isEn());
      const dayLabel = L(`第 ${index + 1} 天`, `Day ${index + 1}`);
      const returnLabel = index === plan.days.length - 1 ? L(' · 返程日', ' · Return day') : '';
      setText('elderDate', dateText ? `${dateText} · ${dayLabel}${returnLabel}` : `${dayLabel}${returnLabel}`);
      setText('elderSub', day.title || L('按自己的节奏慢慢走', 'Take it at your own pace'));
      renderCards(data, index, day, plan, guard);
      const cards = $('elderCards');
      if (cards) cards.hidden = false;
      const actions = $('elderActions');
      if (actions) actions.hidden = false;
      const hint = $('elderHint');
      if (hint) hint.hidden = false;
      const empty = $('elderEmpty');
      if (empty) empty.hidden = true;
      const mapLink = $('elderMap');
      if (mapLink) {
        mapLink.textContent = L('打开地图', 'Open map');
        mapLink.href = `/plan.html?map=1&day=${index + 1}`;
      }
      const addressBtn = $('elderAddressBtn');
      if (addressBtn) addressBtn.textContent = L('给司机看地址', 'Show addresses to driver');
      document.title = L('长辈极简 · 家游汇', 'Simple view · Family Trip Hub');
    } catch (error) {
      console.error('[elder]', error);
      showEmpty(L('读取本地行程失败，请先回规划页重新打开行程。', 'Could not read the saved itinerary. Open it again from the planner.'));
    }
  }

  window.pageInit = init;
})();

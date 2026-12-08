(function () {
  'use strict';

  const LANG_KEY = 'jyh_lang';
  const CLIENT_KEY = 'jyh_client_id';
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));
  let lang = 'zh';
  try { lang = localStorage.getItem(LANG_KEY) === 'en' ? 'en' : 'zh'; } catch { /* ignore */ }

  function tx(zh, en) { return lang === 'en' ? en : zh; }

  function loadClientId() {
    try {
      const saved = String(localStorage.getItem(CLIENT_KEY) || '').trim();
      if (/^[A-Za-z0-9_-]{16,80}$/.test(saved)) return saved;
      const id = (window.crypto && crypto.randomUUID)
        ? crypto.randomUUID()
        : 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
      localStorage.setItem(CLIENT_KEY, id);
      return id;
    } catch {
      return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
    }
  }
  const clientId = loadClientId();
  let captchaId = '';
  let captchaAnswer = null;
  let captchaTouched = false;
  let captchaScale = 1;
  let captchaOffset = 0;
  let captchaMaxOffset = 0;
  let captchaMeta = null;

  function setCaptchaOffset(value) {
    const stage = $('#captchaStage');
    const piece = $('#captchaPiece');
    const track = $('#captchaTrack');
    const handle = $('#captchaHandle');
    const fill = $('#captchaFill');
    if (!stage || !piece || !track || !handle || !fill) return;
    captchaMaxOffset = Math.max(0, stage.clientWidth - piece.offsetWidth);
    captchaOffset = Math.max(0, Math.min(captchaMaxOffset, value));
    piece.style.left = `${captchaOffset}px`;
    const handleMax = Math.max(0, track.clientWidth - handle.offsetWidth);
    const ratio = captchaMaxOffset > 0 ? captchaOffset / captchaMaxOffset : 0;
    const handleLeft = ratio * handleMax;
    handle.style.left = `${handleLeft}px`;
    fill.style.width = `${handleLeft + handle.offsetWidth / 2}px`;
    captchaAnswer = Math.round(captchaOffset / captchaScale);
  }

  function syncCaptchaSize() {
    const stage = $('#captchaStage');
    const piece = $('#captchaPiece');
    if (!stage || !piece || !captchaMeta) return;
    captchaScale = stage.clientWidth / captchaMeta.width;
    piece.style.width = `${captchaMeta.pieceSize * captchaScale}px`;
    piece.style.height = `${captchaMeta.pieceSize * captchaScale}px`;
    piece.style.top = `${captchaMeta.pieceTop * captchaScale}px`;
    const current = captchaAnswer === null ? 0 : captchaAnswer * captchaScale;
    setCaptchaOffset(current);
  }

  async function loadCaptcha() {
    const stage = $('#captchaStage');
    const bg = $('#captchaBg');
    const piece = $('#captchaPiece');
    const label = $('#captchaLabel');
    if (!stage || !bg || !piece || !label) return;
    captchaId = '';
    captchaAnswer = null;
    captchaTouched = false;
    captchaMeta = null;
    stage.classList.remove('ready');
    bg.removeAttribute('src');
    piece.removeAttribute('src');
    label.textContent = tx('加载中…', 'Loading…');
    try {
      const response = await fetch('/api/auth/captcha', { headers: { Accept: 'application/json' } });
      const data = await response.json();
      if (!response.ok || !data || !data.id || !data.background || !data.piece) throw new Error('captcha');
      captchaId = String(data.id);
      captchaMeta = data;
      bg.addEventListener('load', () => {
        if (!captchaId) return;
        stage.classList.add('ready');
        syncCaptchaSize();
        label.textContent = tx('拖动滑块完成拼图', 'Slide to fit the puzzle');
      }, { once: true });
      piece.addEventListener('load', () => syncCaptchaSize(), { once: true });
      bg.src = data.background;
      piece.src = data.piece;
    } catch {
      captchaId = '';
      label.textContent = tx('加载失败，请点“换一张”', 'Failed to load, tap New puzzle');
    }
  }

  function bindCaptchaDrag() {
    const piece = $('#captchaPiece');
    const handle = $('#captchaHandle');
    if (!piece || !handle) return;
    let startX = 0;
    let startOffset = 0;
    let dragging = false;
    const stop = () => {
      if (!dragging) return;
      dragging = false;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
    const move = (event) => {
      if (!dragging) return;
      event.preventDefault();
      setCaptchaOffset(startOffset + event.clientX - startX);
    };
    const start = (event) => {
      if (!captchaId) return;
      event.preventDefault();
      dragging = true;
      captchaTouched = true;
      startX = event.clientX;
      startOffset = captchaOffset;
      window.addEventListener('pointermove', move, { passive: false });
      window.addEventListener('pointerup', stop);
      window.addEventListener('pointercancel', stop);
    };
    piece.addEventListener('pointerdown', start);
    handle.addEventListener('pointerdown', start);
    window.addEventListener('resize', () => { if (captchaMeta) syncCaptchaSize(); });
  }

  function updateRegisterReward() {
    const button = $('#registerSubmit');
    const invite = $('#registerInvite');
    if (!button || !invite) return;
    const hasCode = invite.value.trim().length > 0;
    const zh = hasCode ? '创建账户，领取 300 点' : '创建账户，领取 15 点';
    const en = hasCode ? 'Create account · 300 credits' : 'Create account · 15 credits';
    const label = button.querySelector('span[data-zh]');
    if (label) {
      label.dataset.zh = zh;
      label.dataset.en = en;
      label.textContent = tx(zh, en);
    }
  }

  function applyLang() {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    $$('[data-zh]').forEach((el) => {
      const value = lang === 'en' ? el.dataset.en : el.dataset.zh;
      if (value) el.textContent = value;
    });
    $$('[data-zh-placeholder]').forEach((el) => {
      el.placeholder = lang === 'en' ? (el.dataset.enPlaceholder || el.placeholder) : (el.dataset.zhPlaceholder || el.placeholder);
    });
    const toggle = $('#langToggle');
    if (toggle) {
      toggle.textContent = lang === 'en' ? '中文' : 'EN';
      toggle.setAttribute('aria-label', lang === 'en' ? '切换到中文' : 'Switch to English');
    }
  }

  function safeNext(fallback = '/') {
    const raw = new URLSearchParams(location.search).get('next') || fallback;
    if (!raw.startsWith('/') || raw.startsWith('//')) return fallback;
    if (raw.startsWith('/login.html')) return fallback;
    return raw;
  }

  function clearGuestFlag() {
    document.cookie = 'jyh_guest=; Max-Age=0; Path=/; SameSite=Lax';
    try { sessionStorage.removeItem('jyh_guest'); } catch { /* ignore */ }
  }

  function setGuestFlag() {
    document.cookie = 'jyh_guest=2; Path=/; SameSite=Lax';
    try { sessionStorage.setItem('jyh_guest', '2'); } catch { /* ignore */ }
  }

  function resetGuestWorkspace() {
    const activeKeys = [
      'jyh_plan_draft', 'jyh_last_plan_v2', 'jyh_last_pack',
      'jyh_last_pack_demo', 'jyh_map_poi_cache_v2'
    ];
    for (const key of activeKeys) {
      try { localStorage.removeItem(key); } catch { /* ignore */ }
      try { sessionStorage.removeItem(key); } catch { /* ignore */ }
    }
    for (const key of ['jyh_plan_history_v2', 'jyh_trip_history_v1', 'jyh_draw_history', 'jyh_view_history_v1']) {
      try {
        const rows = JSON.parse(localStorage.getItem(key) || '[]');
        if (Array.isArray(rows)) localStorage.setItem(key, JSON.stringify(rows.slice(0, 3)));
      } catch { /* ignore */ }
    }
    try {
      const ai = JSON.parse(localStorage.getItem('jyh_ai') || '{}') || {};
      if (ai.aiToken) {
        delete ai.aiToken;
        localStorage.setItem('jyh_ai', JSON.stringify(ai));
      }
    } catch { /* ignore */ }
  }

  function storeToken(data) {
    if (!data || !data.aiToken) return;
    try {
      let ai = {};
      try { ai = JSON.parse(localStorage.getItem('jyh_ai') || '{}') || {}; } catch { ai = {}; }
      ai.aiToken = data.aiToken;
      localStorage.setItem('jyh_ai', JSON.stringify(ai));
    } catch { /* ignore */ }
  }

  function showError(id, message) {
    const node = document.getElementById(id);
    if (!node) return;
    node.textContent = message;
    node.hidden = false;
  }
  function clearError(id) {
    const node = document.getElementById(id);
    if (node) { node.hidden = true; node.textContent = ''; }
  }
  function setLoading(form, loading, labelZh, labelEn) {
    const button = form.querySelector('.auth-submit');
    if (!button) return;
    button.disabled = loading;
    button.classList.toggle('loading', loading);
    const label = button.querySelector('span[data-zh]');
    if (!label) return;
    if (loading) {
      label.dataset.zh = labelZh;
      label.dataset.en = labelEn;
      label.textContent = tx(labelZh, labelEn);
    } else {
      label.dataset.zh = label.dataset.zhOriginalZh || label.dataset.zh;
      label.dataset.en = label.dataset.enOriginalEn || label.dataset.en;
      label.textContent = tx(label.dataset.zh, label.dataset.en);
    }
  }
  function rememberOriginalLabel(form) {
    const label = form.querySelector('.auth-submit span[data-zh]');
    if (!label) return;
    if (!label.dataset.zhOriginalZh) label.dataset.zhOriginalZh = label.dataset.zh;
    if (!label.dataset.enOriginalEn) label.dataset.enOriginalEn = label.dataset.en;
  }

  async function request(path, payload) {
    let response;
    try {
      response = await fetch(path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-client-id': clientId,
          'x-lang': lang
        },
        body: JSON.stringify(payload)
      });
    } catch {
      throw new Error(tx('网络连接失败，请检查网络后重试。', 'Network error — check your connection and try again.'));
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || tx(`请求失败（${response.status}）`, `Request failed (${response.status})`));
      error.status = response.status;
      error.code = data.code || '';
      throw error;
    }
    return data;
  }

  function showTab(name) {
    const login = name !== 'register';
    $('#loginForm').hidden = !login;
    $('#registerForm').hidden = login;
    $('#tabLogin').classList.toggle('active', login);
    $('#tabRegister').classList.toggle('active', !login);
    if (!login) {
      updateRegisterReward();
      if (!captchaId) loadCaptcha();
    }
    $('#tabLogin').setAttribute('aria-selected', String(login));
    $('#tabRegister').setAttribute('aria-selected', String(!login));
    const title = $('#authTitle');
    if (login) {
      title.dataset.zh = '欢迎回来'; title.dataset.en = 'Welcome back';
    } else {
      title.dataset.zh = '创建账户'; title.dataset.en = 'Create account';
    }
    title.textContent = tx(title.dataset.zh, title.dataset.en);
    history.replaceState(null, '', login ? location.pathname + location.search : '#register');
    const first = (login ? $('#loginUsername') : $('#registerInvite'));
    if (first && window.matchMedia('(pointer: fine)').matches) setTimeout(() => first.focus(), 60);
  }

  function bindTabs() {
    $('#tabLogin')?.addEventListener('click', () => showTab('login'));
    $('#tabRegister')?.addEventListener('click', () => showTab('register'));
    $$('[data-switch]').forEach((button) => button.addEventListener('click', () => showTab(button.dataset.switch)));
    $('#registerInvite')?.addEventListener('input', updateRegisterReward);
    $('#captchaRefresh')?.addEventListener('click', loadCaptcha);
    $$('[data-toggle-password]').forEach((button) => {
      button.addEventListener('click', () => {
        const input = document.getElementById(button.dataset.togglePassword);
        if (!input) return;
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        button.textContent = show ? tx('隐藏', 'Hide') : tx('显示', 'Show');
        button.setAttribute('aria-label', show ? tx('隐藏密码', 'Hide password') : tx('显示密码', 'Show password'));
      });
    });
  }

  function bindForms() {
    const loginForm = $('#loginForm');
    const registerForm = $('#registerForm');
    rememberOriginalLabel(loginForm);
    rememberOriginalLabel(registerForm);

    loginForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      clearError('loginError');
      const username = $('#loginUsername').value.trim();
      const password = $('#loginPassword').value;
      if (!username) return showError('loginError', tx('请输入用户名。', 'Please enter your username.'));
      if (!password) return showError('loginError', tx('请输入密码。', 'Please enter your password.'));
      setLoading(loginForm, true, '正在登录…', 'Signing in…');
      try {
        const data = await request('/api/auth/login', { username, password, clientId });
        storeToken(data);
        clearGuestFlag();
        location.replace(safeNext());
      } catch (error) {
        showError('loginError', error.message);
        if (error.code === 'rate_limited') {
          setTimeout(() => setLoading(loginForm, false), 800);
          return;
        }
      } finally {
        if (!location.pathname.endsWith('/login.html')) return;
        setLoading(loginForm, false);
      }
    });

    registerForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      clearError('registerError');
      const inviteCode = $('#registerInvite').value.trim();
      const username = $('#registerUsername').value.trim();
      const password = $('#registerPassword').value;
      const confirm = $('#registerConfirm').value;
      if (!captchaId || captchaAnswer === null || !captchaTouched) return showError('registerError', tx('请拖动滑块完成人机验证。', 'Please slide the puzzle to verify.'));
      if (username.length < 3 || username.length > 24) return showError('registerError', tx('用户名需为 3-24 个字符。', 'Username must be 3-24 characters.'));
      if (password.length < 8) return showError('registerError', tx('密码至少 8 位。', 'Password must be at least 8 characters.'));
      if (password !== confirm) return showError('registerError', tx('两次输入的密码不一致。', 'The passwords do not match.'));
      setLoading(registerForm, true, '正在创建账户…', 'Creating account…');
      try {
        const data = await request('/api/auth/register', { inviteCode, username, password, clientId, captchaId, captchaAnswer });
        storeToken(data);
        clearGuestFlag();
        const button = registerForm.querySelector('.auth-submit');
        if (button) button.querySelector('span[data-zh]').textContent = tx('注册成功，正在进入…', 'Registered — signing you in…');
        setTimeout(() => location.replace(safeNext()), 650);
      } catch (error) {
        showError('registerError', error.message);
        setLoading(registerForm, false);
        if (error && error.code === 'captcha_invalid') loadCaptcha();
      }
    });
  }

  function bindAmbient() {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (window.matchMedia('(pointer: coarse)').matches) return;
    const page = document.querySelector('.auth-page');
    const card = document.querySelector('.auth-card');
    if (!page || !card) return;
    const reset = () => {
      card.style.removeProperty('--tilt-x');
      card.style.removeProperty('--tilt-y');
      card.style.removeProperty('--mx');
      card.style.removeProperty('--my');
    };
    page.addEventListener('pointermove', (event) => {
      const rect = card.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width;
      const y = (event.clientY - rect.top) / rect.height;
      const cx = Math.max(-0.25, Math.min(1.25, x));
      const cy = Math.max(-0.25, Math.min(1.25, y));
      card.style.setProperty('--mx', `${(cx * 100).toFixed(1)}%`);
      card.style.setProperty('--my', `${(cy * 100).toFixed(1)}%`);
      card.style.setProperty('--tilt-x', `${((0.5 - cy) * 3.0).toFixed(2)}deg`);
      card.style.setProperty('--tilt-y', `${((cx - 0.5) * 3.0).toFixed(2)}deg`);
    });
    page.addEventListener('pointerleave', reset);
  }

  async function redirectIfSignedIn() {
    try {
      const response = await fetch('/api/auth/me', { headers: { 'x-client-id': clientId, 'x-lang': lang } });
      if (!response.ok) return;
      const data = await response.json();
      if (data && data.user) {
        storeToken(data);
        location.replace(safeNext());
      }
    } catch { /* stay on the form */ }
  }

  function bindTryNow() {
    const modal = $('#tryNowModal');
    const open = () => { if (modal) { modal.hidden = false; const btn = $('#tryNowContinue'); if (btn) btn.focus(); } };
    const close = () => { if (modal) modal.hidden = true; };
    $('#tryNowBtn')?.addEventListener('click', open);
    $('#tryNowClose')?.addEventListener('click', close);
    modal?.addEventListener('click', (event) => { if (event.target === modal) close(); });
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && modal && !modal.hidden) close(); });
    $('#tryNowContinue')?.addEventListener('click', () => {
      resetGuestWorkspace();
      setGuestFlag();
      location.replace('/');
    });
    $('#tryNowRegister')?.addEventListener('click', () => {
      close();
      showTab('register');
      const input = $('#registerInvite');
      if (input) input.focus();
    });
  }

  $('#langToggle')?.addEventListener('click', () => {
    lang = lang === 'en' ? 'zh' : 'en';
    try { localStorage.setItem(LANG_KEY, lang); } catch { /* ignore */ }
    applyLang();
  });

  applyLang();
  bindTabs();
  bindForms();
  bindCaptchaDrag();
  bindAmbient();
  bindTryNow();
  const mobileDefault = window.matchMedia('(max-width: 900px)').matches && !location.hash;
  if (location.hash === '#register' || mobileDefault) showTab('register');
  redirectIfSignedIn();
})();

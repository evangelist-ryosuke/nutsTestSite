(() => {
  'use strict';

  const CFG = window.APP_CONFIG || {};
  const SESSION_KEY = 'nuts_session';
  const RELOGIN_FLAG = 'nuts_relogin_tried';
  const VIEWS = ['loading', 'error', 'register', 'pending', 'shop', 'confirm', 'done'];

  const state = { products: [], cart: new Map(), requestId: null, sending: false, view: 'loading' };
  const $ = (id) => document.getElementById(id);
  const yen = (n) => '¥' + Number(n).toLocaleString('ja-JP');

  const ERR = {
    INVALID_ID_TOKEN: 'LINEの認証に失敗しました。LINEから開き直してください。',
    MEMBER_INACTIVE: '現在ご利用いただけません。お問い合わせください。',
    TOO_MANY_REQUESTS: 'アクセスが集中しています。少し時間をおいてお試しください。',
    OUT_OF_STOCK: '在庫が不足している商品があります',
    PRODUCT_NOT_FOUND: '販売を終了した商品が含まれています',
    VALIDATION: '入力内容を確認してください',
    BUSY: '混み合っています。もう一度お試しください。',
    ALREADY_REGISTERED: 'すでに登録済みです。ページを再読み込みしてください。',
    SERVER_ERROR: 'エラーが発生しました。時間をおいてお試しください。',
  };
  const errMsg = (r) => (ERR[r.error] || 'エラー：' + r.error) + (r.detail ? '（' + r.detail + '）' : '');

  // ---------------------------------------------------------------
  // 画面制御
  // ---------------------------------------------------------------
  function show(name) {
    state.view = name;
    VIEWS.forEach((v) => { $('view-' + v).hidden = v !== name; });
    updateCartBar();
  }
  function showError(msg) {
    $('error-msg').textContent = msg;
    show('error');
  }
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text; // innerHTMLは使わない（XSS対策）
    return e;
  }

  // ---------------------------------------------------------------
  // 通信
  // text/plain で送ることでCORSのプリフライトを発生させない
  // ---------------------------------------------------------------
  async function api(action, payload) {
    const res = await fetch(CFG.GAS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(Object.assign({ action }, payload || {})),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  function saveSession(r) {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ token: r.sessionToken, expiresAt: r.expiresAt }));
  }
  function loadSession() {
    try {
      const s = JSON.parse(sessionStorage.getItem(SESSION_KEY));
      if (s && s.token && Date.parse(s.expiresAt) > Date.now() + 60 * 1000) return s;
    } catch (e) { /* noop */ }
    sessionStorage.removeItem(SESSION_KEY);
    return null;
  }

  /** LIFFのIDトークンでログインし直す。activeならセッションを返す */
  async function relogin() {
    const r = await api('login', { idToken: liff.getIDToken() });
    if (r.success && r.state === 'active') {
      saveSession(r);
      return loadSession();
    }
    handleAuth(r);
    return null;
  }

  /** セッション付きAPI。期限切れなら自動で再ログインして1回だけ再試行 */
  async function sessionApi(action, payload) {
    let s = loadSession() || (await relogin());
    if (!s) return null;
    let r = await api(action, Object.assign({ sessionToken: s.token }, payload));
    if (!r.success && (r.error === 'SESSION_EXPIRED' || r.error === 'SESSION_INVALID')) {
      sessionStorage.removeItem(SESSION_KEY);
      s = await relogin();
      if (!s) return null;
      r = await api(action, Object.assign({ sessionToken: s.token }, payload));
    }
    return r;
  }

  // ---------------------------------------------------------------
  // 認証
  // ---------------------------------------------------------------
  function handleAuth(r) {
    if (!r.success) {
      // 外部ブラウザでトークンが古い場合は1回だけLINEログインをやり直す
      if (r.error === 'INVALID_ID_TOKEN' && !liff.isInClient() && !sessionStorage.getItem(RELOGIN_FLAG)) {
        sessionStorage.setItem(RELOGIN_FLAG, '1');
        liff.logout();
        liff.login();
        return;
      }
      showError(errMsg(r));
      return;
    }
    sessionStorage.removeItem(RELOGIN_FLAG);
    if (r.state === 'unregistered') return show('register');
    if (r.state === 'pending') return show('pending');
    saveSession(r);
    $('member-name').textContent = r.member.name + ' 様';
    renderProducts(r.products);
    show('shop');
  }

  async function main() {
    try {
      if (!CFG.GAS_URL || !CFG.LIFF_ID || CFG.GAS_URL.includes('XXXX')) throw new Error('config.js が未設定です');
      await liff.init({ liffId: CFG.LIFF_ID });
      if (!liff.isLoggedIn()) { liff.login(); return; }
      if (!liff.getIDToken()) throw new Error('IDトークンを取得できません（LIFFのscopeにopenidが必要）');

      if (loadSession()) {
        const r = await sessionApi('getProducts', {});
        if (!r) return;
        if (!r.success) return showError(errMsg(r));
        $('member-name').textContent = r.member.name + ' 様';
        renderProducts(r.products);
        return show('shop');
      }
      handleAuth(await api('login', { idToken: liff.getIDToken() }));
    } catch (e) {
      console.error(e);
      showError('通信に失敗しました：' + e.message);
    }
  }

  // ---------------------------------------------------------------
  // 会員登録
  // ---------------------------------------------------------------
  $('register-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = $('btn-register');
    btn.disabled = true;
    $('register-msg').textContent = '';
    try {
      const form = {
        name: $('reg-name').value,
        shopName: $('reg-shop').value,
        phone: $('reg-phone').value,
        email: $('reg-email').value,
        address: $('reg-address').value,
      };
      const r = await api('register', { idToken: liff.getIDToken(), form });
      if (!r.success) { $('register-msg').textContent = errMsg(r); return; }
      handleAuth(r);
    } catch (e) {
      $('register-msg').textContent = '通信に失敗しました：' + e.message;
    } finally {
      btn.disabled = false;
    }
  });

  // ---------------------------------------------------------------
  // 商品一覧・カート
  // ---------------------------------------------------------------
  function renderProducts(products) {
    state.products = products || [];
    const ids = new Set(state.products.map((p) => p.productId));
    [...state.cart.keys()].forEach((id) => { if (!ids.has(id)) state.cart.delete(id); });

    const list = $('product-list');
    list.replaceChildren();
    if (state.products.length === 0) {
      list.append(el('p', 'center', '現在ご注文いただける商品はありません'));
    }
    state.products.forEach((p) => {
      const card = el('div', 'card');
      if (p.imageUrl) {
        const img = el('img');
        img.src = p.imageUrl;
        img.alt = p.name;
        img.loading = 'lazy';
        card.append(img);
      }
      card.append(
        el('h3', null, p.name),
        el('p', 'price', yen(p.price)),
        el('p', 'desc', p.description),
        el('p', 'stock', p.stock > 0 ? '在庫 ' + p.stock : '在庫切れ')
      );
      const qty = el('input');
      qty.type = 'number';
      qty.inputMode = 'numeric';
      qty.min = '0';
      qty.max = String(Math.min(p.stock, 999));
      qty.step = '1';
      qty.value = String(state.cart.get(p.productId) || 0);
      qty.disabled = p.stock <= 0;
      qty.addEventListener('change', () => {
        let q = Math.floor(Number(qty.value));
        if (!Number.isFinite(q) || q < 0) q = 0;
        if (q > p.stock) q = p.stock;
        qty.value = String(q);
        if (q > 0) state.cart.set(p.productId, q); else state.cart.delete(p.productId);
        state.requestId = null; // 内容が変わったら別の注文として扱う
        updateCartBar();
      });
      const row = el('label', 'qty');
      row.append('数量 ', qty);
      card.append(row);
      list.append(card);
    });
    updateCartBar();
  }

  function cartLines() {
    return [...state.cart].map(([id, q]) => {
      const p = state.products.find((x) => x.productId === id);
      return { p, q, subtotal: p.price * q };
    }).filter((l) => l.p);
  }

  function updateCartBar() {
    const lines = cartLines();
    const count = lines.reduce((a, l) => a + l.q, 0);
    const total = lines.reduce((a, l) => a + l.subtotal, 0);
    $('cart-summary').textContent = count + '点 ' + yen(total);
    $('cart-bar').hidden = state.view !== 'shop' || count === 0;
  }

  // ---------------------------------------------------------------
  // 注文確認・確定
  // ---------------------------------------------------------------
  function newRequestId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  }

  $('btn-to-confirm').addEventListener('click', () => {
    const lines = cartLines();
    const list = $('confirm-list');
    list.replaceChildren();
    lines.forEach((l) => {
      const row = el('div', 'confirm-row');
      row.append(el('span', null, l.p.name + ' × ' + l.q), el('span', null, yen(l.subtotal)));
      list.append(row);
    });
    $('confirm-total').textContent = yen(lines.reduce((a, l) => a + l.subtotal, 0));
    $('confirm-msg').textContent = '';
    if (!state.requestId) state.requestId = newRequestId(); // 再送しても同じIDなので二重注文にならない
    show('confirm');
  });

  $('btn-back').addEventListener('click', () => show('shop'));

  $('btn-order').addEventListener('click', async () => {
    if (state.sending) return;
    state.sending = true;
    const btn = $('btn-order');
    btn.disabled = true;
    btn.textContent = '送信中…';
    $('confirm-msg').textContent = '';
    try {
      const items = [...state.cart].map(([productId, quantity]) => ({ productId, quantity }));
      const r = await sessionApi('createOrder', { requestId: state.requestId, items });
      if (!r) return;
      if (!r.success) { $('confirm-msg').textContent = errMsg(r); return; }
      $('done-order-id').textContent = r.orderId;
      $('done-total').textContent = yen(r.totalAmount);
      state.cart.clear();
      state.requestId = null;
      show('done');
    } catch (e) {
      $('confirm-msg').textContent = '通信に失敗しました。もう一度「注文を確定する」を押してください（二重注文にはなりません）。';
    } finally {
      state.sending = false;
      btn.disabled = false;
      btn.textContent = '注文を確定する';
    }
  });

  $('btn-continue').addEventListener('click', async () => {
    show('loading');
    try {
      const r = await sessionApi('getProducts', {});
      if (!r) return;
      if (!r.success) return showError(errMsg(r));
      renderProducts(r.products);
      show('shop');
    } catch (e) {
      showError('通信に失敗しました：' + e.message);
    }
  });

  $('btn-reload').addEventListener('click', () => location.reload());

  main();
})();

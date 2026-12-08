(() => {
  'use strict';

  const CFG = window.APP_CONFIG || {};
  const SESSION_KEY = 'nuts_session';
  const RELOGIN_FLAG = 'nuts_relogin_tried';
  const VIEWS = ['loading', 'error', 'register', 'pending', 'shop', 'confirm', 'done', 'timeout'];
  const CHANGE_KEYWORD = '登録情報変更'; // GAS側の CHANGE_KEYWORD と同じ文字列にする

  const state = { products: [], cart: new Map(), requestId: null, sending: false, view: 'loading' };
  const $ = (id) => document.getElementById(id);
  const missing = [];
  /** 要素が見つからなくても処理を止めない（index.html と app.js の版ずれ対策） */
  function on(id, type, fn) {
    const node = $(id);
    if (node) node.addEventListener(type, fn);
    else missing.push(id);
  }

  // 読み込み中のまま止まらないように：予期しないエラーと時間切れを画面に出す
  let stage = 'スクリプト読み込み';
  function fatal(msg) {
    const box = $('error-msg');
    if (!box) { document.body.textContent = msg; return; }
    box.textContent = msg;
    VIEWS.forEach((v) => { const n = $('view-' + v); if (n) n.hidden = v !== 'error'; });
  }
  window.addEventListener('error', (e) => fatal('エラーが発生しました（' + stage + '）：' + (e.message || e)));
  window.addEventListener('unhandledrejection', (e) => fatal('エラーが発生しました（' + stage + '）：' + ((e.reason && e.reason.message) || e.reason)));
  setTimeout(() => {
    const l = $('view-loading');
    if (l && !l.hidden) fatal('読み込みに時間がかかっています（止まっている段階：' + stage + '）。通信環境を確認し、公式LINEから開き直してください。');
  }, 20000);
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
    VIEWS.forEach((v) => { const n = $('view-' + v); if (n) n.hidden = v !== name; });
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
      if (s && s.token && Date.parse(s.expiresAt) > Date.now()) return s;
    } catch (e) { /* noop */ }
    sessionStorage.removeItem(SESSION_KEY);
    return null;
  }

  /** 有効期限（2時間）切れ：自動で再ログインせず、LINEから開き直してもらう */
  function timeout() {
    sessionStorage.removeItem(SESSION_KEY);
    show('timeout');
  }
  const sessionExpired = () => !loadSession();

  /** セッション付きAPI。期限切れなら接続終了画面へ */
  async function sessionApi(action, payload) {
    const s = loadSession();
    if (!s) { timeout(); return null; }
    const r = await api(action, Object.assign({ sessionToken: s.token }, payload));
    if (!r.success && (r.error === 'SESSION_EXPIRED' || r.error === 'SESSION_INVALID')) {
      timeout();
      return null;
    }
    return r;
  }

  // 期限切れ後に商品一覧・確認画面で何か操作したら、その操作は止めて接続終了画面へ
  document.addEventListener('click', (ev) => {
    if (state.view !== 'shop' && state.view !== 'confirm') return;
    if (!ev.target.closest('button, a, input')) return;
    if (sessionExpired()) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      timeout();
    }
  }, true);
  document.addEventListener('change', (ev) => {
    if ((state.view === 'shop' || state.view === 'confirm') && sessionExpired()) {
      ev.stopImmediatePropagation();
      timeout();
    }
  }, true);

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
      if (missing.length) {
        throw new Error('画面ファイルが古い可能性があります（見つからない部品：' + missing.join(', ') + '）。index.html を最新にしてください');
      }
      stage = '設定の確認';
      if (!CFG.GAS_URL || CFG.GAS_URL.includes('XXXX')) throw new Error('config.js の GAS_URL が未設定です');
      if (!/^\d{10}-[A-Za-z0-9]+$/.test(CFG.LIFF_ID || '') || CFG.LIFF_ID.startsWith('0000000000')) {
        throw new Error('config.js の LIFF_ID が未設定か形式が違います（例：1234567890-AbCdEfGh）');
      }
      try {
        stage = 'LIFFの初期化';
        await liff.init({ liffId: CFG.LIFF_ID });
      } catch (e) {
        throw new Error('LIFFの初期化に失敗（' + e.message + '）。LIFF ID・チャネル種別（LINEログイン）を確認してください');
      }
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
      stage = 'GASでログイン確認';
      handleAuth(await api('login', { idToken: liff.getIDToken() }));
    } catch (e) {
      console.error(e);
      showError('通信に失敗しました：' + e.message);
    }
  }

  // ---------------------------------------------------------------
  // 会員登録
  // ---------------------------------------------------------------
  on('register-form', 'submit', async (ev) => {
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

  on('btn-to-confirm', 'click', () => {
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

  on('btn-back', 'click', () => show('shop'));

  on('btn-order', 'click', async () => {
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

  on('btn-continue', 'click', async () => {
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

  on('btn-reload', 'click', () => location.reload());

  // ---------------------------------------------------------------
  // 登録情報変更（検証用に2つの方法）
  // ---------------------------------------------------------------
  // 方法1：LIFFから利用者の発言として送信（LINEアプリ内・公式LINEのトークから開いた場合のみ）
  on('btn-change-liff', 'click', async () => {
    const msg = $('change-msg');
    msg.textContent = '';
    try {
      if (!liff.isInClient()) throw new Error('LINEアプリの中で開いたときだけ使えます');
      await liff.sendMessages([{ type: 'text', text: CHANGE_KEYWORD }]);
      msg.textContent = '公式LINEに「' + CHANGE_KEYWORD + '」を送信しました。トークに届く案内をご確認ください。';
      setTimeout(() => liff.closeWindow(), 1500);
    } catch (e) {
      msg.textContent = '自動で送信できませんでした（' + (e.message || e) + '）。方法2をお試しください。';
    }
  });

  // 方法2：公式LINEのトークを、文字が入った状態で開く（利用者が送信ボタンを押す）
  (() => {
    const link = $('link-change-oa');
    if (!link) { missing.push('link-change-oa'); return; }
    if (/^@[A-Za-z0-9._-]+$/.test(CFG.OA_BASIC_ID || '') && !CFG.OA_BASIC_ID.startsWith('@xxxx')) {
      link.href = 'https://line.me/R/oaMessage/' + encodeURIComponent(CFG.OA_BASIC_ID) + '/?' + encodeURIComponent(CHANGE_KEYWORD);
    } else {
      link.hidden = true; // config.js 未設定時は出さない
    }
  })();

  on('btn-close', 'click', () => {
    try { liff.closeWindow(); } catch (e) { /* 外部ブラウザでは閉じられない */ }
  });

  main();
})();

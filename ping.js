(() => {
  'use strict';
  const url = (window.APP_CONFIG || {}).GAS_URL;
  const out = document.getElementById('out');
  const log = (label, data) => {
    out.textContent = label + '\n' + (typeof data === 'string' ? data : JSON.stringify(data, null, 2)) + '\n\n' + out.textContent;
  };

  async function run(label, opts) {
    const t = performance.now();
    try {
      const res = await fetch(url, opts);
      const body = await res.json();
      log(label + ' → OK（HTTP ' + res.status + '、' + Math.round(performance.now() - t) + 'ms）', body);
    } catch (e) {
      log(label + ' → 失敗', String(e) + '\n※ブラウザの開発者ツールのConsole/Networkも確認してください');
    }
  }

  document.getElementById('btn-get').addEventListener('click', () => run('① GET', { method: 'GET' }));
  document.getElementById('btn-post').addEventListener('click', () => run('② POST ping', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action: 'ping' }),
  }));
  document.getElementById('btn-bad').addEventListener('click', () => run('③ POST 不正（期待値：success:false）', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action: 'getProducts', sessionToken: 'dummy' }),
  }));

  if (!url || url.includes('XXXX')) log('設定エラー', 'config.js の GAS_URL を設定してください');
})();

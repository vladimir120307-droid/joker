'use strict';
const api = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);
const FEATURES = ['fullscreen', 'focus'];

(async () => {
  // ?tab=ID позволяет открыть popup как обычную страницу (для тестов)
  const q = new URLSearchParams(location.search).get('tab');
  const tab = q ? await api.tabs.get(Number(q)) : (await api.tabs.query({ active: true, currentWindow: true }))[0];

  let host = null;
  try {
    const u = new URL(tab.url);
    if (/^https?:$/.test(u.protocol)) host = u.hostname.replace(/^www\./, '');
  } catch (_) {}

  // ---------- скриншоты (экран и окна снимаются и на служебных страницах) ----------
  // скриншоты только на компьютере: на телефоне их делает сама система
  if ((await api.runtime.getPlatformInfo()).os === 'android' || !api.downloads) $('shots').hidden = true;
  const say = (text) => { $('status').textContent = text; };
  const { after } = await api.storage.local.get('after');
  $('after').value = after || 'editor';
  $('after').addEventListener('change', () => api.storage.local.set({ after: $('after').value }));

  async function shoot(message) {
    const r = await api.runtime.sendMessage(message);
    if (r && r.saved) return say('Сохранено в «Загрузки»: ' + r.saved);
    if (r && r.opened) return window.close();                      // дальше всё в окне снимка
    if (!r || !r.copy) return say('Не получилось: ' + (r && r.error));
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': await (await fetch(r.copy)).blob() })]);
      say('Скопировано в буфер. Вставить: Ctrl+V');
    } catch (e) { say('Не получилось скопировать: ' + e.message); }
  }
  $('shot').addEventListener('click', () => shoot({ type: 'shot', windowId: tab.windowId, popup: true }));
  $('shot-screen').addEventListener('click', () => shoot({ type: 'shot-screen' }));

  if (!host) {
    $('host').textContent = '';
    say('На этой странице режимы не работают (служебная страница браузера).');
    for (const f of FEATURES) $(f).disabled = true;
    $('shot').disabled = true;
    return;
  }
  $('host').textContent = host;

  const paint = (modes) => {
    for (const f of FEATURES) {
      $(f).value = modes[f];
      $(f).closest('.row').classList.toggle('on', modes[f] !== 'off');
    }
  };
  paint((await api.runtime.sendMessage({ type: 'get', host })).modes);

  for (const f of FEATURES) {
    $(f).addEventListener('change', async () => {
      const r = await api.runtime.sendMessage({ type: 'set', feature: f, mode: $(f).value, host, tabId: tab.id });
      if (r && r.modes) paint(r.modes);
      else $('status').textContent = 'Ошибка: ' + (r && r.error);
    });
  }
})();

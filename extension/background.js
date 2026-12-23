'use strict';
// Хранит настройки по сайтам, регистрирует flag-*.js (чтобы режим включался ДО скриптов сайта) и делает скриншоты.
const api = globalThis.browser ?? globalThis.chrome;
const IS_FIREFOX = typeof globalThis.browser !== 'undefined' && !!globalThis.browser.runtime.getBrowserInfo;
const FEATURES = ['focus', 'fullscreen'];

async function getSettings() {
  const s = await api.storage.local.get(FEATURES);
  const out = {};
  for (const f of FEATURES) out[f] = { all: !!(s[f] && s[f].all), sites: (s[f] && s[f].sites) || [] };
  return out;
}

const hostMatches = (h, host) => host === h || host.endsWith('.' + h);
const modeFor = (st, host) => (st.all ? 'all' : st.sites.some((h) => hostMatches(h, host)) ? 'site' : 'off');

function patternsFor(host) {
  if (host === 'localhost' || /^[\d.]+$/.test(host) || host.includes(':')) return [`*://${host}/*`];
  return [`*://${host}/*`, `*://*.${host}/*`];
}

// запросы на синхронизацию выполняются строго по очереди
let chain = Promise.resolve();
const syncScripts = () => (chain = chain.then(doSync, doSync));

async function doSync() {
  const s = await getSettings();
  const have = new Map((await api.scripting.getRegisteredContentScripts()).map((x) => [x.id, x]));
  for (const f of FEATURES) {
    const id = 'jk-' + f;
    const matches = s[f].all ? ['<all_urls>'] : s[f].sites.flatMap(patternsFor);
    const cur = have.get(id);
    // уже зарегистрировано ровно так, как нужно — не трогаем (иначе на старте браузера образуется окно без защиты)
    if (cur && cur.world === 'ISOLATED' && matches.length && JSON.stringify([...cur.matches].sort()) === JSON.stringify([...matches].sort())) continue;
    if (cur) await api.scripting.unregisterContentScripts({ ids: [id] });
    if (!matches.length) continue;
    await api.scripting.registerContentScripts([{
      id, js: [`flag-${f}.js`], matches, allFrames: true, runAt: 'document_start', world: 'ISOLATED',
      persistAcrossSessions: true,
      ...(IS_FIREFOX ? { matchAboutBlank: true } : { matchOriginAsFallback: true }),
    }]);
  }
}

// Мгновенно применить режим во всех фреймах уже открытой вкладки (через bridge.js, страница этого не видит)
async function applyLive(tabId, change) {
  try {
    await api.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: (c) => { if (self.jkSet) self.jkSet(c); },
      args: [change],
    });
  } catch (_) { /* служебные страницы браузера — туда внедряться нельзя */ }
  await showBadge(tabId);
}

// режимы главного фрейма вкладки (null — расширения там нет)
async function tabState(tabId) {
  const r = await api.scripting.executeScript({
    target: { tabId },
    func: () => (self.jkState ? { focus: !!self.jkState.focus, fullscreen: !!self.jkState.fullscreen } : null),
  });
  return (r && r[0] && r[0].result) || null;
}

async function showBadge(tabId) {
  try {
    const v = await tabState(tabId);
    await api.action.setBadgeText({ tabId, text: v ? (v.fullscreen ? 'F' : '') + (v.focus ? 'H' : '') : '' });
    await api.action.setBadgeBackgroundColor({ tabId, color: '#1a73e8' });
  } catch (_) {}
}

async function getState(host) {
  const s = await getSettings();
  return { modes: { focus: modeFor(s.focus, host), fullscreen: modeFor(s.fullscreen, host) } };
}

async function setMode({ feature, mode, host, tabId }) {
  if (!FEATURES.includes(feature) || !['off', 'site', 'all'].includes(mode) || !host) throw new Error('bad request');
  const s = await getSettings();
  const st = s[feature];
  st.sites = st.sites.filter((h) => !hostMatches(h, host));
  st.all = mode === 'all';
  if (mode === 'site') st.sites.push(host);
  await api.storage.local.set({ [feature]: st });
  await syncScripts();
  if (tabId != null) await applyLive(tabId, { [feature]: mode !== 'off' });
  return getState(host);
}

// ---------- скриншот ----------
// Снимает сам браузер, поэтому страница об этом не узнаёт: на ней не происходит никаких событий.
// Видимая часть вкладки сохраняется в «Загрузки/JOKER».
async function screenshot(windowId) {
  if (!api.downloads) throw new Error('этот браузер не даёт расширениям сохранять файлы');
  const image = await api.tabs.captureVisibleTab(windowId, { format: 'png' });
  const now = new Date();
  const two = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}_${two(now.getHours())}-${two(now.getMinutes())}-${two(now.getSeconds())}`;
  const filename = `JOKER/joker-${stamp}.png`;
  // Firefox не скачивает data:-адреса, а в service worker Chrome нет createObjectURL
  let url = image;
  if (typeof URL.createObjectURL === 'function') {
    url = URL.createObjectURL(await (await fetch(image)).blob());
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  await api.downloads.download({ url, filename, conflictAction: 'uniquify', saveAs: false });
  return { saved: filename };
}

async function handleMessage(msg) {
  if (msg && msg.type === 'get') return getState(msg.host);
  if (msg && msg.type === 'set') return setMode(msg);
  if (msg && msg.type === 'shot') return screenshot(msg.windowId);
  throw new Error('unknown message');
}

api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  handleMessage(msg).then(sendResponse, (e) => sendResponse({ error: String(e) }));
  return true;
});

// короткий значок на кнопке расширения после скриншота по горячей клавише
async function flashBadge(tabId, text) {
  try {
    await api.action.setBadgeText({ tabId, text });
    setTimeout(() => showBadge(tabId), 1500);
  } catch (_) {}
}

// Горячие клавиши: режимы текущей вкладки (без запоминания для сайта) и скриншот
api.commands.onCommand.addListener(async (cmd) => {
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  if (cmd === 'screenshot') {
    await screenshot(tab.windowId).then(() => flashBadge(tab.id, 'OK'), () => flashBadge(tab.id, '!'));
    return;
  }
  const feature = cmd === 'toggle-fullscreen' ? 'fullscreen' : cmd === 'toggle-focus' ? 'focus' : null;
  if (!feature) return;
  let state;
  try { state = await tabState(tab.id); } catch (_) { return; }
  await applyLive(tab.id, { [feature]: state ? !state[feature] : true });
});

api.runtime.onInstalled.addListener(syncScripts);
api.runtime.onStartup.addListener(syncScripts);

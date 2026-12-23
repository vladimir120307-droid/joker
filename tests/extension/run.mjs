// Проверка расширения в настоящем Chromium (Playwright).
//   cd tests/extension && npm install && npm run install-browser && npm test
// Загружает extension/ как распакованное расширение и проверяет: подмену, живое включение, включение с первого
// скрипта после перезагрузки, настоящий уход со вкладки, скриншот, сохранение настроек после перезапуска и popup.
// Заметность расширения для сайта проверяет соседний stealth.mjs.
// По умолчанию Chromium работает без окна («новый headless»); HEADED=1 — запустить с видимым окном.
import { chromium } from 'playwright-core';
import http from 'http';
import path from 'path';
import fs from 'fs';
import os from 'os';

const EXT = process.env.EXT_DIR || path.resolve(import.meta.dirname, "..", "..", "extension");
const OUT = process.env.OUT_DIR || path.join(import.meta.dirname, "out");
fs.mkdirSync(OUT, { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-profile-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failed = 0;
const lines = [];
const log = (s) => { console.log(s); lines.push(s); };
const check = (name, ok, extra) => { if (!ok) failed++; log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra !== undefined ? '  ' + JSON.stringify(extra) : ''}`); };

// Страница «сайта»: __early — что видно первому же скрипту, __n — сколько настоящих событий дошло
const COUNTERS = `<script>
window.__early = { fs: !!document.fullscreenElement, mm: matchMedia('(display-mode: fullscreen)').matches };
window.__n={vis:0,blur:0,focus:0,fs:0,iblur:0,ifocus:0};
document.addEventListener('visibilitychange',()=>__n.vis++);
window.addEventListener('blur',e=>{if(e.target===window)__n.blur++;});
window.addEventListener('focus',e=>{if(e.target===window)__n.focus++;});
document.addEventListener('focusout',()=>__n.iblur++);
document.addEventListener('focusin',()=>__n.ifocus++);
document.addEventListener('fullscreenchange',()=>__n.fs++);
</script>`;

const servers = [];
const listen = (host, handler) => new Promise((res) => { const s = http.createServer(handler).listen(0, host, () => { servers.push(s); res(s.address().port); }); });
const pb = await listen('127.0.0.1', (rq, rs) => { rs.setHeader('content-type', 'text/html; charset=utf-8'); rs.end(`<!doctype html><meta charset=utf-8><head>${COUNTERS}</head><body><input id=fi></body>`); });
const pa = await listen('127.0.0.1', (rq, rs) => {
  rs.setHeader('content-type', 'text/html; charset=utf-8');
  rs.end(`<!doctype html><meta charset=utf-8><head><title>test</title>${COUNTERS}</head><body><h1>Тест</h1><input id=i><button id=btn>fs</button>
    <iframe src="http://localhost:${pb}/f" width=300 height=80></iframe>
    <script>btn.onclick=()=>{window.__rq='ждём';document.body.requestFullscreen().then(()=>__rq='resolved',e=>__rq='rejected: '+e.message)};</script></body>`);
});
const URL_A = `http://127.0.0.1:${pa}/`;

const HEADED = process.env.HEADED === '1';
const launch = () => chromium.launchPersistentContext(profile, {
  headless: !HEADED, ...(HEADED ? {} : { channel: 'chromium' }),   // без окна расширения работают только в «новом headless»
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
const getSW = async (ctx) => { let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 }); return sw; };
const setMode = (sw, msg) => sw.evaluate((m) => handleMessage(m), { type: 'set', ...msg });
const tabIdOf = (sw, pattern) => sw.evaluate(async (p) => (await chrome.tabs.query({ url: p }))[0].id, pattern);
// режимы каждого фрейма, как их знает расширение (странице они не видны)
const framesState = (sw, tabId) => sw.evaluate(async (id) => {
  const r = await chrome.scripting.executeScript({ target: { tabId: id, allFrames: true }, func: () => ({ top: window === top, s: self.jkState ? { ...self.jkState } : null }) });
  return { top: r.find((x) => x.result.top)?.result.s ?? null, frame: r.find((x) => !x.result.top)?.result.s ?? null };
}, tabId);

let ctx = await launch();
try {
  const sw = await getSW(ctx);
  const extId = new URL(sw.url()).host;
  log('расширение загружено, id=' + extId);

  const page = await ctx.newPage();
  await page.goto(URL_A); await sleep(800);
  const frame = () => page.frames().find((f) => f !== page.mainFrame());
  const tabId = await tabIdOf(sw, URL_A);
  const host = '127.0.0.1';

  // настоящие события ухода: Playwright по умолчанию притворяется, что вкладка всегда в фокусе, — это выключаем
  const realFocus = async (p) => (await ctx.newCDPSession(p)).send('Emulation.setFocusEmulationEnabled', { enabled: false });
  await realFocus(page);
  const reset = () => page.evaluate('Object.keys(__n).forEach(k=>__n[k]=0)');
  async function leaveTab() {
    await page.bringToFront(); await sleep(200);
    await page.click('#i'); await reset();
    const other = await ctx.newPage(); await other.goto('about:blank'); await other.bringToFront(); await sleep(600);
    const away = await page.evaluate('({hidden: document.hidden, vs: document.visibilityState, hasFocus: document.hasFocus(), n: {...__n}})');
    await reset();
    await page.bringToFront(); await sleep(600);
    const back = await page.evaluate('({...__n})');
    await other.close();
    return { away, back };
  }
  const quiet = (n) => n.vis === 0 && n.blur === 0 && n.focus === 0 && n.iblur === 0 && n.ifocus === 0;

  // ---------- 0. режимы выключены: всё как в обычном Chrome ----------
  let st = await framesState(sw, tabId);
  check('расширение внедрено в страницу и iframe, режимы выключены', st.top && !st.top.focus && !st.top.fullscreen && st.frame !== null, st);
  let moved = await leaveTab();
  check('режимы выключены: уход со вкладки виден сайту (blur окна и поля ввода)', moved.away.n.blur === 1 && moved.away.n.iblur === 1 && moved.away.hasFocus === false, moved.away);
  check('режимы выключены: возвращение тоже видно', moved.back.focus === 1 && moved.back.ifocus === 1, moved.back);
  check('режимы выключены: fullscreenElement пуст', (await page.evaluate('!document.fullscreenElement && !matchMedia("(display-mode: fullscreen)").matches')) === true);

  // ---------- 1. живое включение «скрыть переключение» ----------
  let r = await setMode(sw, { feature: 'focus', mode: 'site', host, tabId });
  check('focus: режим сохранён как "site"', r.modes && r.modes.focus === 'site', r);
  st = await framesState(sw, tabId);
  check('focus: включился сразу, без перезагрузки, в том числе в iframe другого origin', st.top.focus && st.frame.focus, st);
  moved = await leaveTab();
  check('focus: при настоящем уходе сайт видит visible и hasFocus()=true', moved.away.hidden === false && moved.away.vs === 'visible' && moved.away.hasFocus === true, moved.away);
  check('focus: при уходе не приходит ни одного события (окно и поле ввода)', quiet(moved.away.n), moved.away.n);
  check('focus: при возвращении тоже ни одного', quiet(moved.back), moved.back);

  // то, что фокус переходит внутри самой страницы, сайт получает как обычно
  await page.bringToFront(); await page.click('#i'); await reset();
  await frame().click('#fi'); await sleep(300);
  let inner = await page.evaluate('({...__n})');
  check('focus: переход фокуса в iframe не прячется (это не уход)', inner.blur === 1 && inner.iblur === 1, inner);
  await page.click('#i'); await sleep(300);
  inner = await page.evaluate('({...__n})');
  check('focus: и возвращение из iframe тоже', inner.focus === 1 && inner.ifocus === 1, inner);

  const own = await page.evaluate(`(()=>{const b={...__n};window.dispatchEvent(new Event('blur'));document.dispatchEvent(new Event('visibilitychange'));window.dispatchEvent(new Event('focus'));
    return {vis:__n.vis-b.vis,blur:__n.blur-b.blur,focus:__n.focus-b.focus};})()`);
  check('focus: события, созданные самой страницей, доходят (иначе расширение заметно)', own.vis === 1 && own.blur === 1 && own.focus === 1, own);

  // страница пытается выключить защиту сама
  await page.evaluate(`window.dispatchEvent(new CustomEvent('wnd:s',{detail:{focus:false}}));
    document.documentElement.setAttribute('data-jk','x'); window.dispatchEvent(new Event('jk-hello')); window.dispatchEvent(new CustomEvent('x',{detail:'00L'}));
    document.documentElement.removeAttribute('data-jk');`);
  moved = await leaveTab();
  check('focus: подделанные страницей команды защиту не выключают', quiet(moved.away.n) && moved.away.hasFocus === true, moved.away);
  check('следов на странице нет: ни общих переменных, ни атрибутов', await page.evaluate(`window[Symbol.for('wnd.s')] === undefined && Object.getOwnPropertySymbols(window).length === 0 && !document.documentElement.hasAttribute('data-jk')`));

  // ---------- 2. включение с самого начала загрузки (после reload) ----------
  await page.reload(); await sleep(900);
  moved = await leaveTab();
  check('focus: после перезагрузки защита стоит сама (registerContentScripts)', quiet(moved.away.n) && moved.away.hasFocus === true, moved.away);
  st = await framesState(sw, tabId);
  check('focus (режим "этот сайт"): iframe на ДРУГОМ домене не покрыт — известное ограничение', st.frame && st.frame.focus === false, st);

  // ---------- 3. «все сайты» покрывает и iframe ----------
  await setMode(sw, { feature: 'focus', mode: 'all', host, tabId });
  await page.reload(); await sleep(900);
  st = await framesState(sw, tabId);
  check('focus (режим "все сайты"): iframe другого домена тоже защищён с самого начала', st.frame && st.frame.focus === true, st);

  // ---------- 4. «полный экран» ----------
  await setMode(sw, { feature: 'focus', mode: 'off', host, tabId });
  await page.reload(); await sleep(900); await reset();
  await setMode(sw, { feature: 'fullscreen', mode: 'site', host, tabId });
  await sleep(300);
  const PROBE = `({fsEl: !!document.fullscreenElement, root: document.fullscreenElement===document.documentElement, en: document.fullscreenEnabled,
    iw: innerWidth===screen.width, ih: innerHeight===screen.height, mm: matchMedia('(display-mode: fullscreen)').matches, n: {...__n}})`;
  const p = await page.evaluate(PROBE);
  check('fullscreen: fullscreenElement=<html>, innerWidth/Height=экран, display-mode: fullscreen', p.fsEl && p.root && p.en && p.iw && p.ih && p.mm, p);
  check('fullscreen: сайт получил ровно одно fullscreenchange', p.n.fs === 1, p.n);
  const fsFrame = await frame().evaluate(PROBE.replace('n: {...__n}', 'n: 0'));
  check('fullscreen: iframe не притворяется развёрнутым на весь экран (как в настоящем браузере)', !fsFrame.fsEl && !fsFrame.iw, fsFrame);
  await page.click('#btn'); await sleep(400);
  const rq = await page.evaluate('({rq: __rq, body: document.fullscreenElement === document.body})');
  check('fullscreen: requestFullscreen() по клику успешно завершается', rq.rq === 'resolved' && rq.body, rq);
  const ex = await page.evaluate("document.exitFullscreen().then(()=>'resolved',e=>'rejected:'+e)");
  await sleep(200);
  check('fullscreen: exitFullscreen() отрабатывает', ex === 'resolved' && (await page.evaluate('!document.fullscreenElement')) === true, ex);
  await page.reload(); await sleep(900);
  const early = await page.evaluate('window.__early');
  check('fullscreen: после перезагрузки включён до первого скрипта сайта', early.fs && early.mm, early);
  const fresh = await page.evaluate(`(()=>{const f=document.createElement('iframe');document.body.appendChild(f);const v=f.contentWindow.matchMedia('(display-mode: fullscreen)').matches;f.remove();return v;})()`);
  check('свежесозданный iframe прикрыт сразу, без зазора', fresh === true, fresh);

  // ---------- 5. popup ----------
  const popup = await ctx.newPage();
  await popup.setViewportSize({ width: 360, height: 340 });
  await popup.goto(`chrome-extension://${extId}/popup.html?tab=${tabId}`); await sleep(600);
  check('popup: показывает текущий режим из настроек', (await popup.inputValue('#fullscreen')) === 'site' && (await popup.inputValue('#focus')) === 'off');
  check('popup: показывает домен', (await popup.textContent('#host')) === host);
  await popup.selectOption('#focus', 'site'); await sleep(600);
  st = await framesState(sw, tabId);
  check('popup: переключатель сразу меняет вкладку', st.top.focus && st.top.fullscreen, st);
  await popup.click('#shot'); await sleep(1500);
  const status = await popup.textContent('#status');
  check('popup: кнопка «Скриншот» сообщает, куда сохранено', /JOKER\/joker-[\d_-]+\.png/.test(status), status);
  await popup.screenshot({ path: path.join(OUT, 'popup.png') });
  await popup.close();

  // ---------- 6. скриншот вкладки ----------
  await page.bringToFront(); await sleep(300); await reset();
  const shot = await sw.evaluate(async (id) => {
    const tab = await chrome.tabs.get(id);
    const res = await handleMessage({ type: 'shot', windowId: tab.windowId });
    await new Promise((ok) => setTimeout(ok, 800));
    const [item] = await chrome.downloads.search({ orderBy: ['-startTime'], limit: 1 });
    return { saved: res.saved, state: item && item.state, bytes: item && item.fileSize, mime: item && item.mime };
  }, tabId);
  check('скриншот: PNG вкладки сохранён в загрузки', /^JOKER\/joker-/.test(shot.saved) && shot.state === 'complete' && shot.bytes > 1000 && shot.mime === 'image/png', shot);
  const seen = await page.evaluate('({...__n})');
  check('скриншот: страница ничего не заметила (ни одного события)', quiet(seen) && seen.fs === 0, seen);

  // ---------- 7. сохранение после перезапуска браузера ----------
  await ctx.close();
  ctx = await launch();
  const sw2 = await getSW(ctx);
  let regs = [];
  for (let i = 0; i < 10 && regs.length < 2; i++) {
    regs = await sw2.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).map((x) => x.id + ':' + x.world).sort());
    if (regs.length < 2) await sleep(300);
  }
  check('после перезапуска браузера скрипты режимов остались зарегистрированы (в изолированном мире)', regs.join() === 'jk-focus:ISOLATED,jk-fullscreen:ISOLATED', regs);
  const page2 = await ctx.newPage(); await page2.goto(URL_A); await sleep(900);
  const early3 = await page2.evaluate('window.__early');
  const st3 = await framesState(sw2, await tabIdOf(sw2, URL_A));
  check('после перезапуска: режимы включаются сами, до скриптов сайта', early3.fs && st3.top.focus && st3.top.fullscreen, { early3, st3 });

  // на другом сайте всё выключено
  const pc = await listen('127.0.0.1', (rq2, rs) => { rs.setHeader('content-type', 'text/html'); rs.end(`<!doctype html><head>${COUNTERS}</head><body>other</body>`); });
  const page3 = await ctx.newPage(); await page3.goto(`http://localhost:${pc}/`); await sleep(700);
  const early4 = await page3.evaluate('window.__early');
  check('на другом сайте (localhost) режимы остаются выключенными', !early4.fs && !early4.mm, early4);
} catch (e) {
  failed++; log('ОШИБКА ТЕСТА: ' + (e && e.stack || e));
}
await ctx.close().catch(() => {});
for (const s of servers) s.close();
log(failed ? `\nИТОГ: провалено проверок: ${failed}` : '\nИТОГ: все проверки пройдены');
fs.writeFileSync(path.join(OUT, 'ext-results.txt'), lines.join('\n'), 'utf8');
process.exit(failed ? 1 : 0);

// «Что видит сайт»: одна и та же страница проверок открывается без расширения и с ним (режимы выключены и включены).
// Любое отличие — способ заметить расширение. Запуск: node stealth.mjs (входит в npm test).
// Режимы выключены: отличий быть не должно вовсе. Включены: только то, что средствами страницы не скрыть (ALLOWED).
import { chromium } from 'playwright-core';
import http from 'http';
import path from 'path';
import fs from 'fs';
import os from 'os';

const EXT = process.env.EXT_DIR || path.resolve(import.meta.dirname, '..', '..', 'extension');

const PAGE = `<!doctype html><meta charset=utf-8><body><button id=btn>fs</button><input id=inp><script>
window.__atLoad = { symbols: Object.getOwnPropertySymbols(window).map(String).sort(), attrs: document.documentElement.getAttributeNames().sort(),
  names: Object.getOwnPropertyNames(window).sort(), noGesture: 'ждём' };
document.body.requestFullscreen().then(() => __atLoad.noGesture = 'resolved', e => __atLoad.noGesture = 'rejected: ' + e.message);
window.__fsEvents = [];
document.addEventListener('fullscreenchange', e => __fsEvents.push({ target: e.target.nodeName, trusted: e.isTrusted }));
document.getElementById('btn').onclick = () => { __fsEvents.length = 0; document.body.requestFullscreen().catch(() => {}); };

window.__probe = () => {
  const r = {};
  const ext = (s) => /(chrome|moz)-extension:/.test(String(s));
  const iframe = () => { const f = document.createElement('iframe'); document.body.appendChild(f); return f; };
  const f0 = iframe();
  const otherToString = f0.contentWindow.Function.prototype.toString;
  const tryIt = (fn) => { try { const v = fn(); return 'значение ' + String(v).slice(0, 40); } catch (e) { return e.constructor.name + ': ' + String(e.message).slice(0, 80) + (ext(e.stack) ? ' [В СТЕКЕ АДРЕС РАСШИРЕНИЯ]' : ''); } };
  const describe = (key, fn) => {
    r[key + ' name/length'] = fn.name + ' / ' + fn.length;
    r[key + ' prototype'] = 'prototype' in fn;
    r[key + ' toString'] = Function.prototype.toString.call(fn);
    r[key + ' toString из iframe'] = otherToString.call(fn);
    r[key + ' свои свойства'] = Object.getOwnPropertyNames(fn).sort().join();
    r[key + ' new'] = tryIt(() => { new fn(); return 'создалось'; });
    r[key + ' чужой this'] = tryIt(() => Reflect.apply(fn, {}, []));
    r[key + ' цикл прототипов'] = tryIt(() => { const p = Object.getPrototypeOf(fn); try { Object.setPrototypeOf(fn, Object.create(fn)); return 'принят'; } finally { Object.setPrototypeOf(fn, p); } });
  };
  const members = [
    [Document.prototype, 'Document', ['hidden', 'visibilityState', 'webkitHidden', 'webkitVisibilityState', 'hasFocus', 'fullscreenElement', 'webkitFullscreenElement', 'fullscreenEnabled', 'webkitIsFullScreen', 'exitFullscreen']],
    [Element.prototype, 'Element', ['requestFullscreen', 'webkitRequestFullscreen']],
    [window, 'window', ['innerWidth', 'innerHeight', 'outerWidth', 'outerHeight', 'matchMedia', 'screenX', 'screenY']],
    [Screen.prototype, 'Screen', ['availWidth', 'availHeight']],
    [VisualViewport.prototype, 'VisualViewport', ['width', 'height']],
    [MediaQueryList.prototype, 'MediaQueryList', ['matches']],
    [Performance.prototype, 'Performance', ['getEntries', 'getEntriesByType']],
    [Function.prototype, 'Function', ['toString']],
  ];
  for (const [holder, hname, props] of members) for (const p of props) {
    const d = Object.getOwnPropertyDescriptor(holder, p);
    const key = hname + '.' + p;
    if (!d) { r[key] = 'нет'; continue; }
    r[key + ' флаги'] = [d.enumerable, d.configurable, d.writable].join();
    if (d.get) describe(key + ' get', d.get); else if (typeof d.value === 'function') describe(key, d.value);
  }
  r['Function.prototype.toString.toString()'] = Function.prototype.toString.toString();
  r['matchMedia: свои свойства результата'] = Object.getOwnPropertyNames(matchMedia('(display-mode: fullscreen)')).join() || 'нет';
  // свои (сгенерированные страницей) события должны доходить до её же обработчиков
  const got = {};
  for (const [t, target, make] of [['blur', window], ['focus', window], ['visibilitychange', document], ['mouseleave', document], ['mouseout', document]]) {
    got[t] = 0; const h = () => got[t]++; target.addEventListener(t, h); target.dispatchEvent(make ? make() : new Event(t)); target.removeEventListener(t, h);
  }
  r['свои события доходят'] = JSON.stringify(got);
  // подделка служебного события расширения: перехватывает ли его кто-то раньше страницы
  let seen = 0; const hs = () => seen++; window.addEventListener('wnd:s', hs);
  window.dispatchEvent(new CustomEvent('wnd:s', { detail: { focus: false, fullscreen: false } })); window.removeEventListener('wnd:s', hs);
  r['своё событие wnd:s получено'] = seen;
  r['общий символ wnd.s виден'] = window[Symbol.for('wnd.s')] !== undefined;
  // свежий iframe, прочитанный сразу после вставки
  const f = iframe(); const fd = f.contentDocument, fw = f.contentWindow;
  r['свежий iframe: fullscreenElement'] = !!fd.fullscreenElement;
  r['свежий iframe: innerWidth=экран'] = fw.innerWidth === screen.width;
  r['свежий iframe: hasFocus'] = fd.hasFocus();
  r['свежий iframe: геттер hidden'] = Object.getOwnPropertyDescriptor(fw.Document.prototype, 'hidden').get.name;
  // адрес расширения в стеке, когда расширение вызывает код страницы
  let st = '';
  try { matchMedia({ toString() { st = new Error().stack; return 'all'; } }); } catch (_) {}
  r['стек внутри matchMedia'] = ext(st);
  st = ''; try { performance.getEntriesByType({ toString() { st = new Error().stack; return 'mark'; } }); } catch (_) {}
  r['стек внутри getEntriesByType'] = ext(st);
  r['записи visibility-state'] = performance.getEntriesByType('visibility-state').length;
  f0.remove(); f.remove();
  return r;
};
// то, что меняется ИМЕННО от включённого «полного экрана» (вёрстка настоящего окна)
window.__layout = () => ({
  'innerHeight = clientHeight окна': Math.abs(innerHeight - document.documentElement.clientHeight) < 30,
  'CSS :fullscreen': document.documentElement.matches(':fullscreen'),
  'CSS @media display-mode': (() => { const s = document.createElement('style'); s.textContent = '@media (display-mode: fullscreen){body{--fs:1}}'; document.head.appendChild(s); const v = getComputedStyle(document.body).getPropertyValue('--fs') === '1'; s.remove(); return v; })(),
});
</script>`;

const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html; charset=utf-8'); r.end(PAGE); }).listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const url = `http://127.0.0.1:${srv.address().port}/`;

async function observe(withExt, mode) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-det-'));
  const ctx = await chromium.launchPersistentContext(profile, {
    headless: true, channel: 'chromium', args: withExt ? [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] : [],
  });
  if (withExt) {
    let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
    await new Promise((r) => setTimeout(r, 500));
    if (mode === 'on') for (const feature of ['focus', 'fullscreen']) await sw.evaluate((m) => handleMessage(m), { type: 'set', feature, mode: 'all', host: '127.0.0.1' });
  }
  const page = await ctx.newPage();
  await page.goto(url); await page.waitForTimeout(700);
  const r = await page.evaluate(() => ({ ...__probe(), 'при загрузке: символы на window': __atLoad.symbols.join() || 'нет', 'при загрузке: атрибуты <html>': __atLoad.attrs.join() || 'нет', 'requestFullscreen без жеста': __atLoad.noGesture, _names: __atLoad.names }));
  await page.click('#btn'); await page.waitForTimeout(500);
  r['fullscreenchange после клика'] = JSON.stringify(await page.evaluate(() => __fsEvents));
  await page.evaluate(() => document.exitFullscreen().catch(() => {})); await page.waitForTimeout(200);
  r._layout = await page.evaluate(() => __layout());
  await ctx.close();
  return r;
}

const base = await observe(false);
const off = await observe(true, 'off');
const on = await observe(true, 'on');
srv.close();

// в режиме «включено» эти ответы и должны отличаться: это сама подмена
const INTENDED = /^свежий iframe: (fullscreenElement|innerWidth=экран)$/;
// то, что скрипт внутри страницы скрыть не может
const ALLOWED = {
  'fullscreenchange после клика': 'событие, созданное скриптом, браузер помечает isTrusted=false',
  'стек внутри getEntriesByType': 'если передать объект со своим toString, в стеке виден кадр подмены',
};
function differences(got, mode) {
  const out = [];
  const extra = got._names.filter((n) => !base._names.includes(n));
  if (extra.length) out.push(['новые глобальные имена', '—', extra.join()]);
  for (const k of Object.keys(base)) {
    if (k.startsWith('_') || (mode === 'on' && INTENDED.test(k))) continue;
    if (String(base[k]) !== String(got[k])) out.push([k, String(base[k]), String(got[k])]);
  }
  return out;
}
let failed = 0;
function report(title, diffs, allowed) {
  const bad = diffs.filter(([k]) => !allowed[k]);
  if (bad.length) failed++;
  console.log(`${bad.length ? 'FAIL' : 'PASS'}  ${title}: проверено признаков ${Object.keys(base).filter((k) => !k.startsWith('_')).length}, выдают расширение ${bad.length}`);
  for (const [k, a, b] of bad.slice(0, 25)) console.log(`        ${k}: без расширения «${a.slice(0, 80)}», с ним «${b.slice(0, 80)}»`);
  for (const [k] of diffs.filter(([key]) => allowed[key])) console.log(`        известное ограничение: ${k} (${allowed[k]})`);
}
report('режимы выключены, расширение не отличить от чистого браузера', differences(off, 'off'), {});
report('режимы включены, подмену не выдают следы расширения', differences(on, 'on'), ALLOWED);
console.log(failed ? '\nИТОГ: расширение заметно' : '\nИТОГ: все проверки пройдены');
process.exit(failed ? 1 : 0);

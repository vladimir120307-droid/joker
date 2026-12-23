'use strict';
// Окно снимка: выделить область мышью, скопировать в буфер или сохранить. Здесь же снимается экран или окно.
const api = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);
const query = new URLSearchParams(location.search);
const canvas = $('image');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, max) => Math.max(0, Math.min(max, v));
let selection = null;                                   // выделенная область в пикселях снимка: { x, y, w, h }

const status = (text) => { $('status').textContent = text; };

function show(picture) {
  canvas.width = picture.width;
  canvas.height = picture.height;
  canvas.getContext('2d').drawImage(picture, 0, 0);
  selection = null;
  $('stage').hidden = false;
  paintSelection();
  $('copy').disabled = false;
  $('save').disabled = false;
}

// выделенная область, а без неё весь снимок
function cut() {
  const r = selection || { x: 0, y: 0, w: canvas.width, h: canvas.height };
  const out = document.createElement('canvas');
  out.width = r.w;
  out.height = r.h;
  out.getContext('2d').drawImage(canvas, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
  return { url: out.toDataURL('image/png'), size: `${r.w}×${r.h}` };
}

async function copy() {
  try {
    const { url, size } = cut();
    const blob = await (await fetch(url)).blob();
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    status(`Скопировано в буфер: ${size}. Вставить: Ctrl+V`);
    return true;
  } catch (e) {
    status('Не получилось скопировать: ' + e.message);
    return false;
  }
}

async function save() {
  const { url, size } = cut();
  const r = await api.runtime.sendMessage({ type: 'save', image: url });
  if (r && r.saved) { status(`Сохранено в «Загрузки»: ${r.saved} (${size})`); return true; }
  status('Не получилось сохранить: ' + (r && r.error));
  return false;
}

// ---------- экран или окно ----------
async function pickStream() {
  if (api.desktopCapture) {
    const id = await new Promise((ok) => api.desktopCapture.chooseDesktopMedia(['screen', 'window'], (streamId) => ok(streamId)));
    if (!id) return null;                               // передумали
    return navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: id, maxWidth: 7680, maxHeight: 4320 } },
    });
  }
  return navigator.mediaDevices.getDisplayMedia({ video: true });     // Firefox: только после нажатия кнопки
}

async function frameOf(stream) {
  const track = stream.getVideoTracks()[0];
  if (window.ImageCapture) return new ImageCapture(track).grabFrame();
  const video = document.createElement('video');
  video.muted = true;
  video.srcObject = stream;
  await video.play();
  return createImageBitmap(video);
}

async function captureScreen() {
  let stream = null;
  let own = null;
  try {
    stream = await pickStream();
    if (!stream) { status('Снимок отменён'); return false; }
    own = api.windows && await api.windows.getCurrent();
    if (own) await api.windows.update(own.id, { state: 'minimized' });   // чтобы это окно не попало в кадр
    await sleep(600);
    show(await frameOf(stream));
    return true;
  } catch (e) {
    status('Не получилось снять экран: ' + e.message);
    return false;
  } finally {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    if (own) await api.windows.update(own.id, { state: 'normal', focused: true });
  }
}

// «После снимка: сразу в буфер / в файл» — сделать и закрыться
async function finish() {
  const after = query.get('after');
  if ((after === 'clipboard' && await copy()) || (after === 'file' && await save())) setTimeout(() => window.close(), 1200);
  else if (after !== 'clipboard' && after !== 'file') status('Выделите область мышью или копируйте / сохраняйте весь снимок');
}

// ---------- выделение области ----------
function point(event) {
  const box = canvas.getBoundingClientRect();
  const k = canvas.width / box.width;
  return { x: clamp(Math.round((event.clientX - box.left) * k), canvas.width), y: clamp(Math.round((event.clientY - box.top) * k), canvas.height) };
}

function paintSelection() {
  const frame = $('sel');
  frame.hidden = !selection;
  if (!selection) return;
  const k = canvas.clientWidth / canvas.width;
  Object.assign(frame.style, { left: `${selection.x * k}px`, top: `${selection.y * k}px`, width: `${selection.w * k}px`, height: `${selection.h * k}px` });
}

let start = null;
canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  start = point(e);
  selection = null;
  paintSelection();
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (!start) return;
  const p = point(e);
  const w = Math.abs(p.x - start.x);
  const h = Math.abs(p.y - start.y);
  selection = w > 2 && h > 2 ? { x: Math.min(p.x, start.x), y: Math.min(p.y, start.y), w, h } : null;
  paintSelection();
});
canvas.addEventListener('pointerup', () => {
  start = null;
  if (selection) status(`Выделено ${selection.w}×${selection.h}`);
});
window.addEventListener('resize', paintSelection);

document.addEventListener('keydown', (e) => {
  const command = e.ctrlKey || e.metaKey;
  if (command && e.code === 'KeyC' && !$('copy').disabled) { e.preventDefault(); copy(); }
  else if (command && e.code === 'KeyS' && !$('save').disabled) { e.preventDefault(); save(); }
  else if (e.key === 'Escape') {
    if (selection) { selection = null; paintSelection(); } else window.close();
  }
});
$('copy').addEventListener('click', copy);
$('save').addEventListener('click', save);
$('screen').addEventListener('click', async () => { if (await captureScreen()) status('Выделите область мышью или копируйте / сохраняйте весь снимок'); });

(async () => {
  if (query.get('source') === 'screen') {
    if (!api.desktopCapture) { status('Нажмите «Экран или окно», чтобы выбрать, что снять'); return; }
    if (!(await captureScreen())) return;
  } else {
    const r = await api.runtime.sendMessage({ type: 'shot-data', id: query.get('id') });
    if (!r || !r.image) { status('Снимок устарел, сделайте новый'); return; }
    show(await createImageBitmap(await (await fetch(r.image)).blob()));
  }
  await finish();
})();

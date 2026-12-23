'use strict';
// Единственный источник подмены — extension/core.js.
// Этот скрипт собирает из него desktop/preload-page.js (добавляя связку с IPC Electron).
//   node tools/sync-core.js          — перегенерировать
//   node tools/sync-core.js --check  — только проверить, что файл актуален (для CI)
// Для Android core.js копируется Gradle-задачей syncCore (см. android/app/build.gradle.kts).
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const core = fs.readFileSync(path.join(root, 'extension', 'core.js'), 'utf8');
const target = path.join(root, 'desktop', 'preload-page.js');

const header = `// ФАЙЛ СОЗДАЁТСЯ АВТОМАТИЧЕСКИ — не правьте руками.
// Меняйте extension/core.js и запускайте: node tools/sync-core.js
// Выполняется в КАЖДОМ фрейме страницы (и в iframe) до скриптов сайта, в главном мире страницы.
`;

const glue = `
// ---------- связка с главным процессом Electron: начальные флаги и живое обновление ----------
// jkHost виден только внутри preload: ни странице, ни её скриптам.
const jkHost = (set) => {
  const { ipcRenderer } = require('electron');
  let f = { fullscreen: false, focus: false };
  try { f = ipcRenderer.sendSync('flags:get') || f; } catch (_) {}
  set(f.focus, f.fullscreen, false);
  ipcRenderer.on('flags:set', (_e, nf) => set(nf.focus, nf.fullscreen, true));
};

// ---------- общая логика подмены (extension/core.js) ----------
`;

const MARK = '/*@host*/ null';
if (!core.includes(MARK)) throw new Error('в core.js нет метки ' + MARK);
const out = header + glue + core.replace(MARK, 'jkHost');

if (process.argv.includes('--check')) {
  const cur = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
  if (cur !== out) {
    console.error('desktop/preload-page.js устарел: запустите node tools/sync-core.js');
    process.exit(1);
  }
  console.log('desktop/preload-page.js актуален');
} else {
  fs.writeFileSync(target, out);
  console.log('записан', path.relative(root, target));
}

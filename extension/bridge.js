// JOKER — мост между расширением и core.js. Работает в изолированном мире: страница не видит ни его переменных,
// ни режимов. core.js кладёт в <html data-jk="…"> случайное имя канала; здесь оно сразу забирается и стирается.
// Всё это происходит до первого скрипта страницы, в любом порядке запуска bridge.js, core.js и flag-*.js.
(() => {
  const state = (self.jkState ||= { focus: false, fullscreen: false });
  let channel = null;
  const push = (live) => {
    if (!channel) return;
    const detail = (state.focus ? '1' : '0') + (state.fullscreen ? '1' : '0') + (live ? 'L' : '');
    window.dispatchEvent(new CustomEvent(channel, { detail }));
  };
  self.jkPush = () => push(false);                                  // начальные режимы из flag-*.js
  self.jkSet = (change) => { Object.assign(state, change); push(true); };   // переключение из popup и клавиш

  const take = () => {
    const root = document.documentElement;
    const name = root && root.getAttribute('data-jk');
    if (!name) return;
    root.removeAttribute('data-jk');
    channel = name;
    push(false);
  };
  take();
  if (!channel) window.addEventListener('jk-hello', take, { capture: true, once: true });
})();

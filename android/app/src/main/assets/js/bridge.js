// JOKER (Android) — связь приложения с core.js и между фреймами. Подставляется вместе с core.js в одну функцию,
// поэтому jkHost не виден странице. __NONCE__, __FOCUS__, __FULLSCREEN__ и __DEBUG__ заполняет приложение.
//
// Переключение режимов приходит сообщением «<случайная строка вкладки>:<режимы>» от приложения в главный фрейм
// и пересылается дальше во вложенные iframe (в том числе чужих доменов). Страница строку не знает: сообщения
// до неё не доходят, а подделать их она не может.
const jkHost = (set) => {
  'use strict';
  const PREFIX = '__NONCE__:';
  const win = window;
  const parentWin = win.parent;
  const apply = Reflect.apply;
  const getOwn = Object.getOwnPropertyDescriptor;
  const indexOf = String.prototype.indexOf;
  const slice = String.prototype.slice;
  const post = win.postMessage;
  const stopEvent = Event.prototype.stopImmediatePropagation;
  const data = getOwn(MessageEvent.prototype, 'data').get;
  const source = getOwn(MessageEvent.prototype, 'source').get;
  const framesCount = getOwn(win, 'length').get;

  let flags = (__FOCUS__ ? '1' : '0') + (__FULLSCREEN__ ? '1' : '0');
  set(__FOCUS__, __FULLSCREEN__, false);
  // только в отладочной сборке: чтобы тест на эмуляторе видел режимы фрейма
  if (__DEBUG__) win.__jkState = () => ({ focus: flags[0] === '1', fullscreen: flags[1] === '1' });

  apply(EventTarget.prototype.addEventListener, win, ['message', (e) => {
    if (!e.isTrusted) return;
    const message = apply(data, e, []);
    if (typeof message !== 'string' || apply(indexOf, message, [PREFIX]) !== 0) return;
    apply(stopEvent, e, []);                                       // страница сообщения не увидит
    const from = apply(source, e, []);
    if (from !== null && from !== parentWin) return;               // только от приложения или родительского фрейма
    flags = apply(slice, message, [PREFIX.length]);
    set(flags[0] === '1', flags[1] === '1', true);
    const count = apply(framesCount, win, []);
    for (let i = 0; i < count; i++) {
      try { apply(post, win[i], [message, '*']); } catch (_) {}
    }
  }, true]);
};

// ФАЙЛ СОЗДАЁТСЯ АВТОМАТИЧЕСКИ — не правьте руками.
// Меняйте extension/core.js и запускайте: node tools/sync-core.js
// Выполняется в КАЖДОМ фрейме страницы (и в iframe) до скриптов сайта, в главном мире страницы.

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
// JOKER — выполняется в мире страницы (MAIN) во всех фреймах до скриптов сайта.
// Два независимых режима:
//   focus      — сайт не узнаёт о переключении окна/вкладки (visibility, blur/focus, mouseleave)
//   fullscreen — сайт видит, что окно в полноэкранном режиме (реально окно не меняется)
//
// Чтобы сайт не замечал расширение:
//   * пока оба режима выключены, ни один встроенный объект не меняется;
//   * нет глобальных переменных и постоянных имён событий: режимы приходят по каналу со случайным именем;
//   * подмены — это Proxy над настоящими функциями: имя, длина, toString, ошибки и флаги свойств как у оригинала;
//   * глушатся только настоящие события (isTrusted), свои события страница получает как обычно;
//   * всё нужное сохраняется до скриптов сайта: подменённые страницей функции этот код не вызывает.
;((host) => {
  'use strict';

  // ---------- встроенные функции, сохранённые до скриптов сайта ----------
  const apply = Reflect.apply;
  const setPrototype = Reflect.setPrototypeOf;
  const getOwn = Object.getOwnPropertyDescriptor;
  const define = Object.defineProperty;
  const getProto = Object.getPrototypeOf;
  const getter = (proto, name) => { const d = proto && getOwn(proto, name); return d && d.get; };
  const ProxyCtor = Proxy;
  const EventCtor = Event;
  const ErrorCtor = Error;
  const TypeErrorCtor = TypeError;
  const PromiseCtor = Promise;
  const win = window;
  const doc = document;
  const nativeToString = Function.prototype.toString;
  const mapGet = WeakMap.prototype.get;
  const mapSet = WeakMap.prototype.set;
  const split = String.prototype.split;
  const indexOf = String.prototype.indexOf;
  const exec = RegExp.prototype.exec;
  const addEvent = EventTarget.prototype.addEventListener;
  const dispatch = EventTarget.prototype.dispatchEvent;
  const stopEvent = Event.prototype.stopImmediatePropagation;
  const setTimer = win.setTimeout;
  const eventType = getter(Event.prototype, 'type');
  const eventTarget = getter(Event.prototype, 'target');
  const relatedTarget = getter(MouseEvent.prototype, 'relatedTarget');
  const nativeHasFocus = Document.prototype.hasFocus;
  const docElement = getter(Document.prototype, 'documentElement');
  const docBody = getter(Document.prototype, 'body');
  const activeElement = getter(Document.prototype, 'activeElement');
  const defaultView = getter(Document.prototype, 'defaultView');
  const ownerDocument = getter(Node.prototype, 'ownerDocument');
  const nodeType = getter(Node.prototype, 'nodeType');
  const connected = getter(Node.prototype, 'isConnected');
  // конструкторы и объекты берём сразу: режим могут включить, когда страница уже подменила глобальные имена
  const G = {
    __proto__: null,
    Document, Element, Screen, Navigator, Function,
    UserActivation: win.UserActivation, VisualViewport: win.VisualViewport, MediaQueryList: win.MediaQueryList,
    Performance: win.Performance, PerformanceEntry: win.PerformanceEntry, PerformanceObserver: win.PerformanceObserver,
    PerformanceObserverEntryList: win.PerformanceObserverEntryList,
  };
  const screenObj = win.screen;
  const nav = win.navigator;
  const later = (fn) => apply(setTimer, win, [fn, 0]);

  const TOP = win === win.top;
  let frame = null;                    // наш <iframe>, если родитель с того же адреса
  try { frame = TOP ? null : win.frameElement; } catch (_) {}
  const frameDoc = frame && frame.ownerDocument;

  const S = { __proto__: null, focus: false, fullscreen: false };
  let fsState = 'auto';                // auto — следует за режимом; entered — сайт запросил; exited — сайт вышел
  let fsElement = null;
  const FS = () => S.fullscreen && fsState !== 'exited';
  // в настоящем полном экране вложенный фрейм сам «не на весь экран», пока не попросит об этом
  const fsActive = () => FS() && (TOP || fsState === 'entered');

  // ---------- ошибки без следов расширения ----------
  const SELF = (() => {
    for (const line of (new ErrorCtor().stack || '').split('\n')) {
      const m = /((?:[a-z][\w+.-]*:\/\/|[a-z]:\\|\/|<anonymous>)[^()]*?):\d+:\d+\)?\s*$/i.exec(line);
      if (m) return m[1];
    }
    return '';
  })();
  const clean = (error) => {
    if (!SELF) return error;
    let saved;
    try {
      // страница может задать Error.prepareStackTrace и разглядеть наши кадры — на это время убираем
      saved = getOwn(ErrorCtor, 'prepareStackTrace');
      define(ErrorCtor, 'prepareStackTrace', { __proto__: null, value: undefined, writable: true, configurable: true });
      const lines = apply(split, error.stack, ['\n']);
      let text = lines[0];
      for (let i = 1; i < lines.length; i++) if (apply(indexOf, lines[i], [SELF]) < 0) text += '\n' + lines[i];
      error.stack = text;
    } catch (_) {
    } finally {
      try { if (saved) define(ErrorCtor, 'prepareStackTrace', saved); else delete ErrorCtor.prepareStackTrace; } catch (_) {}
    }
    return error;
  };

  // ---------- подмены ----------
  const originals = new WeakMap();     // подмена -> настоящая функция
  const patchedNames = { __proto__: null };
  const wrap = (target, onApply) => {
    const proxy = new ProxyCtor(target, {
      __proto__: null,                 // иначе страница добавит свои ловушки через Object.prototype
      apply(fn, self, args) {
        try { return onApply(fn, self, args); } catch (e) { throw clean(e); }
      },
      setPrototypeOf(fn, proto) {      // настоящая функция не даёт зациклить прототипы — и подмена не должна
        for (let p = proto; p; p = getProto(p)) if (p === proxy) throw clean(new TypeErrorCtor('Cyclic __proto__ value'));
        return setPrototype(fn, proto);
      },
    });
    apply(mapSet, originals, [proxy, target]);
    patchedNames[target.name] = true;
    return proxy;
  };
  const patchGetter = (holder, prop, fake) => {
    const d = holder && getOwn(holder, prop);
    if (!d || !d.get) return;
    const get = wrap(d.get, (fn, self, args) => {
      const real = apply(fn, self, args);          // с чужим this настоящий геттер сам бросит свою ошибку
      const value = fake(self);
      return value === undefined ? real : value;
    });
    define(holder, prop, { __proto__: null, ...d, get });
  };
  const patchMethod = (holder, prop, onApply) => {
    const d = holder && getOwn(holder, prop);
    if (!d || typeof d.value !== 'function') return;
    define(holder, prop, { __proto__: null, ...d, value: wrap(d.value, onApply) });
  };
  // циклы по индексу: итератор массивов страница может подменить
  const each = (list, fn) => { for (let i = 0; i < list.length; i++) fn(list[i]); };

  // ---------- режим «скрыть переключение окон» ----------
  const inView = (d) => apply(defaultView, d, []) !== null;        // у документов без окна ничего не подменяем
  let hadFocus = TOP;                  // был ли в этом фрейме фокус (для iframe чужого адреса)
  const looksFocused = () => {
    if (TOP) return true;
    if (frameDoc) return apply(activeElement, frameDoc, []) === frame;
    return hadFocus;
  };
  // ушёл ли фокус со всей страницы: true / false, а null — из чужого фрейма этого не узнать
  const pageLost = () => {
    if (apply(nativeHasFocus, doc, [])) return false;
    if (TOP) return true;
    try { return !apply(nativeHasFocus, win.top.document, []); } catch (_) { return null; }
  };

  let away = TOP && !apply(nativeHasFocus, doc, []) ? 'sure' : '';  // заглушили ли уход: '', 'sure', 'maybe'
  let returning = false;
  const onEvent = (e) => {
    if (!e.isTrusted) return;                                      // события самой страницы проходят
    const type = apply(eventType, e, []);
    const target = apply(eventTarget, e, []);
    const ofWindow = target === win || target === doc;
    if (type === 'focus' && ofWindow) hadFocus = true;
    if (!S.focus) { away = ''; return; }
    if (type === 'visibilitychange' || type === 'webkitvisibilitychange') { apply(stopEvent, e, []); return; }
    if (type === 'blur' || type === 'focusout') {
      const lost = pageLost();
      if (ofWindow) {
        // фокус перешёл внутри страницы (например, в iframe) — это не уход, пропускаем
        if (lost !== false) { away = lost ? 'sure' : 'maybe'; apply(stopEvent, e, []); }
      } else if (lost === true) apply(stopEvent, e, []);            // поле ввода при уходе из окна
      return;
    }
    if (type === 'focus' || type === 'focusin') {
      if (ofWindow && type === 'focus' && away) {
        if (away === 'sure') { returning = true; later(() => { returning = false; }); }
        away = '';
        apply(stopEvent, e, []);
      } else if (!ofWindow && returning) apply(stopEvent, e, []);
      return;
    }
    if (type === 'mouseleave') {
      if (ofWindow || target === apply(docElement, doc, []) || target === apply(docBody, doc, [])) apply(stopEvent, e, []);
    } else if (apply(relatedTarget, e, []) === null) {              // mouseout: курсор ушёл из окна
      apply(stopEvent, e, []);
    }
  };
  each(['visibilitychange', 'webkitvisibilitychange', 'blur', 'focus', 'focusin', 'focusout', 'mouseleave', 'mouseout'],
    (type) => apply(addEvent, win, [type, onEvent, true]));

  // ---------- режим «сообщать о полном экране» ----------
  const fire = () => {
    const element = fsElement || apply(docElement, doc, []);
    const target = element && apply(connected, element, []) ? element : doc;
    apply(dispatch, target, [new EventCtor('fullscreenchange', { __proto__: null, bubbles: true, composed: true })]);
    apply(dispatch, target, [new EventCtor('webkitfullscreenchange', { __proto__: null, bubbles: true, composed: true })]);
  };

  // ---------- установка подмен (только когда включён хотя бы один режим) ----------
  const patchToString = () => {
    // вид нативной функции берём у самого браузера (в Chrome и Firefox он разный)
    const sample = apply(split, apply(nativeToString, nativeHasFocus, []), ['hasFocus']);
    const native = (name) => sample[0] + name + sample[1];
    patchMethod(G.Function.prototype, 'toString', (fn, self, args) => {
      const original = apply(mapGet, originals, [self]);
      const text = apply(fn, original === undefined ? self : original, args);
      // функцию, подменённую в другом фрейме, этот фрейм не знает: показываем так же, как настоящую
      if (original === undefined && text === native('')) {
        const own = getOwn(self, 'name');
        if (own && patchedNames[own.value] === true) return native(own.value);
      }
      return text;
    });
  };

  const patchVisibility = () => {
    const D = G.Document.prototype;
    const shown = (value) => (self) => (S.focus && inView(self) ? value : undefined);
    patchGetter(D, 'hidden', shown(false));
    patchGetter(D, 'visibilityState', shown('visible'));
    patchGetter(D, 'webkitHidden', shown(false));
    patchGetter(D, 'webkitVisibilityState', shown('visible'));
    patchMethod(D, 'hasFocus', (fn, self, args) => {
      const real = apply(fn, self, args);
      return real || !S.focus || self !== doc ? real : looksFocused();
    });

    // история видимости вкладки (performance): оставляем только первую запись «была видна при загрузке»
    const entry = G.PerformanceEntry && G.PerformanceEntry.prototype;
    if (!entry) return;
    const entryType = getter(entry, 'entryType');
    const entryName = getter(entry, 'name');
    const startTime = getter(entry, 'startTime');
    const reveals = (e) => apply(entryType, e, []) === 'visibility-state'
      && !(apply(entryName, e, []) === 'visible' && apply(startTime, e, []) === 0);
    const filtered = (fn, self, args) => {
      const list = apply(fn, self, args);
      if (!S.focus) return list;
      let found = false;
      for (let i = 0; i < list.length && !found; i++) found = reveals(list[i]);
      if (!found) return list;
      const kept = [];
      for (let i = 0; i < list.length; i++) {
        if (!reveals(list[i])) define(kept, kept.length, { __proto__: null, value: list[i], writable: true, enumerable: true, configurable: true });
      }
      return kept;
    };
    each([G.Performance, G.PerformanceObserverEntryList], (ctor) => {
      if (ctor) each(['getEntries', 'getEntriesByType', 'getEntriesByName'], (name) => patchMethod(ctor.prototype, name, filtered));
    });
    if (G.PerformanceObserver) {
      patchMethod(G.PerformanceObserver.prototype, 'observe', (fn, self, args) => (
        S.focus && args[0] && args[0].type === 'visibility-state' ? undefined : apply(fn, self, args)));
    }
  };

  const patchFullscreen = () => {
    const D = G.Document.prototype;
    const element = (self) => (self === doc && fsActive() ? fsElement || apply(docElement, doc, []) : undefined);
    patchGetter(D, 'fullscreenElement', element);
    patchGetter(D, 'webkitFullscreenElement', element);
    patchGetter(D, 'webkitCurrentFullScreenElement', element);
    const enabled = (self) => (S.fullscreen && inView(self) ? true : undefined);
    patchGetter(D, 'fullscreenEnabled', enabled);
    patchGetter(D, 'webkitFullscreenEnabled', enabled);
    patchGetter(D, 'webkitIsFullScreen', (self) => (self === doc && fsActive() ? true : undefined));

    const activation = getter(G.Navigator.prototype, 'userActivation');
    const isActive = G.UserActivation && getter(G.UserActivation.prototype, 'isActive');
    const userGesture = () => {
      const a = activation && apply(activation, nav, []);
      return !a || !isActive || apply(isActive, a, []);
    };
    const ownElement = (x) => {
      try { return apply(nodeType, x, []) === 1 && apply(ownerDocument, x, []) === doc; } catch (_) { return false; }
    };
    const done = (prefixed) => (prefixed ? undefined : new PromiseCtor((ok) => ok()));
    each(['requestFullscreen', 'webkitRequestFullscreen', 'webkitRequestFullScreen'], (name) => {
      patchMethod(G.Element.prototype, name, (fn, self, args) => {
        // без действия пользователя настоящий браузер отказывает — пусть откажет и здесь
        if (!S.fullscreen || !userGesture() || !ownElement(self)) return apply(fn, self, args);
        fsElement = self === apply(docElement, doc, []) ? null : self;
        fsState = 'entered';
        later(fire);
        return done(name !== 'requestFullscreen');
      });
    });
    each(['exitFullscreen', 'webkitExitFullscreen', 'webkitCancelFullScreen'], (name) => {
      patchMethod(D, name, (fn, self, args) => {
        if (self !== doc || !fsActive()) return apply(fn, self, args);
        fsState = 'exited';
        fsElement = null;
        later(fire);
        return done(name !== 'exitFullscreen');
      });
    });

    // размеры и положение окна как в полном экране
    const screenWidth = getter(G.Screen.prototype, 'width');
    const screenHeight = getter(G.Screen.prototype, 'height');
    const width = () => apply(screenWidth, screenObj, []);
    const height = () => apply(screenHeight, screenObj, []);
    patchGetter(win, 'innerWidth', () => (fsActive() ? width() : undefined));
    patchGetter(win, 'innerHeight', () => (fsActive() ? height() : undefined));
    patchGetter(win, 'outerWidth', () => (FS() ? width() : undefined));
    patchGetter(win, 'outerHeight', () => (FS() ? height() : undefined));
    each(['screenX', 'screenY', 'screenLeft', 'screenTop'], (p) => patchGetter(win, p, () => (FS() ? 0 : undefined)));
    const sp = G.Screen.prototype;
    patchGetter(sp, 'availWidth', () => (FS() ? width() : undefined));
    patchGetter(sp, 'availHeight', () => (FS() ? height() : undefined));
    patchGetter(sp, 'availTop', () => (FS() ? 0 : undefined));
    patchGetter(sp, 'availLeft', () => (FS() ? 0 : undefined));
    if (G.VisualViewport) {
      patchGetter(G.VisualViewport.prototype, 'width', () => (fsActive() ? width() : undefined));
      patchGetter(G.VisualViewport.prototype, 'height', () => (fsActive() ? height() : undefined));
    }

    // (display-mode: fullscreen) в matchMedia
    const list = G.MediaQueryList && G.MediaQueryList.prototype;
    const media = getter(list, 'media');
    const FULL = /display-mode\s*:\s*fullscreen/i;
    const OTHER = /display-mode\s*:\s*(browser|standalone|minimal-ui)/i;
    if (media) {
      patchGetter(list, 'matches', (self) => {
        if (!FS()) return undefined;
        const query = apply(media, self, []);
        if (apply(exec, FULL, [query])) return true;
        return apply(exec, OTHER, [query]) ? false : undefined;
      });
    }
  };

  let installed = false;
  const install = () => {
    if (installed) return;
    installed = true;
    patchToString();
    patchVisibility();
    patchFullscreen();
  };

  // ---------- управление режимами ----------
  // live — переключение уже открытой страницы: тогда ей сообщается об изменении полного экрана
  const set = (focus, fullscreen, live) => {
    const was = fsActive();
    S.focus = !!focus;
    if (!!fullscreen !== S.fullscreen) { S.fullscreen = !!fullscreen; fsState = 'auto'; fsElement = null; }
    if (S.focus || S.fullscreen) install();
    if (live && was !== fsActive()) later(fire);
  };

  // Связь с расширением (bridge.js в изолированном мире): случайное имя канала кладётся в атрибут <html>,
  // bridge.js тут же его забирает и стирает. Всё это происходит раньше первого скрипта страницы.
  const connectExtension = () => {
    const detail = getter(CustomEvent.prototype, 'detail');
    const channel = 'jk' + win.crypto.getRandomValues(new Uint32Array(4)).join('');
    apply(addEvent, win, [channel, (e) => {
      apply(stopEvent, e, []);
      const d = apply(detail, e, []);
      if (typeof d === 'string') set(d[0] === '1', d[1] === '1', apply(indexOf, d, ['L']) > 0);
    }, true]);
    const root = apply(docElement, doc, []);
    if (!root) return;
    root.setAttribute('data-jk', channel);
    apply(dispatch, win, [new EventCtor('jk-hello')]);
  };

  // браузер для ПК и приложение для Android передают свою связь вместо этой
  if (host) host(set); else connectExtension();
})(jkHost);

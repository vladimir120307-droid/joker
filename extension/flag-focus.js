// Включает режим «скрыть переключение окон» с самого начала загрузки страницы
// (регистрируется background.js для выбранных сайтов, работает в изолированном мире — странице не виден).
(() => {
  const state = (self.jkState ||= { focus: false, fullscreen: false });
  state.focus = true;
  if (self.jkPush) self.jkPush();
})();

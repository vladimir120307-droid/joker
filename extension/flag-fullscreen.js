// Включает режим «сообщать о полном экране» с самого начала загрузки страницы
// (регистрируется background.js для выбранных сайтов, работает в изолированном мире — странице не виден).
(() => {
  const state = (self.jkState ||= { focus: false, fullscreen: false });
  state.fullscreen = true;
  if (self.jkPush) self.jkPush();
})();

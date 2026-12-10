// The three switches of the gallery: language (en, de), theme (light, dark) and frame size (phone, desktop).
// They set data-lang, data-theme and data-view on <html>; online.css and ../tokens.css do the rest.
// The state comes from the URL (?lang=de&theme=dark&view=desktop), so a link or a screenshot script can open
// any combination; links between the gallery pages carry it on. localStorage remembers it per browser.
// This script only toggles state: every text and every screen is static HTML.
(function () {
  'use strict';
  var KEYS = { lang: ['en', 'de'], theme: ['light', 'dark'], view: ['phone', 'desktop'] };
  var root = document.documentElement;
  var params = new URLSearchParams(location.search);
  var state = {};

  function stored(key) {
    try { return localStorage.getItem('ml-online-design.' + key); } catch (e) { return null; }
  }
  function store(key, value) {
    try { localStorage.setItem('ml-online-design.' + key, value); } catch (e) { /* blocked storage: the switch still works for this page */ }
  }

  Object.keys(KEYS).forEach(function (key) {
    var allowed = KEYS[key];
    var value = params.get(key);
    if (allowed.indexOf(value) < 0) value = stored(key);
    if (allowed.indexOf(value) < 0) value = allowed[0];
    state[key] = value;
  });

  function query() {
    return '?lang=' + state.lang + '&theme=' + state.theme + '&view=' + state.view;
  }

  function apply() {
    root.setAttribute('data-lang', state.lang);
    root.setAttribute('lang', state.lang);
    root.setAttribute('data-theme', state.theme);
    root.setAttribute('data-view', state.view);
    document.querySelectorAll('[data-set]').forEach(function (button) {
      var parts = button.getAttribute('data-set').split('=');
      button.setAttribute('aria-pressed', String(state[parts[0]] === parts[1]));
    });
    document.querySelectorAll('a[data-keep]').forEach(function (link) {
      var href = link.getAttribute('href').split('?')[0];
      var parts = href.split('#');
      link.setAttribute('href', parts[0] + query() + (parts[1] ? '#' + parts[1] : ''));
    });
    try {
      history.replaceState(null, '', location.pathname + query() + location.hash);
    } catch (e) { /* some browsers refuse replaceState on file:// URLs; the switches still work */ }
  }

  document.addEventListener('click', function (event) {
    var button = event.target.closest('[data-set]');
    if (!button) return;
    var parts = button.getAttribute('data-set').split('=');
    state[parts[0]] = parts[1];
    store(parts[0], parts[1]);
    apply();
  });

  // The design shows each screen statically. Links and buttons inside a frame lead nowhere.
  document.addEventListener('click', function (event) {
    if (event.target.closest('.mock-device a, .mock-device button')) event.preventDefault();
  });
  document.addEventListener('submit', function (event) { event.preventDefault(); });

  apply();
})();

/* fishingmoments.eu 4.0 : captures du moment, menu du téléphone, recherche de la liste des espèces.
   Le moment (data-moment sur <html>) est posé dans <head> par partials/head.html. */
(function () {
  var d = document.documentElement;
  var m = d.getAttribute('data-moment') || 'jour';

  // Captures qui suivent le moment du visiteur (partials/cap.html)
  var caps = function (mo) {
    document.querySelectorAll('img[data-cap-jour]').forEach(function (img) {
      img.src = img.getAttribute('data-cap-' + mo) || img.getAttribute('data-cap-jour');
    });
  };
  caps(m);

  // Clair / sombre (partials/theme-switch.html) : ciel de jour ou de nuit, retenu par le navigateur, sans recharger
  var themes = document.querySelectorAll('[data-theme]');
  var press = function (mo) {
    var dark = mo === 'soir' || mo === 'nuit';
    themes.forEach(function (b) { b.setAttribute('aria-pressed', (b.getAttribute('data-theme') === 'sombre') === dark ? 'true' : 'false'); });
  };
  press(m);
  themes.forEach(function (b) {
    b.addEventListener('click', function () {
      var t = b.getAttribute('data-theme');
      try { localStorage.setItem('fm-theme', t); } catch (e) {}
      m = t === 'sombre' ? 'nuit' : 'jour';
      d.setAttribute('data-moment', m);
      caps(m);
      press(m);
    });
  });

  // Menu du téléphone
  var burger = document.querySelector('.burger');
  var menu = document.getElementById('menu');
  if (burger && menu) {
    var set = function (open) { burger.setAttribute('aria-expanded', open ? 'true' : 'false'); menu.hidden = !open; };
    burger.addEventListener('click', function () { set(burger.getAttribute('aria-expanded') !== 'true'); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !menu.hidden) { set(false); burger.focus(); }
    });
  }

  // Liste des espèces : la recherche filtre les cartes sur place (noms dans les deux langues et nom latin, data-k)
  var input = document.getElementById('fm-fish-search');
  if (input) {
    var norm = function (s) { return (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); };
    var cards = [].slice.call(document.querySelectorAll('.fish[data-k]'));
    cards.forEach(function (c) { c._k = norm(c.getAttribute('data-k')); });
    var groups = [].slice.call(document.querySelectorAll('[data-group]'));
    var none = document.getElementById('fm-fish-none');
    input.addEventListener('input', function () {
      var words = norm(input.value.trim()).split(/\s+/).filter(Boolean);
      var total = 0;
      cards.forEach(function (c) {
        var ok = words.every(function (w) { return c._k.indexOf(w) >= 0; });
        c.hidden = !ok;
        if (ok) total++;
      });
      groups.forEach(function (g) { g.hidden = !g.querySelector('.fish:not([hidden])'); });
      if (none) none.hidden = total > 0;
    });
  }
})();

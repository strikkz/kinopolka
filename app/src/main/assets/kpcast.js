/* Runs inside KinoPoisk's page with the cast of a film and returns, as JSON text, who played whom: { "person's id": "role" },
   or null if the page is not there (yet). */
(function (id) {
  if (location.hostname !== 'www.kinopoisk.ru' || document.readyState === 'loading' || location.pathname.indexOf('/' + id) < 0) return null;
  var roles = {}, n = 0, links = /\/cast/.test(location.pathname) ? document.querySelectorAll('a[href*="/name/"]') : [];
  var text = function (e) { return (e.innerText || e.textContent || '').replace(/\s+/g, ' ').trim(); };
  for (var i = 0; i < links.length && n < 100; i++) {
    var who = /\/name\/(\d+)/.exec(links[i].getAttribute('href')), e = links[i], role = '';
    if (!who || roles[who[1]] || !text(e)) continue;
    // The role stands right after the name: "... Frank Lucas, $ 40 000 000". Dubbing actors on the same page have none.
    for (var up = 0; up < 3 && e && !role; up++, e = e.parentElement) {
      var next = e.nextElementSibling;
      if (next && /^(\.\.\.|…)/.test(text(next))) role = text(next);
    }
    role = role.replace(/^(\.\.\.|…)\s*/, '').replace(/,?\s*[$€£₽]\s*\d.*$/, '').replace(/,?\s*\(?в титрах.*$/i, '').replace(/,?\s*\(?\d+ эпизод.*$/i, '').trim();
    if (role) { roles[who[1]] = role.slice(0, 80); n++; }
  }
  if (!n && document.readyState !== 'complete') return null;
  return JSON.stringify(roles);
})

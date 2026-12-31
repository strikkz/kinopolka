/* Runs inside KinoPoisk's page with stills of a film and returns, as JSON text, the first of them ("number/name" of each picture),
   or null if they are not there (yet). */
(function (id) {
  if (location.hostname !== 'www.kinopoisk.ru' || document.readyState === 'loading') return null;
  var found = [];
  if (new RegExp('/(film|series)/' + id + '/stills').test(location.pathname)) {
    var links = document.querySelectorAll('a[href*="/get-kinopoisk-image/"]');
    for (var i = 0; i < links.length && found.length < 24; i++) {
      var m = /\/get-kinopoisk-image\/(\d+\/[\w-]+)\/orig/.exec(links[i].getAttribute('href'));
      if (m && found.indexOf(m[1]) < 0) found.push(m[1]);
    }
  } else if (location.pathname.indexOf('/' + id) < 0) return null;
  if (!found.length && document.readyState !== 'complete') return null; // without stills KinoPoisk shows an empty page or the film's own one
  return JSON.stringify(found);
})

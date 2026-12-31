/* Runs inside KinoPoisk's page of search results and returns them as JSON text, or null if they are not there (yet). */
(function () {
  if (location.hostname !== 'www.kinopoisk.ru' || document.readyState === 'loading' || !/kp_query|\/find\//.test(location.href)) return null;
  var text = function (e) { return ((e && (e.innerText || e.textContent)) || '').replace(/\s+/g, ' ').trim(); };
  var found = [], links = document.querySelectorAll('p a[href*="/film/"], p a[href*="/series/"]');
  for (var i = 0; i < links.length; i++) {
    var id = /\/(?:film|series)\/(\d+)\/(?:sr\/|$)/.exec(links[i].getAttribute('href')), name = text(links[i]), p = links[i].closest('p');
    if (!id || !name) continue; // the poster is a link without text
    var year = /(?:18|19|20)\d\d/.exec(text(p).slice(name.length));
    if (!year || found.some(function (f) { return f.id === +id[1]; })) continue;
    // The next line is "Original title, 98 мин", or only the length.
    var line = text(p.nextElementSibling).replace(/(?:^|, )\d+ мин.*$/, '');
    found.push({
      id: +id[1], name: name.replace(/\s*\((?:сериал|мини-сериал|видео|ТВ|шоу)[^)]*\)$/i, ''), orig: line,
      year: year[0], type: /\((?:сериал|мини-сериал|шоу)[^)]*\)$/i.test(name) ? 'TV_SERIES' : 'FILM'
    });
  }
  if (!found.length && document.readyState !== 'complete') return null;
  return JSON.stringify(found.slice(0, 20));
})()
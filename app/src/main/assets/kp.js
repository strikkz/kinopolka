/* Runs inside the film's page on kinopoisk.ru and returns its description, or null if it is not there (yet). */
(function (id) {
  if (!new RegExp('/(film|series)/' + id + '(/|$)').test(location.pathname)) return null;
  var text = function (e) { return (e.innerText || e.textContent || '').replace(/[ \t\u00a0]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim(); };
  var after = function (a, b) { return !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING); };
  var main = document.querySelector('main') || document.body;
  if (!main) return null;
  // The description stands between the "Обзор" tab and the "Рейтинг ..." heading.
  var tab = null, end = null, all = main.querySelectorAll('nav a, nav span, nav li, nav div, nav button');
  for (var i = 0; i < all.length && !tab; i++) if (text(all[i]) === 'Обзор') tab = all[i];
  if (!tab) return null;
  var heads = main.querySelectorAll('h2, h3');
  for (i = 0; i < heads.length && !end; i++) if (after(tab, heads[i])) end = heads[i];
  if (!end && document.readyState === 'loading') return null;
  var parts = [], ps = main.querySelectorAll('p');
  for (i = 0; i < ps.length; i++) if (after(tab, ps[i]) && (!end || after(ps[i], end)) && text(ps[i])) parts.push(text(ps[i]));
  if (!end) parts = parts.slice(0, 1);
  var result = parts.join('\n\n');
  return result.length > 20 ? result.slice(0, 5000) : null;
})
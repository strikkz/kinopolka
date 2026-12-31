/* Runs inside the film's page on kinopoisk.ru and returns, as JSON text, what KinoPoisk says about
   the film: short line, description, genres, countries, age limit. Returns null if it is not there (yet). */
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
  var desc = parts.join('\n\n');
  if (desc.length <= 20) desc = '';

  // The rest is in the upper part of the page, between the title and that tab.
  var title = document.querySelector('h1');
  var above = function (css) {
    return Array.prototype.filter.call(document.querySelectorAll(css), function (e) { return title && after(title, e) && after(e, tab); });
  };
  var names = function (css) {
    return above(css).map(text).filter(function (s, n, list) { return s && s !== '...' && list.indexOf(s) === n; });
  };
  var about = above('h2, h3')[0];
  var short = above('p').filter(function (e) { // a banner in the same place has a link next to its text
    return (!about || after(e, about)) && text(e).length > 20 && !e.parentElement.querySelector('a');
  })[0];
  var age = above('span, div').map(text).filter(function (s) { return /^\d{1,2}\+$/.test(s); })[0];
  if (!desc && !(short && document.readyState === 'complete')) return null;
  return JSON.stringify({
    desc: desc.slice(0, 5000), blurb: short ? text(short).slice(0, 500) : '', age: age || '',
    genres: names('a[href*="/genre--"]').slice(0, 8), countries: names('a[href*="/country--"]').slice(0, 8)
  });
})
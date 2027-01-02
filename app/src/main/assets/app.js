'use strict';
/* UI and logic of Kinopolka. The Android side (MainActivity.java) gives the `Native` object:
   network requests, storage, file export/import and installing updates. */

const KP_VERSION = 2; // grows when more is read from the film's page: films saved before are then read again
const REFRESH_MS = 7 * 24 * 3600 * 1000; // ratings of a saved film are refreshed when opened, at most weekly

// ---------- Android bridge ----------
const waiting = new Map();
let seq = 0;
window.onNative = (id, status, body) => {
  const done = waiting.get(id);
  if (done) { waiting.delete(id); done({ status, body }); }
};
const request = (method, ...args) => new Promise(resolve => {
  const id = ++seq;
  waiting.set(id, resolve);
  Native[method](id, ...args);
});

// ---------- Data ----------
let films = [];
let loadFailed = false;
try {
  const raw = Native.load();
  if (raw) films = JSON.parse(raw).films.map(clean).filter(Boolean);
} catch (e) { loadFailed = true; }

const save = () => {
  if (!Native.save(JSON.stringify({ version: 1, films }))) toast('Не удалось сохранить: проверьте свободную память');
};
const find = id => films.find(f => f.id === id);

/** Accepts only known fields of the right type (used for saved and imported data). */
function clean(f) {
  const id = Number(f && f.id);
  if (!Number.isInteger(id) || id === 0) return null; // below zero: the number in Wikidata of a film that KinoPoisk does not have
  const str = v => (typeof v === 'string' ? v : '');
  const num = v => (typeof v === 'number' && isFinite(v) ? v : null);
  const list = v => (Array.isArray(v) ? v.filter(x => typeof x === 'string') : []);
  const people = v => (Array.isArray(v) ? v.filter(p => p && Number.isInteger(p.id) && p.id !== 0 && str(p.name)).map(p => ({ id: p.id, name: p.name, ...(str(p.role) ? { role: p.role } : {}), ...(/^https:/.test(p.photo) ? { photo: p.photo } : {}) })) : []);
  const my = num(f.my);
  return {
    id, name: str(f.name) || 'Без названия', orig: str(f.orig), year: str(f.year), poster: str(f.poster), type: str(f.type),
    len: num(f.len), kp: num(f.kp), imdb: num(f.imdb), genres: list(f.genres), countries: list(f.countries), desc: str(f.desc),
    qid: /^Q\d+$/.test(f.qid) ? f.qid : '', shelf: f.shelf === 'film' || f.shelf === 'series' ? f.shelf : '', big: str(f.big), blurb: str(f.blurb), age: str(f.age), kpData: f.kpData === true, kpVer: num(f.kpVer) || 0, directors: people(f.directors), actors: people(f.actors), src: ['kp', 'wiki', 'enwiki'].includes(f.src) ? f.src : '',
    wiki: /^https:\/\/(ru|en)\.wikipedia\.org\//.test(f.wiki) ? f.wiki : '', tt: /^tt\d+$/.test(f.tt) ? f.tt : '',
    stills: list(f.stills).filter(s => /^\d+\/[\w-]+$/.test(s)), stillsAt: num(f.stillsAt) || 0, rolesAt: num(f.rolesAt) || 0,
    status: f.status === 'seen' ? 'seen' : 'want', my: my >= 1 && my <= 10 ? Math.round(my) : null, note: str(f.note),
    added: num(f.added) || Date.now(), seenAt: num(f.seenAt), synced: num(f.synced) || 0,
  };
}

/** One film from either API answer (search list or film page). */
function fromApi(j) {
  const s = v => (v == null || v === 'null' ? '' : String(v));
  const rating = v => { const t = s(v); const n = parseFloat(t); return t.includes('%') || !(n > 0) ? null : n; };
  const length = v => {
    const t = s(v);
    if (t.includes(':')) { const [h, m] = t.split(':').map(Number); return h * 60 + m || null; }
    return parseInt(t, 10) || null;
  };
  const name = s(j.nameRu) || s(j.nameOriginal) || s(j.nameEn);
  const orig = s(j.nameOriginal) || s(j.nameEn);
  return {
    id: Number(j.kinopoiskId || j.filmId), name: name || 'Без названия', orig: orig === name ? '' : orig,
    year: s(j.year), poster: s(j.posterUrlPreview) || s(j.posterUrl), type: s(j.type), len: length(j.filmLength),
    kp: rating(j.ratingKinopoisk != null ? j.ratingKinopoisk : j.rating), imdb: rating(j.ratingImdb),
    genres: (j.genres || []).map(g => s(g.genre)).filter(Boolean), countries: (j.countries || []).map(c => s(c.country)).filter(Boolean),
    desc: s(j.description) || s(j.shortDescription),
  };
}

const ERRORS = {
  0: 'Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.',
  401: 'Ключ не подходит. Проверьте его в настройках.',
  402: 'На сегодня запросы по ключу закончились. Завтра поиск снова заработает.',
  403: 'Сервер отклонил ключ. Проверьте его в настройках.',
  404: 'Фильм не найден в базе.',
  429: 'Слишком много запросов подряд. Подождите пару секунд.',
};
async function api(path) {
  const r = await request('api', path);
  if (r.status !== 200) throw new Error(ERRORS[r.status] || `Сервер КиноПоиска не отвечает (ошибка ${r.status}). Попробуйте позже.`);
  try { return JSON.parse(r.body); } catch (e) { throw new Error('Сервер прислал непонятный ответ. Попробуйте позже.'); }
}
/* Two sources of film data:
   - by default open ones, without any key: Wikidata (search, year, genres), rating.kinopoisk.ru
     (KinoPoisk and IMDb ratings), the film's page on kinopoisk.ru (the film's page on kinopoisk.ru (short line,
     description, genres, countries, age limit) Wikipedia
     (description when KinoPoisk has none or does not answer). A film that KinoPoisk does not have at all
     is taken from Wikidata and Wikipedia; its id is then the Wikidata number with a minus;
   - with a personal key, Kinopoisk Api Unofficial, which also finds rare films. */
const searchFilms = async q => {
  const found = Native.hasKey() ? ((await api('/api/v2.1/films/search-by-keyword?page=1&keyword=' + encodeURIComponent(q))).films || []).map(fromApi).filter(f => f.id > 0) : [];
  return found.length ? found : openSearch(q);
};
const loadFilm = async f => (Native.hasKey() && f.id > 0 ? { ...fromApi(await api('/api/v2.2/films/' + f.id)), src: 'kp' } : openFilm(f));

/** Marks an error after which the same request is worth repeating. */
const again = e => Object.assign(e, { again: true });

async function open(host, params) {
  const r = await request('fetch', `https://${host}/w/api.php?format=json&formatversion=2&` + new URLSearchParams(params));
  if (r.status !== 200) throw again(new Error(r.status === 0 ? ERRORS[0] : r.status === 429 ? ERRORS[429] : `Сервер не отвечает (ошибка ${r.status}). Попробуйте позже.`));
  let j;
  try { j = JSON.parse(r.body); } catch (e) { j = null; }
  if (!j || j.error) throw again(new Error('Сервер перегружен. Попробуйте позже.')); // a busy server answers 200 with { error }
  return j;
}
const wikidata = params => open('www.wikidata.org', params);
const entities = async (ids, props) =>
  (await wikidata({ action: 'wbgetentities', ids: ids.join('|'), props, languages: 'ru|en|mul', sitefilter: 'ruwiki|enwiki' })).entities || {};

/** KinoPoisk and IMDb ratings; empty if there are none. */
async function ratings(id) {
  if (id < 0) return { votes: 0 };
  const r = await request('fetch', `https://rating.kinopoisk.ru/${id}.xml`);
  if (r.status !== 200) return { kp: null, imdb: null, votes: 0 };
  const get = tag => (r.body.match(new RegExp(`<${tag}_rating[^>]*>([\\d.]+)<`)) || [])[1];
  const votes = Number((r.body.match(/<kp_rating[^>]*num_vote="(\d+)"/) || [])[1]) || 0;
  return { kp: parseFloat(get('kp')) || null, imdb: parseFloat(get('imdb')) || null, votes };
}

const values = (e, prop) => {
  const all = ((e.claims || {})[prop] || []).filter(c => c.rank !== 'deprecated' && c.mainsnak.datavalue);
  const best = all.filter(c => c.rank === 'preferred');
  return (best.length ? best : all).map(c => c.mainsnak.datavalue.value);
};
// In Wikidata, but without a KinoPoisk number.
const ONLY_WIKI = '-haswbstatement:P2603 haswbstatement:' + ['Q11424', 'Q93204', 'Q24862', 'Q202866', 'Q29168811', 'Q20650540', 'Q506240', 'Q5398426', 'Q1259759', 'Q581714'].map(q => 'P31=' + q).join('|');
const SERIES = new Set(['Q5398426', 'Q1259759', 'Q581714', 'Q15416', 'Q63952888', 'Q117467246', 'Q526877']);

/** Some names in Wikidata carry a note: «Диспетчер (фильм)». */
const bare = s => s.replace(/\s*\((?:[^()]*\s)?(?:фильм|сериал|телесериал|мини-сериал|мультфильм|film|TV series|miniseries)(?:[\s,][^()]*)?\)$/i, '') || s;

const wikiUrl = (l, title) => `https://${l}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;

function fromEntity(e) {
  const label = l => bare(((e.labels || {})[l] || {}).value || '');
  const about = l => ((e.descriptions || {})[l] || {}).value || '';
  const title = (values(e, 'P1476')[0] || {}).text || label('en') || label('mul');
  const name = label('ru') || title || 'Без названия';
  const years = [...values(e, 'P577'), ...values(e, 'P580')].map(v => parseInt(v.time.slice(1, 5), 10)).filter(y => y > 1800);
  const series = values(e, 'P31').some(v => SERIES.has(v.id)) || /сериал/i.test(about('ru'));
  const minutes = values(e, 'P2047').filter(v => /Q7727$/.test(v.unit)).map(v => Number(v.amount));
  const id = Number(values(e, 'P2603')[0]) || -Number(e.id.slice(1));
  const link = l => ((e.sitelinks || {})[l + 'wiki'] || {}).title || '';
  const review = ((e.claims || {}).P444 || []).find(c => c.mainsnak.datavalue && ((c.qualifiers || {}).P447 || []).some(x => ((x.datavalue || {}).value || {}).id === 'Q37312'));
  const only = id > 0 ? {} : { // all that is needed when there is no KinoPoisk page
    orig: label('en') && label('en') !== name ? label('en') : title === name ? '' : title,
    ru: link('ru'), en: link('en'), tt: values(e, 'P345')[0] || '', imdb: review ? parseFloat(review.mainsnak.datavalue.value.replace(',', '.')) || null : null,
    wiki: link('ru') ? wikiUrl('ru', link('ru')) : link('en') ? wikiUrl('en', link('en')) : '',
  };
  return {
    id, qid: e.id, name, orig: title === name ? '' : title, year: years.length ? String(Math.min(...years)) : '',
    poster: posterOf(id), type: series ? 'TV_SERIES' : 'FILM',
    len: minutes.length ? Math.round(Math.max(...minutes)) : null, kp: null, imdb: null, genres: [], countries: [],
    desc: about('ru').replace(/^./, c => c.toUpperCase()), src: '', ...only,
  };
}

const words = s => s.toLowerCase().replace(/ё/g, 'е').split(/[^\p{L}\p{N}]+/u).filter(Boolean);

async function openSearch(q) {
  const list = q.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!list.length) return [];
  const ask = async (text, which = 'haswbstatement:P2603', limit = 14) => ((await wikidata({ action: 'query', list: 'search', srlimit: limit, srprop: '', srsearch: `${text} ${which}` })).query.search || []).map(x => x.title);
  const last = list[list.length - 1];
  const started = last.length > 2 ? [...list.slice(0, -1), last + '*'].join(' ') : ''; // the last word may be unfinished
  const extra = ask(list.join(' '), ONLY_WIKI, 6).catch(() => []);
  let ids = [...new Set((await Promise.all([ask(list.join(' ')), started ? ask(started) : []])).flat())];
  const more = await extra;
  if (!ids.length && !more.length) ids = await ask(list.map(w => (w.length > 3 ? w + '~' : w)).join(' ')); // forgives typos
  ids = [...ids.slice(0, 16), ...more];
  if (!ids.length) return [];
  const found = await entities(ids, 'labels|descriptions|claims|sitelinks');
  const seen = new Set();
  const items = Object.values(found).filter(e => e.claims).map(fromEntity).filter(f => (f.id > 0 || f.wiki) && !seen.has(f.id) && seen.add(f.id));
  await Promise.all([wikiPosters(items), ...items.map(async f => Object.assign(f, await ratings(f.id)))]);
  // Exact titles first, then titles that begin with the text; the best known films go first in each group.
  const want = words(q).join(' ');
  const rank = f => Math.min(...[f.name, f.orig].map(n => { const s = words(n).join(' '); return s === want ? 0 : s.startsWith(want) ? 1 : s.includes(want) ? 2 : 3; }));
  return items.map(f => ({ f, r: rank(f) })).filter(x => x.f.id > 0 || x.r < 3).sort((a, b) => a.r - b.r || (b.f.id > 0) - (a.f.id > 0) || b.f.votes - a.f.votes).map(x => x.f);
}

/** Posters of films that KinoPoisk does not have: the picture of the Russian article, otherwise of the English one. */
async function wikiPosters(items) {
  for (const l of ['ru', 'en']) {
    const need = items.filter(f => f.id < 0 && !f.poster && f[l]);
    if (!need.length) continue;
    try {
      const pages = (await open(l + '.wikipedia.org', { action: 'query', prop: 'pageimages', piprop: 'thumbnail', pithumbsize: 600, pilicense: 'any', pilimit: 50, titles: need.map(f => f[l]).join('|') })).query.pages || [];
      for (const f of need) f.poster = (((pages.find(p => p.title === f[l]) || {}).thumbnail || {}).source || '').replace(/\?utm_.*$/, '');
    } catch (e) { /* the title is shown instead */ }
  }
}

/** Director and actors from Wikidata, with photos from Wikimedia Commons. */
async function wikiPeople(e) {
  const directors = values(e, 'P57').map(v => v.id).slice(0, 4), actors = values(e, 'P161').map(v => v.id).slice(0, 10);
  // The role is either an item or plain text next to the actor.
  const played = {};
  for (const c of (e.claims || {}).P161 || []) {
    const q = c.qualifiers || {}, of = p => (((q[p] || [])[0] || {}).datavalue || {}).value;
    if (c.mainsnak.datavalue) played[c.mainsnak.datavalue.value.id] = { item: (of('P453') || {}).id, text: of('P4633') };
  }
  const all = [...new Set([...directors, ...actors, ...actors.map(a => (played[a] || {}).item).filter(Boolean)])];
  if (!all.length) return {};
  const found = await entities(all, 'labels|claims').catch(() => ({}));
  const one = q => {
    const p = found[q] || {}, l = p.labels || {}, photo = p.claims ? values(p, 'P18')[0] : '';
    const name = ((l.ru || l.mul || l.en) || {}).value;
    return name ? { id: -Number(q.slice(1)), name, ...(photo ? { photo: `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(photo)}?width=330` } : {}) } : null;
  };
  const role = q => { const p = played[q] || {}, l = (found[p.item] || {}).labels || {}; return ((l.ru || l.mul || l.en) || {}).value || p.text || ''; };
  return { directors: directors.map(one).filter(Boolean), actors: actors.map(q => { const p = one(q), r = role(q); return p && typeof r === 'string' && r ? { ...p, role: r } : p; }).filter(Boolean) };
}

/** Wikidata's genres and countries in KinoPoisk's words, so that both can stand in one filter. */
const GENRES = [[/биограф/, 'биография'], [/боевик|экшен|экшн|боевых искусств|супергеро/, 'боевик'], [/вестерн/, 'вестерн'], [/военн/, 'военный'], [/детектив|полицейск|whodunit/, 'детектив'],
  [/детск/, 'детский'], [/документ/, 'документальный'], [/(?<!мело)драм/, 'драма'], [/истори|костюмир/, 'история'], [/комед|чёрный юмор|пароди|сатир|ситком/, 'комедия'], [/короткометр/, 'короткометражка'],
  [/кримин|гангстер|ограблен|мафи/, 'криминал'], [/мелодрам|романтич/, 'мелодрама'], [/мюзикл/, 'мюзикл'], [/^музыка(?:льный фильм)?$/, 'музыка'], [/мульт|анимаци/, 'мультфильм'], [/аниме/, 'аниме'],
  [/приключ/, 'приключения'], [/реальное тв|реалити/, 'реальное ТВ'], [/семейн/, 'семейный'], [/спорт/, 'спорт'], [/триллер|саспенс/, 'триллер'], [/ужас|хоррор|слэшер/, 'ужасы'],
  [/фантаст|киберпанк|антиутоп|постапокал/, 'фантастика'], [/нуар/, 'фильм-нуар'], [/фэнтез/, 'фэнтези']];
const genresOf = f => f.kpData ? f.genres : [...new Set(f.genres.flatMap(g => GENRES.filter(([re]) => re.test(g.toLowerCase())).map(x => x[1])))];
const COUNTRIES = { 'Соединённые Штаты Америки': 'США', 'Республика Корея': 'Корея Южная', 'Южная Корея': 'Корея Южная', 'Китайская Народная Республика': 'Китай', 'Королевство Нидерланды': 'Нидерланды', 'Датское королевство': 'Дания', 'Королевство Дания': 'Дания', 'ФРГ': 'Германия (ФРГ)' };
const countriesOf = f => [...new Set(f.countries.map(c => COUNTRIES[c] || c))];

/** Genres and countries for films loaded as a list: from Wikidata by twenty at a time; the rest, slowly, from their pages on KinoPoisk. */
let filling = false;
async function fillGenres() {
  if (filling || job.running) return;
  filling = true;
  try {
    const bare = films.filter(f => f.id > 0 && !f.genres.length && !f.kpData);
    for (let i = 0; i < bare.length; i += 20) {
      const part = bare.slice(i, i + 20);
      const ids = ((await patiently(() => wikidata({ action: 'query', list: 'search', srlimit: 50, srprop: '', srsearch: 'haswbstatement:' + part.map(f => 'P2603=' + f.id).join('|') }))).query.search || []).map(x => x.title);
      if (!ids.length) continue;
      const found = Object.values(await patiently(() => entities(ids, 'claims'))).filter(e => e.claims);
      const used = [...new Set(found.flatMap(e => [...values(e, 'P136'), ...values(e, 'P495')].map(v => v.id)))], names = {};
      for (let n = 0; n < used.length; n += 50) Object.assign(names, await patiently(() => entities(used.slice(n, n + 50), 'labels')));
      const label = v => (((names[v.id] || {}).labels || {}).ru || {}).value || '';
      for (const e of found) {
        const f = find(Number(values(e, 'P2603')[0]));
        if (!f || f.genres.length || f.kpData) continue; // deleted, or read from KinoPoisk meanwhile
        f.genres = genresOf({ genres: values(e, 'P136').map(label).filter(Boolean) }).slice(0, 5);
        if (!f.countries.length) f.countries = countriesOf({ countries: values(e, 'P495').map(label).filter(Boolean) });
        if (!f.qid) f.qid = e.id;
      }
      save();
      showFilled();
    }
    let failed = 0;
    for (const f of films.filter(x => x.id > 0 && !x.genres.length && !x.kpData)) {
      await pause(RETRY * 2);
      while (top_().name !== 'list') await pause(RETRY); // the page of a film being looked at comes first
      if (job.running || failed > 2) break;
      if (!find(f.id) || f.kpData) continue;
      const answer = await request('kpText', f.id, false);
      if (answer.status === 409) break; // KinoPoisk wants a check: not worth bothering the user for this
      let data = null;
      try { data = JSON.parse(answer.body); } catch (e) { /* not read */ }
      if (answer.status !== 200 || !data) { failed++; continue; }
      failed = 0;
      apply({ id: f.id, film: null }, { ...data, kpData: true, kpVer: data.desc ? KP_VERSION : 0, ...(data.desc ? { src: 'kp' } : {}) });
      showFilled();
    }
  } catch (e) { /* no connection: next time */ }
  filling = false;
}
function showFilled() {
  if (top_().name !== 'list') return;
  if (ui.genre || ui.country) { const y = $('.scroll').scrollTop; fillRows(); $('.scroll').scrollTop = y; }
  if (document.activeElement !== $('#genre') && document.activeElement !== $('#country')) fillFilters();
}

async function openFilm(f) {
  const marks = ratings(f.id);
  if (!f.qid) return marks;
  const e = (await entities([f.qid], 'labels|descriptions|claims|sitelinks'))[f.qid];
  if (!e || !e.claims) return marks;
  const film = fromEntity(e);
  const genres = values(e, 'P136').map(v => v.id), countries = values(e, 'P495').map(v => v.id);
  const page = ((e.sitelinks || {}).ruwiki || {}).title;
  const [m, names] = await Promise.all([
    marks,
    genres.length + countries.length ? entities([...new Set([...genres, ...countries])].slice(0, 50), 'labels').catch(() => ({})) : {},
  ]);
  const label = id => { const l = (names[id] || {}).labels || {}; return (l.ru || {}).value || ''; };
  film.genres = genresOf({ genres: genres.map(label).filter(Boolean) }).slice(0, 5);
  film.countries = countriesOf({ countries: countries.map(label).filter(Boolean) });
  if (f.id > 0) Object.assign(film, { wiki: '', tt: '' });
  else await Promise.all([wikiPosters([film]), wikiPeople(e).then(p => Object.assign(film, p))]);
  return Object.assign(film, m, { id: f.id, page: page || '' });
}

const fromWikipedia = async (page, l = 'ru') => describe((((await open(l + '.wikipedia.org',
  { action: 'query', prop: 'extracts', explaintext: 1, exsectionformat: 'wiki', redirects: 1, titles: page })).query.pages || [])[0] || {}).extract || '');

/** First paragraph of the article and the beginning of its plot; the rest of the plot would be a spoiler. */
function describe(text) {
  const cut = (s, max) => {
    const p = s.trim().split('\n')[0].replace(/\u0301/g, '').trim();
    if (p.length <= max) return p;
    const end = Math.max(...['. ', '! ', '? ', '… '].map(x => p.lastIndexOf(x, max)));
    return end > max / 3 ? p.slice(0, end + 1) : p.slice(0, p.lastIndexOf(' ', max)) + '…';
  };
  const plot = text.match(/\n==\s*(?:Сюжет|Синопсис|Краткое содержание|О сериале|О фильме|Plot|Synopsis|Premise)[^=\n]*==\s*\n+(?!=)([^\n]+)/i);
  return [cut(text.split('\n==')[0], 600), plot ? cut(plot[1], 420) : ''].filter(Boolean).join('\n\n');
}

/** Search on the KinoPoisk site itself; it knows everything, but may ask to prove that you are not a robot. */
async function siteSearch(q, visible) {
  const r = await request('kpSearch', q, visible);
  if (r.status === 409) throw Object.assign(new Error('КиноПоиск просит подтвердить, что вы не робот.'), { check: true });
  let list = null;
  try { list = JSON.parse(r.body); } catch (e) { /* handled below */ }
  if (r.status !== 200 || !Array.isArray(list)) throw new Error('КиноПоиск не ответил. Попробуйте ещё раз.');
  return list.map(f => ({ ...f, orig: f.orig === f.name ? '' : f.orig, poster: posterOf(f.id), len: null, kp: null, imdb: null, genres: [], countries: [], desc: '' }));
}
const posterOf = id => (id < 0 ? '' : `https://st.kp.yandex.net/images/film_iphone/iphone360_${id}.jpg`);

// ---------- Loading a list of titles ----------
/* The file has { titles: [{ name, orig, year, series, id? }] }. A title is added only if its name, year and kind all match,
   everything doubtful is shown to the user. Films already on the shelf are skipped, so a stopped loading can be repeated. */
const job = { all: [], done: 0, added: 0, missed: [], rest: [], running: false, error: '', check: false };
const same = (a, b) => { const x = words(bare(a || '')).join(' '); return !!x && x === words(bare(b || '')).join(' '); };
const near = (a, b) => Math.abs(parseInt(a, 10) - parseInt(b, 10)) <= 1;
let RETRY = 3000;
const pause = ms => new Promise(done => setTimeout(done, ms));

/** Repeats a request that failed because the server was busy or the connection was lost for a while. */
async function patiently(run) {
  for (let i = 0; ; i++) {
    try { return await run(); } catch (e) { if (!e.again || i > 4) throw e; await pause(RETRY * (i + 1)); }
  }
}

/** With `wiki`, looks only among films that KinoPoisk does not have. */
async function findOpen(t, wiki) {
  const ask = async s => ((await patiently(() => wikidata({ action: 'query', list: 'search', srlimit: 10, srprop: '',
    srsearch: s.split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ') + (wiki ? ' ' + ONLY_WIKI : ' haswbstatement:P2603') }))).query.search || []).map(x => x.title);
  // With the year first: «Анна» alone has too many namesakes.
  const ids = [...new Set([...await ask(`${t.orig || t.name} ${t.year}`), ...await ask(t.name), ...(t.orig ? await ask(t.orig) : [])])].slice(0, 25);
  if (!ids.length) return null;
  const names = await patiently(() => entities(ids, 'labels|aliases'));
  const titles = e => [...Object.values(e.labels || {}).map(l => l.value), ...Object.values(e.aliases || {}).flat().map(a => a.value)];
  const fits = list => list.some(n => same(n, t.name) || same(n, t.orig));
  const close = ids.filter(id => names[id] && fits(titles(names[id])));
  const full = await patiently(() => entities((close.length ? close : ids).slice(0, close.length ? 6 : 3), 'labels|descriptions|claims|sitelinks'));
  const found = Object.values(full).filter(e => {
    if (!e.claims || (wiki ? !fromEntity(e).wiki : !(Number(values(e, 'P2603')[0]) > 0))) return false;
    const kinds = values(e, 'P31').map(v => v.id), series = kinds.some(k => SERIES.has(k));
    if (t.series ? !series && kinds.includes('Q11424') : series) return false;
    if (![...values(e, 'P577'), ...values(e, 'P580')].some(v => near(v.time.slice(1, 5), t.year))) return false;
    return close.includes(e.id) || fits(values(e, 'P1476').map(v => v.text));
  });
  const exact = found.filter(e => ((e.labels || {}).ru || {}).value && same(e.labels.ru.value, t.name));
  const best = exact.length ? exact : found;
  if (best.length !== 1) return null; // several equal ones: KinoPoisk itself will tell
  const film = fromEntity(best[0]);
  await wikiPosters([film]);
  return film;
}

async function findOnSite(t, visible) {
  const list = (await siteSearch(`${t.name} ${t.year}`, visible)).filter(f => (f.type === 'TV_SERIES') === t.series && near(f.year, t.year) && (same(f.name, t.name) || same(f.orig, t.orig)));
  return list.find(f => f.year === t.year) || list[0] || null;
}

async function addTitle(t, f) {
  if (!find(f.id)) {
    const marks = await ratings(f.id);
    if (!find(f.id)) {
      films.push(clean({ ...f, ...marks, name: t.name, orig: same(t.orig, t.name) ? '' : t.orig || f.orig, year: t.year, type: t.series ? 'TV_SERIES' : 'FILM', status: 'want', added: t.added }));
      job.added++;
      save();
    }
  }
}

function startTitles(list) {
  const now = Date.now();
  job.all = list.filter(t => t && typeof t.name === 'string' && t.name && /^\d{4}$/.test(t.year)).map((t, i) => (
    { name: t.name, orig: typeof t.orig === 'string' ? t.orig : '', year: t.year, series: t.series === true, id: Number.isInteger(t.id) && t.id > 0 ? t.id : 0, added: now - i * 1000 }));
  job.added = 0;
  go({ name: 'titles' });
  runTitles(job.all, false);
}

async function runTitles(list, visible) {
  Object.assign(job, { running: true, error: '', check: false, missed: [], rest: [], done: 0, total: list.length });
  drawTitles();
  const has = t => films.some(f => (t.id && f.id === t.id) || (isSeries(f) === t.series && near(f.year, t.year) && (same(f.name, t.name) || (t.orig && same(f.orig, t.orig)))));
  const queue = list.slice(), hard = [];
  const worker = async () => {
    for (let t; !job.error && (t = queue.shift());) {
      try {
        if (!has(t)) {
          const f = t.id ? { id: t.id, poster: posterOf(t.id) } : await findOpen(t);
          if (!f) { hard.push(t); continue; }
          await addTitle(t, f);
        }
        job.done++;
      } catch (e) {
        // No connection: everything waits. Otherwise only this title goes on to the search on KinoPoisk.
        if (e.message === ERRORS[0]) { queue.unshift(t); job.error = e.message; } else hard.push(t);
      }
      drawTitles();
    }
  };
  await Promise.all([worker(), worker()]);
  // One page at a time and without hurry: KinoPoisk does not like haste.
  hard.sort((a, b) => b.added - a.added);
  let show = visible, failed = 0;
  while (hard.length && !job.error && !job.check) {
    const t = hard[0];
    try {
      const f = await findOnSite(t, show) || await findOpen(t, true).catch(e => { if (e.message === ERRORS[0]) throw e; return null; });
      show = false;
      failed = 0;
      if (f) { await addTitle(t, f); job.done++; } else job.missed.push(t);
      hard.shift();
      drawTitles();
      if (hard.length) await pause(1200);
    } catch (e) {
      if (e.check) job.check = true;
      else if (++failed > 3) job.error = e.message;
      else await pause(RETRY * failed);
    }
  }
  job.rest = [...hard, ...queue];
  job.running = false;
  drawTitles();
  setTimeout(fillGenres, 1000);
  if (top_().name !== 'titles') toast(job.rest.length ? `Добавлено: ${job.added}. Осталось проверить: ${job.rest.length}` : job.missed.length ? `Добавлено: ${job.added}. Не найдено: ${job.missed.length}` : `Добавлено: ${job.added}`, 'Открыть', () => go({ name: 'titles' }));
}

// ---------- Helpers ----------
const $ = s => document.querySelector(s);
const view = $('#view');
const esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const ICON = {
  back: '<svg viewBox="0 0 24 24"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>',
  gear: '<svg viewBox="0 0 24 24"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></svg>',
  sort: '<svg viewBox="0 0 24 24"><path d="M4 7h9M4 12h6M4 17h3M17 6v12M13.5 14.5L17 18l3.5-3.5"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M5 13l4 4L19 7"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
};
const mark = n => (n == null ? '—' : n.toFixed(1).replace('.', ','));
const score = n => `<b>${mark(n)}</b>`;
// The shelf follows the type in the database, unless the user has moved the title by hand (f.shelf).
const shelfOf = f => f.shelf || (/SERIES|SHOW/.test(f.type) ? 'series' : 'film');
const isSeries = f => shelfOf(f) === 'series';
const SHELVES = { film: 'Фильмы', series: 'Сериалы' };
const poster = (f, extra = '') => `<span class="poster"><span>${esc(f.name)}</span>${/^https:/.test(f.poster) ? `<img src="${esc(f.poster)}" alt="" loading="lazy">` : ''}${extra}</span>`;
// A poster that failed to load is removed, the film name under it stays visible.
document.addEventListener('error', e => { if (e.target.tagName === 'IMG') e.target.remove(); }, true);

let toastTimer;
function toast(text, action, run) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(text)}</span>` + (action ? `<button>${esc(action)}</button>` : '');
  if (action) t.querySelector('button').onclick = () => { t.hidden = true; run(); };
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, action ? 6000 : 3500);
}

// ---------- Navigation ----------
const ui = { tools: false, shelf: 'film', tab: 'want', q: '', genre: '', country: '', sort: { want: 'added', seen: 'added' }, scroll: {}, find: { q: '', items: null, error: '', busy: false, scroll: 0 } };
let stack = [{ name: 'list' }];
const top_ = () => stack[stack.length - 1];

function keepScroll() {
  const s = $('.scroll');
  if (!s) return;
  if (top_().name === 'list') ui.scroll[ui.shelf + ui.tab] = s.scrollTop;
  if (top_().name === 'search') ui.find.scroll = s.scrollTop;
}
function go(page) {
  keepScroll();
  stack.push(page);
  render();
  $('.screen').classList.add('enter'); // the opening animation must not repeat when data arrives and the page is drawn again
}
/** Sizes of the system bars in CSS pixels: the content goes under them, the panels do not. */
window.setInsets = (top, bottom) => {
  document.documentElement.style.setProperty('--top', top + 'px');
  document.documentElement.style.setProperty('--bottom', bottom + 'px');
};
window.setInsets(...Native.insets().split(',').map(Number));
function back() {
  if (closeStills()) return true;
  if (stack.length < 2) return false;
  if (document.activeElement) document.activeElement.blur(); // stores an unfinished comment
  $('#toast').hidden = true;
  stack.pop();
  render();
  return true;
}
window.onBack = back;
function render() { ({ list: listPage, search: searchPage, film: filmPage, settings: settingsPage, titles: titlesPage })[top_().name](top_()); }

// ---------- My films ----------
const SORTS = {
  added: ['Сначала новые', (a, b) => (b.seenAt && a.seenAt && a.status === 'seen' ? b.seenAt - a.seenAt : b.added - a.added)],
  my: ['По моей оценке', (a, b) => (b.my || 0) - (a.my || 0)],
  kp: ['По КиноПоиску', (a, b) => (b.kp || 0) - (a.kp || 0)],
  imdb: ['По IMDb', (a, b) => (b.imdb || 0) - (a.imdb || 0)],
  year: ['По году', (a, b) => (parseInt(b.year, 10) || 0) - (parseInt(a.year, 10) || 0)],
  name: ['По названию', (a, b) => a.name.localeCompare(b.name, 'ru')],
};

/** A film in the search results. */
function rowHtml(f) {
  const saved = find(f.id);
  const meta = [f.year, isSeries(f) ? 'сериал' : '', f.orig].filter(Boolean).join(', ');
  return `<button class="row" data-open="${f.id}">${poster(f)}<span class="info"><span class="name">${esc(f.name)}</span><span class="meta">${esc(meta)}</span>
    <span class="marks">${f.id < 0 ? '<span>Из Википедии</span>' : `<span>КиноПоиск ${score(f.kp)}</span>`}${Native.hasKey() || (f.id < 0 && !f.imdb) ? '' : `<span>IMDb ${score(f.imdb)}</span>`}${saved ? `<span class="saved">${saved.status === 'seen' ? 'Просмотрен' : 'В списке'}</span>` : ''}</span></span></button>`;
}

/** A film on the shelf: the poster shows the user's own mark if there is one, otherwise the KinoPoisk rating. */
function cellHtml(f) {
  const own = f.status === 'seen' && f.my;
  const chip = own ? `<span class="chip mine" aria-label="Моя оценка ${f.my}">${f.my}</span>` : f.kp ? `<span class="chip" aria-label="КиноПоиск ${mark(f.kp)}">${mark(f.kp)}</span>` : '';
  return `<button class="cell" data-open="${f.id}">${poster(f, chip)}<span class="label">${esc(f.name)}</span></button>`;
}

function listPage() {
  const count = s => films.filter(f => f.status === s && shelfOf(f) === ui.shelf).length;
  const shelf = id => `<button class="shelf" data-shelf="${id}" aria-pressed="${ui.shelf === id}">${SHELVES[id]}</button>`;
  const tab = (id, label) => `<button class="tab" role="tab" data-tab="${id}" aria-selected="${ui.tab === id}">${label}, ${count(id)}</button>`;
  const sorts = Object.entries(SORTS).filter(([k]) => k !== 'my' || ui.tab === 'seen');
  const tools = ui.tools && count(ui.tab) > 0, narrowed = () => !!(ui.q || ui.genre || ui.country || ui.sort[ui.tab] !== 'added');
  view.innerHTML = `<div class="screen${tools ? ' with-tools' : ''}">
    <div class="scroll"><div id="narrowed"></div><div id="rows"></div></div><div class="veil"></div>
    <header class="bar glass"><div class="bar-line"><div class="shelves" role="group" aria-label="Полка">${shelf('film')}${shelf('series')}</div>
      ${count(ui.tab) ? `<button class="icon${narrowed() ? ' on' : ''}" id="tools" aria-expanded="${tools}" aria-label="Фильтр, поиск в списке и порядок">${ICON.sort}</button>` : ''}
      <button class="icon" id="gear" aria-label="Настройки">${ICON.gear}</button></div>
      ${tools ? `<div class="tools"><input class="field" id="filter" type="search" placeholder="В списке" aria-label="Найти в списке" value="${esc(ui.q)}">
        <select class="field" id="sort" aria-label="Порядок">${sorts.map(([k, v]) => `<option value="${k}"${ui.sort[ui.tab] === k ? ' selected' : ''}>${v[0]}</option>`).join('')}</select>
        <select class="field half" id="genre" aria-label="Жанр"></select><select class="field half" id="country" aria-label="Страна"></select></div>` : ''}</header>
    <div class="dock"><div class="tabs glass" role="tablist">${tab('want', 'Хочу')}${tab('seen', 'Просмотрено')}</div>
      <button class="round" id="add" aria-label="${ui.shelf === 'series' ? 'Найти сериал' : 'Найти фильм'}">${ICON.search}</button></div></div>`;
  fillRows();
  $('.scroll').scrollTop = ui.scroll[ui.shelf + ui.tab] || 0;
  $('#gear').onclick = () => { $('#toast').hidden = true; go({ name: 'settings' }); };
  $('#add').onclick = () => { $('#toast').hidden = true; ui.find = { q: '', items: null, error: '', busy: false, scroll: 0 }; go({ name: 'search' }); };
  const change = set => () => { keepScroll(); set(); ui.q = ''; render(); };
  view.querySelectorAll('[data-tab]').forEach(b => { b.onclick = change(() => { ui.tab = b.dataset.tab; }); });
  view.querySelectorAll('[data-shelf]').forEach(b => { b.onclick = change(() => { ui.shelf = b.dataset.shelf; ui.genre = ui.country = ''; }); });
  if ($('#tools')) $('#tools').onclick = change(() => { ui.tools = !tools; });
  if (tools) {
    const dot = () => $('#tools').classList.toggle('on', narrowed());
    $('#filter').oninput = e => { ui.q = e.target.value; dot(); fillRows(); };
    $('#sort').onchange = e => { ui.sort[ui.tab] = e.target.value; dot(); fillRows(); $('.scroll').scrollTop = 0; };
    for (const k of ['genre', 'country']) $('#' + k).onchange = e => { ui[k] = e.target.value; dot(); fillFilters(); fillRows(); $('.scroll').scrollTop = 0; };
    fillFilters();
  }
}

/** Choices with the number of films; each list takes the other choice into account. */
function fillFilters() {
  if (!$('#genre')) return;
  const all = films.filter(f => f.status === ui.tab && shelfOf(f) === ui.shelf);
  const fill = (id, any, own, rest) => {
    const n = {};
    all.filter(rest).forEach(f => own(f).forEach(x => { n[x] = (n[x] || 0) + 1; }));
    if (ui[id] && !n[ui[id]]) n[ui[id]] = 0;
    $('#' + id).innerHTML = `<option value="">${any}</option>` + Object.keys(n).sort((a, b) => a.localeCompare(b, 'ru')).map(x => `<option value="${esc(x)}"${ui[id] === x ? ' selected' : ''}>${esc(x)} (${n[x]})</option>`).join('');
  };
  fill('genre', 'Все жанры', genresOf, f => !ui.country || countriesOf(f).includes(ui.country));
  fill('country', 'Все страны', countriesOf, f => !ui.genre || genresOf(f).includes(ui.genre));
}

function fillRows() {
  const all = films.filter(f => f.status === ui.tab && shelfOf(f) === ui.shelf);
  const series = ui.shelf === 'series';
  const q = ui.q.trim().toLowerCase();
  const text = f => [f.name, f.orig, f.year, f.note, ...f.genres].join(' ').toLowerCase();
  const shown = all.filter(f => (!q || text(f).includes(q)) && (!ui.genre || genresOf(f).includes(ui.genre)) && (!ui.country || countriesOf(f).includes(ui.country))).sort(SORTS[ui.sort[ui.tab]][1]);
  const empty = (h, p) => `<div class="empty"><h2>${h}</h2><p>${p}</p></div>`;
  const unknown = all.filter(f => (ui.genre && !f.genres.length) || (ui.country && !f.countries.length)).length;
  $('#narrowed').innerHTML = all.length && (ui.genre || ui.country) ? `<div class="narrowed"><p>${esc([ui.genre, ui.country].filter(Boolean).join(', ').replace(/^./, c => c.toUpperCase()))}: ${shown.length}${unknown ? `<span>Ещё не загружены жанр или страна: ${unknown}</span>` : ''}</p><button class="btn" id="reset">Сбросить</button></div>` : '';
  if ($('#reset')) $('#reset').onclick = () => { ui.genre = ui.country = ''; render(); };
  $('#rows').className = shown.length ? 'grid' : '';
  $('#rows').innerHTML = shown.length ? shown.map(cellHtml).join('')
    : all.length ? empty('Ничего не нашлось', ui.genre || ui.country ? 'С таким жанром и страной в этом списке ничего нет.' : 'В этом списке нет такого названия, жанра или комментария.')
    : ui.tab === 'want' ? empty('Здесь пока пусто', `Нажмите на лупу внизу, найдите ${series ? 'сериал' : 'фильм'} и добавьте его в список.`)
    : empty('Пока ничего не просмотрено', `Посмотрели ${series ? 'сериал' : 'фильм'}? Нажмите и подержите его постер в списке «Хочу».`);
  bindRows();
}

function bindRows(items) {
  view.querySelectorAll('[data-open]').forEach(b => {
    const id = Number(b.dataset.open);
    b.onclick = () => go({ name: 'film', id, film: items && items.find(f => f.id === id) });
    if (!items && ui.tab === 'want') onHold(b, () => { move(find(id), 'seen'); go({ name: 'film', id }); showRate(); });
  });
}

/** Scrolls the film page so that the marks are in sight. */
function showRate() {
  const s = $('#film-scroll'), rate = $('.rate');
  if (s && rate) s.scrollTop += rate.getBoundingClientRect().top - s.clientHeight * .42;
}

/** Press and hold; the tap that ends it does nothing more. */
function onHold(el, run) {
  let timer, x, y;
  const stop = () => clearTimeout(timer);
  el.onpointerdown = e => { x = e.clientX; y = e.clientY; stop(); timer = setTimeout(() => { swallowClick(); run(); }, 550); };
  el.onpointermove = e => { if (Math.hypot(e.clientX - x, e.clientY - y) > 10) stop(); };
  el.onpointerup = el.onpointercancel = el.onpointerleave = stop;
  el.oncontextmenu = e => e.preventDefault();
}
/** After a hold another screen is already under the finger: lifting it must not press anything there. */
function swallowClick() {
  const block = e => { e.stopPropagation(); e.preventDefault(); };
  document.addEventListener('click', block, true);
  const end = () => setTimeout(() => document.removeEventListener('click', block, true), 80);
  document.addEventListener('pointerup', end, { once: true, capture: true });
  document.addEventListener('pointercancel', end, { once: true, capture: true });
}

function move(f, status) {
  const old = { status: f.status, seenAt: f.seenAt };
  f.status = status;
  f.seenAt = status === 'seen' ? Date.now() : null;
  save();
  toast(status === 'seen' ? 'Перенесён в просмотренные' : 'Возвращён в «Хочу»', 'Отменить', () => { Object.assign(f, old); save(); render(); });
}

// ---------- Search ----------
let typing, searchNo = 0;
function searchPage() {
  view.innerHTML = `<div class="screen"><div class="scroll" id="found"></div><div class="veil"></div>
    <header class="bar back glass"><div class="bar-line"><button class="icon" id="back" aria-label="Назад">${ICON.back}</button>
    <input class="field" id="q" type="search" enterkeyhint="search" autocomplete="off" placeholder="Фильм или сериал" aria-label="Название фильма или сериала" value="${esc(ui.find.q)}"></div></header></div>`;
  $('#back').onclick = back;
  const input = $('#q');
  input.oninput = () => {
    ui.find.q = input.value;
    clearTimeout(typing);
    if (input.value.trim().length >= 3) typing = setTimeout(runSearch, 700);
  };
  input.onkeydown = e => { if (e.key === 'Enter') { input.blur(); runSearch(); } };
  fillFound();
  if (ui.find.items) $('.scroll').scrollTop = ui.find.scroll;
  else input.focus();
}

async function runSearch() {
  clearTimeout(typing);
  const s = ui.find, q = s.q.trim();
  if (!q || (s.last === q && !s.error)) return;
  const no = ++searchNo;
  s.last = q; s.busy = true; s.error = ''; s.site = false; s.check = false;
  fillFound();
  try {
    const items = await searchFilms(q);
    if (no !== searchNo) return;
    s.items = items;
  } catch (e) {
    if (no !== searchNo) return;
    s.items = null; s.error = e.message;
  }
  s.busy = false; s.scroll = 0;
  fillFound();
}

/** The same search on the KinoPoisk site: it finds rare and brand new titles. */
async function runSite(visible) {
  const s = ui.find, no = ++searchNo;
  Object.assign(s, { busy: true, error: '', check: false });
  fillFound();
  try {
    const items = await siteSearch(s.q.trim(), visible);
    await Promise.all(items.map(async f => Object.assign(f, await ratings(f.id))));
    if (no !== searchNo) return;
    Object.assign(s, { items, site: true });
  } catch (e) {
    if (no !== searchNo) return;
    Object.assign(s, { items: null, error: e.message, check: !!e.check, last: '' });
  }
  s.busy = false; s.scroll = 0;
  fillFound();
}

function fillFound() {
  const box = $('#found'), s = ui.find;
  if (!box) return;
  if (s.busy) box.innerHTML = '<div class="empty"><p>Ищу…</p></div>';
  else if (s.error) {
    box.innerHTML = `<div class="empty"><h2>Не получилось</h2><p>${esc(s.error)}</p><button class="btn" id="again">Повторить</button></div>`;
    $('#again').onclick = runSearch;
  } else if (s.items && !s.items.length) box.innerHTML = '<div class="empty"><h2>Ничего не найдено</h2><p>Попробуйте написать иначе или введите оригинальное название.</p></div>';
  else if (s.items) { box.innerHTML = s.items.map(rowHtml).join(''); box.scrollTop = 0; bindRows(s.items); }
  else box.innerHTML = '';
  if (s.items && !s.site && !s.busy && !s.error) {
    box.insertAdjacentHTML('beforeend', '<div class="stack" style="padding:16px 0"><button class="btn" id="site">Искать на КиноПоиске</button></div>');
    $('#site').onclick = () => runSite(false);
  }
  if (s.error && s.check) { $('#again').textContent = 'Открыть проверку'; $('#again').onclick = () => runSite(true); }
}

// ---------- Film page ----------
/** Portrait and name; without a portrait the initials stay visible. */
const personHtml = (p, role) => `<button class="person" data-person="${p.id}"><span class="face"><span>${esc(p.name.split(' ').map(w => w[0]).slice(0, 2).join(''))}</span>
  ${p.id > 0 || p.photo ? `<img src="${p.id > 0 ? `https://st.kp.yandex.net/images/actor_iphone/iphone360_${p.id}.jpg` : esc(p.photo)}" alt="" loading="lazy">` : ''}</span><span class="who">${esc(p.name)}</span>${role ? `<span class="role">${esc(role)}</span>` : ''}</button>`;

const stillUrl = (s, size) => `https://avatars.mds.yandex.net/get-kinopoisk-image/${s}/${size}`;

/** Stills over the whole screen: swipe sideways, tap or "back" to close. */
function showStills(stills, at) {
  closeStills();
  document.body.insertAdjacentHTML('beforeend', `<div id="viewer" role="dialog" aria-label="Кадры"><div class="slides">${stills.map(s => `<div><img src="${stillUrl(s, '1920x1080')}" alt="" loading="lazy"></div>`).join('')}</div>
    <p id="which"></p><button class="float glass" id="closeviewer" aria-label="Закрыть">${ICON.back}</button></div>`);
  const slides = $('#viewer .slides'), count = () => { $('#which').textContent = `${Math.round(slides.scrollLeft / slides.clientWidth) + 1} из ${stills.length}`; };
  slides.scrollLeft = at * slides.clientWidth;
  count();
  slides.onscroll = count;
  slides.onclick = closeStills;
  $('#closeviewer').onclick = closeStills;
}
function closeStills() {
  const open = $('#viewer');
  if (open) open.remove();
  return !!open;
}

/** Who played whom: read once; if nothing was found, again in a week. */
async function loadRoles(page) {
  const f = find(page.id) || page.film;
  if (!f || page.id < 0 || page.rolesAsked || page.check || job.running || top_() !== page) return;
  if (!(f.actors || []).some(p => !p.role) || (f.actors.some(p => p.role) && f.rolesAt) || Date.now() - (f.rolesAt || 0) < REFRESH_MS) return;
  page.rolesAsked = true;
  const r = await request('kpCast', page.id);
  let roles = null;
  try { roles = JSON.parse(r.body); } catch (e) { /* not read: next time */ }
  if (r.status !== 200 || !roles) return;
  const now = find(page.id) || page.film;
  if (!now) return;
  apply(page, { actors: now.actors.map(p => (typeof roles[p.id] === 'string' ? { ...p, role: roles[p.id] } : p)), rolesAt: Date.now() });
  redraw(page);
}

/** What the film's own page does not have; one page after another. */
async function loadMore(page) {
  await loadRoles(page);
  await loadStills(page);
}

/** Stills are read once; if there were none, the app looks again in a week. */
async function loadStills(page) {
  const f = find(page.id) || page.film;
  if (!f || page.id < 0 || page.stillsAsked || page.check || job.running || top_() !== page) return;
  if ((f.stills || []).length || Date.now() - (f.stillsAt || 0) < REFRESH_MS) return;
  page.stillsAsked = true;
  const r = await request('kpStills', page.id);
  let stills = null;
  try { stills = JSON.parse(r.body); } catch (e) { /* not read: next time */ }
  if (r.status !== 200 || !Array.isArray(stills)) return;
  apply(page, { stills, stillsAt: Date.now() });
  if (stills.length) redraw(page);
}

function filmPage(page) {
  const mine = find(page.id);
  const f = mine || page.film;
  if (!f) { back(); return; }
  const time = f.len ? (f.len >= 60 ? `${Math.floor(f.len / 60)} ч ${f.len % 60 ? f.len % 60 + ' мин' : ''}` : `${f.len} мин`) : '';
  const old = $('#film-scroll'), y = old && old.dataset.id === String(f.id) ? old.scrollTop : 0;
  const kept = $('.backdrop'), img = (src, cls) => (/^https:/.test(src) ? `<img class="${cls}" src="${esc(src)}" alt="">` : '');
  view.innerHTML = `<div class="screen film-screen">
    <div class="backdrop" data-id="${f.id}">${img(f.poster, 'blur')}${img(f.poster, 'sharp')}${img(f.big, 'sharp')}</div>
    <div class="scroll" id="film-scroll" data-id="${f.id}"><div class="gap"></div><article class="sheet glass">
      <div class="head"><h1>${esc(f.name)}</h1>
        ${f.orig ? `<p class="meta">${esc(f.orig)}</p>` : ''}
        <p class="meta">${esc([f.year, isSeries(f) ? 'сериал' : '', time.trim(), f.age].filter(Boolean).join(', '))}</p>
        ${f.genres.length ? `<p class="meta" style="margin-top:0">${esc(f.genres.join(', '))}</p>` : ''}
        ${f.countries.length ? `<p class="meta" style="margin-top:0">${esc(f.countries.join(', '))}</p>` : ''}
        ${f.id > 0 || f.imdb ? `<div class="scores">${f.id > 0 ? `<div>${score(f.kp)}<span>КиноПоиск</span></div>` : ''}<div>${score(f.imdb)}<span>IMDb</span></div></div>` : ''}</div>
      ${mine && mine.status === 'seen' ? `<section><h2>Моя оценка</h2><div class="rate">${Array.from({ length: 10 }, (_, i) => `<button data-rate="${i + 1}" aria-pressed="${mine.my === i + 1}">${i + 1}</button>`).join('')}</div></section>` : ''}
      <section>${f.blurb ? `<p class="blurb">${esc(f.blurb)}</p>` : ''}<p class="desc">${esc(page.busy && f.src !== 'kp' ? 'Загружаю описание…' : f.desc || 'Описания пока нет.')}</p>
        ${f.id < 0 ? `<p class="meta source">На КиноПоиске не найден, данные из ${f.src === 'enwiki' ? 'английской ' : ''}Википедии</p>` : f.src === 'wiki' && !page.busy ? '<p class="meta source">Описание из Википедии</p>' : ''}</section>
      ${page.check ? '<section class="stack"><p class="meta">КиноПоиск просит подтвердить, что вы не робот. После этого описание загрузится само.</p><button class="btn" id="check">Открыть проверку</button></section>' : ''}
      ${page.error ? `<p class="meta">${esc(page.error)}</p>` : ''}
      ${(f.directors || []).length || (f.actors || []).length ? `<section><h2>${[(f.directors || []).length ? 'Режиссёр' : '', (f.actors || []).length ? 'актёры' : ''].filter(Boolean).join(' и ').replace(/^./, c => c.toUpperCase())}</h2>
        <div class="people">${(f.directors || []).map(p => personHtml(p, 'режиссёр')).join('')}${(f.actors || []).map(p => personHtml(p, p.role || '')).join('')}</div></section>` : ''}
      ${(f.stills || []).length ? `<section><h2>Кадры</h2><div class="people">${f.stills.map((s, i) => `<button class="still" data-still="${i}" aria-label="Кадр ${i + 1}"><img src="${stillUrl(s, '600x900')}" alt="" loading="lazy"></button>`).join('')}</div></section>` : ''}
      ${mine ? `<section><h2>Комментарий</h2><textarea class="field" id="note" aria-label="Комментарий" placeholder="${mine.status === 'seen' ? 'Что понравилось или нет' : 'Например, кто посоветовал'}">${esc(mine.note)}</textarea></section>` : ''}
      <div class="stack">${f.id > 0 ? '<button class="btn" id="kp">Открыть на КиноПоиске</button>' : `${f.wiki ? '<button class="btn" id="wiki">Открыть в Википедии</button>' : ''}${f.tt ? '<button class="btn" id="imdb">Открыть на IMDb</button>' : ''}`}
      ${mine ? `<button class="btn" id="shelf">Переставить на полку «${SHELVES[isSeries(f) ? 'film' : 'series']}»</button>` : ''}</div>
    </article></div><div class="veil"></div>
    <button class="float glass" id="back" aria-label="Назад">${ICON.back}</button>
    ${mine ? `<button class="float glass" id="del" aria-label="Удалить из картотеки">${ICON.trash}</button>` : ''}
    <div class="dock">${!mine ? '<button class="btn" data-add="seen">Уже смотрел</button><button class="btn main" data-add="want">Хочу посмотреть</button>'
      : mine.status === 'want' ? `<button class="btn main" id="move">${ICON.check}Посмотрел</button>` : '<button class="btn" id="move">Вернуть в «Хочу»</button>'}</div></div>`;
  // The same poster stays in place when the page is drawn again, otherwise it would blink.
  if (kept && kept.dataset.id === String(f.id)) {
    if (f.big && kept.querySelectorAll('.sharp').length < 2) kept.insertAdjacentHTML('beforeend', img(f.big, 'sharp'));
    $('.backdrop').replaceWith(kept);
  }
  $('#film-scroll').scrollTop = y;
  $('#back').onclick = back;
  if ($('#check')) $('#check').onclick = () => { page.check = false; loadText(page, true); };
  view.querySelectorAll('[data-still]').forEach(b => { b.onclick = () => showStills(f.stills, Number(b.dataset.still)); });
  view.querySelectorAll('[data-person]').forEach(b => { b.onclick = () => Native.open(b.dataset.person > 0 ? `https://www.kinopoisk.ru/name/${b.dataset.person}/` : 'https://ru.wikipedia.org/w/index.php?search=' + encodeURIComponent(b.querySelector('.who').textContent)); });
  if ($('#wiki')) $('#wiki').onclick = () => Native.open(f.wiki);
  if ($('#imdb')) $('#imdb').onclick = () => Native.open(`https://www.imdb.com/title/${f.tt}/`);
  if ($('#kp')) $('#kp').onclick = () => Native.open(`https://www.kinopoisk.ru/film/${f.id}/`);
  view.querySelectorAll('[data-add]').forEach(b => {
    b.onclick = () => {
      const now = Date.now(), status = b.dataset.add;
      films.push(clean({ ...f, status, added: now, seenAt: status === 'seen' ? now : null, synced: page.fresh ? now : 0 }));
      save();
      ui.shelf = shelfOf(f); ui.tab = status; ui.q = ui.genre = ui.country = '';
      toast(`Добавлен: ${SHELVES[ui.shelf]}, «${status === 'seen' ? 'Просмотрено' : 'Хочу'}»`);
      render();
      if ($('#film-scroll')) $('#film-scroll').scrollTop = 0;
    };
  });
  if (mine) {
    $('#move').onclick = () => { move(mine, mine.status === 'want' ? 'seen' : 'want'); render(); if (mine.status === 'seen') showRate(); else $('#film-scroll').scrollTop = 0; };
    $('#shelf').onclick = () => {
      mine.shelf = isSeries(mine) ? 'film' : 'series';
      ui.shelf = mine.shelf; ui.q = ui.genre = ui.country = '';
      save();
      render();
      toast(`Теперь на полке «${SHELVES[mine.shelf]}»`);
    };
    $('#del').onclick = () => {
      films = films.filter(x => x !== mine);
      save();
      back();
      toast('Удалён из картотеки', 'Отменить', () => { if (!find(mine.id)) films.push(mine); save(); render(); });
    };
    // Saved while typing, so that nothing is lost if Android closes the app.
    let t;
    const store = () => { clearTimeout(t); if (mine.note !== $('#note').value) { mine.note = $('#note').value; save(); } };
    $('#note').oninput = () => { clearTimeout(t); const v = $('#note').value; t = setTimeout(() => { mine.note = v; save(); }, 400); };
    $('#note').onblur = store;
    view.querySelectorAll('[data-rate]').forEach(b => {
      b.onclick = () => {
        const n = Number(b.dataset.rate);
        mine.my = mine.my === n ? null : n;
        save();
        view.querySelectorAll('[data-rate]').forEach(x => x.setAttribute('aria-pressed', String(mine.my === Number(x.dataset.rate))));
      };
    });
  }
  if (!page.asked && !(mine && mine.kpVer >= KP_VERSION && Date.now() - mine.synced < REFRESH_MS)) { page.asked = true; refresh(page); }
  else if (!page.asked && !page.more) { page.more = true; loadMore(page); }
  if (f.id > 0 && !f.big && !page.bigAsked) { page.bigAsked = true; loadPoster(page); }
}

async function loadPoster(page) {
  const r = await request('bigPoster', page.id);
  if (r.status === 200) { apply(page, { big: r.body }); redraw(page); }
}

/** The search answer is short, so the full data is loaded when a film is opened. */
async function refresh(page) {
  page.busy = true;
  try {
    const full = await loadFilm(find(page.id) || page.film);
    page.wiki = full.page;
    page.en = full.en;
    page.fresh = true;
    apply(page, full);
    if (find(page.id)) { find(page.id).synced = Date.now(); save(); }
  } catch (e) { page.error = 'Свежие данные не загрузились. ' + e.message; }
  redraw(page);
  await loadText(page, false);
}

/** Copies loaded data to the opened film and, if it has been saved by now, to the saved one. */
function apply(page, data) {
  for (const f of new Set([find(page.id), page.film])) {
    if (!f) continue;
    for (const [k, v] of Object.entries(data)) {
      if (k === 'id' || k === 'votes' || k === 'page' || k === 'ru' || k === 'en' || v == null || v === '' || v.length === 0 || (k === 'name' && v === 'Без названия')) continue;
      if (k === 'desc' && f.src && !data.src) continue; // a one-line description never replaces a real one
      if ((k === 'genres' || k === 'countries') && f.kpData && !data.kpData) continue; // KinoPoisk's own lists stay
      // A newly read list of actors keeps the roles that are already known.
      f[k] = k === 'actors' ? v.map(p => { const old = (f.actors || []).find(x => x.id === p.id); return old && old.role && !p.role ? { ...p, role: old.role } : p; }) : v;
    }
  }
  if (find(page.id)) save();
}

/** Description from the film's own page on KinoPoisk; Wikipedia if that does not work out. */
async function loadText(page, visible) {
  if (page.id < 0) return loadWiki(page);
  page.busy = true;
  if (visible) redraw(page);
  const r = await request('kpText', page.id, visible);
  let data = {};
  if (r.status === 200) {
    try { data = JSON.parse(r.body); } catch (e) { /* treated as no description */ }
    apply(page, { ...data, kpData: true, kpVer: data.desc ? KP_VERSION : 0, ...(data.desc ? { src: 'kp' } : {}) });
  }
  if (!data.desc) {
    page.check = r.status === 409;
    const f = find(page.id) || page.film;
    if (f.src !== 'kp' && page.wiki) {
      const desc = await fromWikipedia(page.wiki).catch(() => '');
      if (desc) apply(page, { desc, src: 'wiki' });
    }
  }
  page.busy = false;
  redraw(page);
  loadMore(page);
}

/** The same for a film that KinoPoisk does not have. Then the site is asked again: the film may have appeared there. */
async function loadWiki(page) {
  let desc = page.wiki ? await fromWikipedia(page.wiki).catch(() => '') : '', src = 'wiki';
  if (!desc && page.en) { desc = await fromWikipedia(page.en, 'en').catch(() => ''); src = 'enwiki'; }
  if (desc) apply(page, { desc, src, kpVer: KP_VERSION });
  page.busy = false;
  redraw(page);
  if (job.running || top_() !== page) return; // the site answers one question at a time
  const f = find(page.id) || page.film, was = page.id;
  const kp = await findOnSite({ name: f.name, orig: f.orig, year: f.year, series: isSeries(f) }, false).catch(() => null);
  if (!kp || find(kp.id)) return;
  for (const x of new Set([find(was), page.film])) {
    if (x) Object.assign(x, { id: kp.id, poster: kp.poster, big: '', src: '', kpVer: 0, wiki: '', tt: '', directors: [], actors: [] });
  }
  page.id = kp.id;
  if (find(page.id)) save();
  await refresh(page);
}

function redraw(page) {
  if (top_() !== page) return;
  const note = $('#note');
  if (note && document.activeElement === note) { // do not disturb typing; the delay lets a tap on another button go through first
    note.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== $('#note')) redraw(page); }, 400), { once: true });
    return;
  }
  if (note && find(page.id)) find(page.id).note = note.value;
  render();
}

// ---------- Page of the list being loaded ----------
function titlesPage() {
  view.innerHTML = `<div class="screen"><div class="scroll" id="titles"></div><div class="veil"></div>
    <header class="bar back glass"><div class="bar-line"><button class="icon" id="back" aria-label="Назад">${ICON.back}</button><h1>Загрузка списка</h1></div></header></div>`;
  $('#back').onclick = back;
  drawTitles();
}
function drawTitles() {
  const box = $('#titles');
  if (!box) return;
  const left = job.missed.length, rest = job.rest.length;
  box.innerHTML = `<div class="settings"><section><h2>${job.running ? `Ищу: ${job.done} из ${job.total}` : rest ? 'Остановилось' : 'Готово'}</h2>
      ${job.running ? `<progress max="${job.total}" value="${job.done}"></progress><p>Не закрывайте приложение. Если остановится, загрузите тот же файл ещё раз: добавленное не повторится.</p>` : ''}
      <p class="status">Добавлено: ${job.added}</p>${!job.running && rest ? `<p class="status">Осталось проверить: ${rest}</p>` : ''}
      ${job.error ? `<p class="status">${esc(job.error)}</p>` : ''}${job.check ? '<p class="status">КиноПоиск просит подтвердить, что вы не робот. Пройдите проверку, и поиск продолжится.</p>' : ''}
      ${!job.running && left + rest ? `<button class="btn main" id="retry">${job.check ? 'Открыть проверку' : rest ? 'Продолжить' : 'Поискать ещё раз'}</button>` : ''}</section>
    ${!job.running && left && !rest ? `<section><h2>Не найдено: ${left}</h2><p>Нажмите на название, чтобы найти вручную.</p>${job.missed.map((t, i) => `<button class="btn" data-miss="${i}">${esc(t.name)}, ${t.year}</button>`).join('')}</section>` : ''}</div>`;
  if ($('#retry')) $('#retry').onclick = () => runTitles([...job.rest, ...job.missed], job.check);
  box.querySelectorAll('[data-miss]').forEach(b => {
    b.onclick = () => { ui.find = { q: job.missed[b.dataset.miss].name, items: null, error: '', busy: false, scroll: 0 }; go({ name: 'search' }); runSearch(); };
  });
}

// ---------- Settings ----------
const update = { text: '', url: '', busy: false };
function settingsPage() {
  const has = Native.hasKey();
  view.innerHTML = `<div class="screen"><div class="scroll"><div class="settings">
      <section><h2>Копия картотеки</h2><p>Файл со всеми фильмами, оценками и комментариями. Пригодится при смене телефона. Список названий загружается этой же кнопкой.</p>
        <div class="pair"><button class="btn" id="export">Сохранить</button><button class="btn" id="import">Загрузить</button></div></section>
      <section><h2>Обновление</h2><p>Установлена версия ${esc(Native.version())}</p><p class="status" id="upstatus" role="status">${esc(update.text)}</p>
        <button class="btn${update.url ? ' main' : ''}" id="update"${update.busy ? ' disabled' : ''}>${update.url ? 'Скачать и установить' : 'Проверить обновления'}</button></section>
      <section><h2>Редкие фильмы</h2><p>${has ? 'Ключ сохранён, фильмы ищутся в базе КиноПоиска. Лимит — 500 запросов в сутки.' : 'Необязательно. Если что-то не находится, поможет бесплатный ключ с сайта kinopoiskapiunofficial.tech: с ним поиск идёт по всей базе КиноПоиска.'}</p>
        ${has ? '<button class="btn" id="delkey">Убрать ключ</button>' : `<button class="btn" id="site">Открыть сайт</button>
        <input class="field" id="key" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Ключ" placeholder="Вставьте ключ">
        <button class="btn" id="savekey">Проверить и сохранить</button><p class="status" id="keystatus" role="status"></p>`}</section>
    </div></div><div class="veil"></div>
    <header class="bar back glass"><div class="bar-line"><button class="icon" id="back" aria-label="Назад">${ICON.back}</button><h1>Настройки</h1></div></header></div>`;
  $('#back').onclick = back;
  if ($('#site')) $('#site').onclick = () => Native.open('https://kinopoiskapiunofficial.tech/');
  if (has) $('#delkey').onclick = () => { Native.setKey(''); render(); };
  else $('#savekey').onclick = saveKey;
  $('#export').onclick = async () => {
    const r = await request('exportFile', JSON.stringify({ version: 1, films }, null, 1));
    if (r.status === 200) toast('Копия сохранена'); else if (r.status) toast('Не удалось сохранить файл');
  };
  $('#import').onclick = importFile;
  $('#update').onclick = () => (update.url ? installUpdate() : checkUpdate(true));
}

async function saveKey() {
  const key = $('#key').value.trim(), out = $('#keystatus'), btn = $('#savekey');
  if (!key) { out.textContent = 'Сначала вставьте ключ.'; return; }
  btn.disabled = true; out.textContent = 'Проверяю…';
  const r = await request('checkKey', key);
  btn.disabled = false;
  if (r.status === 200 || r.status === 402 || r.status === 429) {
    Native.setKey(key);
    toast(r.status === 402 ? 'Ключ сохранён, но на сегодня его запросы закончились' : 'Ключ работает');
    if (top_().name === 'settings') render();
  } else out.textContent = r.status === 401 || r.status === 403 ? 'Сервер не принял этот ключ. Проверьте, что он скопирован целиком.' : ERRORS[r.status] || `Сервер ответил ошибкой ${r.status}. Попробуйте позже.`;
}

async function importFile() {
  const r = await request('importFile');
  if (!r.status) return;
  let list;
  try {
    const titles = JSON.parse(r.body).titles;
    if (Array.isArray(titles)) {
      if (job.running) toast('Предыдущий список ещё загружается'); else startTitles(titles);
      return;
    }
  } catch (e) { /* not a list of titles */ }
  try { list = JSON.parse(r.body).films.map(clean).filter(Boolean); } catch (e) { toast('Это не файл Кинополки'); return; }
  const before = films;
  const fresh = [], ids = new Set(films.map(f => f.id));
  for (const f of list) if (!ids.has(f.id)) { ids.add(f.id); fresh.push(f); }
  films = films.concat(fresh);
  save();
  toast(fresh.length ? `Добавлено фильмов: ${fresh.length}` : 'Все фильмы из файла уже есть', fresh.length ? 'Отменить' : '', () => { films = before; save(); render(); });
}

const showUpdate = () => { if (top_().name === 'settings') { const y = $('.scroll').scrollTop, key = $('#key') && $('#key').value; render(); $('.scroll').scrollTop = y; if (key) $('#key').value = key; } };
async function checkUpdate(byHand) {
  update.busy = true; update.text = 'Проверяю…';
  if (byHand) showUpdate();
  const r = await request('releases');
  update.busy = false; update.url = '';
  if (r.status === 404) update.text = 'Новых версий пока нет.';
  else if (r.status !== 200) update.text = 'Не удалось проверить. Попробуйте позже.';
  else {
    let newer = [];
    try {
      newer = JSON.parse(r.body).filter(x => !x.draft && !x.prerelease).map(x => ({
        code: Number(String(x.tag_name).split('.').pop()), name: x.name || x.tag_name, notes: (x.body || '').trim(),
        url: ((x.assets || []).find(a => a.name.endsWith('.apk')) || {}).browser_download_url,
      })).filter(x => x.code > Native.versionCode() && x.url).sort((a, b) => b.code - a.code);
    } catch (e) { /* treated as no updates */ }
    if (newer.length) { update.url = newer[0].url; update.text = newer.map(x => [x.name, x.notes].filter(Boolean).join('\n')).join('\n\n'); }
    else update.text = 'У вас последняя версия.';
  }
  if (!byHand) { if (update.url) toast('Вышла новая версия', 'Открыть', () => go({ name: 'settings' })); else update.text = ''; }
  if (byHand || update.url) showUpdate();
}
async function installUpdate() {
  update.busy = true; const url = update.url, notes = update.text;
  update.text = 'Скачиваю…'; showUpdate();
  const r = await request('install', url);
  update.busy = false; update.text = r.status === 200 ? notes : 'Не удалось скачать. Попробуйте ещё раз.';
  showUpdate();
}
window.onProgress = p => { const s = $('#upstatus'); if (s && update.busy) s.textContent = `Скачиваю… ${p}%`; };

render();
if (loadFailed) toast('Файл картотеки повреждён, его копия сохранена отдельно');
checkUpdate(false);
setTimeout(fillGenres, 4000);

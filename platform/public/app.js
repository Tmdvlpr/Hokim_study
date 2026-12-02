'use strict';
// Страница участника: регистрация и вход, урок вслед за ведущим, результаты, материалы.

const root = document.getElementById('app');
const ONCE_TYPES = ['judge', 'quiz', 'pipeline'];
let state = null; // последний ответ /api/state
let tab = 'lesson'; // lesson | results | materials
let authShown = false;
let tabSig = '';

const tabbar = h('nav', { class: 'tabbar', hidden: true });
document.body.append(tabbar);

const toTop = () => window.scrollTo(0, 0);
const typing = () => root.contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
const liveStep = () => (state && state.live.index >= 0 ? state.steps[state.live.index] : null);
const needsOnce = (s) => ONCE_TYPES.includes(s.type) || (s.type === 'number' && s.autoMax > 0);

// ---------- Лендинг для телефона ----------
// Платформа рассчитана на компьютер. С телефона показываем страницу-подсказку вместо кабинета.

const isPhone = () => /iPhone|iPod|Windows Phone|Android.*Mobile/i.test(navigator.userAgent) || window.innerWidth < 700;
let phoneOk = false;
try { phoneOk = sessionStorage.getItem('phoneOk') === '1'; } catch { /* хранилище недоступно */ }
let landingShown = false;

function renderLanding() {
  landingShown = true;
  tabbar.hidden = true;
  const address = location.host;
  const note = h('p', { class: 'okmsg' });
  const copy = async () => {
    try { await navigator.clipboard.writeText(location.origin); note.textContent = 'Адрес скопирован. Вставьте его в браузер на компьютере.'; }
    catch { note.textContent = 'Скопируйте адрес вручную и откройте его на компьютере.'; }
  };
  root.replaceChildren(h('div', { class: 'landing' },
    h('p', { class: 'eyebrow' }, 'Основы ИИ для советников хокимов по цифровизации и искусственному интеллекту'),
    h('h1', {}, 'Откройте на компьютере'),
    h('p', { class: 'lead' }, 'Занятия семинара проходят на компьютере или ноутбуке: на телефоне опыты и задания неудобны.'),
    h('div', { class: 'card' },
      h('p', { class: 'muted' }, 'Адрес для компьютера'),
      h('p', { class: 'bigurl' }, address),
      h('button', { class: 'btn primary', onclick: copy }, 'Скопировать адрес'),
      note),
    h('ol', { class: 'b-list' },
      h('li', {}, 'Откройте этот адрес в браузере на компьютере.'),
      h('li', {}, 'Зарегистрируйтесь: ФИО, район, логин и пароль. Код семинара покажет ведущий.'),
      h('li', {}, 'Дальше экран пойдёт вслед за ведущим.')),
    h('p', { class: 'muted', style: 'margin-top:28px' },
      h('button', { class: 'link', onclick: () => {
        phoneOk = true;
        try { sessionStorage.setItem('phoneOk', '1'); } catch { /* хранилище недоступно */ }
        landingShown = false; authShown = false; tick();
      } }, 'Всё равно продолжить на телефоне'))));
}

// ---------- Опрос состояния ----------

let viewStep = null; // слайд, который участник листает сам; null — идёт за ведущим
let viewDay = null; // день, открытый участником; null — день, который ведёт ведущий
const feedLessons = new Set(); // блоки, для которых в ленте уже есть заголовок
let feedBox = null; // контейнер ленты шагов
let topWrap = null;
let pickWrap = null;
let jumpBtn = null;
let feedFor = null; // для какого блока построена лента; '' — занятие не началось
let lastLiveId = null;
let refreshing = false;
const feedItems = new Map(); // id шага → { el, sig }
const rebuildIds = new Set(); // шаги, которые надо перестроить принудительно (после сохранения ответа)
const savedIds = new Set(); // шаги, у которых надо показать «Ответ сохранён»

async function tick() {
  if (isPhone() && !phoneOk) { if (!landingShown) renderLanding(); return; }
  let s;
  try { s = await api('GET', '/api/state'); } catch { document.body.classList.add('offline'); return; }
  document.body.classList.remove('offline');
  if (!s.me) {
    state = null; feedFor = null; feedBox = null; feedItems.clear(); tabbar.hidden = true;
    if (!authShown) renderAuth(s);
    return;
  }
  authShown = false;
  state = s;
  drawTabbar();
  if (tab === 'lesson') return refreshFeed();
  const sig = JSON.stringify([tab, s.steps.map((x) => [x.id, x.status, x.answered, x.auto, x.quality]), s.materials.map((m) => m.open)]);
  if (sig !== tabSig && !typing()) { tabSig = sig; renderTab(); }
}

// ---------- Лента блока ----------
// Участник видит блок как конспект: объяснения остаются на странице, а когда ведущий доходит до задания,
// оно появляется ниже в той же ленте. Страница сама прокручивается к тому, что сейчас на экране у ведущего.

const dayOfLesson = (id) => { const l = state.lessons.find((x) => x.id === id); return l ? l.day : 1; };

function shownDay() {
  const ls = liveStep();
  if (viewDay && state.steps.some((x) => x.visible && dayOfLesson(x.lessonId) === viewDay)) return viewDay;
  viewDay = null;
  return ls ? dayOfLesson(ls.lessonId) : null;
}

// Подпись шага. Пока она не изменилась, элемент не перерисовывается и введённое в нём не пропадает.
function stepSig(meta) {
  const live = state.live;
  const isLive = meta.index === live.index;
  if (meta.kind === 'info') return isLive ? `info:L:${live.frag}` : 'info';
  return `task:${meta.status}:${meta.answered}:${meta.auto}:${meta.quality}${isLive ? ':L' : ''}`;
}

const nearViewport = (el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < window.innerHeight * 1.2; };

async function refreshFeed() {
  if (refreshing) return;
  const ls = liveStep();
  if (!ls) { // занятие ещё не началось
    if (feedFor !== '') { feedFor = ''; feedBox = null; feedItems.clear(); renderWaiting(); }
    return;
  }
  const day = shownDay();
  const lessonId = 'day' + day;
  const metas = state.steps.filter((x) => x.visible && dayOfLesson(x.lessonId) === day);
  const changed = feedFor !== lessonId || !feedBox || rebuildIds.size > 0
    || metas.some((m) => !feedItems.has(m.id) || feedItems.get(m.id).sig !== stepSig(m));
  if (!changed) { syncJump(); return; }
  if (typing() && feedFor === lessonId && rebuildIds.size === 0) return; // не мешаем набирать ответ
  refreshing = true;
  try {
    buildFeed(await api('GET', '/api/feed-day/' + day), metas, ls);
  } catch { /* связь вернётся на следующем шаге опроса */ } finally { refreshing = false; }
}

// Слайды: на экране один шаг. По умолчанию это шаг ведущего; кнопками можно листать пройденное.
function slideIds() { return [...feedItems.keys()]; }
function currentSlide() {
  const ids = slideIds();
  if (viewStep && feedItems.has(viewStep)) return viewStep;
  return feedFor === 'day' + dayOfLesson(liveStep().lessonId) && lastLiveId && feedItems.has(lastLiveId) ? lastLiveId : ids[0];
}
function applyView() {
  const cur = currentSlide();
  for (const [id, rec] of feedItems) rec.el.hidden = id !== cur;
  for (const hd of feedBox.querySelectorAll('.lesson-head')) hd.hidden = true;
}
function goSlide(id) { viewStep = id === lastLiveId && feedFor === 'day' + dayOfLesson(liveStep().lessonId) ? null : id; applyView(); pickWrap.replaceChildren(lessonPicker(Number(feedFor.slice(3)))); syncJump(); toTop(); }

function lessonPicker(day) {
  const live = liveStep();
  const liveDay = dayOfLesson(live.lessonId);
  const days = [...new Set(state.steps.filter((x) => x.visible).map((x) => dayOfLesson(x.lessonId)))];
  const sel = h('select', {}, days.map((d) => h('option', { value: String(d) }, 'День ' + d)));
  sel.value = String(day);
  sel.addEventListener('change', () => { viewDay = Number(sel.value) === liveDay ? null : Number(sel.value); viewStep = null; feedFor = null; refreshFeed(); });
  const ids = slideIds();
  const cur = currentSlide();
  const i = ids.indexOf(cur);
  const toc = state.lessons
    .filter((l) => l.day === day && state.steps.some((x) => x.visible && x.lessonId === l.id))
    .map((l) => { const first = state.steps.find((x) => x.visible && x.lessonId === l.id); return h('button', { class: 'link', onclick: () => goSlide(first.id) }, l.title); });
  return h('div', { class: 'picker' },
    h('label', {}, 'День', sel),
    h('button', { class: 'btn', disabled: i <= 0, onclick: () => goSlide(ids[i - 1]) }, '← Назад'),
    h('span', { class: 'muted' }, `Слайд ${i + 1} из ${ids.length}`),
    h('button', { class: 'btn', disabled: i < 0 || i >= ids.length - 1, onclick: () => goSlide(ids[i + 1]) }, 'Вперёд →'),
    day === liveDay && cur === lastLiveId
      ? h('span', { class: 'muted' }, 'Идёт вслед за ведущим')
      : h('button', { class: 'btn primary', onclick: () => { if (day !== liveDay) { viewDay = null; viewStep = null; feedFor = null; refreshFeed(); } else goSlide(lastLiveId); } }, 'К слайду ведущего'),
    h('a', { href: `/materials/day${day}-notes`, target: '_blank', rel: 'noopener' }, 'Печатная версия конспекта'),
    ...(toc.length > 1 ? [h('div', { class: 'toc' }, h('span', { class: 'muted' }, 'Темы:'), ...toc)] : []));
}

function stepEl(item, meta) {
  const isLive = meta.index === state.live.index;
  const wrap = h('section', { class: `fstep ${meta.kind === 'task' ? 'task' : 'info'}${isLive ? ' live' : ''}`, id: 's-' + meta.id });
  if (meta.kind === 'info') {
    if (!item.step.slide) wrap.append(h('h2', {}, item.step.title));
    wrap.append(infoView(item.step, isLive ? state.live.frag : null));
  } else {
    const wasSaved = savedIds.has(meta.id);
    savedIds.delete(meta.id);
    wrap.append(taskPage(item, { saved: wasSaved }));
  }
  return wrap;
}

function buildFeed(feed, metas, ls) {
  const lessonId = 'day' + feed.day;
  const first = feedFor !== lessonId || !feedBox;
  const oldLive = lastLiveId && feedItems.get(lastLiveId) ? feedItems.get(lastLiveId).el : null;
    if (first) {
    feedItems.clear();
    feedLessons.clear();
    feedFor = lessonId;
    feedBox = h('div', { class: 'feed' });
    topWrap = h('div', {});
    pickWrap = h('div', {});
    jumpBtn = h('button', { class: 'jump', hidden: true, onclick: () => scrollToLive(true) }, '↓ К шагу ведущего');
    root.replaceChildren(topWrap, pickWrap, feedBox, jumpBtn);
  }
  topWrap.replaceChildren(...topbar(ls));
  const titleOf = new Map(feed.lessons.map((l) => [l.id, l.title]));
  const byId = new Map(metas.map((m) => [m.id, m]));
  for (const item of feed.steps) {
    const meta = byId.get(item.id);
    if (!meta) continue;
    const sig = stepSig(meta);
    const old = feedItems.get(item.id);
    if (old && old.sig === sig && !rebuildIds.has(item.id)) continue;
    const el = stepEl(item, meta);
    if (old) old.el.replaceWith(el);
    else {
      if (!feedLessons.has(item.lessonId)) {
        feedLessons.add(item.lessonId);
        feedBox.append(h('h1', { class: 'lesson-head', id: 'l-' + item.lessonId }, titleOf.get(item.lessonId) || ''));
      }
      feedBox.append(el);
    }
    feedItems.set(item.id, { el, sig });
  }
  rebuildIds.clear();
  const liveMoved = lastLiveId !== ls.id;
  lastLiveId = ls.id;
  if (liveMoved && viewStep && !feedItems.has(viewStep)) viewStep = null;
  applyView();
  pickWrap.replaceChildren(lessonPicker(feed.day));
  if (first || (liveMoved && !viewStep)) toTop();
  syncJump();
}

function scrollToLive() { if (lastLiveId) goSlide(lastLiveId); }

// Кнопка «К шагу ведущего» появляется, когда шаг ведущего ушёл за пределы экрана.
function syncJump() { if (jumpBtn) jumpBtn.hidden = true; }
window.addEventListener('scroll', () => { if (tab === 'lesson') syncJump(); }, { passive: true });

// ---------- Показ шагов ----------

function renderWaiting() {
  root.replaceChildren(
    ...topbar(null),
    h('div', { class: 'waiting' }, h('p', { class: 'eyebrow' }, state.title), h('h1', {}, 'Занятие скоро начнётся'),
      h('p', { class: 'lead muted' }, 'Ведущий откроет первый шаг, и он появится здесь сам.')));
}

function topbar(step) {
  const total = state.steps.length;
  const pos = step ? step.index + 1 : 0;
  return [
    h('div', { class: 'topbar' },
      h('span', { class: 'brand' }, 'Основы ИИ'),
      h('span', { class: 'where' }, step ? (() => {
        const l = state.lessons.find((x) => x.id === step.lessonId);
        return `День ${l.day} · ${l.title} · шаг ${pos} из ${total}`;
      })() : '')),
    h('div', { class: 'progress' }, h('i', { style: `width:${total ? (pos / total) * 100 : 0}%` })),
  ];
}

// ---------- Задание ----------

function taskPage(d, opts) {
  const s = d.step;
  const hd = taskHeading(s);
  return h('div', {},
    h('p', { class: 'eyebrow' }, TYPE_LABEL[s.type]),
    h('h1', {}, hd.title),
    hd.leads.map((t) => h('p', { class: 'lead' }, t)),
    rulesView(s),
    d.status === 'closed' ? (retaking.has(s.id) ? retakeView(d) : closedView(d)) : openView(d, opts));
}

// Пройти задание заново: участник сам исправляет баллы, в зачёт идёт лучший результат.
const retaking = new Set();

function retakeButton(d) {
  if (!d.canRetake) return null;
  return h('div', { class: 'retake' },
    h('p', { class: 'muted' }, 'Можно пройти заново: в зачёт пойдёт лучший результат, ниже он не станет.'),
    h('button', { class: 'btn', onclick: () => { retaking.add(d.step.id); rebuildIds.add(d.step.id); refreshFeed(); } },
      d.answer ? 'Пройти заново' : 'Пройти сейчас'));
}

function retakeView(d) {
  return h('div', {},
    h('p', { class: 'okmsg' }, 'Новая попытка. В зачёт пойдёт лучший результат.'),
    inputView({ ...d, answer: null }, { retake: true }),
    h('button', { class: 'btn', onclick: () => { retaking.delete(d.step.id); rebuildIds.add(d.step.id); refreshFeed(); } }, 'Отмена'));
}

function openView(d, opts) {
  const s = d.step;
  const a = d.answer;
  if (a && needsOnce(s)) return h('p', { class: 'okmsg' }, 'Ответ принят. Разбор появится, когда ведущий закроет задание.');
  return inputView(d, opts);
}

function qualityView(s, a) {
  if (!s.rubric) return null;
  if (!a.quality) return h('p', { class: 'muted' }, 'Оценка ведущего по критериям ещё не поставлена.');
  const sum = Object.values(a.quality).reduce((x, y) => x + y, 0);
  return h('div', {},
    h('h3', { class: 'b-h' }, `Оценка ведущего: ${sum} из ${s.rubric.reduce((x, r) => x + r.max, 0)}`),
    h('table', { class: 'tbl detail' }, h('tbody', {}, s.rubric.map((r) => h('tr', {},
      h('td', {}, ''), h('td', {}, r.label), h('td', { class: 'num' }, `${a.quality[r.id]} из ${r.max}`))))),
    a.comment ? h('p', { class: 'why' }, a.comment) : null);
}

function closedView(d) {
  const s = d.step;
  const a = d.answer;
  const out = [];
  if (!a) out.push(h('p', { class: 'muted' }, 'Задание закрыто. Вы на него не ответили.'));
  if (a && s.autoMax > 0) {
    out.push(h('p', { class: 'score' }, a.attempts > 1 ? 'Лучший результат: ' : 'Баллы платформы: ', h('b', {}, a.auto), ` из ${s.autoMax}`), detailView(a.detail));
    if (a.history && a.history.length > 1) {
      const best = Math.max(...a.history.map((x) => x.score || 0));
      out.push(h('div', { class: 'history' }, h('p', { class: 'muted' }, `История попыток (${a.history.length}):`),
        ...a.history.map((x) => h('div', { class: 'hrow' },
          h('span', {}, `Попытка ${x.n}`),
          h('span', { class: 'hbar' }, h('i', { style: `width:${Math.round(100 * (x.score || 0) / s.autoMax)}%` })),
          h('span', { class: x.score === best ? 'hbest' : '' }, `${x.score} из ${s.autoMax}`)))));
    } else if (a.attempts > 1) out.push(h('p', { class: 'muted' }, `Попыток: ${a.attempts}. Первая попытка: ${a.firstScore} из ${s.autoMax}.`));
    else if (a.retaken) out.push(h('p', { class: 'muted' }, 'Пройдено после занятия.'));
  }
  out.push(retakeButton(d));
  if (a && s.type === 'form') out.push(h('h3', { class: 'b-h' }, 'Ваша работа'), formReadonly(s, a.payload));
  if (a) out.push(qualityView(s, a));
  if (s.type !== 'form') out.push(resultsView(s, d.results, a ? a.payload : null));
  else if (s.reveal) out.push(h('p', { class: 'reveal' }, s.reveal));
  return out;
}

function optionButtons(options, picked, key) {
  const wrap = h('div', { class: 'opts' });
  const draw = () => wrap.replaceChildren(...options.map((o, i) =>
    h('button', { class: 'opt' + (picked[key] === i ? ' sel' : ''), onclick: () => { picked[key] = i; draw(); } }, o)));
  draw();
  return wrap;
}

// Несколько вариантов сразу: picked — множество отмеченных номеров.
function multiButtons(options, picked) {
  const wrap = h('div', { class: 'opts' });
  const draw = () => wrap.replaceChildren(...options.map((o, i) =>
    h('button', {
      class: 'opt' + (picked.has(i) ? ' sel' : ''),
      onclick: () => { if (picked.has(i)) picked.delete(i); else picked.add(i); draw(); },
    }, (picked.has(i) ? '✓ ' : '☐ ') + o)));
  draw();
  return wrap;
}

function pills(options, picked, key) {
  const wrap = h('div', { class: 'pills' });
  const draw = () => wrap.replaceChildren(...options.map((o) =>
    h('button', { class: 'pill' + (picked[key] === o.id ? ' sel' : ''), onclick: () => { picked[key] = o.id; draw(); } }, o.title)));
  draw();
  return wrap;
}

function control(f, value) {
  let el;
  if (f.type === 'select') el = h('select', {}, h('option', { value: '' }, 'Выберите'), f.options.map((o) => h('option', { value: o }, o)));
  else if (f.type === 'textarea') el = h('textarea', { rows: 4, maxlength: f.maxLength || 1500, placeholder: f.placeholder });
  else el = h('input', { type: 'text', maxlength: f.maxLength || 200, placeholder: f.placeholder });
  el.value = value || '';
  return el;
}

function formInput(s, prev) {
  const nodes = [];
  const fieldEls = {};
  const rowEls = [];
  if (s.warn) nodes.push(h('p', { class: 'b-warn' }, s.warn));
  if (s.examples) nodes.push(h('p', { class: 'muted' }, 'Подойдут, например:'), h('ul', { class: 'muted' }, s.examples.map((x) => h('li', {}, x))));
  if (s.rows) {
    const box = h('div', {});
    const more = h('button', { class: 'btn' }, '+ Добавить строку');
    const addRow = (values) => {
      const els = {};
      rowEls.push(els);
      box.append(h('div', { class: 'q' },
        h('p', { class: 'qn' }, `${s.rows.title} ${rowEls.length}`),
        s.rows.fields.map((f) => h('label', {}, f.label, (els[f.id] = control(f, values && values[f.id]))))));
      more.hidden = rowEls.length >= s.rows.max;
    };
    more.addEventListener('click', () => addRow());
    const start = prev ? prev.rows : [];
    for (let i = 0; i < Math.max(s.rows.min, start.length); i++) addRow(start[i]);
    nodes.push(box, more);
  }
  for (const f of s.fields || []) {
    nodes.push(h('label', {}, f.label + (f.required ? '' : ' (необязательно)'), (fieldEls[f.id] = control(f, prev && prev.fields[f.id]))));
  }
  const values = (els) => Object.fromEntries(Object.entries(els).map(([k, el]) => [k, el.value]));
  return { nodes, collect: () => ({ fields: values(fieldEls), rows: rowEls.map(values) }) };
}

// «Учитель модели»: участник выбирает примеры, модель обучается и разбирает проверочные тексты.
function teacherWidget(s, prev) {
  const picked = new Set(prev ? prev.picked : []);
  const ids = s.labels.map((l) => l.id);
  const count = h('p', { class: 'muted' });
  const out = h('div', {});
  const refresh = () => { count.textContent = `Выбрано примеров: ${picked.size} из ${s.pool.length}`; };
  const rows = s.pool.map((e) => {
    const box = h('input', { type: 'checkbox' });
    box.checked = picked.has(e.id);
    box.addEventListener('change', () => { if (box.checked) picked.add(e.id); else picked.delete(e.id); refresh(); });
    return h('label', { class: 'ex' }, box, h('span', {}, e.text),
      h('span', { class: 'lab ' + (e.label === ids[0] ? 'a' : 'b') }, titleOf(s.labels, e.label)));
  });
  const run = h('button', { class: 'btn primary', onclick: () => {
    if (!picked.size) { out.replaceChildren(h('p', { class: 'err' }, 'Выберите хотя бы один пример')); return; }
    const model = NB.train(s.pool.filter((e) => picked.has(e.id)), ids);
    const res = s.test.map((e) => ({ e, p: NB.predict(model, e.text) }));
    const right = res.filter((r) => r.p.label === r.e.label).length;
    out.replaceChildren(
      h('h3', { class: 'b-h' }, `Проверка: верно ${right} из ${s.test.length}`),
      h('table', { class: 'tbl' },
        h('thead', {}, h('tr', {}, ['Текст', 'Правильный ответ', 'Ответ модели', ''].map((x) => h('th', {}, x)))),
        h('tbody', {}, res.map((r) => h('tr', {},
          h('td', {}, r.e.text), h('td', {}, titleOf(s.labels, r.e.label)),
          h('td', {}, `${titleOf(s.labels, r.p.label)}, ${Math.round(r.p.conf * 100)}%`),
          h('td', { class: 'verdict ' + (r.p.label === r.e.label ? 'right' : 'wrong') }, r.p.label === r.e.label ? '✓' : '✗'))))));
  } }, 'Обучить модель');
  refresh();
  return {
    nodes: [s.hint ? h('p', { class: 'muted' }, s.hint) : null, count, h('div', {}, rows), run, out],
    collect: () => ({ picked: [...picked] }),
  };
}

// «Конвейер с порогом»: исправить распределение модели, затем выбрать порог для двух случаев.
function pipelineWidget(s, prev) {
  const labels = {};
  s.items.forEach((it) => { labels[it.id] = prev ? prev.labels[it.id] : it.model; });
  const th = {};
  s.scenarios.forEach((sc) => { th[sc.id] = prev ? prev.thresholds[sc.id] : 0.7; });
  const stats = [];
  const update = () => {
    for (const st of stats) {
      const auto = s.items.filter((it) => it.conf >= th[st.id]);
      const wrong = auto.filter((it) => labels[it.id] !== it.model).length;
      const human = s.items.length - auto.length;
      st.val.textContent = `${Math.round(th[st.id] * 100)}%`;
      st.bar.replaceChildren(
        h('span', { class: 'fb-auto', style: `width:${pct(auto.length, s.items.length)}%` }, auto.length ? `само: ${auto.length}` : ''),
        h('span', { class: 'fb-human', style: `width:${pct(human, s.items.length)}%` }, human ? `сотруднику: ${human}` : ''));
      st.txt.textContent = `Отправлено без человека: ${auto.length}, из них ошибок модели (по вашему распределению): ${wrong}. Сотрудник смотрит: ${human}.`;
    }
  };
  const letters = s.items.map((it) => {
    const sel = h('select', {}, s.labels.map((l) => h('option', { value: l.id }, l.title)));
    sel.value = labels[it.id];
    const row = h('div', { class: 'letter' + (labels[it.id] !== it.model ? ' changed' : '') },
      h('div', {}, h('p', { class: 'quote' }, it.text),
        h('span', { class: 'model' }, `Модель: ${titleOf(s.labels, it.model)}, уверенность ${Math.round(it.conf * 100)}%`)),
      sel);
    sel.addEventListener('change', () => {
      labels[it.id] = sel.value;
      row.classList.toggle('changed', labels[it.id] !== it.model);
      update();
    });
    return row;
  });
  const scenarios = s.scenarios.map((sc) => {
    const range = h('input', { type: 'range', min: 50, max: 100, step: 5, value: Math.round(th[sc.id] * 100) });
    const st = { id: sc.id, val: h('span', { class: 'slider-val' }), bar: h('div', { class: 'flowbar' }), txt: h('p', { class: 'muted' }) };
    range.addEventListener('input', () => { th[sc.id] = Number(range.value) / 100; update(); });
    stats.push(st);
    return h('div', { class: 'slider-card' }, h('p', { class: 'qt' }, sc.title), h('p', {}, sc.text),
      h('p', {}, 'Порог: отправлять без человека, если уверенность не ниже ', st.val), range, st.bar, st.txt);
  });
  update();
  return {
    nodes: [
      h('h3', { class: 'b-h' }, '1. Проверьте распределение модели'),
      h('p', { class: 'muted' }, 'Если считаете, что модель ошиблась, выберите другую тему.'),
      h('div', {}, letters),
      h('h3', { class: 'b-h' }, '2. Выберите порог уверенности'),
      scenarios,
    ],
    collect: () => ({ labels, thresholds: th }),
  };
}

function inputView(d, opts) {
  const s = d.step;
  const prev = d.answer ? d.answer.payload : null;
  const err = h('p', { class: 'err' });
  const btn = h('button', { class: 'btn primary' }, prev ? 'Сохранить изменения' : 'Отправить');
  let nodes = [];
  let collect;
  if (s.type === 'poll') {
    const picked = { v: prev ? prev.choice : null };
    nodes = [optionButtons(s.options, picked, 'v')];
    collect = () => ({ choice: picked.v });
  } else if (s.type === 'multi') {
    const picked = new Set(prev ? prev.choices : []);
    nodes = [h('p', { class: 'muted' }, 'Можно отметить несколько вариантов.'), multiButtons(s.options, picked)];
    collect = () => ({ choices: [...picked] });
  } else if (s.type === 'text') {
    const t = h('textarea', { rows: 4, maxlength: s.maxLength || 300, placeholder: s.placeholder });
    t.value = prev ? prev.text : '';
    nodes = [t];
    collect = () => ({ text: t.value });
  } else if (s.type === 'number') {
    const n = h('input', { type: 'number', inputmode: 'numeric', placeholder: 'Ваше число' });
    if (prev) n.value = prev.value;
    nodes = [s.table ? dataTable(s.table) : null, s.note ? h('p', { class: 'muted' }, s.note) : null, n];
    collect = () => ({ value: n.value });
  } else if (s.type === 'judge') {
    const picked = {};
    nodes = [s.items.map((it, i) => h('div', { class: 'q' },
      h('p', { class: 'qn' }, `Пункт ${i + 1} из ${s.items.length}`), h('p', { class: 'qt' }, it.text), pills(s.labels, picked, it.id)))];
    collect = () => ({ answers: picked });
  } else if (s.type === 'quiz') {
    const picked = {};
    nodes = [s.questions.map((qn, i) => h('div', { class: 'q' },
      h('p', { class: 'qn' }, `Вопрос ${i + 1} из ${s.questions.length}`), h('p', { class: 'qt' }, qn.q), optionButtons(qn.options, picked, i)))];
    collect = () => ({ answers: s.questions.map((_, i) => (picked[i] == null ? -1 : picked[i])) });
  } else if (s.type === 'teacher') {
    const w = teacherWidget(s, prev);
    nodes = w.nodes; collect = w.collect;
    btn.textContent = 'Сохранить результат опыта';
  } else if (s.type === 'pipeline') {
    const w = pipelineWidget(s, prev);
    nodes = w.nodes; collect = w.collect;
    btn.textContent = 'Отправить ответ';
  } else {
    const f = formInput(s, prev);
    nodes = [f.nodes];
    collect = f.collect;
  }
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    err.textContent = '';
    try {
      await api('POST', (opts && opts.retake ? '/api/retake/' : '/api/answer/') + s.id, collect());
    } catch (e) {
      err.textContent = e.message;
      btn.disabled = false;
      return;
    }
    if (opts && opts.retake) retaking.delete(s.id);
    else savedIds.add(s.id);
    rebuildIds.add(s.id);
    await tick();
  });
  const feedback = d.answer && s.type === 'form' ? [h('h3', { class: 'b-h' }, `Полнота: ${d.answer.auto} из ${s.autoMax}`), detailView(d.answer.detail), qualityView(s, d.answer)] : null;
  return h('div', {}, nodes,
    opts && opts.saved ? h('p', { class: 'okmsg' }, 'Ответ сохранён. Его можно изменить, пока задание открыто.') : null,
    err, btn, feedback);
}

// ---------- Результаты и материалы ----------

function renderTab() {
  if (tab === 'results') renderResults();
  else if (tab === 'materials') renderMaterials();
}

function drawTabbar() {
  tabbar.hidden = false;
  tabbar.replaceChildren(...[['lesson', 'Конспект'], ['results', 'Мои результаты'], ['materials', 'Материалы']].map(([id, t]) =>
    h('button', { class: tab === id ? 'on' : '', onclick: () => { tab = id; tabSig = ''; if (id === 'lesson') { feedFor = null; } tick(); toTop(); } }, t)));
}

function renderResults() {
  const tasks = state.steps.filter((x) => x.kind === 'task');
  const graded = tasks.filter((x) => x.max > 0 && x.visible);
  const polls = tasks.filter((x) => x.max === 0);
  const cell = (x) => {
    if (!x.answered) return '—';
    const parts = [];
    if (x.auto != null) parts.push(`платформа ${x.auto}`);
    if (x.quality != null) parts.push(`ведущий ${x.quality}`);
    return parts.length ? parts.join(' + ') : 'после закрытия задания';
  };
  const sum = graded.reduce((a, x) => a + (x.auto || 0) + (x.quality || 0), 0);
  const cur = h('input', { type: 'password', autocomplete: 'current-password', maxlength: 100 });
  const next = h('input', { type: 'password', autocomplete: 'new-password', maxlength: 100 });
  const msg = h('p', { class: 'err' });
  const change = async () => {
    msg.className = 'err';
    try {
      await api('POST', '/api/password', { current: cur.value, next: next.value });
      cur.value = ''; next.value = '';
      msg.className = 'okmsg';
      msg.textContent = 'Пароль изменён.';
    } catch (e) { msg.textContent = e.message; }
  };
  root.replaceChildren(
    ...topbar(null),
    h('p', { class: 'eyebrow' }, 'Личный кабинет'),
    h('h1', {}, state.me.name),
    h('p', { class: 'muted' }, [state.me.district, 'логин ' + state.me.login].filter(Boolean).join(' · ')),
    h('div', { class: 'card' },
      h('h2', {}, 'Мои результаты'),
      h('p', { class: 'score' }, 'Баллы: ', h('b', {}, sum)),
      graded.length ? h('table', { class: 'tbl' }, h('tbody', {}, graded.map((x) => h('tr', {},
        h('td', {}, x.title), h('td', { class: 'num' }, `до ${x.max}`), h('td', {}, cell(x)))))) : h('p', { class: 'muted' }, 'Заданий с баллами пока нет.'),
      h('p', { class: 'muted' }, `Участие в опросах и вопросах залу: ${polls.filter((x) => x.answered).length} из ${polls.length}`)),
    h('div', { class: 'card' },
      h('h2', {}, 'Сменить пароль'),
      h('label', {}, 'Текущий пароль', cur),
      h('label', {}, 'Новый пароль, не короче 6 символов', next),
      msg,
      h('button', { class: 'btn', onclick: change }, 'Сменить пароль')),
    h('button', { class: 'btn bad', onclick: async () => { await api('POST', '/api/logout', {}); tick(); } }, 'Выйти'));
}

function renderMaterials() {
  root.replaceChildren(
    ...topbar(null),
    h('p', { class: 'eyebrow' }, state.title), h('h1', {}, 'Материалы'),
    h('div', { class: 'list' }, state.materials.length
      ? state.materials.map((m) => (m.open
        ? h('a', { class: 'item on', href: '/materials/' + m.id, target: '_blank', rel: 'noopener' },
          h('span', { class: 'title' }, m.title), h('span', { class: 'badge' }, 'Открыть'),
          m.description ? h('span', { class: 'desc' }, m.description) : null)
        : h('div', { class: 'item soon' },
          h('span', { class: 'title' }, m.title), h('span', { class: 'badge' }, 'Появится позже'),
          m.description ? h('span', { class: 'desc' }, m.description) : null)))
      : h('p', { class: 'muted' }, 'Материалов пока нет.')));
}

// ---------- Регистрация и вход ----------

function renderAuth(s, mode) {
  authShown = true;
  let known = false;
  try { known = localStorage.getItem('known') === '1'; } catch { /* хранилище недоступно */ }
  mode = mode || (known ? 'login' : 'register');
  const reg = mode === 'register';
  const err = h('p', { class: 'err' });
  const f = {
    name: h('input', { type: 'text', autocomplete: 'name', maxlength: 80, placeholder: 'Фамилия Имя Отчество' }),
    district: h('input', { type: 'text', list: 'districts', maxlength: 60 }),
    login: h('input', { type: 'text', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', maxlength: 30 }),
    password: h('input', { type: 'password', autocomplete: reg ? 'new-password' : 'current-password', maxlength: 100 }),
    again: h('input', { type: 'password', autocomplete: 'new-password', maxlength: 100 }),
    code: h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'off', maxlength: 10 }),
  };
  f.code.value = new URLSearchParams(location.search).get('c') || '';
  const btn = h('button', { class: 'btn primary' }, reg ? 'Зарегистрироваться' : 'Войти');
  btn.addEventListener('click', async () => {
    err.textContent = '';
    if (reg && f.password.value !== f.again.value) { err.textContent = 'Пароли не совпадают'; return; }
    btn.disabled = true;
    try {
      if (reg) {
        await api('POST', '/api/register', {
          name: f.name.value, district: f.district.value, login: f.login.value, password: f.password.value, code: f.code.value,
        });
      } else {
        await api('POST', '/api/login', { login: f.login.value, password: f.password.value });
      }
      try { localStorage.setItem('known', '1'); } catch { /* хранилище недоступно */ }
      await tick();
    } catch (e) {
      err.textContent = e.message;
      btn.disabled = false;
    }
  });
  const go = (to, text) => h('button', { class: 'link', onclick: () => renderAuth(s, to) }, text);
  root.replaceChildren(h('div', { style: 'max-width:480px;margin:6vh auto 0' },
    h('p', { class: 'eyebrow' }, s.title),
    h('h1', {}, reg ? 'Регистрация' : 'Вход'),
    reg ? [
      h('p', { class: 'muted' }, 'Придумайте логин и пароль. С ними вы будете входить в личный кабинет все три дня. Ваши ФИО, ответы и баллы видит ведущий.'),
      h('label', {}, 'ФИО', f.name),
      h('label', {}, 'Район или город', f.district),
      h('datalist', { id: 'districts' }, s.districts.map((x) => h('option', { value: x }))),
      h('label', {}, 'Логин: буквы и цифры без пробелов', f.login),
      h('label', {}, 'Пароль, не короче 6 символов', f.password),
      h('label', {}, 'Пароль ещё раз', f.again),
      h('label', {}, 'Код семинара (показан на экране ведущего)', f.code),
    ] : [
      h('label', {}, 'Логин', f.login),
      h('label', {}, 'Пароль', f.password),
    ],
    err, btn,
    h('p', { class: 'muted', style: 'margin-top:20px' }, reg
      ? ['Уже регистрировались? ', go('login', 'Войти')]
      : ['Первый раз здесь? ', go('register', 'Зарегистрироваться'), h('br'), 'Забыли пароль? Попросите ведущего сбросить его.'])));
  toTop();
}

setInterval(tick, 2000);
tick();

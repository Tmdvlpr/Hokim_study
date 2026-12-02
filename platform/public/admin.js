'use strict';
// Консоль ведущего: ход занятия, участники, журнал оценок, материалы.

const root = document.getElementById('app');
const STATUS = { locked: 'не открыто', open: 'открыто', closed: 'закрыто' };
const TABS = [['stage', 'Занятие'], ['people', 'Участники'], ['grades', 'Журнал оценок'], ['materials', 'Материалы']];
let tab = 'stage';
let ov = null; // /api/admin/overview
let course = null; // /api/admin/content: шаги с ключами и заметками
let showJoin = false;
let urlIdx = 0;
let sideKey = '';
let stageKey = '';
let joinBox = null;
let mainEl;
let sideEl;
let stageEl;

const time = (iso) => new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const fail = (e) => { if (e.status === 401) location.reload(); else alert(e.message); };
const stepById = (id) => course.steps.find((s) => s.id === id);
// У заданий нет кликов: ведущий нажимает кнопки, поэтому «Клик N» в заметках читается как «Затем».
const notesOf = (s) => (s.kind === 'task' ? String(s.notes).replace(/Клик \d+[^:]*:/g, 'Затем:') : s.notes);

async function boot() {
  try {
    ov = await api('GET', '/api/admin/overview');
    course = await api('GET', '/api/admin/content');
  } catch (e) {
    if (e.status === 401) return loginView();
    return root.replaceChildren(h('p', { class: 'err' }, e.message));
  }
  shell();
  setInterval(() => { if (tab === 'stage') refreshStage().catch((e) => { if (e.status === 401) location.reload(); }); }, 2000);
  addEventListener('keydown', (e) => {
    if (tab !== 'stage' || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return;
    if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') { e.preventDefault(); move('next'); }
    if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); move('prev'); }
  });
}

function loginView() {
  const pw = h('input', { type: 'password', autocomplete: 'current-password' });
  const err = h('p', { class: 'err' });
  const go = async () => {
    err.textContent = '';
    try { await api('POST', '/api/admin/login', { password: pw.value }); boot(); } catch (e) { err.textContent = e.message; }
  };
  pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  root.replaceChildren(h('div', { class: 'login' },
    h('h1', {}, 'Вход ведущего'),
    h('label', {}, 'Пароль', pw),
    err,
    h('button', { class: 'btn primary', onclick: go }, 'Войти')));
}

function shell(personId, focus) {
  mainEl = h('div', {});
  root.replaceChildren(
    h('nav', { class: 'tabs' },
      TABS.map(([id, t]) => h('button', { class: 'tab' + (tab === id ? ' on' : ''), onclick: () => { tab = id; shell(); } }, t)),
      h('a', { class: 'tab', href: '/present', target: '_blank' }, 'Экран проектора ↗'),
      h('a', { class: 'tab', href: '/print', target: '_blank' }, 'Печать ↗')),
    mainEl);
  if (tab === 'stage') {
    sideEl = h('aside', { class: 'side' });
    stageEl = h('section', { class: 'console' });
    mainEl.className = 'layout';
    mainEl.append(sideEl, stageEl);
    sideKey = stageKey = '';
    joinBox = null;
    refreshStage().catch(fail);
  } else if (tab === 'people') renderPeople(personId, focus).catch(fail);
  else if (tab === 'grades') renderGrades().catch(fail);
  else renderMaterials().catch(fail);
}

// ---------- Занятие ----------

async function move(action, index) {
  try {
    await api('POST', '/api/admin/live', { action, index });
    showJoin = false;
    stageKey = '';
    await refreshStage();
  } catch (e) { fail(e); }
}

async function refreshStage() {
  ov = await api('GET', '/api/admin/overview');
  if (tab !== 'stage') return;
  const key = JSON.stringify([showJoin, ov.live, ov.participants.length, ov.steps.map((s) => [s.status, s.answered])]);
  if (key !== sideKey) {
    sideKey = key;
    sideEl.replaceChildren(
      h('button', { class: 'item' + (showJoin ? ' on' : ''), onclick: () => { showJoin = true; stageKey = ''; refreshStage().catch(fail); } },
        h('span', { class: 'title' }, 'Подключение'), h('span', { class: 'badge' }, `${ov.participants.length} чел.`)),
      ...ov.lessons.flatMap((l, i) => [
        i === 0 || ov.lessons[i - 1].day !== l.day ? h('h3', { class: 'day-head' }, `День ${l.day}`) : '',
        h('p', { class: 'group' }, `${l.title} · ${l.minutes} мин`),
        ...ov.steps.filter((s) => s.lessonId === l.id).map((s) => h('button', {
          class: 'item' + (s.index === ov.live.index && !showJoin ? ' on' : ''), onclick: () => move('goto', s.index),
        },
        h('span', { class: 'kind' + (s.kind === 'task' ? ' task' : '') }, s.kind === 'task' ? `Задание участникам · ${TYPE_LABEL[s.type]}` + (s.max ? ` · ${s.max} б.` : '') : 'Объяснение'),
        h('span', { class: 'title' }, s.title),
        h('span', { class: 'badge' }, s.kind !== 'task' ? '' : s.status === 'locked' ? 'откроется на этом шаге' : `${STATUS[s.status]} · ответов ${s.answered}`))),
      ]));
  }
  if (showJoin) renderJoin();
  else await renderConsole();
}

function joinUrl() {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  if (!local) return location.origin; // консоль открыта по тому же адресу, что и у участников
  return ov.joinUrls[urlIdx % (ov.joinUrls.length || 1)] || location.origin;
}

function renderJoin() {
  const url = joinUrl();
  if (!joinBox || !joinBox.isConnected || joinBox.dataset.url !== url) {
    const several = ov.joinUrls.length > 1 && url !== location.origin;
    const qr = '/qr#' + encodeURIComponent(`${url}/?c=${ov.joinCode}`);
    joinBox = h('div', { 'data-url': url },
      h('p', { class: 'eyebrow' }, 'Подключение участников'),
      h('h1', {}, 'Откройте на компьютере'),
      h('p', { class: 'bigurl' }, url.replace(/^https?:\/\//, '')),
      h('p', { class: 'code' }, 'Код семинара: ', h('b', {}, ov.joinCode)),
      // QR-код рисуется в изолированной рамке и требует интернета. Без него остаётся адрес текстом.
      h('iframe', { class: 'qr', sandbox: 'allow-scripts', src: qr, title: 'QR-код для входа' }),
      several ? h('p', { class: 'muted' }, 'Адрес не открывается? ',
        h('button', { class: 'link', onclick: () => { urlIdx++; joinBox = null; renderJoin(); } }, 'Показать другой адрес этого компьютера')) : null,
      h('p', { class: 'counter' }),
      h('div', { class: 'chips' }));
    stageEl.replaceChildren(joinBox);
  }
  joinBox.querySelector('.counter').replaceChildren(h('b', {}, ov.participants.length), ' участников зарегистрировались');
  joinBox.querySelector('.chips').replaceChildren(...ov.participants.map((p) => h('span', { class: 'chip' }, p.name)));
}

async function setStatus(id, status) {
  try { await api('POST', `/api/admin/activity/${id}/status`, { status }); stageKey = ''; await refreshStage(); } catch (e) { fail(e); }
}

const openIds = new Set(); // прошлые задания, у которых ведущий раскрыл ответы

async function renderConsole() {
  const live = ov.live;
  if (live.index < 0) {
    const key = 'start';
    if (stageKey === key) return;
    stageKey = key;
    stageEl.replaceChildren(
      h('p', { class: 'eyebrow' }, 'Занятие не начато'),
      h('h1', {}, 'Всё готово к началу'),
      h('p', { class: 'muted' }, 'Участники видят экран ожидания. Нажмите «Начать», и первый шаг появится у всех. Дальше листайте кнопкой «Дальше» или стрелкой вправо.'),
      h('div', { class: 'controls' }, h('button', { class: 'btn primary bigbtn', onclick: () => move('next') }, 'Начать занятие')));
    return;
  }
  const meta = ov.steps[live.index];
  const lessonOf = (id) => ov.lessons.find((l) => l.id === id);
  const day = lessonOf(meta.lessonId).day;
  const range = [meta]; // как у участников: на экране один слайд, остальные выбираются слева
  let detail = null;
  if (meta.kind === 'task') detail = await api('GET', '/api/admin/activity/' + meta.id);
  const key = JSON.stringify([live, range.map((x) => [x.status, x.answered, openIds.has(x.id)]), ov.participants.length, detail && [detail.results, detail.answers, detail.waiting]]);
  if (key === stageKey) return;
  stageKey = key;
  const prevLive = stageEl.dataset.live;
  const isFirst = live.index === 0 && live.frag === 0;
  const isLast = live.index === ov.steps.length - 1 && live.frag >= meta.clicks;
  const full = stepById(meta.id);

  // Ведущий видит тот же конспект, что и участники: объяснения и задания идут подряд, внизу то, что сейчас на экране.
  const feed = [];
  let lastLesson = null;
  for (const m of range) {
    const st = stepById(m.id);
    const isLiveStep = m.index === live.index;
    if (m.lessonId !== lastLesson) { lastLesson = m.lessonId; feed.push(h('h1', { class: 'lesson-head' }, lessonOf(m.lessonId).title)); }
    const wrap = h('section', { class: 'fstep ' + (m.kind === 'task' ? 'task' : 'info') + (isLiveStep ? ' live' : ''), id: 's-' + m.id });
    if (m.kind === 'info') {
      if (!st.slide) wrap.append(h('h2', {}, st.title));
      wrap.append(infoView(st, isLiveStep ? live.frag : null));
    } else if (isLiveStep) {
      const closed = m.status === 'closed';
      wrap.append(...taskHeading(st).leads.map((t) => h('p', { class: 'lead' }, t)));
      if (!closed) wrap.append(previewTask(st));
      wrap.append(h('p', { class: 'counter' }, h('b', {}, m.answered), ` из ${ov.participants.length} ответили`));
      if (closed) wrap.append(h('div', { class: 'preview' }, resultsView(detail.step, detail.results, null)));
      wrap.append(whoAnswered(st, detail));
    } else {
      wrap.append(h('h2', {}, taskHeading(st).title),
        h('p', { class: 'muted' }, `Задание: ${STATUS[m.status]} · ответили ${m.answered} из ${ov.participants.length}`),
        h('button', { class: 'link', onclick: () => { if (openIds.has(m.id)) openIds.delete(m.id); else openIds.add(m.id); stageKey = ''; refreshStage().catch(fail); } }, openIds.has(m.id) ? 'Скрыть ответы' : 'Показать ответы'));
      if (openIds.has(m.id)) wrap.append(h('div', { class: 'old', 'data-id': m.id }, h('p', { class: 'muted' }, 'Загрузка…')));
    }
    if (isLiveStep && full.notes) wrap.append(h('div', { class: 'notes' }, h('b', {}, 'Заметки ведущего (участники их не видят)'), notesOf(full)));
    if (isLiveStep && m.kind === 'task' && st.max) wrap.append(rulesView(st));
    feed.push(wrap);
  }
  const taskBtn = meta.kind !== 'task' ? null : meta.status === 'open'
    ? h('button', { class: 'btn primary', onclick: () => setStatus(meta.id, 'closed') }, full.type === 'form' ? 'Закрыть приём работ' : 'Закрыть и показать результаты')
    : h('button', { class: 'btn', onclick: () => setStatus(meta.id, 'open') }, meta.status === 'closed' ? 'Открыть снова' : 'Открыть для участников');
  const bar = h('div', { class: 'controls bar' },
    h('button', { class: 'btn', disabled: isFirst, onclick: () => move('prev') }, '← Назад'),
    h('button', { class: 'btn primary bigbtn', disabled: isLast, onclick: () => move('next') }, 'Дальше →'),
    taskBtn,
    h('span', { class: 'muted' }, `День ${day} · шаг ${live.index + 1} из ${ov.steps.length}` + (meta.kind === 'task' ? ` · ${TYPE_LABEL[meta.type]} · ${STATUS[meta.status]}` : '')));
  stageEl.replaceChildren(bar, ...feed);
  stageEl.dataset.live = String(live.index);
  for (const box of stageEl.querySelectorAll('.old')) {
    const id = box.dataset.id;
    api('GET', '/api/admin/activity/' + id).then((d) => box.replaceChildren(whoAnswered(stepById(id), d))).catch(() => {});
  }
  if (prevLive !== String(live.index)) {
    const el = document.getElementById('s-' + meta.id);
    if (el) el.scrollIntoView({ behavior: prevLive === undefined ? 'auto' : 'smooth', block: 'start' });
  }
}

// Кто как ответил. Этот список есть только в консоли ведущего: на проекторе и у участников фамилий нет.
function whoAnswered(s, d) {
  const person = (pid) => { tab = 'people'; shell(pid, s.id); };
  return h('div', { class: 'who' },
    h('h3', {}, `Кто как ответил: ${d.answers.length} из ${d.participants}`),
    h('p', { class: 'muted' }, 'Видите только вы. На проекторе и у участников фамилий нет.'),
    d.answers.length ? h('div', { class: 'scroll' }, h('table', { class: 'tbl' },
      h('thead', {}, h('tr', {}, ['Участник', 'Ответ', s.autoMax ? `Баллы из ${s.autoMax}` : ''].map((x) => h('th', {}, x)))),
      h('tbody', {}, d.answers.map((a) => h('tr', {},
        h('td', {}, h('button', { class: 'link', onclick: () => person(a.pid) }, a.name)),
        h('td', { class: 'pre' }, a.text),
        h('td', { class: 'num' }, s.autoMax ? a.score : ''))))))
      : h('p', { class: 'muted' }, 'Пока никто не ответил.'),
    d.waiting.length ? h('p', {}, h('b', {}, `Ещё не ответили (${d.waiting.length}): `), d.waiting.join(', ')) : null);
}

// ---------- Участники ----------

async function renderPeople(openId, focus) {
  ov = await api('GET', '/api/admin/overview');
  const panel = h('div', { class: 'panel' });
  mainEl.className = '';
  mainEl.replaceChildren(
    h('h2', {}, `Участники: ${ov.participants.length}`),
    h('p', { class: 'muted' }, 'Нажмите на ФИО, чтобы увидеть все ответы и оценки участника, поставить оценку по критериям, исправить данные или сбросить пароль.'),
    h('div', { class: 'scroll' }, h('table', { class: 'tbl' },
      h('thead', {}, h('tr', {}, ['ФИО', 'Район или город', 'Логин', 'Зарегистрирован'].map((x) => h('th', {}, x)))),
      h('tbody', {}, ov.participants.map((p) => h('tr', {},
        h('td', {}, h('button', { class: 'link', onclick: () => openPerson(p.id, panel).catch(fail) }, p.name)),
        h('td', {}, p.district), h('td', {}, p.login), h('td', {}, time(p.created_at))))))),
    panel,
    h('div', { class: 'danger' },
      h('h3', {}, 'Очистка после проверки'),
      h('p', { class: 'muted' }, 'Удаляет всех участников, все ответы и оценки, закрывает все задания и материалы, возвращает занятие к началу. Отменить нельзя.'),
      h('button', { class: 'btn bad', onclick: resetAll }, 'Очистить все данные')));
  if (openId) await openPerson(openId, panel, focus);
}

async function openPerson(id, panel, focus) {
  const d = await api('GET', '/api/admin/participant/' + id);
  const p = d.participant;
  const mine = new Map(d.answers.map((x) => [x.activityId, x]));
  const reload = () => renderPeople(id).catch(fail);
  const blocks = course.steps.filter((s) => s.kind === 'task').map((s) => {
    const ans = mine.get(s.id);
    return h('div', { class: 'q', id: 'act-' + s.id },
      h('p', { class: 'qn' }, TYPE_LABEL[s.type], s.max ? ` · до ${s.max}` : ' · без баллов'),
      h('p', { class: 'qt' }, s.title),
      !ans ? h('p', { class: 'muted' }, 'Нет ответа') : [
        s.autoMax ? h('p', {}, 'Баллы платформы: ', h('b', {}, ans.score), ` из ${s.autoMax}`,
          ans.attempts > 1 ? ` · попыток ${ans.attempts}, первая ${ans.firstScore}` : '', ans.retaken ? ' · пройдено после занятия' : '') : null,
        s.rubric ? h('p', {}, 'Оценка ведущего: ', h('b', {}, ans.quality ? Object.values(ans.quality).reduce((x, y) => x + y, 0) : 'не поставлена')) : null,
        answerView(s, ans.payload),
        detailView(ans.detail),
        s.rubric ? gradeControls(p, s, ans, reload) : null,
        h('p', {}, h('button', { class: 'link bad', onclick: () => delAnswer(p, s, reload) }, 'Удалить ответ')),
      ]);
  });
  panel.replaceChildren(h('div', { class: 'card' },
    h('p', { class: 'eyebrow' }, 'Участник'),
    h('h2', {}, p.name),
    h('p', { class: 'muted' }, `${p.district || 'район не указан'} · логин ${p.login} · зарегистрирован ${time(p.created_at)}`),
    h('div', { class: 'controls' },
      h('button', { class: 'btn', onclick: () => editP(p, reload) }, 'Изменить ФИО и район'),
      h('button', { class: 'btn', onclick: () => resetPw(p) }, 'Сбросить пароль'),
      h('button', { class: 'btn bad', onclick: () => delP(p) }, 'Удалить участника')),
    blocks));
  ((focus && panel.querySelector('#act-' + focus)) || panel).scrollIntoView({ behavior: 'smooth' });
}

// Оценка качества по критериям задания. Баллы платформы здесь не меняются.
function gradeControls(p, s, ans, done) {
  const sels = {};
  const body = s.rubric.map((r) => {
    const sel = h('select', {}, h('option', { value: '' }, 'не выбрана'), Array.from({ length: r.max + 1 }, (_, i) => h('option', { value: i }, i)));
    sel.value = ans.quality && ans.quality[r.id] != null ? String(ans.quality[r.id]) : '';
    sels[r.id] = sel;
    return h('label', {}, `${r.label} (от 0 до ${r.max})${r.hint ? ' — ' + r.hint : ''}`, sel);
  });
  const comment = h('input', { type: 'text', maxlength: 300, placeholder: 'Необязательно' });
  comment.value = ans.comment || '';
  const err = h('p', { class: 'err' });
  const save = async () => {
    const quality = {};
    for (const r of s.rubric) {
      if (sels[r.id].value === '') { err.textContent = `Поставьте оценку по критерию «${r.label}»`; return; }
      quality[r.id] = Number(sels[r.id].value);
    }
    try { await api('POST', '/api/admin/grade', { participantId: p.id, activityId: s.id, quality, comment: comment.value }); done(); } catch (e) { err.textContent = e.message; }
  };
  return h('div', { class: 'grade' }, ...body,
    h('label', {}, 'Комментарий для участника', comment), err,
    h('button', { class: 'btn primary', onclick: save }, 'Сохранить оценку'));
}

async function editP(p, done) {
  const name = prompt('ФИО', p.name);
  if (name === null) return;
  const district = prompt('Район или город', p.district);
  if (district === null) return;
  try { await api('POST', '/api/admin/participant/' + p.id, { name, district }); done(); } catch (e) { fail(e); }
}

async function resetPw(p) {
  if (!confirm(`Сбросить пароль участника «${p.name}»? Он выйдет со всех устройств.`)) return;
  try {
    const r = await api('POST', `/api/admin/participant/${p.id}/password`, {});
    prompt(`Временный пароль для входа с логином ${p.login}. Передайте его участнику: сменить пароль можно в личном кабинете.`, r.password);
  } catch (e) { fail(e); }
}

async function delP(p) {
  if (!confirm(`Удалить участника «${p.name}» вместе с его ответами и оценками?`)) return;
  try { await api('DELETE', '/api/admin/participant/' + p.id); renderPeople().catch(fail); } catch (e) { fail(e); }
}

async function delAnswer(p, s, done) {
  if (!confirm(`Удалить ответ участника «${p.name}» на задание «${s.title}»? Пока задание открыто, он сможет ответить заново.`)) return;
  try { await api('DELETE', `/api/admin/answer/${p.id}/${s.id}`); done(); } catch (e) { fail(e); }
}

async function resetAll() {
  const word = prompt('Чтобы удалить все данные, введите слово УДАЛИТЬ');
  if (word !== 'УДАЛИТЬ') return;
  try { await api('POST', '/api/admin/reset', { confirm: word }); renderPeople().catch(fail); } catch (e) { fail(e); }
}

// ---------- Журнал оценок ----------

async function renderGrades() {
  const g = await api('GET', '/api/admin/gradebook');
  const person = (r, focus) => { tab = 'people'; shell(r.id, focus); };
  const cell = (r, col, c) => {
    if (!c.answered) return h('td', { class: 'muted' }, '—');
    if (col.rubricMax && c.pending) return h('td', {}, `${c.auto} + `, h('button', { class: 'link', onclick: () => person(r, col.id) }, 'оценить'));
    return h('td', {}, col.rubricMax ? h('button', { class: 'link', onclick: () => person(r, col.id) }, `${c.total}`) : `${c.total}`);
  };
  mainEl.className = '';
  mainEl.replaceChildren(
    h('div', { class: 'row' },
      h('h2', {}, 'Журнал оценок'),
      h('button', { class: 'btn', onclick: () => renderGrades().catch(fail) }, 'Обновить'),
      h('a', { class: 'btn', href: '/api/admin/export.csv' }, 'Баллы для Excel'),
      h('a', { class: 'btn', href: '/api/admin/export-detail.csv' }, 'Отчёт для организаторов')),
    h('p', { class: 'muted' }, 'В ячейке: баллы платформы и оценка ведущего по критериям. «Оценить» — ответ ждёт вашей оценки качества.'),
    h('div', { class: 'scroll' }, h('table', { class: 'tbl' },
      h('thead', {}, h('tr', {},
        h('th', {}, 'ФИО'), h('th', {}, 'Район или город'),
        g.columns.map((c) => h('th', {}, c.title, h('br'), h('span', { class: 'muted' }, c.lesson), h('br'), `макс. ${c.max}`)),
        h('th', {}, 'Итого', h('br'), `из ${g.maxTotal}`),
        h('th', {}, 'Опросы', h('br'), `из ${g.pollsTotal}`))),
      h('tbody', {}, g.rows.map((r) => h('tr', {},
        h('td', {}, h('button', { class: 'link', onclick: () => person(r) }, r.name)),
        h('td', {}, r.district),
        r.cells.map((c, i) => cell(r, g.columns[i], c)),
        h('td', {}, h('b', {}, r.total)),
        h('td', {}, r.polls)))))),
    h('p', { class: 'muted' }, g.rows.length ? '' : 'Участников пока нет.'));
}

// ---------- Материалы ----------

async function renderMaterials() {
  ov = await api('GET', '/api/admin/overview');
  const toggle = async (m) => {
    try { await api('POST', `/api/admin/material/${m.id}/status`, { open: !m.open }); renderMaterials().catch(fail); } catch (e) { fail(e); }
  };
  mainEl.className = '';
  mainEl.replaceChildren(
    h('h2', {}, 'Материалы'),
    h('p', { class: 'muted' }, 'Материалы и задания у участников в одном месте: в разделе «Урок» по ходу занятия. Конспект дня собирается из курса сам и пополняется по мере прохождения. «Сценарий ведущего» — весь день с вашими подсказками, его удобно открыть на втором экране или распечатать.'),
    h('div', { class: 'list' }, ov.materials.map((m) => h('div', { class: 'item' + (m.open ? ' on' : '') },
      h('span', { class: 'title' }, m.title),
      h('span', { class: 'badge' }, m.generated ? (m.hostOnly ? 'только для ведущего' : 'участники видят пройденное') : !m.exists ? 'файл не найден' : m.open ? 'открыт участникам' : 'закрыт'),
      h('span', { class: 'desc' }, m.description || ''),
      h('span', { class: 'controls' },
        m.generated ? null : h('button', { class: 'btn', disabled: !m.exists, onclick: () => toggle(m) }, m.open ? 'Закрыть' : 'Открыть участникам'),
        m.exists ? h('a', { class: 'btn', href: '/materials/' + m.id, target: '_blank' }, 'Посмотреть') : null)))));
}

boot();

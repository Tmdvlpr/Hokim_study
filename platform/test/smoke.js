'use strict';
// Автопроверка платформы на тестовом курсе (test/fixture-content.js) и временной базе.
// Запуск: node test/smoke.js

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = 3998;
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seminar-test-'));
const secret = () => crypto.randomBytes(8).toString('hex');
const adminPassword = secret();
const joinCode = '424242';

let checks = 0;
function ok(cond, msg) {
  checks++;
  if (!cond) throw new Error('ПРОВАЛ: ' + msg);
}

async function call(method, url, body, cookie) {
  const res = await fetch(BASE + url, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* не JSON */ }
  const set = res.headers.get('set-cookie');
  return { status: res.status, data, text, headers: res.headers, cookie: set ? set.split(';')[0] : null };
}

async function main() {
  for (let i = 0; ; i++) {
    try { await fetch(BASE + '/api/state'); break; } catch { if (i > 50) throw new Error('Сервер не запустился'); }
    await new Promise((r) => setTimeout(r, 100));
  }

  // Доступы
  ok((await call('GET', '/api/admin/overview')).status === 401, 'панель ведущего закрыта без входа');
  ok((await call('GET', '/api/admin/present')).status === 401, 'экран проектора закрыт без входа');
  ok((await call('POST', '/api/admin/login', { password: 'wrong' })).status === 401, 'неверный пароль ведущего отклонён');
  const admin = (await call('POST', '/api/admin/login', { password: adminPassword })).cookie;
  ok(admin, 'ведущий вошёл');
  const A = (m, u, b) => call(m, u, b, admin);

  // Регистрация и вход
  const reg = (over) => call('POST', '/api/register', { name: 'Проверочный Участник', district: 'г. Гулистан', login: 'proverka', password: secret(), code: joinCode, ...over });
  ok((await reg({ code: '000000' })).status === 400, 'неверный код семинара отклонён');
  ok((await reg({ password: '12345' })).status === 400, 'короткий пароль отклонён');
  const P = [];
  const passwords = [];
  for (let i = 0; i < 12; i++) {
    passwords.push(secret());
    const r = await call('POST', '/api/register', { name: `Тестов Участник ${i}`, district: 'г. Гулистан', login: `User${i}`, password: passwords[i], code: joinCode });
    ok(r.status === 200 && r.cookie, `участник ${i} зарегистрирован`);
    P.push(r.cookie);
  }
  ok((await reg({ login: 'user1' })).status === 400, 'занятый логин отклонён');
  ok(!fs.readFileSync(path.join(dataDir, 'seminar.db')).includes(Buffer.from(passwords[0])), 'пароль не хранится в открытом виде');
  ok((await call('POST', '/api/login', { login: 'user0', password: 'wrong-password' })).status === 401, 'неверный пароль отклонён');
  const second = (await call('POST', '/api/login', { login: 'USER0', password: passwords[0] })).cookie;
  ok((await call('GET', '/api/state', null, second)).data.me.login === 'user0', 'вход по логину без учёта регистра');
  for (let i = 0; i < 10; i++) await call('POST', '/api/login', { login: 'user11', password: 'wrong-password' });
  ok((await call('POST', '/api/login', { login: 'user11', password: passwords[11] })).status === 429, 'после 10 неверных попыток вход заблокирован');
  const p11 = (await A('GET', '/api/admin/overview')).data.participants.find((p) => p.login === 'user11').id;
  const temp = (await A('POST', `/api/admin/participant/${p11}/password`, {})).data.password;
  const relogin = await call('POST', '/api/login', { login: 'user11', password: temp });
  ok(relogin.status === 200, 'временный пароль подходит и снимает блокировку');
  P[11] = relogin.cookie;

  // Ход урока: ведущий листает, шаги открываются
  let st = (await call('GET', '/api/state', null, P[0])).data;
  ok(st.live.index === -1 && st.steps.every((s) => !s.visible), 'до начала занятия ни один шаг не открыт');
  ok((await call('GET', '/api/step/i1', null, P[0])).status === 403, 'шаг до начала недоступен');
  ok((await call('GET', '/api/step/p1', null, P[0])).status === 403, 'задание до начала недоступно');
  ok((await call('POST', '/api/live', { action: 'next' }, P[0])).status === 404, 'участник не листает урок');
  let live = (await A('POST', '/api/admin/live', { action: 'next' })).data;
  ok(live.index === 0 && live.frag === 0, 'первый шаг открыт');
  st = (await call('GET', '/api/state', null, P[0])).data;
  ok(st.live.index === 0 && st.live.clicks === 2, 'участник видит позицию ведущего и число кликов');
  const info = (await call('GET', '/api/step/i1', null, P[0])).data.step;
  ok(info.blocks.length === 3 && !('notes' in info), 'заметок ведущего у участника нет');
  ok((await call('GET', '/api/admin/content', null, admin)).data.steps[0].notes === 'Заметки ведущего', 'у ведущего заметки есть');
  live = (await A('POST', '/api/admin/live', { action: 'next' })).data;
  ok(live.index === 0 && live.frag === 1, 'первый клик показывает блок шага');
  await A('POST', '/api/admin/live', { action: 'next' });
  live = (await A('POST', '/api/admin/live', { action: 'prev' })).data;
  ok(live.index === 0 && live.frag === 1, 'назад убирает блок');
  await A('POST', '/api/admin/live', { action: 'next' });
  live = (await A('POST', '/api/admin/live', { action: 'next' })).data;
  ok(live.index === 1 && live.frag === 0, 'после последнего клика открывается следующий шаг');
  live = (await A('POST', '/api/admin/live', { action: 'prev' })).data;
  ok(live.index === 0 && live.frag === 2, 'назад возвращает к последнему клику предыдущего шага');
  live = (await A('POST', '/api/admin/live', { action: 'next' })).data;
  ok((await A('GET', '/api/admin/overview')).data.steps.find((s) => s.id === 'p1').status === 'open', 'при подходе к заданию оно открывается само');
  ok((await A('POST', '/api/admin/live', { action: 'goto', index: 999 })).status === 400, 'несуществующий шаг отклонён');

  // Опрос
  ok((await call('POST', '/api/answer/p1', { choice: 9 }, P[0])).status === 400, 'несуществующий вариант отклонён');
  for (let i = 0; i < 12; i++) ok((await call('POST', '/api/answer/p1', { choice: i % 3 }, P[i])).status === 200, `голос ${i}`);
  let d = (await call('GET', '/api/step/p1', null, P[0])).data;
  ok(d.results === null && d.step.reveal === undefined, 'до закрытия результаты и разбор скрыты');
  ok((await call('POST', '/api/answer/n1', { value: 5 }, P[0])).status === 403, 'в шаг впереди ведущего ответить нельзя');
  await A('POST', '/api/admin/activity/p1/status', { status: 'closed' });
  d = (await call('GET', '/api/step/p1', null, P[0])).data;
  ok(d.results.counts.join() === '4,4,4' && d.step.reveal === 'Разбор опроса', 'после закрытия видны результаты и разбор');
  ok((await call('POST', '/api/answer/p1', { choice: 1 }, P[0])).status === 409, 'после закрытия ответ не принимается');

  const to = async (id) => {
    const idx = (await A('GET', '/api/admin/overview')).data.steps.find((s) => s.id === id).index;
    await A('POST', '/api/admin/live', { action: 'goto', index: idx });
  };
  const closeIt = (id) => A('POST', `/api/admin/activity/${id}/status`, { status: 'closed' });
  const scoreOf = async (cookie, id) => (await call('GET', '/api/state', null, cookie)).data.steps.find((s) => s.id === id);

  // Текст и число
  await to('t1');
  ok((await call('POST', '/api/answer/t1', { text: '  ' }, P[0])).status === 400, 'пустой текст отклонён');
  ok((await call('POST', '/api/answer/t1', { text: '<b>Понять ИИ</b>' }, P[0])).status === 200, 'текст принят');
  await to('n1');
  ok((await call('POST', '/api/answer/n1', { value: 'много' }, P[0])).status === 400, 'нечисловой ответ отклонён');
  for (let i = 0; i < 3; i++) await call('POST', '/api/answer/n1', { value: 1650 + i * 50 }, P[i]);
  await closeIt('n1');
  d = (await call('GET', '/api/step/n1', null, P[0])).data;
  ok(d.results.min === 1650 && d.results.max === 1750 && d.results.median === 1700, 'вилка ответов зала посчитана');

  // Число с фактом: баллы по ошибке
  await to('n2');
  d = (await call('GET', '/api/step/n2', null, P[0])).data;
  ok(d.step.fact === undefined && d.step.scoring === undefined, 'факт скрыт до закрытия');
  await call('POST', '/api/answer/n2', { value: 1575 }, P[0]); // ошибка 5%
  await call('POST', '/api/answer/n2', { value: 1650 }, P[1]); // ошибка 10%
  await call('POST', '/api/answer/n2', { value: 2000 }, P[2]); // ошибка 33%
  ok((await call('POST', '/api/answer/n2', { value: 1500 }, P[0])).status === 409, 'прогноз можно отправить один раз');
  ok((await scoreOf(P[0], 'n2')).auto === null, 'балл за прогноз скрыт до закрытия');
  await closeIt('n2');
  ok((await scoreOf(P[0], 'n2')).auto === 2 && (await scoreOf(P[1], 'n2')).auto === 1 && (await scoreOf(P[2], 'n2')).auto === 0, 'баллы за прогноз по ошибке: 2, 1, 0');

  // Отнеси (judge)
  await to('j1');
  d = (await call('GET', '/api/step/j1', null, P[0])).data;
  ok(d.step.items.every((it) => !('accept' in it) && !('why' in it)), 'ключ скрыт до закрытия');
  ok((await call('POST', '/api/answer/j1', { answers: { a: 'no' } }, P[0])).status === 400, 'неполный ответ отклонён');
  ok((await call('POST', '/api/answer/j1', { answers: { a: 'no', b: 'yes', c: 'part', d: 'no' } }, P[0])).status === 200, 'ответ принят');
  await call('POST', '/api/answer/j1', { answers: { a: 'yes', b: 'no', c: 'no', d: 'yes' } }, P[1]);
  ok((await call('POST', '/api/answer/j1', { answers: { a: 'no', b: 'yes', c: 'part', d: 'no' } }, P[0])).status === 409, 'повторная отправка отклонена');
  await closeIt('j1');
  ok((await scoreOf(P[0], 'j1')).auto === 4 && (await scoreOf(P[1], 'j1')).auto === 0, 'спорный пункт принимает оба ярлыка: баллы 4 и 0');
  d = (await call('GET', '/api/step/j1', null, P[0])).data;
  ok(d.answer.detail.length === 4 && d.step.items[2].accept.length === 2 && d.results.n === 2, 'после закрытия виден разбор по пунктам');

  // Проверка (quiz)
  await to('q1');
  ok((await call('POST', '/api/answer/q1', { answers: [1, 0] }, P[0])).status === 400, 'неполный тест отклонён');
  await call('POST', '/api/answer/q1', { answers: [1, 0, 1] }, P[0]);
  await call('POST', '/api/answer/q1', { answers: [0, 0, 0] }, P[1]);
  await closeIt('q1');
  ok((await scoreOf(P[0], 'q1')).auto === 3 && (await scoreOf(P[1], 'q1')).auto === 1, 'тест оценён по ключу');

  // Учитель модели
  await to('th');
  ok((await call('POST', '/api/answer/th', { picked: [] }, P[0])).status === 400, 'без примеров отправить нельзя');
  ok((await call('POST', '/api/answer/th', { picked: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'] }, P[0])).status === 200, 'опыт засчитан');
  await call('POST', '/api/answer/th', { picked: ['p1', 'p4'] }, P[1]);
  await closeIt('th');
  d = (await call('GET', '/api/step/th', null, P[0])).data;
  ok(d.answer.payload.right === 2 && d.results.n === 2 && d.results.total === 2, 'модель обучилась на выбранных примерах и разобрала проверки');

  // Конвейер
  await to('pl');
  d = (await call('GET', '/api/step/pl', null, P[0])).data;
  ok(d.step.items.every((it) => !('truth' in it) && 'model' in it && 'conf' in it) && d.step.scenarios.every((sc) => !('min' in sc)), 'верные ответы и диапазоны скрыты до закрытия');
  // Ошибки модели: l2, l3, l5. Участник 0 исправляет все три верно.
  const perfect = { l1: 'fin', l2: 'fin', l3: 'road', l4: 'road', l5: 'med', l6: 'med' };
  ok((await call('POST', '/api/answer/pl', { labels: { ...perfect, l1: 'zzz' }, thresholds: { s1: 0.7, s2: 0.95 } }, P[0])).status === 400, 'неизвестная тема отклонена');
  ok((await call('POST', '/api/answer/pl', { labels: perfect, thresholds: { s1: 0.7 } }, P[0])).status === 400, 'нужен порог для каждого случая');
  ok((await call('POST', '/api/answer/pl', { labels: perfect, thresholds: { s1: 0.7, s2: 0.95 } }, P[0])).status === 200, 'ответ конвейера принят');
  // Участник 1: исправил одну ошибку, испортил один верный ответ, пороги мимо диапазонов.
  await call('POST', '/api/answer/pl', { labels: { l1: 'road', l2: 'fin', l3: 'med', l4: 'road', l5: 'fin', l6: 'med' }, thresholds: { s1: 0.9, s2: 0.8 } }, P[1]);
  // Участник 2: ничего не менял, пороги верные.
  await call('POST', '/api/answer/pl', { thresholds: { s1: 0.6, s2: 1 } }, P[2]);
  await closeIt('pl');
  ok((await scoreOf(P[0], 'pl')).auto === 5, 'все ошибки исправлены и оба порога верны: 5 баллов');
  ok((await scoreOf(P[1], 'pl')).auto === 0, 'одна исправленная минус одна испорченная и пороги мимо: 0 баллов');
  ok((await scoreOf(P[2], 'pl')).auto === 2, 'без правок, но пороги верны: 2 балла');
  d = (await call('GET', '/api/step/pl', null, P[0])).data;
  ok(d.step.items[1].truth === 'fin' && d.results.items[1].fixed === 2 && d.results.scenarios[0].ok === 2, 'после закрытия видны ключ и итоги зала');

  // Форма: баллы за полноту и критерии ведущего
  await to('fm');
  const rows3 = [
    { what: 'Разбираем обращения', kind: 'Категория' }, { what: 'Считаем заявки', kind: 'Число' }, { what: 'Готовим справки', kind: 'Пока неясно' },
    { what: '', kind: '' },
  ];
  ok((await call('POST', '/api/answer/fm', { rows: [], fields: { ideas: '' } }, P[0])).status === 400, 'пустая форма отклонена');
  ok((await call('POST', '/api/answer/fm', { rows: rows3.slice(0, 1), fields: { ideas: 'коротко' } }, P[1])).status === 200, 'неполная форма принимается');
  ok((await scoreOf(P[1], 'fm')).auto === 1, 'у неполной формы только 1 балл полноты: тип указан, но процессов мало и идеи короткие');
  ok((await call('POST', '/api/answer/fm', { rows: rows3, fields: { ideas: 'Сортировка писем и прогноз заявок' } }, P[0])).status === 200, 'полная форма принята');
  d = (await call('GET', '/api/step/fm', null, P[0])).data;
  ok(d.answer.payload.rows.length === 3 && d.answer.auto === 4 && d.answer.detail.length === 3, 'полнота посчитана сразу: 4 балла из 4');
  const p0 = (await A('GET', '/api/admin/overview')).data.participants.find((p) => p.login === 'user0').id;
  ok((await A('POST', '/api/admin/grade', { participantId: p0, activityId: 'fm', quality: { c1: 3, c2: 1 } })).status === 400, 'оценка выше максимума критерия отклонена');
  ok((await A('POST', '/api/admin/grade', { participantId: p0, activityId: 'fm', quality: { c1: 2 } })).status === 400, 'нужны оценки по всем критериям');
  ok((await A('POST', '/api/admin/grade', { participantId: p0, activityId: 'j1', quality: {} })).status === 400, 'автоматическое задание ведущий не оценивает');
  ok((await A('POST', '/api/admin/grade', { participantId: p0, activityId: 'fm', quality: { c1: 2, c2: 1 }, comment: 'Хорошо' })).status === 200, 'оценка по критериям поставлена');
  ok((await call('POST', '/api/answer/fm', { rows: rows3, fields: { ideas: 'Сортировка писем и прогноз заявок, версия 2' } }, P[0])).status === 200, 'форму можно отправить повторно');
  d = (await call('GET', '/api/step/fm', null, P[0])).data;
  ok(d.answer.quality.c1 === 2 && d.answer.comment === 'Хорошо', 'оценка ведущего сохраняется при повторной отправке');
  ok((await scoreOf(P[0], 'fm')).quality === 3, 'участник видит сумму оценки ведущего');

  // Журнал и выгрузки
  const g = (await A('GET', '/api/admin/gradebook')).data;
  const total0 = g.rows.find((r) => r.id === p0).total;
  // user0: n2 2 + j1 4 + q1 3 + pl 5 + fm (4 + 3)
  ok(total0 === 2 + 4 + 3 + 5 + 7, `итог участника сложен верно (${total0})`);
  ok(g.maxTotal === 2 + 4 + 3 + (3 + 2) + (4 + 4), `максимум за курс посчитан (${g.maxTotal})`);
  ok(g.rows.find((r) => r.id === p0).polls === 4, 'участие в опросах посчитано');
  const fetchBuf = async (url, cookie) => Buffer.from(await (await fetch(BASE + url, { headers: cookie ? { Cookie: cookie } : {} })).arrayBuffer());
  const summary = await fetchBuf('/api/admin/export.csv', admin);
  ok(summary[0] === 0xef && summary[1] === 0xbb && summary[2] === 0xbf && summary.toString('utf8').trim().split('\r\n').length === 13, 'сводная выгрузка: метка кодировки, заголовок и 12 участников');
  const detailCsv = (await fetchBuf('/api/admin/export-detail.csv', admin)).toString('utf8');
  ok(detailCsv.includes('Конвейер') && detailCsv.includes('Конкретность: 2 из 2') && detailCsv.includes('Не меньше 3 процессов'), 'отчёт для организаторов содержит ответы и разбор оценок');
  ok((await call('GET', '/api/admin/export-detail.csv')).status === 401, 'отчёт закрыт без входа');

  // Экран проектора
  await to('i1');
  d = (await A('GET', '/api/admin/present')).data;
  ok(d.step.id === 'i1' && d.clicks === 2 && !('notes' in d.step), 'экран проектора получает текущий шаг без заметок');
  await to('pl');
  d = (await A('GET', '/api/admin/present')).data;
  ok(d.status === 'closed' && d.results && d.step.items[1].truth === 'fin', 'закрытое задание на проекторе показывает результаты');

  // Материалы
  ok((await call('GET', '/materials/m1')).status === 401, 'материал закрыт без входа');
  ok((await call('GET', '/materials/m1', null, P[0])).status === 403, 'неоткрытый материал недоступен');
  await A('POST', '/api/admin/material/m1/status', { open: true });
  const mat = await call('GET', '/materials/m1', null, P[0]);
  ok(mat.status === 200 && (mat.headers.get('content-security-policy') || '').includes('sandbox'), 'открытый материал отдаётся изолированно');

  // Опрос с несколькими ответами
  await to('mp');
  ok((await call('POST', '/api/answer/mp', { choices: [] }, P[0])).status === 400, 'без выбранных вариантов ответ отклонён');
  ok((await call('POST', '/api/answer/mp', { choices: [9] }, P[0])).status === 400, 'несуществующий вариант отклонён');
  ok((await call('POST', '/api/answer/mp', { choices: [0, 2, 2] }, P[0])).status === 200, 'несколько вариантов приняты');
  await call('POST', '/api/answer/mp', { choices: [2] }, P[1]);
  await closeIt('mp');
  d = (await call('GET', '/api/step/mp', null, P[0])).data;
  ok(d.results.counts.join() === '1,0,2' && d.answer.payload.choices.join() === '0,2', 'результаты опроса с несколькими ответами посчитаны');

  // Лента блока: все открытые шаги подряд
  const feed = await call('GET', '/api/feed/f1', null, P[0]);
  ok(feed.status === 200 && feed.data.steps.length === 11 && feed.data.lesson.day === 1, 'лента блока содержит все открытые шаги');
  ok(feed.data.steps.every((x) => !('notes' in x.step)), 'в ленте нет заметок ведущего');
  ok((await call('GET', '/api/feed/f1')).status === 401, 'лента закрыта без входа');

  // Пройти заново: в зачёт идёт лучший результат
  ok((await call('POST', '/api/retake/p1', { choice: 0 }, P[0])).status === 400, 'опрос пересдать нельзя');
  await closeIt('fm');
  ok((await call('POST', '/api/retake/fm', { rows: [], fields: {} }, P[0])).status === 400, 'форму, которую оценивает ведущий, пересдать нельзя');
  d = (await call('GET', '/api/step/j1', null, P[1])).data;
  ok(d.canRetake === true && d.answer.auto === 0 && d.answer.attempts === 1, 'закрытое задание можно пройти заново');
  ok((await call('POST', '/api/retake/j1', { answers: { a: 'no', b: 'yes', c: 'yes', d: 'no' } }, P[1])).status === 200, 'пересдача принята');
  d = (await call('GET', '/api/step/j1', null, P[1])).data;
  ok(d.answer.auto === 4 && d.answer.attempts === 2 && d.answer.firstScore === 0 && d.answer.retaken === true, 'лучший результат заменил прежний, первая попытка запомнена');
  await call('POST', '/api/retake/j1', { answers: { a: 'yes', b: 'no', c: 'no', d: 'yes' } }, P[1]);
  d = (await call('GET', '/api/step/j1', null, P[1])).data;
  ok(d.answer.auto === 4 && d.answer.attempts === 3, 'худшая попытка баллы не снижает');
  ok(JSON.stringify(d.answer.history.map((x) => [x.n, x.score])) === '[[1,0],[2,4],[3,0]]', 'история хранит балл каждой попытки по порядку');
  d = (await call('GET', '/api/step/j1', null, P[5])).data;
  ok(d.answer === null && d.canRetake === true, 'пропустивший видит, что может пройти задание');
  ok((await call('POST', '/api/retake/j1', { answers: { a: 'no', b: 'yes', c: 'part', d: 'no' } }, P[5])).status === 200, 'пропустивший прошёл задание после занятия');
  d = (await call('GET', '/api/step/j1', null, P[5])).data;
  ok(d.answer.auto === 4 && d.answer.retaken === true && d.answer.attempts === 1, 'ответ после занятия засчитан и помечен');
  await A('POST', '/api/admin/activity/j1/status', { status: 'open' });
  ok((await call('POST', '/api/retake/j1', { answers: { a: 'no', b: 'yes', c: 'part', d: 'no' } }, P[1])).status === 409, 'пока задание открыто, пересдача недоступна');
  await closeIt('j1');
  const csv2 = (await fetchBuf('/api/admin/export-detail.csv', admin)).toString('utf8');
  ok(csv2.includes('Баллы первой попытки') && csv2.includes('Пройдено после занятия'), 'в отчёте для организаторов видны попытки');

  // Конспекты по дням и сценарий ведущего
  const notes = await call('GET', '/materials/day1-notes', null, P[0]);
  ok(notes.status === 200 && notes.text.includes('Тестовый урок') && notes.text.includes('Объяснение'), 'конспект дня открыт участнику без команды ведущего');
  ok(!notes.text.includes('Подсказки ведущему') && !notes.text.includes('Заметки ведущего'), 'в конспекте участника нет подсказок ведущего');
  ok((await call('GET', '/materials/day1-host', null, P[0])).status === 403, 'сценарий ведущего участнику недоступен');
  const hostPage = await call('GET', '/materials/day1-host', null, admin);
  ok(hostPage.status === 200 && hostPage.text.includes('Подсказки ведущему') && hostPage.text.includes('Заметки ведущего'), 'сценарий ведущего содержит подсказки');
  // Слайды лекции из колоды
  const slide = await call('GET', '/slide/role?f=2', null, P[0]);
  ok(slide.status === 200 && slide.text.includes('Роль советника') && slide.text.includes('fragment'), 'слайд лекции открывается участнику');
  ok(!slide.text.includes('Перед первым кликом') && !slide.text.includes('<aside'), 'в слайде нет заметок ведущего');
  ok((await call('GET', '/slide/role', null, null)).status === 401, 'слайд закрыт для невошедших');
  ok((await call('GET', '/slide/net-takogo', null, admin)).status === 404, 'неизвестный слайд даёт 404');
  await to('p1');
  ok(!(await call('GET', '/materials/day1-notes', null, P[0])).text.includes('Что вы делали?'), 'конспект участника показывает только пройденное');
  ok(!(await call('GET', '/api/state', null, P[0])).data.materials.some((m) => m.id.includes('notes')), 'конспекты не засоряют вкладку материалов');

  // Права ведущего и очистка
  const person = (await A('GET', `/api/admin/participant/${p0}`)).data;
  ok(!('pass_hash' in person.participant) && person.answers.length >= 6, 'карточка участника без хеша пароля, со всеми ответами');
  ok((await call('GET', `/api/admin/participant/${p0}`, null, P[1])).status === 401, 'участник не видит чужую карточку');
  ok((await A('DELETE', `/api/admin/answer/${p0}/q1`)).status === 200, 'ведущий удалил ответ');
  ok((await A('POST', '/api/admin/reset', { confirm: 'да' })).status === 400, 'очистка требует слова-подтверждения');
  ok((await A('POST', '/api/admin/reset', { confirm: 'УДАЛИТЬ' })).status === 200, 'очистка выполнена');
  const ov = (await A('GET', '/api/admin/overview')).data;
  ok(ov.participants.length === 0 && ov.live.index === -1 && ov.steps.every((s) => s.answered === 0), 'после очистки база пустая, урок не начат');
}

const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
  env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, ADMIN_PASSWORD: adminPassword, JOIN_CODE: joinCode, PUBLIC_URL: '', CONTENT_PATH: path.join(__dirname, 'fixture-content.js') },
  stdio: ['ignore', 'ignore', 'inherit'],
});

main()
  .then(() => console.log(`Все проверки пройдены: ${checks}`))
  .catch((e) => { console.error(e.message); process.exitCode = 1; })
  .finally(() => {
    server.kill();
    setTimeout(() => fs.rmSync(dataDir, { recursive: true, force: true }), 300);
  });

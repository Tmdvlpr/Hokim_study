'use strict';
// Автопроверка платформы. Поднимает сервер на временной базе и прогоняет 30 участников
// через регистрацию, все типы заданий, материалы и права ведущего. Запуск: node test/smoke.js

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const content = require('../content');

const PORT = 3999;
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seminar-test-'));
const secret = () => crypto.randomBytes(8).toString('hex');
const adminPassword = secret();
const joinCode = '424242';
const act = (id) => content.activities.find((a) => a.id === id);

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

  // Вход ведущего
  ok((await call('GET', '/api/admin/overview')).status === 401, 'панель ведущего закрыта без входа');
  ok((await call('POST', '/api/admin/login', { password: 'wrong' })).status === 401, 'неверный пароль ведущего отклонён');
  const admin = (await call('POST', '/api/admin/login', { password: adminPassword })).cookie;
  ok(admin, 'ведущий вошёл');
  const setStatus = async (id, status) =>
    ok((await call('POST', `/api/admin/activity/${id}/status`, { status }, admin)).status === 200, `статус ${id} → ${status}`);

  // Регистрация
  const reg = (over) => call('POST', '/api/register', { name: 'Проверочный Участник', district: 'г. Гулистан', login: 'proverka', password: secret(), code: joinCode, ...over });
  ok((await reg({ code: '000000' })).status === 400, 'неверный код семинара отклонён');
  ok((await reg({ name: 'Имя' })).status === 400, 'короткое ФИО отклонено');
  ok((await reg({ login: 'a b' })).status === 400, 'логин с пробелом отклонён');
  ok((await reg({ password: '12345' })).status === 400, 'короткий пароль отклонён');
  const P = [];
  const passwords = [];
  for (let i = 0; i < 30; i++) {
    passwords.push(secret());
    const r = await call('POST', '/api/register', { name: `Тестов Участник ${i}`, district: 'г. Гулистан', login: `User${i}`, password: passwords[i], code: joinCode });
    ok(r.status === 200 && r.cookie, `участник ${i} зарегистрирован`);
    P.push(r.cookie);
  }
  ok((await reg({ login: 'user1' })).status === 400, 'занятый логин отклонён (без учёта регистра)');
  ok((await reg({ name: 'ТЕСТОВ  участник 1' })).status === 400, 'повторное ФИО отклонено');
  ok((await call('GET', '/api/state')).data.me === null, 'без входа участник не определён');
  ok((await call('GET', '/api/state')).data.joinCode === undefined, 'код семинара не раскрывается без входа');
  const dbFile = fs.readFileSync(path.join(dataDir, 'seminar.db'));
  ok(!dbFile.includes(Buffer.from(passwords[0])), 'пароль не хранится в базе в открытом виде');

  // Вход, выход, смена пароля
  ok((await call('POST', '/api/login', { login: 'user0', password: 'wrong-password' })).status === 401, 'неверный пароль отклонён');
  ok((await call('POST', '/api/login', { login: 'nobody', password: passwords[0] })).status === 401, 'неизвестный логин отклонён');
  const second = (await call('POST', '/api/login', { login: 'USER0', password: passwords[0] })).cookie;
  ok(second && second !== P[0], 'вход со второго устройства даёт новый сеанс');
  ok((await call('GET', '/api/state', null, second)).data.me.login === 'user0', 'кабинет открывается после входа');
  ok((await call('POST', '/api/logout', {}, second)).status === 200, 'выход выполнен');
  ok((await call('GET', '/api/state', null, second)).data.me === null, 'после выхода сеанс закрыт');
  ok((await call('GET', '/api/state', null, P[0])).data.me !== null, 'другой сеанс того же участника продолжает работать');
  const newPass = secret();
  ok((await call('POST', '/api/password', { current: 'wrong-password', next: newPass }, P[0])).status === 400, 'смена пароля требует текущий пароль');
  ok((await call('POST', '/api/password', { current: passwords[0], next: newPass }, P[0])).status === 200, 'пароль сменён');
  ok((await call('POST', '/api/login', { login: 'user0', password: passwords[0] })).status === 401, 'старый пароль больше не подходит');
  ok((await call('POST', '/api/login', { login: 'user0', password: newPass })).status === 200, 'новый пароль подходит');

  // Блокировка после 10 неверных попыток
  for (let i = 0; i < 10; i++) await call('POST', '/api/login', { login: 'user29', password: 'wrong-password' });
  ok((await call('POST', '/api/login', { login: 'user29', password: passwords[29] })).status === 429, 'после 10 неверных попыток вход заблокирован');
  const p29 = (await call('GET', '/api/admin/overview', null, admin)).data.participants.find((p) => p.login === 'user29').id;
  const temp = (await call('POST', `/api/admin/participant/${p29}/password`, {}, admin)).data.password;
  ok(temp && temp.length === 8, 'ведущий получил временный пароль');
  ok((await call('GET', '/api/state', null, P[29])).data.me === null, 'сброс пароля закрывает старые сеансы');
  const relogin = await call('POST', '/api/login', { login: 'user29', password: temp });
  ok(relogin.status === 200, 'временный пароль подходит и снимает блокировку');
  P[29] = relogin.cookie;

  // Материалы
  const mat = content.materials[0];
  ok((await call('GET', `/materials/${mat.id}`)).status === 401, 'материал закрыт без входа');
  ok((await call('GET', `/materials/${mat.id}`, null, P[0])).status === 403, 'неоткрытый материал участнику недоступен');
  ok((await call('GET', '/api/state', null, P[0])).data.materials[0].open === false, 'в кабинете материал помечен как закрытый');
  ok((await call('POST', `/api/admin/material/${mat.id}/status`, { open: true }, admin)).status === 200, 'ведущий открыл материал');
  const matRes = await call('GET', `/materials/${mat.id}`, null, P[0]);
  ok(matRes.status === 200 && matRes.text.includes('<section'), 'открытый материал отдаётся участнику');
  ok(!matRes.text.includes('<aside'), 'в слайдах для участников нет заметок ведущего');
  ok((matRes.headers.get('content-security-policy') || '').includes('sandbox'), 'HTML-материал изолирован');

  // Закрытое задание недоступно
  ok((await call('GET', '/api/activity/acc90', null, P[0])).status === 403, 'неоткрытое задание не читается');
  ok((await call('POST', '/api/answer/acc90', { choice: 0 }, P[0])).status === 409, 'в неоткрытое задание нельзя ответить');
  ok((await call('GET', '/api/activity/acc90')).status === 401, 'задание закрыто без входа');

  // Опрос
  await setStatus('acc90', 'open');
  ok((await call('POST', '/api/answer/acc90', { choice: null }, P[0])).status === 400, 'пустой выбор отклонён');
  ok((await call('POST', '/api/answer/acc90', { choice: 7 }, P[0])).status === 400, 'несуществующий вариант отклонён');
  for (let i = 0; i < 30; i++) ok((await call('POST', '/api/answer/acc90', { choice: i % 3 }, P[i])).status === 200, `голос ${i}`);
  ok((await call('POST', '/api/answer/acc90', { choice: 2 }, P[0])).status === 200, 'голос можно изменить, пока опрос открыт');
  let d = (await call('GET', '/api/activity/acc90', null, P[0])).data;
  ok(d.results === null && d.activity.reveal === undefined, 'до закрытия результаты и разбор скрыты');
  await setStatus('acc90', 'closed');
  d = (await call('GET', '/api/activity/acc90', null, P[0])).data;
  ok(d.results.counts.reduce((s, x) => s + x, 0) === 30 && d.results.counts[2] === 11, 'результаты опроса посчитаны');
  ok((await call('POST', '/api/answer/acc90', { choice: 1 }, P[0])).status === 409, 'после закрытия ответ не принимается');

  // Упражнение «10 обращений»
  const cls = act('classify10');
  await setStatus('classify10', 'open');
  d = (await call('GET', '/api/activity/classify10', null, P[0])).data;
  ok(d.activity.items.every((it) => !('accept' in it) && !('why' in it)), 'ключ упражнения скрыт до закрытия');
  const perfect = Object.fromEntries(cls.items.map((it) => [it.id, it.accept[0]]));
  const allWater = Object.fromEntries(cls.items.map((it) => [it.id, 'water']));
  ok((await call('POST', '/api/answer/classify10', { answers: { a1: 'water' } }, P[0])).status === 400, 'неполный ответ отклонён');
  ok((await call('POST', '/api/answer/classify10', { answers: perfect }, P[0])).status === 200, 'полный верный ответ принят');
  ok((await call('POST', '/api/answer/classify10', { answers: allWater }, P[0])).status === 409, 'повторная отправка отклонена');
  for (let i = 1; i < 30; i++) ok((await call('POST', '/api/answer/classify10', { answers: allWater }, P[i])).status === 200, `классификация ${i}`);
  let st = (await call('GET', '/api/state', null, P[0])).data;
  ok(st.activities.find((a) => a.id === 'classify10').score === null, 'балл скрыт до закрытия');
  await setStatus('classify10', 'closed');
  st = (await call('GET', '/api/state', null, P[0])).data;
  ok(st.activities.find((a) => a.id === 'classify10').score === cls.items.length, 'верные ответы дают максимум');
  const waterScore = cls.items.filter((it) => it.accept.includes('water')).length;
  st = (await call('GET', '/api/state', null, P[1])).data;
  ok(st.activities.find((a) => a.id === 'classify10').score === waterScore, 'спорные обращения засчитаны по двум темам');
  d = (await call('GET', '/api/activity/classify10', null, P[1])).data;
  ok(d.activity.items[0].accept && d.results.n === 30, 'после закрытия участник видит ключ и результаты');
  ok(Math.abs(d.results.avg - (cls.items.length + 29 * waterScore) / 30) < 1e-9, 'средний балл зала посчитан');

  // Итоговый тест
  const test = act('test1');
  await setStatus('test1', 'open');
  d = (await call('GET', '/api/activity/test1', null, P[0])).data;
  ok(d.activity.questions.every((x) => !('correct' in x)), 'ключ теста скрыт до закрытия');
  ok((await call('POST', '/api/answer/test1', { answers: [0, 1] }, P[0])).status === 400, 'неполный тест отклонён');
  ok((await call('POST', '/api/answer/test1', { answers: test.questions.map((x) => x.correct) }, P[0])).status === 200, 'тест принят');
  ok((await call('POST', '/api/answer/test1', { answers: test.questions.map(() => 0) }, P[1])).status === 200, 'тест принят (2)');
  await setStatus('test1', 'closed');
  st = (await call('GET', '/api/state', null, P[0])).data;
  ok(st.activities.find((a) => a.id === 'test1').score === test.questions.length, 'тест оценён на максимум');
  st = (await call('GET', '/api/state', null, P[1])).data;
  ok(st.activities.find((a) => a.id === 'test1').score === test.questions.filter((x) => x.correct === 0).length, 'тест оценён по ключу');

  // Число и текст
  await setStatus('forecast', 'open');
  ok((await call('POST', '/api/answer/forecast', { value: '' }, P[0])).status === 400, 'пустое число отклонено');
  ok((await call('POST', '/api/answer/forecast', { value: 'много' }, P[0])).status === 400, 'нечисловой ответ отклонён');
  for (let i = 0; i < 5; i++) ok((await call('POST', '/api/answer/forecast', { value: String(1650 + i * 25) }, P[i])).status === 200, `прогноз ${i}`);
  await setStatus('forecast', 'closed');
  d = (await call('GET', '/api/activity/forecast', null, P[0])).data;
  ok(d.results.min === 1650 && d.results.max === 1750 && d.results.median === 1700, 'вилка прогнозов посчитана');
  await setStatus('expect', 'open');
  ok((await call('POST', '/api/answer/expect', { text: '   ' }, P[0])).status === 400, 'пустой текст отклонён');
  ok((await call('POST', '/api/answer/expect', { text: '<b>Понять, где ИИ полезен</b>' }, P[0])).status === 200, 'текст принят');

  // Форма воркшопа и ручная оценка
  await setStatus('workshop1', 'open');
  const form = {
    fields: { group: '2', ideas: 'Сортировка обращений (классификация). Прогноз заявок (число).' },
    rows: [
      { what: 'Разбираем входящие обращения', time: '1–3 часа', kind: 'Категория (классификация)', data: 'Да' },
      { what: 'Готовим сводку по заявкам', time: 'Меньше часа', kind: 'Число (прогноз)', data: 'Не знаю' },
      { what: '', time: '', kind: '', data: '' },
    ],
  };
  ok((await call('POST', '/api/answer/workshop1', { fields: { ideas: '' }, rows: form.rows }, P[0])).status === 400, 'обязательное поле проверяется');
  ok((await call('POST', '/api/answer/workshop1', { fields: form.fields, rows: [form.rows[0]] }, P[0])).status === 400, 'минимум строк проверяется');
  ok((await call('POST', '/api/answer/workshop1', form, P[0])).status === 200, 'форма принята');
  d = (await call('GET', '/api/activity/workshop1', null, P[0])).data;
  ok(d.answer.payload.rows.length === 2, 'пустая строка формы отброшена');
  const p0 = (await call('GET', '/api/admin/overview', null, admin)).data.participants.find((p) => p.login === 'user0').id;
  ok((await call('POST', '/api/admin/grade', { participantId: p0, activityId: 'workshop1', score: 6 }, admin)).status === 400, 'оценка выше максимума отклонена');
  ok((await call('POST', '/api/admin/grade', { participantId: p0, activityId: 'test1', score: 3 }, admin)).status === 400, 'автотест нельзя оценить вручную');
  ok((await call('POST', '/api/admin/grade', { participantId: p0, activityId: 'workshop1', score: 4, comment: 'Хорошо' }, admin)).status === 200, 'оценка поставлена');
  ok((await call('POST', '/api/answer/workshop1', form, P[0])).status === 200, 'форму можно отправить повторно');
  st = (await call('GET', '/api/state', null, P[0])).data;
  ok(st.activities.find((a) => a.id === 'workshop1').score === 4, 'ручная оценка видна участнику и сохраняется при повторной отправке');

  // Права ведущего: всё по любому участнику
  const person = (await call('GET', `/api/admin/participant/${p0}`, null, admin)).data;
  ok(person.participant.login === 'user0' && !('pass_hash' in person.participant), 'карточка участника без хеша пароля');
  ok(person.answers.length === 6, 'ведущий видит все ответы участника');
  ok((await call('GET', `/api/admin/participant/${p0}`, null, P[1])).status === 401, 'участник не видит чужую карточку');
  await setStatus('test1', 'open');
  const p1 = (await call('GET', '/api/admin/overview', null, admin)).data.participants.find((p) => p.login === 'user1').id;
  ok((await call('DELETE', `/api/admin/answer/${p1}/test1`, null, admin)).status === 200, 'ведущий удалил ответ');
  ok((await call('POST', '/api/answer/test1', { answers: test.questions.map((x) => x.correct) }, P[1])).status === 200, 'после удаления ответа участник отвечает заново');

  // Журнал и выгрузка
  const g = (await call('GET', '/api/admin/gradebook', null, admin)).data;
  ok(g.rows.length === 30 && g.maxTotal === 34, 'журнал содержит всех участников, максимум 34');
  ok(g.rows.find((r) => r.id === p0).total === cls.items.length + test.questions.length + 4, 'итог участника сложен верно');
  ok(g.rows.find((r) => r.id === p0).polls === 3, 'участие в опросах посчитано');
  // Сырые байты: при чтении текста fetch сам отбрасывает метку кодировки.
  const csv = Buffer.from(await (await fetch(BASE + '/api/admin/export.csv', { headers: { Cookie: admin } })).arrayBuffer());
  ok(csv[0] === 0xef && csv[1] === 0xbb && csv[2] === 0xbf, 'CSV начинается с метки кодировки для Excel');
  ok(csv.toString('utf8').trim().split('\r\n').length === 31, 'CSV: заголовок и 30 строк участников');
  ok((await call('GET', '/api/admin/export.csv')).status === 401, 'выгрузка закрыта без входа');

  // Участники и очистка
  ok((await call('POST', `/api/admin/participant/${p0}`, { name: 'Тестов Участник 1', district: '' }, admin)).status === 400, 'дубль ФИО при правке отклонён');
  ok((await call('POST', `/api/admin/participant/${p0}`, { name: 'Исправленный Участник', district: 'г. Янгиер' }, admin)).status === 200, 'ФИО исправлено');
  ok((await call('DELETE', `/api/admin/participant/${p0}`, null, admin)).status === 200, 'участник удалён');
  ok((await call('GET', '/api/state', null, P[0])).data.me === null, 'удалённый участник вышел');
  ok((await call('GET', '/api/admin/activity/classify10', null, admin)).data.results.n === 29, 'ответы удалённого участника удалены');
  ok((await call('POST', '/api/admin/reset', { confirm: 'да' }, admin)).status === 400, 'очистка требует слова-подтверждения');
  ok((await call('POST', '/api/admin/reset', { confirm: 'УДАЛИТЬ' }, admin)).status === 200, 'очистка выполнена');
  const ov = (await call('GET', '/api/admin/overview', null, admin)).data;
  ok(ov.participants.length === 0 && ov.activities.every((a) => a.status === 'locked' && a.answered === 0) && !ov.materials[0].open, 'после очистки база пустая');
}

const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
  env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, ADMIN_PASSWORD: adminPassword, JOIN_CODE: joinCode, PUBLIC_URL: '' },
  stdio: ['ignore', 'ignore', 'inherit'],
});

main()
  .then(() => console.log(`Все проверки пройдены: ${checks}`))
  .catch((e) => { console.error(e.message); process.exitCode = 1; })
  .finally(() => {
    server.kill();
    setTimeout(() => fs.rmSync(dataDir, { recursive: true, force: true }), 300);
  });

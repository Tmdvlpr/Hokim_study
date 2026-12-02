'use strict';
// Проверка содержания уроков. Запуск из папки проекта:
//   node platform/content/validate.js                       все блоки
//   node platform/content/validate.js platform/content/b1.js   один блок
// Печатает ОШИБКА (исправить обязательно) и ПРЕДУПРЕЖДЕНИЕ (прочитать), для опытов — пробные расчёты.

const fs = require('node:fs');
const path = require('node:path');
const NB = require('../public/nb.js');

const files = process.argv.length > 2
  ? process.argv.slice(2).map((f) => path.resolve(f))
  : fs.readdirSync(__dirname).filter((f) => /^b\d+\.js$/.test(f)).map((f) => path.join(__dirname, f));

let errors = 0;
let warnings = 0;
let where = '';
const err = (m) => { errors++; console.log(`ОШИБКА [${where}] ${m}`); };
const warn = (m) => { warnings++; console.log(`ПРЕДУПРЕЖДЕНИЕ [${where}] ${m}`); };
const info = (m) => console.log(`  ${m}`);

const L = '\\p{L}';
const FORBIDDEN = new RegExp(
  `(?<![${L}])(нейросет${L}*|нейронн${L}*|языков${L}+ модел${L}*|LLM|GPT|ChatGPT|Gemini|DeepSeek|Claude|Яндекс${L}*|Минцифр${L}*|министерств${L}*|НАПП|указ(?:а|е|у|ом|ы|ов|ах)?|водоканал${L}*|электросет${L}*|постановлени${L}*|закон${L}*)(?![${L}])`,
  'iu',
);
const TITLE_OK = new RegExp(`^\\s+хоким${L}*\\s+по\\s+цифровизации\\s+и\\s+искусственному\\s+интеллекту`, 'iu');
const PROGRAMME_PHRASES = ['роль советника', 'советника и хокимията'];

function lintText(text, at) {
  const bad = new RegExp(FORBIDDEN.source, 'giu');
  // «нормы законов» есть в программе дня 2 («Проверка и безопасность»): эта фраза допустима.
  const checked = text.replace(/нормы законов/giu, '');
  let f;
  while ((f = bad.exec(checked))) {
    if (!/^закономерн/i.test(f[0])) err(`${at}: слова «${f[0]}» нет в программе, убрать`);
  }
  const re = new RegExp(`(?<![${L}])советник${L}*`, 'giu');
  let m;
  while ((m = re.exec(text))) {
    const after = text.slice(m.index + m[0].length);
    const around = text.slice(Math.max(0, m.index - 6), m.index + m[0].length + 22).toLowerCase();
    if (TITLE_OK.test(after)) continue;
    if (PROGRAMME_PHRASES.some((p) => around.includes(p))) continue;
    err(`${at}: должность надо писать дословно «советник хокима по цифровизации и искусственному интеллекту», найдено «${text.slice(m.index, m.index + 40)}»`);
  }
}

function lintAll(value, at) {
  if (typeof value === 'string') lintText(value, at);
  else if (Array.isArray(value)) value.forEach((v, i) => lintAll(v, `${at}[${i}]`));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) lintAll(v, `${at}.${k}`);
}

const words = (s) => String(s || '').split(/\s+/).filter(Boolean).length;
const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
const isArr = (v, min, max) => Array.isArray(v) && v.length >= min && v.length <= max;
const ID = /^[a-z0-9-]+$/;
const ids = new Map();

const BLOCKS = {
  p: ['text'], h: ['text'], cards: ['items'], compare: ['left', 'right'], flow: ['steps'], nested: ['layers'],
  quote: ['text'], note: ['text'], warn: ['text'], list: ['items'], table: ['head', 'rows'], bars: ['items'],
};

function blockWords(b) {
  const parts = [];
  const walk = (v) => { if (typeof v === 'string') parts.push(v); else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
  const { t, click, ...rest } = b;
  walk(rest);
  return words(parts.join(' '));
}

// Слайд из колоды лекции: блоков нет, запрещённые слова ищет общая проверка по всему шагу.
function checkSlide(s) {
  if (!isStr(s.title)) err('у слайда нет заголовка');
}

function checkInfo(s) {
  if (!isStr(s.lead)) warn('нет lead (одна-две фразы под заголовком)');
  if (!isArr(s.blocks, 1, 12)) return err('blocks: нужен массив из 1–12 блоков');
  let total = words(s.lead);
  let clicks = 0;
  s.blocks.forEach((b, i) => {
    const need = BLOCKS[b && b.t];
    if (!need) return err(`blocks[${i}]: неизвестный тип «${b && b.t}»`);
    for (const k of need) if (b[k] == null) err(`blocks[${i}] (${b.t}): нет поля ${k}`);
    if (b.t === 'cards' && !isArr(b.items, 2, 4)) err(`blocks[${i}]: карточек должно быть 2–4`);
    if (b.t === 'flow' && !isArr(b.steps, 2, 5)) err(`blocks[${i}]: шагов цепочки должно быть 2–5`);
    if (b.t === 'nested' && !isArr(b.layers, 2, 4)) err(`blocks[${i}]: колец должно быть 2–4`);
    if (b.t === 'bars') (b.items || []).forEach((x, j) => { if (!(x.value >= 0 && x.value <= 100)) err(`blocks[${i}].items[${j}].value: от 0 до 100`); });
    if (b.click) clicks++;
    total += blockWords(b);
  });
  if (total > 110) err(`на экране ${total} слов, нужно не больше 70`);
  else if (total > 70) warn(`на экране ${total} слов, лучше не больше 70`);
  if (clicks > 6) warn(`блоков по клику ${clicks}, лучше не больше 6`);
}

function checkTask(s, loc) {
  if (!isStr(s.question)) err('нет question');
  const t = s.type;
  const scored = ['judge', 'quiz', 'pipeline', 'form'].includes(t) || (t === 'number' && s.fact != null);
  if (scored && !isArr(s.rules, 1, 8)) err('для задания с баллами нужен массив rules (за что баллы)');
  if (t === 'poll' || t === 'multi') {
    if (!isArr(s.options, 2, t === 'multi' ? 10 : 5) || !s.options.every(isStr)) err(`options: 2–${t === 'multi' ? 10 : 5} непустых вариантов`);
  } else if (t === 'text') {
    /* без обязательных полей */
  } else if (t === 'number') {
    if (typeof s.min !== 'number' || typeof s.max !== 'number' || s.min >= s.max) err('нужны числа min и max');
    if (s.fact != null) {
      if (typeof s.fact !== 'number') err('fact должно быть числом');
      if (!isArr(s.scoring, 1, 4) || !s.scoring.every((r) => r.pct > 0 && Number.isInteger(r.points) && r.points > 0)) err('scoring: [{ pct, points }] с целыми points');
    }
  } else if (t === 'judge') {
    if (!isArr(s.labels, 2, 8)) return err('labels: 2–8 ярлыков');
    if (!isArr(s.items, 4, 20)) return err('items: 4–20 пунктов');
    const lab = new Set(s.labels.map((l) => l.id));
    s.items.forEach((it, i) => {
      if (!ID.test(it.id || '')) err(`items[${i}].id: латиница, цифры, дефис`);
      if (!isStr(it.text)) err(`items[${i}]: нет text`);
      if (!isArr(it.accept, 1, 3) || !it.accept.every((a) => lab.has(a))) err(`items[${i}].accept: ярлыки из labels`);
      if (!isStr(it.why)) err(`items[${i}]: нет why`);
    });
  } else if (t === 'quiz') {
    if (!isArr(s.questions, 3, 10)) return err('questions: 3–10 вопросов');
    const longest = [];
    s.questions.forEach((q, i) => {
      if (!isStr(q.q)) err(`questions[${i}]: нет q`);
      if (!isArr(q.options, 2, 4) || !q.options.every(isStr)) return err(`questions[${i}].options: 2–4 варианта`);
      if (!Number.isInteger(q.correct) || q.correct < 0 || q.correct >= q.options.length) err(`questions[${i}].correct: номер варианта`);
      if (!isStr(q.why)) err(`questions[${i}]: нет why`);
      const len = q.options.map((o) => o.length);
      longest.push(len.indexOf(Math.max(...len)) === q.correct);
    });
    const n = longest.filter(Boolean).length;
    if (s.questions.length >= 4 && n / s.questions.length > 0.5) warn(`верный вариант самый длинный в ${n} вопросах из ${s.questions.length}, выровнять длину`);
    const spread = new Set(s.questions.map((q) => q.correct));
    if (s.questions.length >= 4 && spread.size < 2) warn('верный вариант всегда под одним номером');
  } else if (t === 'teacher') {
    if (!isArr(s.labels, 2, 2)) return err('labels: ровно 2 ярлыка');
    if (!isArr(s.pool, 12, 20)) return err('pool: 12–20 примеров');
    if (!isArr(s.test, 6, 10)) return err('test: 6–10 проверочных текстов');
    const lab = s.labels.map((l) => l.id);
    for (const [name, list] of [['pool', s.pool], ['test', s.test]]) {
      list.forEach((e, i) => {
        if (!ID.test(e.id || '')) err(`${name}[${i}].id`);
        if (!isStr(e.text)) err(`${name}[${i}].text`);
        if (!lab.includes(e.label)) err(`${name}[${i}].label: ярлык из labels`);
      });
    }
    const per = lab.map((l) => s.pool.filter((e) => e.label === l).length);
    if (per[0] !== per[1]) warn(`в pool ярлыки не поровну: ${per.join(' и ')}`);
    simulateTeacher(s, lab);
  } else if (t === 'pipeline') {
    if (!isArr(s.labels, 3, 5)) return err('labels: 3–5 тем');
    if (!isArr(s.items, 24, 30)) return err('items: 24–30 писем');
    if (!isArr(s.scenarios, 2, 2)) return err('scenarios: ровно 2 случая');
    const lab = new Set(s.labels.map((l) => l.id));
    s.items.forEach((it, i) => {
      if (!ID.test(it.id || '')) err(`items[${i}].id`);
      if (!isStr(it.text)) err(`items[${i}].text`);
      if (!lab.has(it.model) || !lab.has(it.truth)) err(`items[${i}]: model и truth из labels`);
      if (!(it.conf >= 0.5 && it.conf <= 0.99)) err(`items[${i}].conf: от 0,5 до 0,99`);
    });
    s.scenarios.forEach((sc, i) => {
      if (!isStr(sc.title) || !isStr(sc.text) || !isStr(sc.why)) err(`scenarios[${i}]: нужны title, text, why`);
      if (!(sc.min >= 0.5 && sc.max <= 1 && sc.min < sc.max)) err(`scenarios[${i}]: min и max от 0,5 до 1`);
    });
    simulatePipeline(s);
  } else if (t === 'form') {
    if (s.rows) {
      if (!isArr(s.rows.fields, 1, 8)) err('rows.fields: 1–8 полей');
      if (!(s.rows.min >= 1 && s.rows.max >= s.rows.min)) err('rows.min и rows.max');
    }
    if (!s.rows && !isArr(s.fields, 1, 8)) err('нужны rows или fields');
    if (!isArr(s.completeness, 1, 8)) err('completeness: 1–8 правил полноты');
    else {
      s.completeness.forEach((c, i) => {
        const ch = c.check || {};
        const known = ch.rows != null || ch.every != null || (ch.field != null && ch.min != null);
        if (!known) err(`completeness[${i}].check: { rows: n }, { every: 'поле' } или { field: 'поле', min: n }`);
        if (!Number.isInteger(c.points) || c.points < 1) err(`completeness[${i}].points`);
        if (ch.every != null && !(s.rows && s.rows.fields.some((f) => f.id === ch.every))) err(`completeness[${i}]: поле ${ch.every} не найдено в rows.fields`);
        if (ch.field != null && !(s.fields || []).some((f) => f.id === ch.field)) err(`completeness[${i}]: поле ${ch.field} не найдено в fields`);
      });
    }
    if (!isArr(s.rubric, 1, 5) || !s.rubric.every((r) => isStr(r.id) && isStr(r.label) && Number.isInteger(r.max) && r.max >= 1)) err('rubric: 1–5 критериев { id, label, max, hint }');
  } else {
    err(`неизвестный тип задания «${t}»`);
  }
}

function simulateTeacher(s, lab) {
  const acc = (picked) => {
    const model = NB.train(picked, lab);
    const rows = s.test.map((e) => ({ e, p: NB.predict(model, e.text) }));
    return { right: rows.filter((r) => r.p.label === e_label(r)).length, rows };
  };
  const e_label = (r) => r.e.label;
  const one = lab.map((l) => s.pool.find((e) => e.label === l));
  const balanced = (n) => lab.flatMap((l) => s.pool.filter((e) => e.label === l).slice(0, n));
  const out = [['по 1 примеру', one], ['по 2 примера', balanced(2)], ['по 4 примера', balanced(4)], ['все примеры', s.pool]]
    .map(([name, picked]) => `${name}: ${acc(picked).right} из ${s.test.length}`);
  info(`Учитель модели, верных проверок: ${out.join('; ')}`);
  const final = acc(s.pool);
  const wrong = final.rows.filter((r) => r.p.label !== r.e.label).map((r) => `«${r.e.text}»`);
  info(`На всех примерах модель ошибается в: ${wrong.length ? wrong.join('; ') : 'нигде'}`);
  const few = acc(one).right;
  if (few > Math.ceil(s.test.length * 0.75)) warn('на двух примерах модель уже почти всё угадывает, опыт не покажет разницы: подберите проверочные тексты труднее');
  if (final.right < Math.floor(s.test.length * 0.6)) warn('на всех примерах модель слабая: добавьте в pool примеры со словами из проверочных текстов');
  if (final.right === s.test.length) warn('на всех примерах модель не ошибается ни разу: добавьте 1–2 проверочных текста с незнакомыми словами');
}

function simulatePipeline(s) {
  const errs = s.items.filter((it) => it.model !== it.truth);
  const highErr = errs.filter((it) => it.conf >= 0.9);
  info(`Конвейер: писем ${s.items.length}, ошибок модели ${errs.length}, из них с уверенностью от 0,9: ${highErr.length}`);
  if (errs.length < 6 || errs.length > 8) warn(`ошибок модели ${errs.length}, нужно 6–8`);
  if (highErr.length < 2 || highErr.length > 3) warn(`уверенных ошибок ${highErr.length}, нужно 2–3`);
  const rows = [0.5, 0.6, 0.7, 0.8, 0.9, 0.95].map((th) => {
    const auto = s.items.filter((it) => it.conf >= th);
    const wrong = auto.filter((it) => it.model !== it.truth).length;
    return `порог ${th}: само ${auto.length}, человеку ${s.items.length - auto.length}, ошибок проскочило ${wrong}`;
  });
  rows.forEach((r) => info(r));
  const spread = new Set(s.items.map((it) => it.truth));
  if (spread.size < s.labels.length) warn('верные ответы встречаются не во всех темах');
}

for (const file of files) {
  where = path.basename(file);
  console.log(`\n== ${where}`);
  let lesson;
  try { lesson = require(file); } catch (e) { err(`файл не загружается: ${e.message}`); continue; }
  const want = where.replace(/\.js$/, '');
  if (lesson.id !== want) err(`id урока должен быть «${want}»`);
  if (!isStr(lesson.title)) err('нет title');
  if (!(lesson.minutes > 0)) err('нет minutes');
  if (!isArr(lesson.steps, 1, 60)) { err('steps: массив шагов'); continue; }
  let infos = 0;
  let tasks = 0;
  lesson.steps.forEach((s, i) => {
    where = `${want}/${s.id || '#' + i}`;
    if (!ID.test(s.id || '')) err('id: латиница, цифры, дефис');
    else if (ids.has(s.id)) err(`id повторяется (первый раз в ${ids.get(s.id)})`);
    else ids.set(s.id, want);
    if (!isStr(s.title)) err('нет title');
    if (!isStr(s.notes)) err('нет notes (заметки ведущего)');
    if (s.kind === 'info' && s.slide) { infos++; checkSlide(s); }
    else if (s.kind === 'info') { infos++; checkInfo(s); }
    else if (s.kind === 'task') { tasks++; checkTask(s); }
    else err(`kind должен быть info или task, сейчас «${s.kind}»`);
    lintAll(s, 'шаг');
  });
  where = want;
  lintAll({ title: lesson.title }, 'урок');
  if (!infos) err('нет ни одного шага info');
  if (!tasks) err('нет ни одного задания task');
  console.log(`  шагов: ${lesson.steps.length} (объяснений ${infos}, заданий ${tasks}), минут: ${lesson.minutes}`);
}

console.log(`\nИтого: ошибок ${errors}, предупреждений ${warnings}`);
process.exitCode = errors ? 1 : 0;

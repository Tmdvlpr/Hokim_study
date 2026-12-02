'use strict';
// Платформа семинара. Один процесс, только встроенные модули Node.js (нужен Node 22.13 или новее).
// Ведущий листает урок, экраны участников идут за ним. Баллы за ответы ставит платформа по правилам,
// видным заранее. Ведущий оценивает только качество свободных ответов по критериям.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const util = require('node:util');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const content = require(process.env.CONTENT_PATH || './content');
const NB = require('./public/nb.js');
const deck = require('./content/deck');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const COOKIE_SECURE = process.env.COOKIE_SECURE === '1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const MATERIALS_DIR = path.join(__dirname, 'materials');
const MAX_PARTICIPANTS = 100;
const MAX_LOGIN_FAILURES = 10;
const LOCK_MS = 5 * 60_000;

fs.mkdirSync(DATA_DIR, { recursive: true });

// Секреты берутся из переменных окружения, иначе создаются один раз и лежат в папке данных.
function secretFile(name, make) {
  const file = path.join(DATA_DIR, name);
  if (!fs.existsSync(file)) fs.writeFileSync(file, make() + '\n');
  return fs.readFileSync(file, 'utf8').trim();
}
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD
  || secretFile('admin-password.txt', () => crypto.randomBytes(6).toString('base64url'));
const JOIN_CODE = process.env.JOIN_CODE
  || secretFile('join-code.txt', () => String(crypto.randomInt(100000, 1000000)));
const adminSessions = new Set();
const loginFailures = new Map(); // логин → { n, until }

// ---------- База данных ----------

const db = new DatabaseSync(path.join(DATA_DIR, 'seminar.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS participants (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE, district TEXT NOT NULL,
    login TEXT NOT NULL UNIQUE, pass_salt TEXT NOT NULL, pass_hash TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, participant_id INTEGER NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS status (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);
// Прежний формат ответов (до уроков) несовместим: участников оставляем, ответы и статусы заданий сбрасываем.
if (!db.prepare('PRAGMA table_info(answers)').all().some((c) => c.name === 'detail')) {
  db.exec('DROP TABLE IF EXISTS answers; DELETE FROM status;');
}
db.exec(`
  CREATE TABLE IF NOT EXISTS answers (
    participant_id INTEGER NOT NULL, activity_id TEXT NOT NULL, payload TEXT NOT NULL,
    score REAL, detail TEXT NOT NULL DEFAULT '[]', quality TEXT, comment TEXT NOT NULL DEFAULT '',
    submitted_at TEXT NOT NULL, PRIMARY KEY (participant_id, activity_id));
`);

// Попытки: число прохождений, результат первой попытки и пометка «пройдено после занятия».
for (const col of ['attempts INTEGER NOT NULL DEFAULT 1', 'first_score REAL', 'retaken INTEGER NOT NULL DEFAULT 0']) {
  try { db.exec(`ALTER TABLE answers ADD COLUMN ${col}`); } catch { /* колонка уже есть */ }
}

// История попыток: балл каждой попытки по порядку, чтобы видеть прогресс.
db.exec(`CREATE TABLE IF NOT EXISTS attempt_log (
  participant_id INTEGER NOT NULL, activity_id TEXT NOT NULL, n INTEGER NOT NULL, score REAL, at TEXT NOT NULL,
  PRIMARY KEY (participant_id, activity_id, n))`);

const q = {
  bySession: db.prepare('SELECT p.* FROM sessions s JOIN participants p ON p.id = s.participant_id WHERE s.token = ?'),
  byLogin: db.prepare('SELECT * FROM participants WHERE login = ?'),
  byKey: db.prepare('SELECT * FROM participants WHERE name_key = ?'),
  byId: db.prepare('SELECT * FROM participants WHERE id = ?'),
  count: db.prepare('SELECT COUNT(*) AS n FROM participants'),
  participants: db.prepare('SELECT id, name, district, login, created_at FROM participants ORDER BY name'),
  insertP: db.prepare(`INSERT INTO participants (name, name_key, district, login, pass_salt, pass_hash, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`),
  updateP: db.prepare('UPDATE participants SET name = ?, name_key = ?, district = ? WHERE id = ?'),
  setPassword: db.prepare('UPDATE participants SET pass_salt = ?, pass_hash = ? WHERE id = ?'),
  deleteP: db.prepare('DELETE FROM participants WHERE id = ?'),
  insertSession: db.prepare('INSERT INTO sessions (token, participant_id, created_at) VALUES (?, ?, ?)'),
  deleteSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
  deleteSessionsOf: db.prepare('DELETE FROM sessions WHERE participant_id = ?'),
  statuses: db.prepare('SELECT key, value FROM status'),
  setStatus: db.prepare(`INSERT INTO status (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`),
  answer: db.prepare('SELECT * FROM answers WHERE participant_id = ? AND activity_id = ?'),
  answersOf: db.prepare('SELECT * FROM answers WHERE participant_id = ?'),
  answersFor: db.prepare(`SELECT a.participant_id AS pid, p.name, a.payload, a.score, a.detail, a.quality, a.comment, a.submitted_at
    FROM answers a JOIN participants p ON p.id = a.participant_id
    WHERE a.activity_id = ? ORDER BY a.submitted_at`),
  allAnswers: db.prepare('SELECT participant_id, activity_id, score, quality FROM answers'),
  answerCounts: db.prepare('SELECT activity_id, COUNT(*) AS n FROM answers GROUP BY activity_id'),
  // При повторной отправке оценка ведущего (quality) не трогается.
  upsertAnswer: db.prepare(`INSERT INTO answers (participant_id, activity_id, payload, score, detail, submitted_at, first_score)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(participant_id, activity_id) DO UPDATE SET
      payload = excluded.payload, score = excluded.score, detail = excluded.detail, submitted_at = excluded.submitted_at`),
  // Пересдача: пропустивший отвечает впервые уже после занятия.
  lateInsert: db.prepare(`INSERT INTO answers (participant_id, activity_id, payload, score, detail, submitted_at, first_score, retaken)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1)`),
  // Пересдача: лучший результат заменяет прежний, число попыток растёт в любом случае.
  retakeBetter: db.prepare(`UPDATE answers SET payload = ?, score = ?, detail = ?, submitted_at = ?, attempts = attempts + 1, retaken = 1
    WHERE participant_id = ? AND activity_id = ?`),
  retakeSame: db.prepare('UPDATE answers SET attempts = attempts + 1, retaken = 1 WHERE participant_id = ? AND activity_id = ?'),
  logAttempt: db.prepare(`INSERT OR REPLACE INTO attempt_log (participant_id, activity_id, n, score, at)
    VALUES (?, ?, (SELECT COALESCE(MAX(n), 0) + 1 FROM attempt_log WHERE participant_id = ? AND activity_id = ?), ?, ?)`),
  historyOf: db.prepare('SELECT n, score, at FROM attempt_log WHERE participant_id = ? AND activity_id = ? ORDER BY n'),
  grade: db.prepare('UPDATE answers SET quality = ?, comment = ? WHERE participant_id = ? AND activity_id = ?'),
  deleteAnswer: db.prepare('DELETE FROM answers WHERE participant_id = ? AND activity_id = ?'),
  deleteLog: db.prepare('DELETE FROM attempt_log WHERE participant_id = ? AND activity_id = ?'),
  deleteLogsOf: db.prepare('DELETE FROM attempt_log WHERE participant_id = ?'),
  deleteAnswersOf: db.prepare('DELETE FROM answers WHERE participant_id = ?'),
};

// ---------- Курс ----------

const LESSONS = content.lessons || [];
const DAYS = [...new Set(LESSONS.map((l) => l.day || 1))].sort();
// Конспекты по дням собираются из самого курса: объяснения без заданий и без заметок ведущего.
const MATERIALS = [
  ...(content.materials || []),
  ...DAYS.flatMap((day) => [
    { id: `day${day}-notes`, title: `Конспект дня ${day}`, generated: true, day,
      description: `Всё, что прошли в день ${day}: объяснения и задания. Пополняется по ходу занятия.` },
    { id: `day${day}-host`, title: `Сценарий ведущего, день ${day}`, generated: true, hostOnly: true, day,
      description: `Весь день ${day} с вашими подсказками к каждому шагу. Только для ведущего.` },
  ]),
];
const STEPS = [];
for (const l of LESSONS) {
  for (const s of l.steps) STEPS.push({ ...s, lessonId: l.id, lessonTitle: l.title, day: l.day || 1, index: STEPS.length });
}
const STEP = new Map(STEPS.map((s) => [s.id, s]));
const TASKS = STEPS.filter((s) => s.kind === 'task');
const ONCE = new Set(['judge', 'quiz', 'pipeline']); // ответ отправляется один раз
// Пройти заново после закрытия можно только то, что платформа проверяет по ключу.
const retakeOk = (s) => ONCE.has(s.type) || (s.type === 'number' && s.fact != null);
const LOGIN_RE = /^[\p{L}\p{N}._-]{3,30}$/u;

const clicksOf = (s) => (s.kind !== 'info' ? 0 : s.slide ? s.clicks || 0 : (s.blocks || []).filter((b) => b.click).length);
const rubricMax = (s) => (s.rubric || []).reduce((a, r) => a + r.max, 0);

// Наибольшее число баллов, которое платформа может дать за автоматически проверяемую часть.
function autoMax(s) {
  switch (s.type) {
    case 'judge': return s.items.length;
    case 'quiz': return s.questions.length;
    case 'number': return s.fact != null ? Math.max(...s.scoring.map((r) => r.points)) : 0;
    case 'pipeline': return s.items.filter((it) => it.model !== it.truth).length + s.scenarios.length;
    case 'form': return (s.completeness || []).reduce((a, c) => a + c.points, 0);
    default: return 0;
  }
}
const maxOf = (s) => autoMax(s) + rubricMax(s);

// ---------- Помощники ----------

class HttpError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const bad = (message) => new HttpError(400, message);
const notFound = (message) => new HttpError(404, message);
const now = () => new Date().toISOString();
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max);
const cleanName = (v) => clean(v, 80).replace(/\s+/g, ' ');
const nameKey = (name) => name.toLowerCase().replace(/ё/g, 'е');
const normLogin = (v) => clean(v, 40).toLowerCase();
const isIndex = (v, length) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < length;

const scrypt = util.promisify(crypto.scrypt);
const hashPassword = async (password, salt) => (await scrypt(password, salt, 32)).toString('hex');
const newSalt = () => crypto.randomBytes(16).toString('hex');
function sameText(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function checkNewPassword(password) {
  if (password.length < 6 || password.length > 100) throw bad('Пароль должен быть не короче 6 символов');
}
const TEMP_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // без похожих символов, чтобы пароль можно было продиктовать
const tempPassword = () => Array.from({ length: 8 }, () => TEMP_ALPHABET[crypto.randomInt(TEMP_ALPHABET.length)]).join('');

function stepById(id) {
  const s = STEP.get(id);
  if (!s) throw notFound('Шаг не найден');
  return s;
}
function taskById(id) {
  const s = stepById(id);
  if (s.kind !== 'task') throw bad('Это не задание');
  return s;
}

// Статусы заданий лежат под ключом id задания, материалов — под ключом «material:id», позиция ведущего — «live».
function statuses() {
  const out = {};
  for (const r of q.statuses.all()) out[r.key] = r.value;
  return out;
}
const statusOf = (id) => statuses()[id] || 'locked';

function liveOf(st = statuses()) {
  const [i, f] = String(st.live || '-1:0').split(':').map(Number);
  return { index: Number.isFinite(i) ? i : -1, frag: Number.isFinite(f) ? f : 0 };
}
function setLive(index, frag) {
  q.setStatus.run('live', `${index}:${frag}`);
  const s = STEPS[index];
  // Дошли до задания, которое ещё не открывали: открываем его для участников.
  if (s && s.kind === 'task' && statusOf(s.id) === 'locked') q.setStatus.run(s.id, 'open');
}
function moveLive(action, target) {
  const { index, frag } = liveOf();
  const last = STEPS.length - 1;
  if (action === 'goto') {
    if (!isIndex(target, STEPS.length)) throw bad('Нет такого шага');
    return setLive(target, 0);
  }
  if (action === 'next') {
    if (index < 0) return setLive(0, 0);
    if (frag < clicksOf(STEPS[index])) return setLive(index, frag + 1);
    return index < last ? setLive(index + 1, 0) : undefined;
  }
  if (action === 'prev') {
    if (index <= 0 && frag === 0) return q.setStatus.run('live', '-1:0');
    if (frag > 0) return setLive(index, frag - 1);
    return setLive(index - 1, clicksOf(STEPS[index - 1]));
  }
  throw bad('Неизвестное действие');
}

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}
const setCookie = (name, value, maxAge = 60 * 60 * 24 * 14) =>
  `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${COOKIE_SECURE ? '; Secure' : ''}`;

function participant(req) {
  const token = cookies(req).p;
  return token ? q.bySession.get(token) : undefined;
}
function mustBeParticipant(req) {
  const me = participant(req);
  if (!me) throw new HttpError(401, 'Сначала войдите');
  return me;
}
function startSession(res, participantId) {
  const token = crypto.randomBytes(16).toString('hex');
  q.insertSession.run(token, participantId, now());
  res.setHeader('Set-Cookie', setCookie('p', token));
}
const isAdmin = (req) => adminSessions.has(cookies(req).a);

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 100_000) { reject(new HttpError(413, 'Слишком большой запрос')); req.destroy(); } else chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) || {} : {}); }
      catch { reject(bad('Некорректный запрос')); }
    });
    req.on('error', reject);
  });
}

function send(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function lanUrls() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) out.push(`http://${i.address}:${PORT}`);
  }
  return out;
}

// ---------- Проверка и оценка ответов ----------

function cleanField(f, v) {
  if (f.type === 'select') return f.options.includes(v) ? v : '';
  return clean(v, f.maxLength || (f.type === 'textarea' ? 1500 : 200));
}

// Возвращает очищенный ответ, баллы платформы и разбор по пунктам.
function evaluate(s, p) {
  switch (s.type) {
    case 'poll':
      if (!isIndex(p.choice, s.options.length)) throw bad('Выберите вариант');
      return { payload: { choice: p.choice }, score: 0, detail: [] };
    case 'multi': { // можно отметить несколько вариантов
      const choices = Array.isArray(p.choices) ? [...new Set(p.choices)].filter((v) => isIndex(v, s.options.length)) : [];
      if (!choices.length) throw bad('Отметьте хотя бы один вариант');
      return { payload: { choices: choices.sort((a, b) => a - b) }, score: 0, detail: [] };
    }
    case 'text': {
      const text = clean(p.text, s.maxLength || 300);
      if (!text) throw bad('Напишите ответ');
      return { payload: { text }, score: 0, detail: [] };
    }
    case 'number': {
      const raw = typeof p.value === 'string' ? p.value.trim() : p.value;
      const value = raw === '' || raw == null ? NaN : Number(raw);
      if (!Number.isFinite(value) || value < s.min || value > s.max) throw bad(`Введите число от ${s.min} до ${s.max}`);
      const v = Math.round(value);
      if (s.fact == null) return { payload: { value: v }, score: 0, detail: [] };
      const pctErr = (Math.abs(v - s.fact) / s.fact) * 100;
      const rule = [...s.scoring].sort((a, b) => a.pct - b.pct).find((r) => pctErr <= r.pct);
      const got = rule ? rule.points : 0;
      const max = autoMax(s);
      return {
        payload: { value: v },
        score: got,
        detail: [{ label: `Ваше число ${v}, было ${s.fact}, ошибка ${Math.round(pctErr * 10) / 10}%`, got, max }],
      };
    }
    case 'judge': {
      const answers = {};
      const detail = [];
      let score = 0;
      for (const it of s.items) {
        const t = p.answers && p.answers[it.id];
        if (!s.labels.some((x) => x.id === t)) throw bad('Ответьте по каждому пункту');
        answers[it.id] = t;
        const ok = it.accept.includes(t);
        if (ok) score++;
        detail.push({ label: it.text, got: ok ? 1 : 0, max: 1 });
      }
      return { payload: { answers }, score, detail };
    }
    case 'quiz': {
      const answers = [];
      const detail = [];
      let score = 0;
      s.questions.forEach((qn, i) => {
        const c = Array.isArray(p.answers) ? p.answers[i] : undefined;
        if (!isIndex(c, qn.options.length)) throw bad('Ответьте на все вопросы');
        answers.push(c);
        const ok = c === qn.correct;
        if (ok) score++;
        detail.push({ label: qn.q, got: ok ? 1 : 0, max: 1 });
      });
      return { payload: { answers }, score, detail };
    }
    case 'teacher': {
      const ids = Array.isArray(p.picked) ? [...new Set(p.picked.map(String))] : [];
      const picked = s.pool.filter((e) => ids.includes(e.id));
      if (!picked.length) throw bad('Выберите хотя бы один пример');
      const model = NB.train(picked, s.labels.map((l) => l.id));
      const right = s.test.filter((e) => NB.predict(model, e.text).label === e.label).length;
      return { payload: { picked: picked.map((e) => e.id), right, total: s.test.length }, score: 0, detail: [] };
    }
    case 'pipeline': {
      const labels = {};
      let fixed = 0;
      let spoiled = 0;
      const errCount = s.items.filter((it) => it.model !== it.truth).length;
      for (const it of s.items) {
        const c = p.labels && p.labels[it.id] != null ? p.labels[it.id] : it.model;
        if (!s.labels.some((x) => x.id === c)) throw bad('Неизвестная тема');
        labels[it.id] = c;
        if (c !== it.model) {
          if (it.model !== it.truth && c === it.truth) fixed++;
          else spoiled++; // изменили верный ответ либо исправили ошибку неверно
        }
      }
      const fixScore = Math.max(0, Math.min(errCount, fixed - spoiled));
      const detail = [{ label: `Исправлено ошибок модели: ${fixed} из ${errCount}, лишних изменений: ${spoiled}`, got: fixScore, max: errCount }];
      const thresholds = {};
      let score = fixScore;
      for (const sc of s.scenarios) {
        const v = Number(p.thresholds && p.thresholds[sc.id]);
        if (!Number.isFinite(v) || v < 0.5 || v > 1) throw bad('Выберите порог для каждого случая');
        thresholds[sc.id] = Math.round(v * 100) / 100;
        const ok = thresholds[sc.id] >= sc.min && thresholds[sc.id] <= sc.max;
        if (ok) score++;
        detail.push({ label: `${sc.title}: порог ${Math.round(thresholds[sc.id] * 100)}%`, got: ok ? 1 : 0, max: 1 });
      }
      return { payload: { labels, thresholds }, score, detail };
    }
    case 'form': {
      const fields = {};
      for (const f of s.fields || []) fields[f.id] = cleanField(f, p.fields && p.fields[f.id]);
      const rows = [];
      if (s.rows) {
        const first = s.rows.fields[0].id;
        for (const r of Array.isArray(p.rows) ? p.rows.slice(0, s.rows.max) : []) {
          const row = {};
          for (const f of s.rows.fields) row[f.id] = cleanField(f, r && r[f.id]);
          if (row[first]) rows.push(row); // строка считается заполненной по первому полю
        }
      }
      if (!rows.length && !Object.values(fields).some(Boolean)) throw bad('Заполните хотя бы часть работы');
      const detail = (s.completeness || []).map((c) => {
        const ch = c.check;
        let ok;
        if (ch.rows != null) ok = rows.length >= ch.rows;
        else if (ch.every != null) ok = rows.length > 0 && rows.every((r) => r[ch.every]);
        else ok = (fields[ch.field] || '').length >= ch.min;
        return { label: c.label, got: ok ? c.points : 0, max: c.points };
      });
      return { payload: { fields, rows }, score: detail.reduce((a, d) => a + d.got, 0), detail };
    }
    default:
      throw bad('Неизвестный тип задания');
  }
}

// То, что видит участник. Ключи и разбор добавляются только после закрытия задания.
function publicStep(s, reveal) {
  const { notes, ...out } = s;
  delete out.lessonTitle;
  if (s.kind !== 'task') return out;
  if (!reveal) delete out.reveal;
  if (s.type === 'number' && !reveal) { delete out.fact; delete out.scoring; }
  if (s.type === 'judge') out.items = s.items.map((it) => (reveal ? it : { id: it.id, text: it.text }));
  if (s.type === 'quiz') out.questions = s.questions.map((qn) => (reveal ? qn : { q: qn.q, options: qn.options }));
  if (s.type === 'pipeline') {
    out.items = s.items.map((it) => (reveal ? it : { id: it.id, text: it.text, model: it.model, conf: it.conf }));
    out.scenarios = s.scenarios.map((sc) => (reveal ? sc : { id: sc.id, title: sc.title, text: sc.text }));
  }
  out.max = maxOf(s);
  out.autoMax = autoMax(s);
  return out;
}

function answerRows(id) {
  return q.answersFor.all(id).map((r) => ({
    ...r, payload: JSON.parse(r.payload), detail: JSON.parse(r.detail), quality: r.quality ? JSON.parse(r.quality) : null,
  }));
}
const qualitySum = (quality) => (quality ? Object.values(quality).reduce((a, b) => a + b, 0) : 0);

// Сводные результаты зала по заданию без фамилий.
function results(s) {
  const rows = answerRows(s.id);
  const n = rows.length;
  const avg = n ? rows.reduce((a, r) => a + (r.score || 0), 0) / n : 0;
  switch (s.type) {
    case 'poll': {
      const counts = s.options.map(() => 0);
      for (const r of rows) counts[r.payload.choice]++;
      return { n, counts };
    }
    case 'multi': {
      const counts = s.options.map(() => 0);
      for (const r of rows) for (const c of r.payload.choices) counts[c]++;
      return { n, counts };
    }
    case 'text':
      return { n, texts: rows.map((r) => r.payload.text) };
    case 'number': {
      const values = rows.map((r) => r.payload.value).sort((x, y) => x - y);
      const mid = n >> 1;
      const median = !n ? null : n % 2 ? values[mid] : Math.round((values[mid - 1] + values[mid]) / 2);
      const errPct = s.fact != null && n ? Math.round(rows.reduce((a, r) => a + (Math.abs(r.payload.value - s.fact) / s.fact) * 100, 0) / n * 10) / 10 : null;
      return { n, values, min: n ? values[0] : null, max: n ? values[n - 1] : null, median, avg, errPct };
    }
    case 'judge': {
      const items = s.items.map((it) => {
        const counts = {};
        let ok = 0;
        for (const r of rows) {
          const t = r.payload.answers[it.id];
          counts[t] = (counts[t] || 0) + 1;
          if (it.accept.includes(t)) ok++;
        }
        return { id: it.id, counts, ok };
      });
      return { n, avg, items };
    }
    case 'quiz': {
      const questions = s.questions.map((qn, i) => {
        const counts = qn.options.map(() => 0);
        for (const r of rows) counts[r.payload.answers[i]]++;
        return { counts };
      });
      return { n, avg, questions };
    }
    case 'teacher': {
      const counts = rows.map((r) => r.payload.picked.length);
      const rights = rows.map((r) => r.payload.right);
      const mean = (a) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length * 10) / 10 : 0);
      return { n, avgPicked: mean(counts), avgRight: mean(rights), total: s.test.length };
    }
    case 'pipeline': {
      const items = s.items.map((it) => ({
        id: it.id,
        fixed: it.model !== it.truth ? rows.filter((r) => r.payload.labels[it.id] === it.truth).length : 0,
        spoiled: it.model === it.truth ? rows.filter((r) => r.payload.labels[it.id] !== it.truth).length : 0,
      }));
      const scenarios = s.scenarios.map((sc) => {
        const ths = rows.map((r) => r.payload.thresholds[sc.id]).sort((x, y) => x - y);
        const ok = ths.filter((t) => t >= sc.min && t <= sc.max).length;
        return { id: sc.id, thresholds: ths, ok };
      });
      return { n, avg, items, scenarios };
    }
    case 'form':
      return { n, avg };
    default:
      return { n };
  }
}

// Общая картина по участникам: баллы платформы, оценки ведущего, итог.
function gradebook() {
  const graded = TASKS.filter((s) => maxOf(s) > 0);
  const others = TASKS.filter((s) => maxOf(s) === 0);
  const byParticipant = new Map();
  for (const r of q.allAnswers.all()) {
    if (!byParticipant.has(r.participant_id)) byParticipant.set(r.participant_id, new Map());
    byParticipant.get(r.participant_id).set(r.activity_id, r);
  }
  const rows = q.participants.all().map((p) => {
    const mine = byParticipant.get(p.id) || new Map();
    const cells = graded.map((s) => {
      const r = mine.get(s.id);
      if (!r) return { answered: false, auto: null, quality: null, pending: false, total: 0 };
      const quality = r.quality ? JSON.parse(r.quality) : null;
      const pending = rubricMax(s) > 0 && !quality;
      return { answered: true, auto: r.score || 0, quality: quality ? qualitySum(quality) : null, pending, total: (r.score || 0) + qualitySum(quality) };
    });
    return {
      id: p.id, name: p.name, district: p.district, cells,
      total: cells.reduce((a, c) => a + c.total, 0),
      polls: others.filter((s) => mine.has(s.id)).length,
    };
  });
  return {
    columns: graded.map((s) => ({ id: s.id, title: s.shortTitle || s.title, lesson: `День ${s.day}. ${s.lessonTitle}`, max: maxOf(s), autoMax: autoMax(s), rubricMax: rubricMax(s) })),
    maxTotal: graded.reduce((a, s) => a + maxOf(s), 0),
    pollsTotal: others.length,
    rows,
  };
}

// Ячейка CSV. Апостроф перед =, +, -, @ защищает от формул в Excel.
function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[";\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
const csv = (lines) => '﻿' + lines.map((l) => l.map(csvCell).join(';')).join('\r\n') + '\r\n';

// Ответ одного участника словами, для выгрузки.
function answerText(s, p) {
  switch (s.type) {
    case 'poll': return s.options[p.choice];
    case 'multi': return p.choices.map((c) => s.options[c]).join('; ');
    case 'text': return p.text;
    case 'number': return String(p.value);
    case 'judge': return s.items.map((it) => `${it.text} → ${(s.labels.find((l) => l.id === p.answers[it.id]) || {}).title}`).join(' | ');
    case 'quiz': return s.questions.map((qn, i) => `${i + 1}) ${qn.options[p.answers[i]]}`).join(' | ');
    case 'teacher': return `выбрано примеров ${p.picked.length}, верных проверок ${p.right} из ${p.total}`;
    case 'pipeline': {
      const changed = s.items.filter((it) => p.labels[it.id] !== it.model).length;
      return `изменено ответов модели: ${changed}; пороги: ${s.scenarios.map((sc) => `${sc.title} ${Math.round(p.thresholds[sc.id] * 100)}%`).join(', ')}`;
    }
    case 'form': {
      const rows = (p.rows || []).map((r, i) => `${i + 1}) ${s.rows.fields.map((f) => r[f.id]).filter(Boolean).join(', ')}`);
      const fields = (s.fields || []).map((f) => `${f.label}: ${p.fields[f.id]}`);
      return [...rows, ...fields].join(' | ');
    }
    default: return '';
  }
}

// ---------- Конспекты по дням ----------

const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const li = (items) => items.map((x) => `<li>${esc(x)}</li>`).join('');

function blockHtml(b) {
  switch (b.t) {
    case 'p': return `<p>${esc(b.text)}</p>`;
    case 'h': return `<h4>${esc(b.text)}</h4>`;
    case 'cards': return `<ul>${b.items.map((c) => `<li><b>${esc(c.h)}</b>${c.p ? ': ' + esc(c.p) : ''}</li>`).join('')}</ul>`;
    case 'compare': return [b.left, b.right].map((s) => `<p><b>${esc(s.h)}</b></p><ul>${li(s.items)}</ul>`).join('');
    case 'flow': return `<p><b>${b.steps.map((s) => esc(s.h) + (s.p ? ` (${esc(s.p)})` : '')).join(' → ')}</b></p>${b.note ? `<p>${esc(b.note)}</p>` : ''}`;
    case 'nested': return `<ul>${b.layers.map((l) => `<li><b>${esc(l.h)}</b>${l.p ? ': ' + esc(l.p) : ''}</li>`).join('')}</ul>`;
    case 'quote': return `<blockquote>${esc(b.text)}</blockquote>`;
    case 'note': return `<p class="note">${esc(b.text)}</p>`;
    case 'warn': return `<p class="note warn">${esc(b.text)}</p>`;
    case 'list': return `<ul>${li(b.items)}</ul>`;
    case 'table': return `<table><thead><tr>${b.head.map((x) => `<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${b.rows.map((r) => `<tr>${r.map((x) => `<td>${esc(x)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    case 'bars': return `<ul>${b.items.map((x) => `<li>${esc(x.label)}: ${esc(x.note || x.value + '%')}</li>`).join('')}</ul>`;
    default: return '';
  }
}

// Страница дня: что объясняли и какие были задания. upTo — последний показываемый шаг (участнику только пройденное),
// withNotes — с подсказками ведущего (сценарий ведущего). Ключей ответов здесь нет.
function notesHtml(day, { upTo = Infinity, withNotes = false } = {}) {
  const body = LESSONS.filter((l) => (l.day || 1) === day).map((l) => {
    const steps = STEPS.filter((s) => s.lessonId === l.id && s.index <= upTo);
    if (!steps.length) return '';
    return `<h2>${esc(l.title)}${withNotes ? ` <small>${l.minutes} мин</small>` : ''}</h2>` + steps.map((s) => (s.kind === 'info'
      ? `<h3>${esc(s.title)}</h3>${s.lead ? `<p class="lead">${esc(s.lead)}</p>` : ''}${s.slide ? (s.text || []).slice(1).map((t) => `<p>${esc(t)}</p>`).join('') : (s.blocks || []).map(blockHtml).join('')}`
      : `<p class="task"><b>Задание «${esc(s.title)}»${withNotes && maxOf(s) ? `, до ${maxOf(s)} баллов` : ''}.</b> ${esc(s.question)}</p>`)
      + (withNotes && s.notes ? `<div class="hostnote"><b>Подсказки ведущему</b>${esc(s.notes).replace(/\n/g, '<br>')}</div>` : '')).join('');
  }).join('');
  const title = withNotes ? `Сценарий ведущего, день ${day}` : `Конспект дня ${day}`;
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><style>.hostnote{background:#fffbea;border:1px solid #f1e4a8;border-radius:10px;padding:10px 14px;margin:10px 0;font-size:16px}.hostnote b{display:block;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#8a5a00}h2 small{font-size:15px;color:#6b6b66;font-weight:400}
body{margin:0;background:#fff;color:#1a1a1a;font:18px/1.6 "Segoe UI",system-ui,Arial,sans-serif}main{max-width:820px;margin:0 auto;padding:32px 24px 80px}
h1{font-size:34px;letter-spacing:-.02em}h2{font-size:26px;margin:44px 0 8px;padding-top:16px;border-top:2px solid #1a1a1a}h3{font-size:20px;margin:26px 0 6px}h4{margin:18px 0 4px}
.lead{font-size:20px;color:#3a3a36}blockquote{border-left:3px solid #e4572e;margin:12px 0;padding:2px 0 2px 16px}.note{background:#f6f6f4;border-radius:10px;padding:10px 14px}.warn{border:1px solid #8a5a00;color:#8a5a00;background:#fff}
.task{color:#6b6b66;border-left:3px solid #e6e6e1;padding-left:12px;font-size:16px}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #e6e6e1;padding:8px 10px;text-align:left}th{font-size:13px;color:#6b6b66}
</style></head><body><main><h1>${title}</h1><p class="lead">${esc(content.title)}</p>${body || '<p>Здесь появится то, что вы пройдёте на занятии.</p>'}</main></body></html>`;
}

// ---------- Маршруты ----------

const routes = [];
const route = (method, pattern, handler, admin = false) => routes.push({ method, pattern, handler, admin });

// Участник: регистрация и вход

route('POST', /^\/api\/register$/, async ({ body, res }) => {
  const name = cleanName(body.name);
  const login = normLogin(body.login);
  const password = String(body.password ?? '');
  if (!sameText(String(body.code ?? '').trim(), JOIN_CODE)) throw bad('Неверный код семинара. Он показан на экране ведущего.');
  if (name.length < 5 || !name.includes(' ')) throw bad('Введите фамилию и имя полностью');
  if (!LOGIN_RE.test(login)) throw bad('Логин: от 3 до 30 символов. Подходят буквы, цифры, точка, дефис и подчёркивание.');
  checkNewPassword(password);
  if (q.byLogin.get(login)) throw bad('Такой логин уже занят. Придумайте другой.');
  if (q.byKey.get(nameKey(name))) throw bad('Участник с таким ФИО уже зарегистрирован. Войдите со своим логином или обратитесь к ведущему.');
  if (q.count.get().n >= MAX_PARTICIPANTS) throw bad('Достигнут предел числа участников. Обратитесь к ведущему.');
  const salt = newSalt();
  const hash = await hashPassword(password, salt);
  let id;
  try {
    id = q.insertP.run(name, nameKey(name), clean(body.district, 60), login, salt, hash, now()).lastInsertRowid;
  } catch {
    throw bad('Такой логин или ФИО уже заняты'); // кто-то успел зарегистрироваться, пока считался хеш
  }
  startSession(res, Number(id));
  return { ok: true };
});

route('POST', /^\/api\/login$/, async ({ body, res }) => {
  const login = normLogin(body.login);
  const f = loginFailures.get(login);
  if (f && f.until > Date.now()) {
    throw new HttpError(429, 'Слишком много попыток. Подождите пять минут или попросите ведущего сбросить пароль.');
  }
  const p = q.byLogin.get(login);
  const hash = await hashPassword(String(body.password ?? ''), p ? p.pass_salt : 'no-such-user');
  if (!p || !sameText(hash, p.pass_hash)) {
    if (loginFailures.size > 10_000) loginFailures.clear();
    const n = (f ? f.n : 0) + 1;
    loginFailures.set(login, n >= MAX_LOGIN_FAILURES ? { n: 0, until: Date.now() + LOCK_MS } : { n, until: 0 });
    throw new HttpError(401, 'Неверный логин или пароль');
  }
  loginFailures.delete(login);
  startSession(res, p.id);
  return { ok: true };
});

route('POST', /^\/api\/logout$/, ({ req, res }) => {
  const token = cookies(req).p;
  if (token) q.deleteSession.run(token);
  res.setHeader('Set-Cookie', setCookie('p', '', 0));
  return { ok: true };
});

route('POST', /^\/api\/password$/, async ({ req, body }) => {
  const me = mustBeParticipant(req);
  const next = String(body.next ?? '');
  if (!sameText(await hashPassword(String(body.current ?? ''), me.pass_salt), me.pass_hash)) throw bad('Текущий пароль введён неверно');
  checkNewPassword(next);
  const salt = newSalt();
  q.setPassword.run(salt, await hashPassword(next, salt), me.id);
  return { ok: true };
});

// Участник: урок, задания, материалы

route('GET', /^\/api\/state$/, ({ req }) => {
  const me = participant(req);
  if (!me) return { me: null, title: content.title, districts: content.districts };
  const st = statuses();
  const live = liveOf(st);
  const mine = new Map(q.answersOf.all(me.id).map((r) => [r.activity_id, r]));
  return {
    me: { name: me.name, district: me.district, login: me.login },
    title: content.title,
    live: { ...live, total: STEPS.length, clicks: live.index >= 0 ? clicksOf(STEPS[live.index]) : 0 },
    lessons: LESSONS.map((l) => ({ id: l.id, title: l.title, minutes: l.minutes, day: l.day || 1 })),
    steps: STEPS.map((s) => {
      const visible = s.index <= live.index;
      const out = { id: s.id, index: s.index, lessonId: s.lessonId, title: s.title, kind: s.kind, visible };
      if (s.kind !== 'task') return out;
      const status = st[s.id] || 'locked';
      const ans = mine.get(s.id);
      const showAuto = ans && (status === 'closed' || s.type === 'form');
      const quality = ans && ans.quality ? JSON.parse(ans.quality) : null;
      return {
        ...out, type: s.type, status, max: maxOf(s), answered: !!ans,
        auto: showAuto ? ans.score : null,
        quality: quality ? qualitySum(quality) : null,
      };
    }),
    // Конспекты дней не отдельная вкладка: ссылка на них в ленте блока, поэтому здесь только загруженные файлы.
    materials: MATERIALS.filter((m) => !m.generated).map((m) => ({ id: m.id, title: m.title, description: m.description, open: st['material:' + m.id] === 'open' })),
  };
});

// Содержание одного открытого шага для участника: объяснение целиком или задание с его ответом и результатами.
function stepView(me, s, st) {
  if (s.kind === 'info') return { step: publicStep(s, true) };
  const status = st[s.id] || 'locked';
  const closed = status === 'closed';
  const row = q.answer.get(me.id, s.id);
  let answer = null;
  if (row) {
    const showAuto = closed || s.type === 'form';
    answer = {
      payload: JSON.parse(row.payload),
      auto: showAuto ? row.score : null,
      detail: showAuto ? JSON.parse(row.detail) : null,
      quality: row.quality ? JSON.parse(row.quality) : null,
      comment: row.comment,
      attempts: row.attempts, firstScore: showAuto ? row.first_score : null, retaken: !!row.retaken,
      history: showAuto ? q.historyOf.all(me.id, s.id).map((h) => ({ n: h.n, score: h.score, at: h.at })) : [],
    };
  }
  return {
    step: publicStep(s, closed), status, answer,
    canRetake: closed && retakeOk(s),
    results: closed ? results(s) : null, // фамилий в результатах зала нет
  };
}

route('GET', /^\/api\/step\/([\w-]+)$/, ({ req, m }) => {
  const me = mustBeParticipant(req);
  const s = stepById(m[1]);
  const st = statuses();
  if (s.index > liveOf(st).index) throw new HttpError(403, 'Этот шаг ещё не открыт');
  return stepView(me, s, st);
});

// Лента блока: все открытые шаги одного блока подряд, как конспект, в котором по ходу занятия появляются задания.
route('GET', /^\/api\/feed\/([\w-]+)$/, ({ req, m }) => {
  const me = mustBeParticipant(req);
  const lesson = LESSONS.find((l) => l.id === m[1]);
  if (!lesson) throw notFound('Блок не найден');
  const st = statuses();
  const live = liveOf(st);
  const steps = STEPS.filter((s) => s.lessonId === lesson.id && s.index <= live.index)
    .map((s) => ({ id: s.id, index: s.index, ...stepView(me, s, st) }));
  return { lesson: { id: lesson.id, title: lesson.title, day: lesson.day || 1, minutes: lesson.minutes }, steps };
});

// Конспект дня целиком: все блоки дня до позиции ведущего, шаги идут подряд.
route('GET', /^\/api\/feed-day\/(\d+)$/, ({ req, m }) => {
  const me = mustBeParticipant(req);
  const day = Number(m[1]);
  const lessons = LESSONS.filter((l) => (l.day || 1) === day);
  if (!lessons.length) throw notFound('День не найден');
  const st = statuses();
  const live = liveOf(st);
  const steps = STEPS.filter((s) => (s.day || 1) === day && s.index <= live.index)
    .map((s) => ({ id: s.id, index: s.index, lessonId: s.lessonId, ...stepView(me, s, st) }));
  return { day, lessons: lessons.map((l) => ({ id: l.id, title: l.title })), steps };
});

route('POST', /^\/api\/answer\/([\w-]+)$/, ({ req, m, body }) => {
  const me = mustBeParticipant(req);
  const s = taskById(m[1]);
  const st = statuses();
  if (s.index > liveOf(st).index) throw new HttpError(403, 'Этот шаг ещё не открыт');
  if ((st[s.id] || 'locked') !== 'open') throw new HttpError(409, 'Задание сейчас закрыто');
  const once = ONCE.has(s.type) || (s.type === 'number' && s.fact != null);
  if (once && q.answer.get(me.id, s.id)) throw new HttpError(409, 'Ответ уже отправлен');
  const { payload, score, detail } = evaluate(s, body);
  q.upsertAnswer.run(me.id, s.id, JSON.stringify(payload), score, JSON.stringify(detail), now(), score);
  logTry(me, s, score);
  return { ok: true };
});

const logTry = (me, s, score) => { if (retakeOk(s)) q.logAttempt.run(me.id, s.id, me.id, s.id, score, now()); };

// Пройти задание заново после закрытия: в зачёт идёт лучший результат. Нужен ключ, поэтому только для заданий с автопроверкой.
route('POST', /^\/api\/retake\/([\w-]+)$/, ({ req, m, body }) => {
  const me = mustBeParticipant(req);
  const s = taskById(m[1]);
  if (statusOf(s.id) !== 'closed') throw new HttpError(409, 'Пройти заново можно после того, как ведущий закроет задание');
  if (!retakeOk(s)) throw bad('Это задание нельзя пройти заново: его оценивает ведущий');
  const { payload, score, detail } = evaluate(s, body);
  const row = q.answer.get(me.id, s.id);
  if (!row) q.lateInsert.run(me.id, s.id, JSON.stringify(payload), score, JSON.stringify(detail), now(), score);
  else if (score > (row.score || 0)) q.retakeBetter.run(JSON.stringify(payload), score, JSON.stringify(detail), now(), me.id, s.id);
  else q.retakeSame.run(me.id, s.id);
  logTry(me, s, score);
  return { ok: true, score, best: Math.max(score, row ? row.score || 0 : 0) };
});

// Слайд лекции для показа в рамке. Заметок ведущего в нём нет. f — сколько блоков по клику показано.
route('GET', /^\/slide\/([\w-]+)$/, ({ req, res, m }) => {
  if (!isAdmin(req)) mustBeParticipant(req);
  const page = deck.page(m[1], new URL(req.url, 'http://x').searchParams.get('f'));
  if (!page) throw notFound('Слайд не найден');
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'unsafe-inline'; img-src data:",
  });
  res.end(page);
});

const MATERIAL_TYPES = {
  '.html': 'text/html; charset=utf-8', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
};

// Файл материала отдаётся только вошедшему участнику (если материал открыт) или ведущему.
route('GET', /^\/materials\/([\w-]+)$/, ({ req, res, m }) => {
  const mat = MATERIALS.find((x) => x.id === m[1]);
  if (!mat) throw notFound('Материал не найден');
  if (mat.hostOnly && !isAdmin(req)) throw new HttpError(403, 'Только для ведущего');
  if (!isAdmin(req)) {
    mustBeParticipant(req);
    // Конспекты дней открыты всегда, но показывают только пройденное. Остальные материалы открывает ведущий.
    if (!mat.generated && statusOf('material:' + mat.id) !== 'open') throw new HttpError(403, 'Материал ещё не открыт');
  }
  if (mat.generated) {
    const upTo = isAdmin(req) ? Infinity : liveOf().index;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': 'sandbox' });
    return res.end(notesHtml(mat.day, { upTo, withNotes: !!mat.hostOnly }));
  }
  const file = path.join(MATERIALS_DIR, mat.file);
  if (!fs.existsSync(file)) throw notFound('Файл материала не найден на сервере');
  const ext = path.extname(mat.file).toLowerCase();
  const headers = { 'Content-Type': MATERIAL_TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' };
  // HTML-материал открывается изолированно: его скрипты не получают доступа к кабинету участника.
  if (ext === '.html') headers['Content-Security-Policy'] = 'sandbox allow-scripts';
  if (!MATERIAL_TYPES[ext]) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(mat.file)}`;
  res.writeHead(200, headers);
  res.end(fs.readFileSync(file));
});

// Ведущий

route('POST', /^\/api\/admin\/login$/, async ({ body, res }) => {
  if (!sameText(String(body.password || ''), ADMIN_PASSWORD)) {
    await new Promise((r) => setTimeout(r, 700));
    throw new HttpError(401, 'Неверный пароль');
  }
  const token = crypto.randomBytes(16).toString('hex');
  adminSessions.add(token);
  res.setHeader('Set-Cookie', setCookie('a', token));
  return { ok: true };
});

route('GET', /^\/api\/admin\/overview$/, () => {
  const st = statuses();
  const live = liveOf(st);
  const counts = Object.fromEntries(q.answerCounts.all().map((r) => [r.activity_id, r.n]));
  return {
    title: content.title,
    joinUrls: PUBLIC_URL ? [PUBLIC_URL] : lanUrls(),
    joinCode: JOIN_CODE,
    live: { ...live, total: STEPS.length, clicks: live.index >= 0 ? clicksOf(STEPS[live.index]) : 0 },
    participants: q.participants.all(),
    lessons: LESSONS.map((l) => ({ id: l.id, title: l.title, minutes: l.minutes, day: l.day || 1 })),
    steps: STEPS.map((s) => ({
      id: s.id, index: s.index, lessonId: s.lessonId, title: s.title, kind: s.kind, type: s.type,
      status: s.kind === 'task' ? st[s.id] || 'locked' : null,
      answered: counts[s.id] || 0, max: s.kind === 'task' ? maxOf(s) : 0, clicks: clicksOf(s),
    })),
    materials: MATERIALS.map((m) => ({ ...m, open: st['material:' + m.id] === 'open', exists: !!m.generated || fs.existsSync(path.join(MATERIALS_DIR, m.file)) })),
  };
}, true);

// Полное содержание с ключами и заметками: для консоли ведущего, печати и разбора ответов участника.
route('GET', /^\/api\/admin\/content$/, () => ({
  title: content.title,
  steps: STEPS.map((s) => ({ ...s, max: s.kind === 'task' ? maxOf(s) : 0, autoMax: s.kind === 'task' ? autoMax(s) : 0 })),
}), true);

route('POST', /^\/api\/admin\/live$/, ({ body }) => {
  moveLive(String(body.action), body.index);
  const live = liveOf();
  return { ...live, total: STEPS.length };
}, true);

// Что показывать на экране проектора.
route('GET', /^\/api\/admin\/present$/, () => {
  const st = statuses();
  const live = liveOf(st);
  const base = { title: content.title, live: { ...live, total: STEPS.length }, participants: q.count.get().n };
  if (live.index < 0) return { ...base, step: null };
  const s = STEPS[live.index];
  if (s.kind === 'info') return { ...base, step: publicStep(s, true), clicks: clicksOf(s), lesson: s.lessonTitle };
  const status = st[s.id] || 'locked';
  const closed = status === 'closed';
  const res = results(s);
  return { ...base, step: publicStep(s, closed), status, answered: res.n, results: closed ? res : null, lesson: s.lessonTitle };
}, true);

route('GET', /^\/api\/admin\/activity\/([\w-]+)$/, ({ m }) => {
  const s = taskById(m[1]);
  // Кто как ответил: ведущий видит ответы поимённо уже во время задания.
  const rows = answerRows(s.id);
  const answered = new Set(rows.map((r) => r.pid));
  return {
    step: { ...s, max: maxOf(s), autoMax: autoMax(s) }, status: statusOf(s.id), participants: q.count.get().n, results: results(s),
    answers: rows.map((r) => ({ pid: r.pid, name: r.name, text: answerText(s, r.payload), score: r.score })),
    waiting: q.participants.all().filter((p) => !answered.has(p.id)).map((p) => p.name),
  };
}, true);

route('POST', /^\/api\/admin\/activity\/([\w-]+)\/status$/, ({ m, body }) => {
  const s = taskById(m[1]);
  if (!['locked', 'open', 'closed'].includes(body.status)) throw bad('Неизвестный статус');
  q.setStatus.run(s.id, body.status);
  return { ok: true };
}, true);

route('POST', /^\/api\/admin\/material\/([\w-]+)\/status$/, ({ m, body }) => {
  if (!MATERIALS.some((x) => x.id === m[1])) throw notFound('Материал не найден');
  q.setStatus.run('material:' + m[1], body.open ? 'open' : 'locked');
  return { ok: true };
}, true);

// Все ответы и оценки одного участника.
route('GET', /^\/api\/admin\/participant\/(\d+)$/, ({ m }) => {
  const p = q.byId.get(Number(m[1]));
  if (!p) throw notFound('Участник не найден');
  return {
    participant: { id: p.id, name: p.name, district: p.district, login: p.login, created_at: p.created_at },
    answers: q.answersOf.all(p.id).map((r) => ({
      activityId: r.activity_id, payload: JSON.parse(r.payload), score: r.score, detail: JSON.parse(r.detail),
      quality: r.quality ? JSON.parse(r.quality) : null, comment: r.comment, submitted_at: r.submitted_at,
      attempts: r.attempts, firstScore: r.first_score, retaken: !!r.retaken,
      history: q.historyOf.all(p.id, r.activity_id).map((h) => ({ n: h.n, score: h.score, at: h.at })),
    })),
  };
}, true);

route('POST', /^\/api\/admin\/participant\/(\d+)$/, ({ m, body }) => {
  const name = cleanName(body.name);
  if (name.length < 5) throw bad('Введите ФИО');
  try {
    const done = q.updateP.run(name, nameKey(name), clean(body.district, 60), Number(m[1]));
    if (!done.changes) throw notFound('Участник не найден');
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw bad('Участник с таким ФИО уже есть');
  }
  return { ok: true };
}, true);

// Сброс пароля: ведущий получает временный пароль и передаёт его участнику.
route('POST', /^\/api\/admin\/participant\/(\d+)\/password$/, async ({ m }) => {
  const p = q.byId.get(Number(m[1]));
  if (!p) throw notFound('Участник не найден');
  const password = tempPassword();
  const salt = newSalt();
  q.setPassword.run(salt, await hashPassword(password, salt), p.id);
  q.deleteSessionsOf.run(p.id);
  loginFailures.delete(p.login);
  return { password };
}, true);

route('DELETE', /^\/api\/admin\/participant\/(\d+)$/, ({ m }) => {
  const id = Number(m[1]);
  q.deleteAnswersOf.run(id);
  q.deleteLogsOf.run(id);
  q.deleteSessionsOf.run(id);
  q.deleteP.run(id);
  return { ok: true };
}, true);

// Оценка качества свободного ответа по критериям задания. Баллы платформы не меняются.
route('POST', /^\/api\/admin\/grade$/, ({ body }) => {
  const s = taskById(String(body.activityId));
  if (!s.rubric || !s.rubric.length) throw bad('У этого задания нет критериев качества: оно оценивается платформой');
  const quality = {};
  for (const r of s.rubric) {
    const v = body.quality && body.quality[r.id];
    if (!isIndex(v, r.max + 1)) throw bad(`Критерий «${r.label}»: оценка от 0 до ${r.max}`);
    quality[r.id] = v;
  }
  const done = q.grade.run(JSON.stringify(quality), clean(body.comment, 300), Number(body.participantId), s.id);
  if (!done.changes) throw notFound('Работа не найдена');
  return { ok: true };
}, true);

// Удаление ответа: участник сможет ответить заново, пока задание открыто.
route('DELETE', /^\/api\/admin\/answer\/(\d+)\/([\w-]+)$/, ({ m }) => {
  q.deleteLog.run(Number(m[1]), m[2]);
  const done = q.deleteAnswer.run(Number(m[1]), m[2]);
  if (!done.changes) throw notFound('Ответ не найден');
  return { ok: true };
}, true);

route('GET', /^\/api\/admin\/gradebook$/, () => gradebook(), true);

// Выгрузка для Excel: баллы по заданиям.
route('GET', /^\/api\/admin\/export\.csv$/, ({ res }) => {
  const g = gradebook();
  const lines = [[
    '№', 'ФИО', 'Район или город',
    ...g.columns.map((c) => `${c.lesson}: ${c.title} (макс. ${c.max})`),
    `Итого (макс. ${g.maxTotal})`, `Участие в опросах (из ${g.pollsTotal})`,
  ]];
  g.rows.forEach((r, i) => lines.push([i + 1, r.name, r.district, ...r.cells.map((c) => (c.answered ? c.total : '')), r.total, r.polls]));
  res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="ocenki.csv"', 'Cache-Control': 'no-store' });
  res.end(csv(lines));
}, true);

// Отчёт для организаторов: каждый ответ каждого участника и как он оценён.
route('GET', /^\/api\/admin\/export-detail\.csv$/, ({ res }) => {
  const lines = [['ФИО', 'Район или город', 'Урок', 'Задание', 'Ответ', 'Баллы платформы', 'Разбор платформы', 'Оценка ведущего по критериям', 'Комментарий ведущего', 'Итого за задание', 'Максимум', 'Время ответа', 'Попыток', 'Баллы первой попытки', 'Пройдено после занятия']];
  for (const p of q.participants.all()) {
    for (const r of q.answersOf.all(p.id)) {
      const s = STEP.get(r.activity_id);
      if (!s) continue;
      const detail = JSON.parse(r.detail);
      const quality = r.quality ? JSON.parse(r.quality) : null;
      lines.push([
        p.name, p.district, `День ${s.day}. ${s.lessonTitle}`, s.title, answerText(s, JSON.parse(r.payload)),
        autoMax(s) ? r.score : '',
        detail.map((d) => `${d.label}: ${d.got} из ${d.max}`).join(' | '),
        quality ? (s.rubric || []).map((c) => `${c.label}: ${quality[c.id]} из ${c.max}`).join(' | ') : (rubricMax(s) ? 'не оценено' : ''),
        r.comment, maxOf(s) ? (r.score || 0) + qualitySum(quality) : '', maxOf(s) || '', r.submitted_at,
        r.attempts, autoMax(s) ? r.first_score : '', r.retaken ? 'да' : 'нет',
      ]);
    }
  }
  res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="otchet-dlya-organizatorov.csv"', 'Cache-Control': 'no-store' });
  res.end(csv(lines));
}, true);

route('POST', /^\/api\/admin\/reset$/, ({ body }) => {
  if (body.confirm !== 'УДАЛИТЬ') throw bad('Для очистки введите слово УДАЛИТЬ');
  db.exec('DELETE FROM answers; DELETE FROM attempt_log; DELETE FROM sessions; DELETE FROM participants; DELETE FROM status;');
  loginFailures.clear();
  return { ok: true };
}, true);

// ---------- Сервер ----------

const STATIC = {
  '/': 'index.html', '/admin': 'admin.html', '/present': 'present.html', '/print': 'print.html', '/qr': 'qr.html',
  '/style.css': 'style.css', '/ui.js': 'ui.js', '/render.js': 'render.js', '/nb.js': 'nb.js',
  '/app.js': 'app.js', '/admin.js': 'admin.js', '/present.js': 'present.js', '/print.js': 'print.js',
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const file = req.method === 'GET' && STATIC[url.pathname];
    if (file) {
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)], 'Cache-Control': 'no-cache' });
      return res.end(fs.readFileSync(path.join(PUBLIC_DIR, file)));
    }
    for (const r of routes) {
      const m = r.method === req.method && r.pattern.exec(url.pathname);
      if (!m) continue;
      if (r.admin && !isAdmin(req)) throw new HttpError(401, 'Нужен вход ведущего');
      const body = req.method === 'POST' ? await readJson(req) : {};
      const out = await r.handler({ req, res, m, body });
      if (out !== undefined) send(res, 200, out); // обработчик без результата ответил сам
      return;
    }
    throw notFound('Не найдено');
  } catch (e) {
    if (res.headersSent) return res.end();
    if (e instanceof HttpError) return send(res, e.code, { error: e.message });
    console.error(e);
    send(res, 500, { error: 'Ошибка сервера' });
  }
});

server.listen(PORT, () => {
  console.log('Платформа семинара запущена.');
  console.log(`  Шагов в курсе: ${STEPS.length} (уроков ${LESSONS.length}, заданий ${TASKS.length})`);
  console.log(`  На этом компьютере:  http://localhost:${PORT}`);
  for (const u of PUBLIC_URL ? [PUBLIC_URL] : lanUrls()) console.log(`  Для участников:      ${u}`);
  console.log(`  Панель ведущего:     http://localhost:${PORT}/admin`);
  console.log(`  Экран проектора:     http://localhost:${PORT}/present`);
  console.log(process.env.ADMIN_PASSWORD
    ? '  Пароль ведущего задан переменной ADMIN_PASSWORD.'
    : `  Пароль ведущего лежит в файле: ${path.join(DATA_DIR, 'admin-password.txt')}`);
});

process.on('SIGINT', () => { db.close(); process.exit(0); });

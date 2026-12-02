'use strict';
// Запасной бумажный вариант заданий и ключи для ведущего. Строится из того же содержания, что и платформа.

(async () => {
  const root = document.getElementById('app');
  let c;
  try { c = await api('GET', '/api/admin/content'); } catch { location.href = '/admin'; return; }

  const pages = [];
  const page = (title, forHost, ...body) => pages.push(h('section', {},
    h('p', { class: 'sub' }, c.title, forHost ? [' · ', h('span', { class: 'keymark' }, 'для ведущего')] : null),
    h('h1', {}, title),
    body));
  const ttl = (s) => `${s.lessonTitle} · ${s.title}`;
  const nameLine = () => h('p', {}, 'ФИО: ______________________________________________');
  const table = (head, rows) => h('table', {},
    h('thead', {}, h('tr', {}, head.map((x) => h('th', {}, x)))),
    h('tbody', {}, rows.map((r) => h('tr', {}, r.map((x) => (x === '' ? h('td', { class: 'blank' }) : h('td', {}, x)))))));

  for (const s of c.steps.filter((x) => x.kind === 'task')) {
    if (s.type === 'judge') {
      page(ttl(s), false, nameLine(), h('p', {}, s.question),
        h('p', {}, 'Ярлыки: ' + s.labels.map((l, i) => `${i + 1}. ${l.title}`).join('  ')),
        table(['№', 'Пункт', 'Ярлык'], s.items.map((it, i) => [i + 1, it.text, ''])));
      page(ttl(s) + ': ключ', true,
        table(['№', 'Пункт', 'Верно', 'Пояснение'], s.items.map((it, i) => [i + 1, it.text, it.accept.map((id) => titleOf(s.labels, id)).join(' или '), it.why || ''])));
    }
    if (s.type === 'quiz') {
      page(ttl(s), false, nameLine(), h('p', {}, 'В каждом вопросе отметьте один ответ.'),
        s.questions.map((qn, i) => [h('h2', {}, `${i + 1}. ${qn.q}`), qn.options.map((o) => h('p', { class: 'opt' }, '☐ ' + o))]));
      page(ttl(s) + ': ключ', true,
        table(['№', 'Верный ответ', 'Пояснение'], s.questions.map((qn, i) => [i + 1, qn.options[qn.correct], qn.why || ''])));
    }
    if (s.type === 'number') {
      page(ttl(s), false, nameLine(), h('p', {}, s.question),
        s.table ? table(s.table.head, s.table.rows) : null, s.note ? h('p', {}, s.note) : null, h('p', {}, 'Ваше число: ____________'),
        s.fact != null ? h('p', { class: 'small' }, `Для ведущего: верный ответ ${s.fact}.`) : null);
    }
    if (s.type === 'pipeline') {
      page(ttl(s), false, nameLine(), h('p', {}, s.question),
        table(['№', 'Обращение', 'Ответ модели', 'Уверенность', 'Ваш ответ'], s.items.map((it, i) => [i + 1, it.text, titleOf(s.labels, it.model), `${Math.round(it.conf * 100)}%`, ''])),
        s.scenarios.map((sc) => h('p', {}, `${sc.title}. Порог уверенности: ____ %`)));
      page(ttl(s) + ': ключ', true,
        table(['№', 'Обращение', 'Верный ответ'], s.items.map((it, i) => [i + 1, it.text, titleOf(s.labels, it.truth) + (it.truth === it.model ? '' : ' (модель ошиблась)')])),
        table(['Случай', 'Подходящий порог', 'Пояснение'], s.scenarios.map((sc) => [sc.title, `${Math.round(sc.min * 100)}–${Math.round(sc.max * 100)}%`, sc.why])));
    }
    if (s.type === 'form') {
      page(ttl(s), false, nameLine(), h('p', {}, s.question), s.intro ? h('p', {}, s.intro) : null, s.warn ? h('p', { class: 'warn' }, s.warn) : null,
        s.rows ? table(['№', ...s.rows.fields.map((f) => h('span', {}, f.label, f.options ? h('div', { class: 'small' }, f.options.join(' / ')) : null))],
          Array.from({ length: s.rows.max }, (_, i) => [i + 1, ...s.rows.fields.map(() => '')])) : null,
        (s.fields || []).map((f) => [h('h2', {}, f.label), h('div', { class: 'box' })]),
        h('p', { class: 'small' }, (s.rules || []).join(' ')));
    }
  }

  root.replaceChildren(
    h('p', { class: 'noprint' }, 'Запасной бумажный вариант заданий и ключи. Чтобы напечатать, нажмите Ctrl+P. Листы с пометкой «для ведущего» участникам не раздавайте. Опыт «Учитель модели» и опросы на бумаге не проводятся.'),
    ...pages);
})();

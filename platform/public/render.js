'use strict';
// Общий показ шагов: объяснения, правила баллов, результаты зала, разбор ответов.
// Используется на странице участника, в консоли ведущего и на экране проектора.

const TYPE_LABEL = {
  poll: 'Опрос', multi: 'Опрос', text: 'Вопрос залу', number: 'Вопрос залу', judge: 'Упражнение',
  quiz: 'Проверка', teacher: 'Опыт', pipeline: 'Опыт', form: 'Задание',
};

// Заголовок задания: короткий вопрос остаётся заголовком, длинный уходит под название шага.
function taskHeading(s) {
  const long = s.question.length > 90;
  return { title: long ? s.title : s.question, leads: [long ? s.question : null, s.intro].filter(Boolean) };
}

// ---------- Объяснения ----------

function ring(layers, i) {
  const l = layers[i];
  return h('div', { class: 'ring r' + i },
    h('div', { class: 'ring-head' }, h('b', {}, l.h), l.p ? h('span', {}, l.p) : null),
    i + 1 < layers.length ? ring(layers, i + 1) : null);
}

function blockEl(b) {
  switch (b.t) {
    case 'p': return h('p', { class: 'b-p' }, b.text);
    case 'h': return h('h3', { class: 'b-h' }, b.text);
    case 'cards':
      return h('div', { class: 'b-cards n' + b.items.length },
        b.items.map((c) => h('div', { class: 'b-card' }, h('b', {}, c.h), c.p ? h('span', {}, c.p) : null)));
    case 'compare':
      return h('div', { class: 'b-compare' }, [b.left, b.right].map((side) =>
        h('div', { class: 'b-side' }, h('b', {}, side.h), h('ul', {}, side.items.map((x) => h('li', {}, x))))));
    case 'flow':
      return h('div', {},
        h('div', { class: 'b-flow' }, b.steps.map((s, i) => [
          i ? h('span', { class: 'b-arrow' }, '→') : null,
          h('div', { class: 'b-step' }, h('b', {}, s.h), s.p ? h('span', {}, s.p) : null),
        ])),
        b.note ? h('p', { class: 'b-p muted' }, b.note) : null);
    case 'nested': return h('div', { class: 'b-nested' }, ring(b.layers, 0));
    case 'quote':
      return h('blockquote', { class: 'b-quote' }, b.text, b.by ? h('cite', {}, b.by) : null);
    case 'note': return h('p', { class: 'b-note' }, b.text);
    case 'warn': return h('p', { class: 'b-warn' }, b.text);
    case 'list': return h('ul', { class: 'b-list' }, b.items.map((x) => h('li', {}, x)));
    case 'table':
      return h('table', { class: 'tbl' },
        h('thead', {}, h('tr', {}, b.head.map((x) => h('th', {}, x)))),
        h('tbody', {}, b.rows.map((r) => h('tr', {}, r.map((x) => h('td', {}, x))))));
    case 'bars':
      return h('div', { class: 'bars' }, b.items.map((x) => h('div', { class: 'bar' },
        h('div', { class: 'bar-top' }, h('span', {}, x.label), h('span', { class: 'bar-n' }, x.note || `${x.value}%`)),
        h('div', { class: 'bar-track' }, h('div', { class: 'bar-fill', style: `width:${x.value}%` })))));
    default: return null;
  }
}

// Блоки с click:true появляются по одному, когда ведущий нажимает «Дальше».
// frag = null показывает всё (пройденный шаг).
function blocksView(blocks, frag) {
  let click = 0;
  const out = [];
  for (const b of blocks || []) {
    if (b.click) {
      click++;
      if (frag != null && click > frag) continue;
    }
    out.push(blockEl(b));
  }
  return out;
}

// Слайд лекции: одна и та же картинка у ведущего, участников и на проекторе. frag — сколько блоков по клику показано (null — все).
function slideView(step, frag) {
  return h('div', { class: 'slide' }, h('iframe', { src: `/slide/${step.slide}?f=${frag == null ? 999 : frag}`, title: step.title, loading: 'eager' }));
}

function infoView(step, frag) {
  if (step.slide) return slideView(step, frag);
  return h('div', { class: 'info' },
    step.lead ? h('p', { class: 'lead' }, step.lead) : null,
    blocksView(step.blocks, frag));
}

// ---------- Баллы ----------

// «Как считаются баллы»: показывается до задания.
function rulesView(step) {
  if (!step.max) return h('p', { class: 'rules muted' }, 'Это задание без баллов: оно помогает понять тему.');
  const lines = step.rules || [];
  return h('div', { class: 'rules' },
    h('b', {}, `Как считаются баллы: до ${step.max}`),
    h('ul', {}, lines.map((x) => h('li', {}, x))),
    step.rubric ? [
      h('p', { class: 'rules-sub' }, `Качество ответа оценивает ведущий, до ${step.rubric.reduce((a, r) => a + r.max, 0)} баллов. Критерии:`),
      h('ul', {}, step.rubric.map((r) => h('li', {}, `${r.label} (до ${r.max})`, r.hint ? h('span', { class: 'muted' }, ` — ${r.hint}`) : null))),
    ] : null);
}

// Разбор по пунктам: сколько баллов за что.
function detailView(detail) {
  if (!detail || !detail.length) return null;
  return h('table', { class: 'tbl detail' }, h('tbody', {}, detail.map((d) => h('tr', {},
    h('td', { class: d.got === d.max ? 'right' : d.got ? '' : 'wrong' }, d.got === d.max ? '✓' : d.got ? '≈' : '✗'),
    h('td', {}, d.label),
    h('td', { class: 'num' }, `${d.got} из ${d.max}`)))));
}

// ---------- Результаты зала ----------

function bars(rows) {
  return h('div', { class: 'bars' }, rows.map((r) => h('div', { class: 'bar' + (r.ok ? ' ok' : '') },
    h('div', { class: 'bar-top' },
      h('span', {}, r.ok ? '✓ ' : '', r.label, r.mine ? h('span', { class: 'tag' }, 'ваш ответ') : null),
      h('span', { class: 'bar-n' }, r.text || `${r.n} · ${pct(r.n, r.total)}%`)),
    h('div', { class: 'bar-track' }, h('div', { class: 'bar-fill', style: `width:${pct(r.n, r.total)}%` })))));
}

function dataTable(t) {
  return h('table', { class: 'tbl data' },
    h('thead', {}, h('tr', {}, t.head.map((x) => h('th', {}, x)))),
    h('tbody', {}, t.rows.map((r) => h('tr', {}, r.map((x) => h('td', {}, x))))));
}

function stat(label, v) {
  return h('div', { class: 'stat' }, h('b', {}, v), h('span', {}, label));
}

// Результаты зала после закрытия. mine — ответ участника (на проекторе и у ведущего null).
function resultsView(s, r, mine) {
  const out = [];
  if (s.type === 'poll') {
    out.push(bars(s.options.map((o, i) => ({ label: o, n: r.counts[i], total: r.n, mine: !!mine && mine.choice === i }))));
  } else if (s.type === 'multi') {
    out.push(h('p', { class: 'muted' }, `Каждый мог отметить несколько вариантов. Ответили: ${r.n}.`),
      bars(s.options.map((o, i) => ({ label: o, n: r.counts[i], total: r.n, mine: !!mine && mine.choices.includes(i) }))));
  } else if (s.type === 'text') {
    if (mine) out.push(h('p', {}, h('span', { class: 'muted' }, 'Ваш ответ: '), mine.text));
    out.push(h('h3', { class: 'b-h' }, `Ответы зала: ${r.n}`), r.texts.map((t) => h('p', { class: 'b-quote' }, t)));
  } else if (s.type === 'number') {
    if (mine) out.push(h('p', { class: 'lead' }, 'Ваш ответ: ', h('b', {}, mine.value)));
    if (s.fact != null) out.push(h('p', { class: 'lead' }, 'Было: ', h('b', {}, s.fact), r.errPct != null ? `. Средняя ошибка зала: ${fmt(r.errPct)}%` : ''));
    if (r.n) {
      out.push(
        h('h3', { class: 'b-h' }, `Ответы зала: ${r.n}`),
        h('div', { class: 'stats' }, stat('самый низкий', r.min), stat('середина', r.median), stat('самый высокий', r.max)),
        h('div', { class: 'chips' }, r.values.map((v) => h('span', { class: 'chip' }, v))));
    }
  } else if (s.type === 'judge') {
    if (r.n) out.push(h('p', { class: 'lead' }, 'Средний балл зала: ', h('b', {}, fmt(r.avg)), ` из ${s.items.length}`));
    out.push(s.items.map((it, i) => {
      const my = mine ? mine.answers[it.id] : null;
      const counts = Object.entries(r.items[i].counts).sort((x, y) => y[1] - x[1]);
      return h('div', { class: 'q' },
        h('p', { class: 'qn' }, `Пункт ${i + 1}`, it.accept.length > 1 ? h('span', { class: 'tag spor' }, 'спорный') : null),
        h('p', { class: 'qt' }, it.text),
        my ? h('p', { class: it.accept.includes(my) ? 'right' : 'wrong' }, `${it.accept.includes(my) ? '✓' : '✗'} Ваш ответ: ${titleOf(s.labels, my)}`) : null,
        h('p', {}, h('span', { class: 'muted' }, 'Верно: '), it.accept.map((id) => titleOf(s.labels, id)).join(' или ')),
        r.n ? h('p', { class: 'muted' }, `Зал: ${counts.map(([id, n]) => `${titleOf(s.labels, id)} — ${n}`).join(', ')}. Верно ответили ${pct(r.items[i].ok, r.n)}%.`) : null,
        it.why ? h('p', { class: 'why' }, it.why) : null);
    }));
  } else if (s.type === 'quiz') {
    if (r.n) out.push(h('p', { class: 'lead' }, 'Средний балл зала: ', h('b', {}, fmt(r.avg)), ` из ${s.questions.length}`));
    out.push(s.questions.map((qn, i) => h('div', { class: 'q' },
      h('p', { class: 'qn' }, `Вопрос ${i + 1}`),
      h('p', { class: 'qt' }, qn.q),
      bars(qn.options.map((o, j) => ({ label: o, n: r.questions[i].counts[j], total: r.n, ok: j === qn.correct, mine: !!mine && mine.answers[i] === j }))),
      qn.why ? h('p', { class: 'why' }, qn.why) : null)));
  } else if (s.type === 'teacher') {
    if (mine) out.push(h('p', { class: 'lead' }, 'Ваш опыт: примеров ', h('b', {}, mine.picked.length), ', верных проверок ', h('b', {}, mine.right), ` из ${mine.total}`));
    if (r.n) out.push(h('p', { class: 'muted' }, `Зал: в среднем выбрали примеров ${fmt(r.avgPicked)}, верных проверок ${fmt(r.avgRight)} из ${r.total}.`));
  } else if (s.type === 'pipeline') {
    if (r.n) out.push(h('p', { class: 'lead' }, 'Средний балл зала: ', h('b', {}, fmt(r.avg)), ` из ${s.max}`));
    out.push(h('h3', { class: 'b-h' }, 'Где модель ошиблась'));
    out.push(s.items.filter((it) => it.model !== it.truth).map((it) => h('div', { class: 'q' },
      h('p', { class: 'quote' }, it.text),
      h('p', {}, `Модель: ${titleOf(s.labels, it.model)}, уверенность ${Math.round(it.conf * 100)}%. `,
        h('b', {}, `Верно: ${titleOf(s.labels, it.truth)}.`)),
      r.n ? h('p', { class: 'muted' }, `Исправили верно: ${r.items.find((x) => x.id === it.id).fixed} из ${r.n}.`) : null)));
    out.push(s.scenarios.map((sc, i) => h('div', { class: 'q' },
      h('p', { class: 'qt' }, sc.title),
      h('p', {}, h('span', { class: 'muted' }, 'Подходящий порог: '), `от ${Math.round(sc.min * 100)}% до ${Math.round(sc.max * 100)}%`),
      r.n ? h('p', { class: 'muted' }, `Выбрали порог в этом диапазоне: ${r.scenarios[i].ok} из ${r.n}.`) : null,
      h('p', { class: 'why' }, sc.why))));
  } else if (s.type === 'form') {
    out.push(h('p', { class: 'lead' }, 'Сдали работу: ', h('b', {}, r.n)));
  }
  if (s.reveal) out.push(h('p', { class: 'reveal' }, s.reveal));
  return out;
}

// Заполненная форма только для чтения.
function formReadonly(s, p) {
  const out = [];
  if (s.rows) {
    out.push((p.rows || []).map((row, i) => h('div', { class: 'q' },
      h('p', { class: 'qn' }, `${s.rows.title} ${i + 1}`),
      s.rows.fields.map((f) => (row[f.id] ? h('p', {}, h('span', { class: 'muted' }, f.label + ': '), row[f.id]) : null)))));
  }
  for (const f of s.fields || []) {
    if (p.fields && p.fields[f.id]) out.push(h('p', { class: 'pre' }, h('span', { class: 'muted' }, f.label + ': '), p.fields[f.id]));
  }
  return out;
}

// Ответ одного участника для ведущего: с отметками верно и неверно. Нужно полное описание шага с ключом.
function answerView(s, p) {
  const mark = (okay, text, right) => h('p', { class: okay ? 'right' : 'wrong' }, `${okay ? '✓' : '✗'} ${text}`,
    okay ? null : h('span', { class: 'muted' }, ` (верно: ${right})`));
  if (s.type === 'poll') return h('p', {}, s.options[p.choice]);
  if (s.type === 'multi') return h('p', {}, p.choices.map((c) => s.options[c]).join('; '));
  if (s.type === 'text') return h('p', { class: 'pre' }, p.text);
  if (s.type === 'number') return h('p', {}, p.value, s.fact != null ? h('span', { class: 'muted' }, ` (было ${s.fact})`) : null);
  if (s.type === 'judge') {
    return s.items.map((it, i) => mark(it.accept.includes(p.answers[it.id]),
      `${i + 1}. ${titleOf(s.labels, p.answers[it.id])}`, it.accept.map((id) => titleOf(s.labels, id)).join(' или ')));
  }
  if (s.type === 'quiz') {
    return s.questions.map((qn, i) => mark(p.answers[i] === qn.correct, `${i + 1}. ${qn.options[p.answers[i]]}`, qn.options[qn.correct]));
  }
  if (s.type === 'teacher') return h('p', {}, `Выбрано примеров: ${p.picked.length}. Верных проверок: ${p.right} из ${p.total}.`);
  if (s.type === 'pipeline') {
    const changed = s.items.filter((it) => p.labels[it.id] !== it.model);
    return [
      changed.length ? changed.map((it) => mark(p.labels[it.id] === it.truth, `${it.text} → ${titleOf(s.labels, p.labels[it.id])}`, titleOf(s.labels, it.truth)))
        : h('p', { class: 'muted' }, 'Ответы модели не менял.'),
      s.scenarios.map((sc) => mark(p.thresholds[sc.id] >= sc.min && p.thresholds[sc.id] <= sc.max,
        `${sc.title}: порог ${Math.round(p.thresholds[sc.id] * 100)}%`, `${Math.round(sc.min * 100)}–${Math.round(sc.max * 100)}%`)),
    ];
  }
  if (s.type === 'form') return formReadonly(s, p);
  return null;
}

// Что участники видят на экране, пока задание не закрыто. Для консоли ведущего и проектора.
function previewTask(s) {
  if (s.type === 'poll' || s.type === 'multi') {
    return h('div', {}, s.type === 'multi' ? h('p', { class: 'muted' }, 'Можно отметить несколько вариантов.') : null,
      h('div', { class: 'opts' }, s.options.map((o) => h('div', { class: 'opt' }, o))));
  }
  if (s.type === 'number') return h('div', {}, s.table ? dataTable(s.table) : null, s.note ? h('p', { class: 'muted' }, s.note) : null);
  const text = {
    text: 'Участники пишут короткий ответ.',
    judge: `Участники относят каждый из ${s.items ? s.items.length : ''} пунктов к одному из ярлыков.`,
    quiz: `Вопросов: ${s.questions ? s.questions.length : ''}.`,
    teacher: 'Участники выбирают примеры, модель обучается на них и разбирает проверочные тексты.',
    pipeline: 'Участники исправляют распределение модели и выбирают порог для двух случаев.',
    form: s.intro || 'Участники заполняют форму.',
  }[s.type];
  return h('p', { class: 'muted' }, text);
}

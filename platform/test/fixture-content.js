'use strict';
// Небольшой тестовый курс со всеми типами шагов. Нужен только для автопроверки (test/smoke.js).

module.exports = {
  title: 'Тестовый курс',
  districts: ['г. Гулистан'],
  materials: [{ id: 'm1', title: 'Материал', file: 'day1-slides.html', description: 'Тест' }],
  lessons: [{
    id: 'f1', title: 'Тестовый урок', minutes: 10,
    steps: [
      { id: 'i1', title: 'Объяснение', notes: 'Заметки ведущего', kind: 'info', lead: 'Лид',
        blocks: [{ t: 'p', text: 'Первый' }, { t: 'p', text: 'Второй', click: true }, { t: 'note', text: 'Третий', click: true }] },
      { id: 'p1', title: 'Опрос', notes: 'n', kind: 'task', type: 'poll', question: 'Вопрос?', options: ['Да', 'Нет', 'Не знаю'], reveal: 'Разбор опроса' },
      { id: 't1', title: 'Текст', notes: 'n', kind: 'task', type: 'text', question: 'Ваши ожидания?', maxLength: 100 },
      { id: 'n1', title: 'Число', notes: 'n', kind: 'task', type: 'number', question: 'Сколько?', min: 0, max: 10000 },
      { id: 'n2', title: 'Прогноз', notes: 'n', kind: 'task', type: 'number', question: 'Сколько было?', min: 0, max: 10000,
        fact: 1500, scoring: [{ pct: 5, points: 2 }, { pct: 10, points: 1 }], rules: ['Ошибка до 5% — 2 балла, до 10% — 1 балл'], reveal: 'Было 1500' },
      { id: 'j1', title: 'Отнеси', notes: 'n', kind: 'task', type: 'judge', question: 'ИИ или нет?', rules: ['1 балл за пункт'],
        labels: [{ id: 'yes', title: 'ИИ' }, { id: 'no', title: 'Не ИИ' }, { id: 'part', title: 'Частично' }],
        items: [
          { id: 'a', text: 'Калькулятор', accept: ['no'], why: 'Формула' },
          { id: 'b', text: 'Переводчик', accept: ['yes'], why: 'Учился на примерах' },
          { id: 'c', text: 'Спам-фильтр', accept: ['yes', 'part'], why: 'Спорно' },
          { id: 'd', text: 'Таймер', accept: ['no'], why: 'Правило' }] },
      { id: 'q1', title: 'Проверка', notes: 'n', kind: 'task', type: 'quiz', question: 'Проверка', rules: ['1 балл за вопрос'],
        questions: [
          { q: 'Один', options: ['а', 'б', 'в'], correct: 1, why: 'потому' },
          { q: 'Два', options: ['а', 'б', 'в'], correct: 0, why: 'потому' },
          { q: 'Три', options: ['а', 'б'], correct: 1, why: 'потому' }] },
      { id: 'th', title: 'Учитель', notes: 'n', kind: 'task', type: 'teacher', question: 'Научите модель',
        labels: [{ id: 'u', title: 'Срочная' }, { id: 'o', title: 'Обычная' }],
        pool: [
          { id: 'p1', text: 'срочно прорвало трубу', label: 'u' }, { id: 'p2', text: 'авария срочно нет света', label: 'u' },
          { id: 'p3', text: 'срочно нужна помощь врача', label: 'u' }, { id: 'p4', text: 'прошу справку о составе семьи', label: 'o' },
          { id: 'p5', text: 'прошу выдать справку для школы', label: 'o' }, { id: 'p6', text: 'нужна справка о доходах', label: 'o' }],
        test: [
          { id: 't1', text: 'срочно прорвало трубу в доме', label: 'u' }, { id: 't2', text: 'прошу справку', label: 'o' }] },
      { id: 'pl', title: 'Конвейер', notes: 'n', kind: 'task', type: 'pipeline', question: 'Конвейер', rules: ['за исправление и пороги'],
        labels: [{ id: 'fin', title: 'Финансы' }, { id: 'road', title: 'Дороги' }, { id: 'med', title: 'Здоровье' }],
        items: [
          { id: 'l1', text: 'письмо 1', model: 'fin', conf: 0.95, truth: 'fin' }, { id: 'l2', text: 'письмо 2', model: 'road', conf: 0.7, truth: 'fin' },
          { id: 'l3', text: 'письмо 3', model: 'med', conf: 0.92, truth: 'road' }, { id: 'l4', text: 'письмо 4', model: 'road', conf: 0.9, truth: 'road' },
          { id: 'l5', text: 'письмо 5', model: 'fin', conf: 0.6, truth: 'med' }, { id: 'l6', text: 'письмо 6', model: 'med', conf: 0.99, truth: 'med' }],
        scenarios: [
          { id: 's1', title: 'Письма', text: 'Описание', min: 0.6, max: 0.8, why: 'Ошибки терпимы' },
          { id: 's2', title: 'Субсидия', text: 'Описание', min: 0.95, max: 1, why: 'Цена ошибки высока' }],
        reveal: 'Разбор конвейера' },
      { id: 'fm', title: 'Форма', notes: 'n', kind: 'task', type: 'form', question: 'Карта процессов', rules: ['3 процесса — 2 балла'],
        rows: { title: 'Процесс', min: 3, max: 5, fields: [
          { id: 'what', label: 'Что делаем', type: 'text' }, { id: 'kind', label: 'Что на выходе', type: 'select', options: ['Категория', 'Число', 'Пока неясно'] }] },
        fields: [{ id: 'ideas', label: 'Идеи', type: 'textarea', required: true }],
        completeness: [
          { id: 'r3', label: 'Не меньше 3 процессов', points: 2, check: { rows: 3 } },
          { id: 'ev', label: 'У каждого указан тип', points: 1, check: { every: 'kind' } },
          { id: 'id', label: 'Идеи не короче 10 знаков', points: 1, check: { field: 'ideas', min: 10 } }],
        rubric: [{ id: 'c1', label: 'Конкретность', max: 2 }, { id: 'c2', label: 'Осознанность', max: 2 }] },
      { id: 'mp', title: 'Несколько', notes: 'n', kind: 'task', type: 'multi', question: 'Что вы делали?', options: ['Переводил(а)', 'Писал(а) тексты', 'Генерировал(а) картинки'], reveal: 'Разбор' },
    ],
  }],
};

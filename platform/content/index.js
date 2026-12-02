'use strict';
// Собирает курс из файлов b1.js, b2.js … в этой папке. Формат описан в FORMAT.md.

const fs = require('node:fs');
const path = require('node:path');

const lessons = fs.readdirSync(__dirname)
  .filter((f) => /^b\d+\.js$/.test(f))
  .sort((a, b) => Number(a.slice(1, -3)) - Number(b.slice(1, -3)))
  .map((f) => {
    const lesson = require(path.join(__dirname, f));
    // День урока: b1–b7 — день 1, b8–b15 — день 2, дальше день 3. Можно задать явно полем day.
    const n = Number(f.slice(1, -3));
    return { day: n <= 7 ? 1 : n <= 15 ? 2 : 3, ...lesson };
  });

require('./deck-map').apply(lessons); // день 1: слайды лекции вместо текстовых объяснений

module.exports = {
  title: 'Основы ИИ для советников хокимов по цифровизации и искусственному интеллекту',
  // Подсказки в поле «Район или город». Поле свободное.
  districts: [
    'г. Гулистан', 'г. Янгиер', 'г. Ширин',
    'Акалтынский район', 'Баяутский район', 'Гулистанский район', 'Мирзаабадский район',
    'Сайхунабадский район', 'Сардобинский район', 'Сырдарьинский район', 'Хавастский район',
  ],
  // Файлы для раздела «Материалы». Лежат в папке materials, открывает их ведущий.
  materials: [
    { id: 'day1-slides', title: 'Слайды дня 1 (первая версия)', file: 'day1-slides.html',
      description: 'Прежняя колода первого дня. Новый курс идёт на платформе.' },
  ],
  lessons,
};

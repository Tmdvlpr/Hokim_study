'use strict';
// Слайды лекции. Берутся из колоды content/deck/day1.html: каждый слайд становится шагом курса,
// клики — это появление блоков на слайде (fragment). Заметки ведущего (aside) уходят в notes и участникам не отдаются.

const fs = require('node:fs');
const path = require('node:path');

const ACCENT = '#E4572E'; // акцент платформы вместо салатового цвета колоды
// Правки формулировок колоды под программу: должность пишется дословно или не пишется вовсе.
const FIXES = [
  ['Основы ИИ для советников хокимов', 'Основы искусственного интеллекта'],
  ['<p class="nt">Советник</p><p class="nd">Замечает,', '<p class="nt">Вы</p><p class="nd">Замечаете,'],
  ['советник — человек, который видит процесс изнутри и замечает,', 'вы видите процесс изнутри и замечаете,'],
  ['итог работы советника —', 'итог вашей работы —'],
  ['Ваша задача как советника — узнать', 'Ваша задача — узнать'],
];
const fix = (t) => FIXES.reduce((acc, [a, b]) => acc.split(a).join(b), t);
const decode = (t) => t.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const strip = (h) => decode(h.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

function parse() {
  const html = fs.readFileSync(path.join(__dirname, 'deck', 'day1.html'), 'utf8');
  const css = ((html.match(/<style>([\s\S]*?)<\/style>/) || [])[1] || '').replace(/#C6F24E/gi, ACCENT);
  const slides = new Map();
  const re = /<section ([^>]*)>([\s\S]*?)<\/section>/g;
  let m;
  while ((m = re.exec(html))) {
    const id = (m[1].match(/id="([^"]+)"/) || [])[1];
    if (!id) continue;
    let inner = fix(m[2]);
    const aside = (inner.match(/<aside>([\s\S]*?)<\/aside>/) || [])[1] || '';
    inner = inner.replace(/<aside>[\s\S]*?<\/aside>/, '').replace(/#C6F24E/gi, ACCENT);
    const keys = new Set();
    let n = 0;
    for (const tag of inner.match(/<[a-z-]+[^>]*class="[^"]*\bfragment\b[^"]*"[^>]*>/g) || []) {
      const idx = tag.match(/data-fragment-index="([^"]*)"/);
      keys.add(idx ? 'a' + idx[1] : 'b' + n);
      n++;
    }
    const title = strip((inner.match(/<h[123][^>]*>([\s\S]*?)<\/h[123]>/) || inner.match(/<p class="(?:qsmall|lead)[^"]*"[^>]*>([\s\S]*?)<\/p>/) || [])[1] || id);
    const text = [...inner.matchAll(/<(h[1-3]|p|li|td|th)[^>]*>([\s\S]*?)<\/\1>/g)].map((x) => strip(x[2])).filter((t) => t.length > 1);
    slides.set(id, { id, cls: (m[1].match(/class="([^"]*)"/) || [])[1] || '', inner, title, notes: decode(aside).trim(), clicks: keys.size, text });
  }
  return { css, slides };
}

const { css, slides } = parse();

// Шаг курса из слайда.
function step(id) {
  const s = slides.get(id);
  if (!s) throw new Error(`В колоде нет слайда «${id}»`);
  return { id: 'sl-' + id, title: s.title, kind: 'info', slide: id, clicks: s.clicks, text: s.text, notes: s.notes };
}

// Страница одного слайда для показа в рамке. f — сколько блоков по клику уже показано (999 — все).
function page(id, f) {
  const s = slides.get(id);
  if (!s) return null;
  const n = Math.max(0, Math.min(999, Number(f) || 0));
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geologica:wght@400..800&family=Inter:wght@400;600&display=swap">
<style>${css}
html,body{background:#FCFCFA;overflow:hidden}section.c::after{display:none}</style></head><body>
<div id="stage"><section class="${s.cls} on">${s.inner}</section></div>
<script>(function(){var f=${n};var st=document.getElementById('stage');
function fit(){var k=Math.min(innerWidth/1920,innerHeight/1080);st.style.transform='scale('+k+') translate(-50%,-50%)';}
var fr=[].slice.call(st.querySelectorAll('.fragment')),m={},o=[];
fr.forEach(function(e,i){var k=e.hasAttribute('data-fragment-index')?('a'+('000'+e.getAttribute('data-fragment-index')).slice(-4)):('b'+('0000'+i).slice(-5));if(!m[k]){m[k]=[];o.push(k);}m[k].push(e);});
o.sort();o.forEach(function(k,g){m[k].forEach(function(e){if(g<f){e.classList.add('visible');if(g<f-1)e.style.animation='none';}});});
addEventListener('resize',fit);fit();})();</script></body></html>`;
}

module.exports = { slides, step, page };

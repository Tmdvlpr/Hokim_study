'use strict';
// Общие помощники страниц участника, ведущего, проектора и печати.

// Создаёт элемент. Данные вставляются только как текст, не как HTML.
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false || kid === true) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

async function api(method, url, body) {
  let res;
  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('Нет связи с сервером');
  }
  let data = null;
  try { data = await res.json(); } catch { /* пустой ответ */ }
  if (!res.ok) {
    const e = new Error((data && data.error) || 'Ошибка сервера');
    e.status = res.status;
    throw e;
  }
  return data;
}

const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const fmt = (n) => String(Math.round(n * 10) / 10).replace('.', ',');
const titleOf = (labels, id) => (labels.find((l) => l.id === id) || { title: id }).title;

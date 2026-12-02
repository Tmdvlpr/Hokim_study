'use strict';
// Экран проектора: показывает то же, что видят участники, крупно, и сам идёт за ведущим.
// Открывать в том же браузере, где выполнен вход в консоль ведущего.

const root = document.getElementById('app');
let sig = '';
let joinInfo = null;

async function waitingScreen(data) {
  if (!joinInfo) {
    try { joinInfo = await api('GET', '/api/admin/overview'); } catch { joinInfo = {}; }
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  const url = !local ? location.origin : (joinInfo.joinUrls && joinInfo.joinUrls[0]) || location.origin;
  root.replaceChildren(h('div', { class: 'waiting' },
    h('p', { class: 'eyebrow' }, data.title),
    h('h1', {}, 'Занятие скоро начнётся'),
    h('p', { class: 'bigurl' }, url.replace(/^https?:\/\//, '')),
    joinInfo.joinCode ? h('p', { class: 'code' }, 'Код семинара: ', h('b', {}, joinInfo.joinCode)) : null,
    h('p', { class: 'counter' }, h('b', {}, data.participants), ' участников зарегистрировались')));
}

function draw(data) {
  const s = data.step;
  if (!s) return waitingScreen(data);
  if (s.kind === 'info') {
    return root.replaceChildren(h('div', {},
      h('p', { class: 'eyebrow', style: 'margin-top:48px' }, data.lesson),
      h('h1', {}, s.title),
      infoView(s, data.live.frag)));
  }
  const hd = taskHeading(s);
  const body = [h('p', { class: 'eyebrow', style: 'margin-top:48px' }, `${data.lesson} · ${TYPE_LABEL[s.type]}`), h('h1', {}, hd.title)];
  hd.leads.forEach((t) => body.push(h('p', { class: 'lead' }, t)));
  if (data.status !== 'closed') {
    body.push(previewTask(s));
    if (s.max) body.push(rulesView(s));
    body.push(h('p', { class: 'counter' }, h('b', {}, data.answered), ` из ${data.participants} ответили`));
  } else {
    body.push(resultsView(s, data.results, null));
  }
  root.replaceChildren(h('div', {}, body));
}

async function tick() {
  let data;
  try { data = await api('GET', '/api/admin/present'); } catch (e) {
    if (e.status === 401) {
      root.replaceChildren(h('div', { class: 'waiting' }, h('h1', {}, 'Нужен вход ведущего'),
        h('p', { class: 'lead muted' }, 'Войдите в консоль ведущего в этом же браузере и обновите страницу.'),
        h('a', { class: 'btn primary', href: '/admin' }, 'Открыть консоль')));
    }
    return;
  }
  const key = JSON.stringify(data);
  if (key === sig) return;
  sig = key;
  draw(data);
}

setInterval(tick, 1500);
tick();

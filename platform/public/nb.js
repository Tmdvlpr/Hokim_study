'use strict';
// Простейший учебный классификатор текстов (наивный байесовский). Работает в браузере и в Node.js.
// Нужен для опыта «Учитель модели»: участник выбирает примеры, модель по ним обучается.
// Это учебное упрощение: настоящие модели устроены сложнее, но принцип тот же.

(function (root) {
  // Слова режем до пяти букв: так «срочный» и «срочно» считаются одним словом.
  function tokens(text) {
    return String(text).toLowerCase().replace(/ё/g, 'е').split(/[^а-яa-z0-9]+/)
      .filter((w) => w.length >= 3).map((w) => w.slice(0, 5));
  }

  function train(examples, labels) {
    const m = { labels, n: {}, words: {}, total: {}, vocab: new Set() };
    for (const l of labels) { m.n[l] = 0; m.words[l] = {}; m.total[l] = 0; }
    for (const e of examples) {
      m.n[e.label] += 1;
      for (const w of tokens(e.text)) {
        m.words[e.label][w] = (m.words[e.label][w] || 0) + 1;
        m.total[e.label] += 1;
        m.vocab.add(w);
      }
    }
    return m;
  }

  // Возвращает { label, conf, probs }: выбранный ярлык, уверенность от 0 до 1 и вероятности по ярлыкам.
  function predict(m, text) {
    const N = m.labels.reduce((s, l) => s + m.n[l], 0);
    const V = m.vocab.size;
    const ws = tokens(text);
    const scores = m.labels.map((l) => {
      let s = Math.log((m.n[l] + 1) / (N + m.labels.length));
      for (const w of ws) s += Math.log(((m.words[l][w] || 0) + 1) / (m.total[l] + V + 1));
      return s;
    });
    const max = Math.max(...scores);
    const exps = scores.map((s) => Math.exp(s - max));
    const sum = exps.reduce((a, b) => a + b, 0);
    const probs = exps.map((e) => e / sum);
    let best = 0;
    probs.forEach((p, i) => { if (p > probs[best]) best = i; });
    return { label: m.labels[best], conf: probs[best], probs };
  }

  const api = { tokens, train, predict };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.NB = api;
})(typeof window !== 'undefined' ? window : globalThis);

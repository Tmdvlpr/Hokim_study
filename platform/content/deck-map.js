'use strict';
// Лекция дня 1: слайды колоды и задания идут одним потоком. ['sl', id] — слайд колоды, ['t', id] — задание
// или объяснение, которые уже были в блоке. Слайды колоды заменяют объяснения, которые повторяют их по смыслу.

const deck = require('./deck');

const MAP = {
  b1: [['sl', 'cover'], ['t', 'b1-poll-experience'], ['t', 'b1-text-expect'], ['sl', 'agenda'], ['sl', 'role'], ['sl', 'outcome'], ['t', 'b1-rules']],
  b2: [['sl', 'd1'], ['sl', 'q-rules'], ['sl', 'rules'], ['t', 'b2-two-ways-check'], ['sl', 'rules-break'], ['t', 'b2-rules-break-check'],
    ['t', 'b2-handwriting'], ['t', 'b2-handwriting-check'], ['t', 'b2-definition'], ['t', 'b2-ai-or-not'], ['sl', 'nested'], ['t', 'b2-quiz']],
  b3: [['sl', 'd2'], ['sl', 'learn-data'], ['t', 'b3-teacher'], ['sl', 'learn-split'], ['sl', 'learn-test'], ['t', 'b3-poll-memorizer'],
    ['sl', 'q-acc'], ['sl', 'accuracy'], ['t', 'b3-poll-sorting'], ['t', 'b3-poll-subsidy'], ['t', 'b3-poll-refusal'], ['sl', 'errors'], ['t', 'b3-quiz']],
  b4: [['sl', 'd3'], ['sl', 'q-cls'], ['sl', 'cls-chain'], ['t', 'b4-what-check'], ['sl', 'cls-m1'], ['sl', 'cls-m2'], ['sl', 'cls-m3'], ['t', 'b4-pipeline'],
    ['sl', 'cls-m4'], ['t', 'b4-bytopic-check'], ['sl', 'cls-examples'], ['t', 'b4-where-check'], ['t', 'b4-ready-or-own'], ['t', 'b4-quiz']],
  b5: [['sl', 'd4'], ['sl', 'fc-chain'], ['t', 'b5-what-check'], ['sl', 'fc-chart'], ['t', 'b5-guess'], ['sl', 'fc-m1'], ['sl', 'fc-m2'], ['t', 'b5-hidden'],
    ['sl', 'fc-m3'], ['t', 'b5-range-check'], ['sl', 'fc-m4'], ['sl', 'fc-examples'], ['sl', 'q-fc'], ['sl', 'fc-notchat'], ['t', 'b5-chat-poll'],
    ['sl', 'compare'], ['t', 'b5-quiz']],
  b6: [['sl', 'ws'], ['t', 'b6-map'], ['t', 'b6-summary']],
  b7: [['sl', 'hw'], ['t', 'b7-test'], ['t', 'b7-how'], ['t', 'b7-form']],
};

function apply(lessons) {
  for (const l of lessons) {
    const map = MAP[l.id];
    if (!map) continue;
    const old = new Map(l.steps.map((s) => [s.id, s]));
    const next = map.map(([kind, id]) => {
      if (kind === 'sl') return deck.step(id);
      if (!old.has(id)) throw new Error(`Блок ${l.id}: нет шага «${id}»`);
      return old.get(id);
    });
    const used = new Set(map.filter(([k]) => k === 't').map(([, id]) => id));
    const lost = l.steps.filter((s) => s.kind === 'task' && !used.has(s.id));
    if (lost.length) throw new Error(`Блок ${l.id}: задания пропали из карты: ${lost.map((s) => s.id).join(', ')}`);
    l.steps = next;
  }
}

module.exports = { apply };

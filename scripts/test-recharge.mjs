// Test du simulateur de recharge (public/recharge.js) : énergie, durée,
// coût heure par heure, Tempo et heures creuses hors Tempo. Sans dépendance :
//   node --test scripts/test-recharge.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Tempo = require('../public/tempo.js'); // pose globalThis.Tempo
const R = require('../public/recharge.js');

const close = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);
const at = (iso) => new Date(iso);
// Saison fictive : lundi 30 novembre rouge, mardi 1er blanc, mercredi 2
// bleu, jeudi 3 pas encore annoncé.
const DATA = { season: '2026-2027', days: { '2026-11-30': 3, '2026-12-01': 2, '2026-12-02': 1 } };
const ZOE = { batterie: 52, ac: 22, from: 20, to: 80, borneKw: 7.4 };

test('énergie et durée : Zoé 52 kWh de 20 à 80 % sur wallbox 7,4 kW', () => {
  const c = R.chargeOf(ZOE);
  close(c.kwhBattery, 31.2);
  close(c.kwhGrid, 34.667);          // rendement 90 %
  assert.equal(c.powerKw, 7.4);
  close(c.ms / 3600000, 4.685);      // 4 h 41
});

test('la voiture plafonne la puissance, la prise domestique perd plus', () => {
  const c = R.chargeOf({ batterie: 75, ac: 11, from: 10, to: 100, borneKw: 2.3 });
  close(c.kwhGrid, 79.412);          // 67,5 kWh / 0,85
  close(c.ms / 3600000, 34.527);     // plus d'une journée
  assert.equal(R.chargeOf({ batterie: 46.3, ac: 7.4, from: 0, to: 100, borneKw: 22 }).powerKw, 7.4);
});

test('Tempo : coût heure par heure, couleur de la journée 6 h → 6 h', () => {
  const c = R.chargeOf(ZOE);
  // Ce soir 22 h, journée blanche : tout en heures creuses blanches.
  close(R.tempoCost(at('2026-12-01T21:00:00Z'), c, DATA).min, 34.667 * 0.1536);
  // 17 h, journée blanche : 5 h de heures pleines suffisent.
  close(R.tempoCost(at('2026-12-01T16:00:00Z'), c, DATA).min, 34.667 * 0.1921);
  // 20 h : 2 h en heures pleines (14,8 kWh), le reste en heures creuses.
  close(R.tempoCost(at('2026-12-01T19:00:00Z'), c, DATA).min, 14.8 * 0.1921 + (34.667 - 14.8) * 0.1536);
  // 3 h du matin le 1er décembre : journée Tempo du 30 novembre (rouge,
  // heures creuses) jusqu'à 6 h, puis heures pleines blanches.
  close(R.tempoCost(at('2026-12-01T02:00:00Z'), c, DATA).min, 22.2 * 0.1615 + (34.667 - 22.2) * 0.1921);
});

test('Tempo : journée non annoncée encadrée du bleu au rouge', () => {
  const c = R.chargeOf(ZOE);
  const r = R.tempoCost(at('2026-12-03T21:00:00Z'), c, DATA); // nuit du jeudi 3, inconnue
  assert.equal(r.uncertain, true);
  close(r.min, 34.667 * 0.1356);
  close(r.max, 34.667 * 0.1615);
});

test('Tempo : scénarios selon l\'heure', () => {
  const c = R.chargeOf(ZOE);
  const hp = R.tempoScenarios(c, DATA, at('2026-12-01T16:00:00Z')); // 17 h, mardi blanc
  assert.deepEqual(hp.map(s => s.id), ['now', 'tonight', 'next']);
  assert.equal(hp[1].code, 2);   // ce soir : journée blanche
  assert.equal(hp[2].code, 1);   // demain soir : journée bleue
  close(hp[2].min, 34.667 * 0.1356);
  const hc = R.tempoScenarios(c, DATA, at('2026-12-01T22:30:00Z')); // 23 h 30
  assert.deepEqual(hc.map(s => s.id), ['now', 'next']);
});

test('hors Tempo : heures creuses saisies, plage qui passe minuit', () => {
  assert.equal(R.inRange([22, 6], 23), true);
  assert.equal(R.inRange([22, 6], 5), true);
  assert.equal(R.inRange([22, 6], 6), false);
  assert.equal(R.inRange([12, 14], 13), true);
  assert.equal(R.longestHc([[1, 7], [12, 14]]), 6);
  const c = R.chargeOf(ZOE);
  const s = R.hphcScenarios(c, [[22, 6]], at('2026-12-01T16:00:00Z'));
  assert.deepEqual(s.map(x => x.id), ['now', 'hc']);
  close(s[0].min, 34.667 * R.TRV.hp);
  close(s[1].min, 34.667 * R.TRV.hc);
});

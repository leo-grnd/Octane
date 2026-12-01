// Test des règles horaires de Tempo (public/tempo.js) : journée de 6 h à
// 6 h, heure de Paris quel que soit le fuseau de la machine, changements
// d'heure, saisons, grille. Sans dépendance :
//   node --test scripts/test-tempo.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const T = require('../public/tempo.js');

// Instants donnés en UTC : décembre = heure d'hiver (Paris = UTC+1).
const at = (iso) => new Date(iso);

test('la journée Tempo commence à 6 h, heure de Paris', () => {
  assert.equal(T.tempoDay(at('2026-12-02T00:30:00Z')), '2026-12-01'); // 1 h 30 à Paris
  assert.equal(T.tempoDay(at('2026-12-02T04:59:00Z')), '2026-12-01'); // 5 h 59
  assert.equal(T.tempoDay(at('2026-12-02T05:00:00Z')), '2026-12-02'); // 6 h 00
  assert.equal(T.tempoDay(at('2026-12-01T22:30:00Z')), '2026-12-01'); // 23 h 30
});

test('créneaux : heures creuses de 22 h à 6 h', () => {
  const s1 = T.currentSlot(at('2026-12-02T00:30:00Z')); // 1 h 30
  assert.deepEqual([s1.day, s1.next, s1.hc, s1.beforeSix], ['2026-12-01', '2026-12-02', true, true]);
  const s2 = T.currentSlot(at('2026-12-01T16:00:00Z')); // 17 h
  assert.deepEqual([s2.day, s2.hc, s2.beforeSix], ['2026-12-01', false, false]);
  assert.equal(T.currentSlot(at('2026-12-01T21:00:00Z')).hc, true);  // 22 h 00
  assert.equal(T.currentSlot(at('2026-12-01T20:59:00Z')).hc, false); // 21 h 59
});

test('prochain passage à une heure donnée, changements d\'heure compris', () => {
  // 17 h à Paris → 22 h : 5 heures
  assert.equal(T.msUntilHour(22, at('2026-12-01T16:00:00Z')), 5 * 3600000);
  // 23 h → 6 h le lendemain : 7 heures
  assert.equal(T.msUntilHour(6, at('2026-12-01T22:00:00Z')), 7 * 3600000);
  // Nuit du passage à l'heure d'été (28 mars 2027) : de 1 h 30 (UTC+1) à
  // 6 h (UTC+2), il ne s'écoule que 3 h 30.
  assert.equal(T.msUntilHour(6, at('2027-03-28T00:30:00Z')), 3.5 * 3600000);
  // Nuit du retour à l'heure d'hiver (31 octobre 2027) : de 1 h 30 (UTC+2)
  // à 6 h (UTC+1), 5 h 30.
  assert.equal(T.msUntilHour(6, at('2027-10-30T23:30:00Z')), 5.5 * 3600000);
});

test('saisons du 1er septembre au 31 août', () => {
  assert.equal(T.seasonOf('2026-08-31'), '2025-2026');
  assert.equal(T.seasonOf('2026-09-01'), '2026-2027');
  assert.equal(T.seasonOf('2027-02-15'), '2026-2027');
});

test('grille et couleurs', () => {
  assert.equal(T.priceFor(3, false), 0.7295);
  assert.equal(T.priceFor(1, true), T.CHEAPEST);
  assert.equal(T.priceFor(0, true), null);
  assert.equal(T.colorOf(9).id, 'inconnu');
});

test('contrôle de la grille avec le prix renvoyé par l\'API', () => {
  assert.equal(T.checkGrid({ now: { codeCouleur: 2, codeHoraire: 1, tarifKwh: 0.1921, libTarif: 'Blanc-HP' } }), null);
  // Réponses réelles de /now : codeHoraire 1 en heures pleines, 0 en heures
  // creuses (une fausse alerte s'affichait chaque soir avant la correction).
  assert.equal(T.checkGrid({ now: { codeCouleur: 2, codeHoraire: 0, tarifKwh: 0.1536, libTarif: 'Blanc-HC' } }), null);
  assert.equal(T.checkGrid({ now: { codeCouleur: 1, codeHoraire: 0, tarifKwh: 0.1356 } }), null);
  assert.equal(T.checkGrid({ now: { codeCouleur: 3, codeHoraire: 1, tarifKwh: 0.7295 } }), null);
  const gap = T.checkGrid({ now: { codeCouleur: 3, codeHoraire: 1, tarifKwh: 0.75, libTarif: 'Rouge-HP' } });
  assert.deepEqual(gap, { api: 0.75, ours: 0.7295, label: 'Rouge-HP' });
  assert.equal(T.checkGrid({ now: null }), null);
});

test('quotas : /stats, sinon décompte des journées passées', () => {
  const stats = { periode: '2026-2027', joursBleusConsommes: 83, joursBleusRestants: 217, joursBlancsConsommes: 7,
    joursBlancsRestants: 36, joursRougesConsommes: 2, joursRougesRestants: 20 };
  assert.deepEqual(T.quotas({ season: '2026-2027', stats }).rouge, { used: 2, left: 20 });
  const days = { '2026-11-29': 1, '2026-11-30': 3, '2026-12-01': 2, '2026-12-02': 2 };
  const q = T.quotas({ season: '2026-2027', days }, at('2026-12-01T16:00:00Z'));
  assert.deepEqual(q, { bleu: { used: 1, left: 299 }, blanc: { used: 1, left: 42 }, rouge: { used: 1, left: 21 } });
});

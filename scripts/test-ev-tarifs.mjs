// Test de la lecture des prix des bornes (public/ev-tarifs.js), sur des
// chaînes réelles du champ `tarification` de la base IRVE (relevé de
// décembre 2026, chaînes les plus fréquentes et cas limites). Sans dépendance :
//   node --test scripts/test-ev-tarifs.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { parseTarif, operatorTariff, formatKwh } = require('../public/ev-tarifs.js');

// [texte, attendu] — attendu : prix TTC au kWh (nombre, ou [min, max]),
// 'free', { perMin }, ou null quand rien n'est exploitable.
const CASES = [
  // Euros au kWh, toutes graphies
  ['0,29€ / kWh', 0.29],
  ['0,39€ / kWh', 0.39],
  ['0,55€/kWh', 0.55],
  ['0,54 € TTC / kWh', 0.54],
  ['0.40€ / kwh', 0.40],
  ['0,75€ / kwh', 0.75],
  ['0.45€TTC/kWh', 0.45],
  ['0,38 /kWh', 0.38],
  ['0,399 e/ kwh', 0.399],
  ['0,40€ / kwh pour les non abonnés.', 0.40],
  ['0,50 € / kWh pour les non-abonnés', 0.50],
  // Centimes
  ['59 cts/kWh', 0.59],
  ['AC 36cts/KWh', 0.36],
  ['HPC 49cts/Kwh', 0.49],
  // Nombre seul
  ['0.39', 0.39],
  ['0,22', 0.22],
  // Hors taxes, explicite ou par le format généré (0,4667 × 1,2 = 0,56)
  ['0,37 € HT / kWh', 0.444],
  ['0,55€KWH HT', 0.66],
  ['0,42€KWHHT', 0.504],
  ['Frais de lancement de la charge : 0,5 € H Frais de consommation énergie :  0,42 € HT / kWh', 0.504],
  ['par défaut : 0.4667€ par kwh de charge, par défaut : 6.6667€ par heure d\'occupation hors charge, 0.4667€ par kwh de charge', 0.56],
  ['entre 07:00 et 22:00 : 0.3333Ć par kwh de charge, entre 07:00 et 22:00 : 5.0Ć par heure d\'occupation hors charge', 0.4],
  ['par dķfaut : 0.4167Ć par kwh de charge, par dķfaut : 0.4167Ć par kwh de charge, 6.0Ć par heure d\'occupation hors charge', 0.5],
  ['entre 08:00 et 20:00 : 0.30916667€ par kwh de charge, 3.75€ par heure d\'occupation hors charge, entre 20:00 et 08:00 : 0.30916667€ par kwh de charge', 0.371],
  // Export JSON d'opérateur
  ['{"fixedPrice":0,"energyPrice":0.51,"minimumBilling":0,"matrix":[],"matrixOSF":[{"duration":0,"interval":1,"price":0.2,"gracePeriodBeforeOSF":900}],"hasDynamicTarif":false}', 0.51],
  // kWh avec frais en plus
  ['Bornes rapides: 2€ + 0.59€ / kWh', 0.59],
  ['0,35€/kWh + 0,03€/min entre 6h et 18h, 15€ la session entre 18h et 6h', 0.35],
  ['Coût de l’énergie : 0.32€ / KWH Coût de la durée lorsque le véhicule est en charge : 0.1€ / Minute', 0.32],
  // Gratuit
  ['gratuit', 'free'],
  ['0', 'free'],
  // À la minute seulement
  ['Charge normale : 0,025€ / min', { perMin: 0.025 }],
  ['Charge rapide : 0,10€ / min', { perMin: 0.1 }],
  // Rien d'exploitable
  ['Les tarifs de recharge peuvent varier en fonction de plusieurs facteurs, y compris le fournisseur de services', null],
  ['https://belib.paris', null],
  ['https://apps.total-ev-charge.com/charge-points', null],
  ['Tarification au kWh plus frais de connexion éventuelles en fonction de l abonnement détenu', null],
  ['PAYANT', null],
  ['Au kWh', null],
  ['-', null],
  ['TRUE', null],
  ['FR*S61_GA', null],
  ['', null],
  [null, null]
];

for (const [text, expected] of CASES) {
  test(`parseTarif(${JSON.stringify(text && text.slice(0, 60))})`, () => {
    const got = parseTarif(text);
    if (expected === null) return assert.equal(got, null);
    if (expected === 'free') return assert.deepEqual(got, { kind: 'free' });
    if (typeof expected === 'object' && 'perMin' in expected) {
      return assert.deepEqual(got, { kind: 'time', perMin: expected.perMin });
    }
    const [min, max] = Array.isArray(expected) ? expected : [expected, expected];
    assert.equal(got && got.kind, 'kwh', `attendu un prix au kWh, reçu ${JSON.stringify(got)}`);
    assert.ok(Math.abs(got.min - min) < 0.0015 && Math.abs(got.max - max) < 0.0015,
      `attendu ${min}–${max}, reçu ${got.min}–${got.max}`);
  });
}

test('frais en plus du kWh signalés, frais d\'occupation non', () => {
  assert.equal(parseTarif('Bornes rapides: 2€ + 0.59€ / kWh').extras, true);
  assert.equal(parseTarif('0,35€/kWh + 0,03€/min entre 6h et 18h').extras, true);
  assert.equal(parseTarif('0,29€ / kWh').extras, false);
  assert.equal(parseTarif('entre 08:00 et 20:00 : 0.30916667€ par kwh de charge, 3.75€ par heure d\'occupation hors charge').extras, false);
});

test('prix aberrants écartés', () => {
  assert.equal(parseTarif('15 € / kWh'), null);
  assert.equal(parseTarif('0.01'), null);
});

test('tarif de référence des opérateurs', () => {
  assert.equal(operatorTariff('IONITY GMBH', null).nom, 'Ionity');
  assert.equal(operatorTariff('TESLA France SARL', 'TESLA SUPERCHARGER').nom, 'Tesla Supercharger');
  assert.equal(operatorTariff('Greenflux', 'ENGIE Vianeo').nom, 'Engie Vianeo');
  assert.equal(operatorTariff('E.Leclerc | FR*LE2', null).nom, 'E.Leclerc');
  assert.equal(operatorTariff('ELECTRA', 'ELECTRA').nom, 'Electra');
  assert.equal(operatorTariff('ELECTRIC 55 CHARGING', null), null);
  assert.equal(operatorTariff('Freshmile | FR*FR1', 'Freshmile France'), null);
});

test('affichage', () => {
  assert.equal(formatKwh(0.39, 0.39), '0,39 €/kWh');
  assert.equal(formatKwh(0.55, 0.62), '0,55–0,62 €/kWh');
});

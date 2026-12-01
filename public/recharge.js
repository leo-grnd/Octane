// Simulateur de recharge à la maison : énergie, durée et coût d'une recharge,
// à l'option Tempo (tempo.js) ou à un autre contrat. Le coût se calcule heure
// par heure depuis le départ : une recharge qui commence en heures pleines,
// passe 22 h, puis déborde sur la journée suivante (d'une autre couleur) est
// payée au bon prix à chaque heure.
//
// Script classique : expose `Recharge` sur la page, et `module.exports` pour
// le test Node (scripts/test-recharge.mjs). Dépend de tempo.js (heure de
// Paris, couleurs).
(function (root) {
  'use strict';
  const Tempo = root.Tempo;

  // ===== Tarif réglementé hors Tempo =====
  // Tarif Bleu d'EDF, TTC, en €/kWh, en vigueur depuis le 1er août 2026,
  // identique quelle que soit la puissance souscrite. Base : prix unique.
  // Heures pleines / heures creuses : les heures creuses dépendent du
  // compteur (8 h par jour, fixées par Enedis), d'où leur saisie.
  const TRV = { date: '1er août 2026', base: 0.2001, hp: 0.2142, hc: 0.1589 };
  const HC_DEFAULT = [[22, 6]];

  // ===== Bornes =====
  // Puissance tirée du réseau, plafonnée par le chargeur embarqué de la
  // voiture. Rendement : part de l'énergie du compteur qui finit dans la
  // batterie ; les pertes sont plus fortes à faible puissance (une prise
  // domestique perd environ 15 %, une wallbox 10 %).
  const BORNES = [
    { kw: 2.3, label: 'Prise domestique · 2,3 kW' },
    { kw: 3.7, label: 'Prise renforcée · 3,7 kW' },
    { kw: 7.4, label: 'Wallbox · 7,4 kW' },
    { kw: 11, label: 'Wallbox triphasée · 11 kW' },
    { kw: 22, label: 'Wallbox triphasée · 22 kW' }
  ];
  const BORNE_DEFAULT = 7.4;
  function rendementFor(kw) {
    if (kw <= 2.5) return 0.85;
    return kw <= 4 ? 0.88 : 0.9;
  }

  // Énergie et durée d'une recharge de `from` à `to` % (batterie utile en
  // kWh, charge AC maximale de la voiture en kW). La durée suppose une
  // puissance constante : en courant alternatif, la charge ne ralentit
  // qu'au tout dernier pour cent.
  function chargeOf({ batterie, ac, from, to, borneKw }) {
    const kwhBattery = Math.max(0, batterie * (to - from) / 100);
    const rendement = rendementFor(borneKw);
    const kwhGrid = kwhBattery / rendement;
    const powerKw = Math.min(borneKw, ac > 0 ? ac : borneKw);
    const ms = powerKw > 0 ? kwhGrid / powerKw * 3600000 : 0;
    return { kwhBattery, kwhGrid, powerKw, rendement, ms };
  }

  // ===== Prix au fil des heures =====
  // Une fonction (heure de Paris → prix en €/kWh, ou null si inconnu).
  // Tempo : couleur de la journée Tempo (6 h → 6 h) et créneau. Une couleur
  // pas encore annoncée vaut null, ou `fallbackCode` pour encadrer le coût.
  function tempoPricing(data, fallbackCode = 0) {
    return (p) => {
      const day = p.h < Tempo.HC_END ? Tempo.addDays(p.iso, -1) : p.iso;
      const code = Tempo.codeOn(data, day) || fallbackCode;
      return code ? Tempo.priceFor(code, Tempo.isHCHour(p.h)) : null;
    };
  }
  // Plages d'heures creuses [début, fin[ en heures entières ; une plage peut
  // passer minuit (22 → 6).
  const inRange = ([a, b], h) => (a <= b ? h >= a && h < b : h >= a || h < b);
  const rangeHours = ([a, b]) => (b - a + 24) % 24;
  function hphcPricing(ranges, hp = TRV.hp, hc = TRV.hc) {
    return (p) => (ranges.some(r => inRange(r, p.h)) ? hc : hp);
  }
  const flatPricing = (price) => () => price;

  // Coût d'une recharge lancée à `start`, payée heure par heure. Les prix ne
  // changent qu'à l'heure pile (créneaux Tempo, heures creuses saisies) : on
  // avance donc d'heure en heure, au plus quatre jours.
  function costOver(start, charge, priceAt) {
    let cost = 0;
    let unknownKwh = 0;
    let remaining = charge.kwhGrid;
    let t = start.getTime();
    for (let i = 0; remaining > 1e-9 && i < 96 && charge.powerKw > 0; i++) {
      const p = Tempo.parisParts(new Date(t));
      const next = t + ((60 - p.m) * 60 - p.s) * 1000;
      const kwh = Math.min(remaining, charge.powerKw * (next - t) / 3600000);
      const price = priceAt(p);
      if (price == null) unknownKwh += kwh;
      else cost += kwh * price;
      remaining -= kwh;
      t = next;
    }
    return { cost, unknownKwh };
  }

  // Coût encadré quand une partie tombe sur une journée Tempo pas encore
  // annoncée : du tout bleu au tout rouge pour cette partie.
  function tempoCost(start, charge, data) {
    const known = costOver(start, charge, tempoPricing(data));
    if (!known.unknownKwh) return { min: known.cost, max: known.cost, uncertain: false };
    return {
      min: costOver(start, charge, tempoPricing(data, 1)).cost,
      max: costOver(start, charge, tempoPricing(data, 3)).cost,
      uncertain: true
    };
  }

  // ===== Scénarios =====
  const at = (hour, from) => new Date(from.getTime() + Tempo.msUntilHour(hour, from));

  // Tempo : maintenant, ce soir à 22 h (si on n'est pas déjà en heures
  // creuses), et la nuit suivante, dont la couleur n'est peut-être pas encore
  // connue. `code` : couleur de la nuit visée.
  function tempoScenarios(charge, data, now = new Date()) {
    const slot = Tempo.currentSlot(now);
    const out = [{ id: 'now', label: 'Maintenant', start: now, code: Tempo.codeOn(data, slot.day), hc: slot.hc }];
    let night = slot.hc ? null : at(Tempo.HC_START, now);
    if (night) out.push({ id: 'tonight', label: 'Ce soir à 22 h', start: night, code: Tempo.codeOn(data, slot.day), hc: true });
    const nextNight = at(Tempo.HC_START, night ? new Date(night.getTime() + 3600000) : now);
    out.push({ id: 'next', label: slot.hc ? 'La nuit prochaine, à 22 h' : 'Demain soir à 22 h', start: nextNight, code: Tempo.codeOn(data, slot.next), hc: true });
    return out.map(s => ({ ...s, ...tempoCost(s.start, charge, data) }));
  }

  // Heures creuses hors Tempo : maintenant, et au début de la plus longue
  // plage (aussitôt si on y est déjà).
  function hphcScenarios(charge, ranges, now = new Date()) {
    const pricing = hphcPricing(ranges);
    const h = Tempo.parisParts(now).h;
    const inHc = ranges.some(r => inRange(r, h));
    const out = [{ id: 'now', label: 'Maintenant', start: now, hc: inHc }];
    if (!inHc && ranges.length) {
      const longest = ranges.reduce((a, b) => (rangeHours(b) > rangeHours(a) ? b : a));
      out.push({ id: 'hc', label: `Programmée à ${longest[0]} h`, start: at(longest[0], now), hc: true });
    }
    return out.map(s => {
      const c = costOver(s.start, charge, pricing).cost;
      return { ...s, min: c, max: c, uncertain: false };
    });
  }

  // Durée de la plus longue plage d'heures creuses d'un seul tenant.
  function longestHc(ranges) {
    return ranges.length ? Math.max(...ranges.map(rangeHours)) : 0;
  }

  const api = {
    TRV, HC_DEFAULT, BORNES, BORNE_DEFAULT, rendementFor, chargeOf,
    tempoPricing, hphcPricing, flatPricing, costOver, tempoCost,
    tempoScenarios, hphcScenarios, longestHc, inRange, rangeHours
  };
  root.Recharge = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

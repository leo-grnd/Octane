// Prix de la recharge publique : lecture du champ `tarification` de la base
// nationale des bornes (IRVE) et tarifs de référence des grands réseaux.
// POINT UNIQUE DE MISE À JOUR des prix des opérateurs (OPERATEURS, plus bas).
//
// Script classique : expose `EvTarifs` sur la page, et `module.exports` pour
// le test Node (scripts/test-ev-tarifs.mjs), sans dépendance ni build.
(function (root) {
  'use strict';

  // ===== Tarifs de référence des opérateurs =====
  // Prix publics sans abonnement, TTC, en €/kWh, quand la borne ne publie pas
  // le sien. Fourchettes du relevé ci-dessous, sans distinguer recharge
  // normale et rapide : la source ne les sépare pas, et inventer la coupure
  // serait plus faux qu'une fourchette. Affichés « estimé » sur le site.
  // Les plateformes qui hébergent des bornes de propriétaires différents
  // (Freshmile, Bouygues, Greenflux, Indigo…) n'y sont pas : leurs prix
  // changent d'une borne à l'autre.
  // Source : meilleurecharge.fr/operateur, relevé du 26 octobre 2026.
  // Ordre : du plus spécifique au plus général (premier motif reconnu).
  const TARIFS_DATE = 'octobre 2026';
  const OPERATEURS = [
    { nom: 'Ionity', re: /ionity/i, min: 0.55, max: 0.62 },
    { nom: 'Tesla Supercharger', re: /tesla/i, min: 0.42, max: 0.62 },
    { nom: 'Fastned', re: /fastned/i, min: 0.61, max: 0.61 },
    { nom: 'Electra', re: /\belectra\b/i, min: 0.49, max: 0.59 },
    { nom: 'Engie Vianeo', re: /vianeo/i, min: 0.60, max: 0.69 },
    { nom: 'TotalEnergies', re: /total\s*energies/i, min: 0.40, max: 0.69 },
    { nom: 'Izivia', re: /izivia/i, min: 0.35, max: 0.55 },
    { nom: 'Allego', re: /allego/i, min: 0.39, max: 0.59 },
    { nom: 'Power Dot', re: /power\s*dot/i, min: 0.39, max: 0.49 },
    { nom: 'Atlante', re: /atlante/i, min: 0.36, max: 0.54 },
    { nom: 'Lidl', re: /\blidl\b/i, min: 0.29, max: 0.39 },
    { nom: 'E.Leclerc', re: /leclerc/i, min: 0.25, max: 0.45 },
    { nom: 'Carrefour', re: /carrefour/i, min: 0.39, max: 0.54 }
  ];

  // Réseau connu d'après l'opérateur et l'enseigne déclarés.
  function operatorTariff(operateur, enseigne) {
    const hay = `${operateur || ''} ${enseigne || ''}`;
    return OPERATEURS.find(o => o.re.test(hay)) || null;
  }

  // ===== Lecture du champ `tarification` =====
  // Texte libre, rempli sur à peine un tiers des points de charge. Formats
  // relevés en décembre 2026 (voir le test) :
  //   « 0,29€ / kWh », « 59 cts/kWh », « HPC 49cts/Kwh », « 0,54 € TTC / kWh »
  //   « 0.39 » (nombre seul), « 0,38 /kWh », « 0,399 e/ kwh »
  //   « entre 08:00 et 20:00 : 0.30916667€ par kwh de charge, … »
  //   {"fixedPrice":0,"energyPrice":0.51,…} (export JSON d'un opérateur)
  //   « Charge rapide : 0,10€ / min » (à la minute seulement)
  //   liens, « Payant », « Au kWh », phrases génériques : rien d'exploitable.
  // Le « € » arrive parfois abîmé (« Ć », « � ») par un mauvais encodage.

  // Prix plausible au kWh : en dehors, c'est une saisie erronée ou une unité
  // mal comprise (prix d'une session, d'une heure).
  const KWH_MIN = 0.05;
  const KWH_MAX = 1.5;
  const TVA = 1.2;

  const num = (s) => parseFloat(String(s).replace(',', '.'));
  const round3 = (v) => Math.round(v * 1000) / 1000;

  // Frais en plus du kWh : à la minute ou à l'heure de charge, à la session,
  // au démarrage. Les frais d'occupation « hors charge » n'en sont pas : ils ne
  // tombent que si la voiture reste branchée une fois pleine.
  const EXTRAS_RE = /\/\s*min|par\s+min|€\s*\/?\s*mn\b|minute|par heure de charge|session|frais de (lancement|connexion|d[ée]marrage)|prix de d[ée]part|\d\s*€\s*\+/;

  function normalize(raw) {
    return String(raw)
      .replace(/[Ć�]/g, '€')
      .replace(/ķ/g, 'é')
      .replace(/ /g, ' ')
      .toLowerCase()
      .trim();
  }

  function fromJson(text) {
    try {
      const j = JSON.parse(text);
      if (!j || typeof j.energyPrice !== 'number') return null;
      if (j.energyPrice === 0 && !j.fixedPrice) return { kind: 'free' };
      return kwhResult([j.energyPrice], (j.fixedPrice || 0) > 0);
    } catch { return null; }
  }

  function kwhResult(values, extras) {
    const ok = values.filter(v => v >= KWH_MIN && v <= KWH_MAX).map(round3);
    if (!ok.length) return null;
    return { kind: 'kwh', min: Math.min(...ok), max: Math.max(...ok), extras: !!extras };
  }

  // { kind: 'kwh', min, max, extras } en € TTC / kWh,
  // { kind: 'free' }, { kind: 'time', perMin } ou null (rien d'exploitable).
  function parseTarif(raw) {
    if (raw == null) return null;
    const text = String(raw).trim();
    if (!text) return null;
    if (text[0] === '{') return fromJson(text);

    const s = normalize(text);
    if (/^(https?:|www\.)/.test(s)) return null;
    if (/^(gratuit\w*|0([.,]0+)?\s*€?)(\s|$)/.test(s)) return { kind: 'free' };

    // Le format généré « … € par kwh de charge » (export d'une plateforme
    // d'opérateurs) donne des prix hors taxes : 0.4667, 0.4167, 0.3333 ou
    // 0.325 n'ont de sens qu'une fois multipliés par 1,2 (0,56 · 0,50 · 0,40 ·
    // 0,39 € TTC). Ailleurs, seule la mention « HT » déclenche la conversion.
    const ht = /par kwh de charge/.test(s) || (/\bht\b|kwh\s*ht/.test(s) && !/\bttc\b/.test(s));
    const extras = EXTRAS_RE.test(s);
    const values = [];

    // Centimes : « 59 cts/kwh », « 49cts/kwh », « 36 c€/kwh »
    for (const m of s.matchAll(/(\d+(?:[.,]\d+)?)\s*(?:cts?|centimes?|cents?|c€)\.?\s*(?:ttc|ht)?\s*(?:\/|par|le)\s*kwh/g)) {
      values.push(num(m[1]) / 100);
    }
    // Euros : « 0,29€ / kwh », « 0.4667€ par kwh », « 0,54 € ttc / kwh »,
    // « 0,38 /kwh », « 0,399 e/ kwh », « 0.45€ttc/kwh »
    for (const m of s.matchAll(/(\d+[.,]\d+|\d+)\s*(?:€|e\b|eur\b|euros?\b)?\s*(?:ttc|ht)?\s*(?:\/|par|le)\s*kwh/g)) {
      values.push(num(m[1]));
    }
    // Euro collé au kWh, sans séparateur : « 0,55€KWH HT », « 0,42€kwhht »
    for (const m of s.matchAll(/(\d+[.,]\d+)\s*€\s*(?:ttc|ht)?\s*kwh/g)) {
      values.push(num(m[1]));
    }
    // Nombre seul, éventuellement suivi de l'euro : « 0.39 », « 0,22 € »
    if (!values.length) {
      const m = /^(\d+[.,]\d+)\s*(?:€|e|eur)?\s*(?:ttc)?$/.exec(s);
      if (m) values.push(num(m[1]));
    }

    if (values.length) {
      return kwhResult(values.map(v => (ht ? v * TVA : v)), extras);
    }
    // À la minute seulement : signalé, jamais converti (le prix au kWh dépend
    // de la puissance acceptée par la voiture).
    const perMin = /(\d+[.,]\d+)\s*€?\s*(?:\/|par)\s*(?:min|minute)/.exec(s);
    if (perMin) return { kind: 'time', perMin: round3(num(perMin[1]) * (ht ? TVA : 1)) };
    return null;
  }

  // ===== Affichage =====
  const fmt = (v) => v.toFixed(2).replace('.', ',');
  function formatKwh(min, max) {
    return Math.abs(max - min) < 0.005 ? `${fmt(min)} €/kWh` : `${fmt(min)}–${fmt(max)} €/kWh`;
  }

  const api = { TARIFS_DATE, OPERATEURS, operatorTariff, parseTarif, formatKwh };
  root.EvTarifs = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

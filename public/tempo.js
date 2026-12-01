// Option Tempo d'EDF : couleur des jours, créneaux et prix du kWh.
// POINT UNIQUE DE MISE À JOUR de la grille tarifaire (COLORS, plus bas).
//
// Données des couleurs : api-couleur-tempo.fr (publique, sans clé, CORS
// ouvert), qui relaie les couleurs publiées par RTE. Appel direct : l'ancien
// repli par corsproxy.io n'a plus lieu d'être.
//
// Script classique : expose `Tempo` sur la page, et `module.exports` pour le
// test Node (scripts/test-tempo.mjs). Partagé par Borne maison et par la page
// des bornes (pastille du jour).
(function (root) {
  'use strict';

  const API = 'https://www.api-couleur-tempo.fr/api';

  // ===== Grille tarifaire =====
  // Tarif réglementé, TTC, en €/kWh, identique quelle que soit la puissance
  // souscrite. Révisé en général en février et en août (proposition de la
  // CRE). Grille relevée chez les comparateurs et recoupée avec le prix du
  // créneau en cours que renvoie l'API (/now) ; checkGrid le refait à chaque
  // visite et signale un écart.
  const TARIFS_DATE = '1er août 2026';
  const COLORS = {
    1: { code: 1, id: 'bleu', nom: 'Bleu', hp: 0.1654, hc: 0.1356 },
    2: { code: 2, id: 'blanc', nom: 'Blanc', hp: 0.1921, hc: 0.1536 },
    3: { code: 3, id: 'rouge', nom: 'Rouge', hp: 0.7295, hc: 0.1615 }
  };
  const UNKNOWN = { code: 0, id: 'inconnu', nom: 'Inconnue', hp: null, hc: null };
  const COLOR_ORDER = [1, 2, 3];
  const CHEAPEST = COLORS[1].hc;

  // Jours par saison (1er septembre → 31 août) ; un bleu de plus les années
  // bissextiles. Les jours rouges tombent du 1er novembre au 31 mars, jamais
  // le week-end.
  const QUOTAS = { bleu: 300, blanc: 43, rouge: 22 };

  // Heures creuses de 22 h à 6 h, à l'heure de Paris. L'option Tempo n'est pas
  // concernée par la réforme des heures creuses (2025-2027) : ses plages ne
  // bougent pas.
  const HC_START = 22;
  const HC_END = 6;
  // La couleur du lendemain est publiée par RTE en fin de matinée.
  const ANNOUNCE_HOUR = 11;

  const colorOf = (code) => COLORS[code] || UNKNOWN;
  function priceFor(code, hc) {
    const c = colorOf(code);
    return hc ? c.hc : c.hp;
  }

  // ===== Heure de Paris =====
  // Tout se joue à l'heure de Paris, quel que soit le fuseau de l'appareil.
  const PARIS = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  });
  function parisParts(date = new Date()) {
    const p = {};
    for (const { type, value } of PARIS.formatToParts(date)) p[type] = value;
    return { iso: `${p.year}-${p.month}-${p.day}`, h: +p.hour, m: +p.minute, s: +p.second };
  }
  function addDays(iso, n) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
  }
  const isHCHour = (h) => h >= HC_START || h < HC_END;

  // Une journée Tempo va de 6 h à 6 h le lendemain : entre minuit et 6 h, on
  // est encore dans celle de la veille (en heures creuses). La couleur et le
  // prix qui s'appliquent sont donc ceux de la veille.
  function tempoDay(date = new Date()) {
    const p = parisParts(date);
    return p.h < HC_END ? addDays(p.iso, -1) : p.iso;
  }
  function currentSlot(date = new Date()) {
    const p = parisParts(date);
    const day = p.h < HC_END ? addDays(p.iso, -1) : p.iso;
    return { day, next: addDays(day, 1), hc: isHCHour(p.h), beforeSix: p.h < HC_END, hour: p.h };
  }

  // Saison Tempo (« 2026-2027 ») d'une journée, qui commence le 1er septembre.
  function seasonOf(iso) {
    const [y, m] = iso.split('-').map(Number);
    const start = m >= 9 ? y : y - 1;
    return `${start}-${start + 1}`;
  }

  // Millisecondes avant la prochaine fois qu'il sera `hour` h 00 à Paris.
  // Corrigé d'une heure si un changement d'heure tombe entre-temps.
  function msUntilHour(hour, date = new Date()) {
    const p = parisParts(date);
    let minutes = (hour * 60 - (p.h * 60 + p.m) + 1440) % 1440;
    if (minutes === 0 && p.s === 0) minutes = 1440;
    let target = new Date(date.getTime() + minutes * 60000 - p.s * 1000);
    const th = parisParts(target).h;
    if (th !== hour) target = new Date(target.getTime() + (hour - th) * 3600000);
    return Math.max(0, target - date);
  }

  // ===== Appels =====
  async function getJSON(path, timeoutMs = 8000) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`${API}${path}`, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(t);
    }
  }

  // Couleurs de la saison (jusqu'au lendemain), quotas, et prix du créneau en
  // cours pour vérifier la grille. Seules les couleurs sont indispensables.
  async function fetchAll(date = new Date()) {
    const slot = currentSlot(date);
    const season = seasonOf(slot.next);
    const [list, stats, now] = await Promise.all([
      getJSON(`/joursTempo?periode[]=${season}`),
      getJSON('/stats').catch(() => null),
      getJSON('/now').catch(() => null)
    ]);
    const days = {};
    for (const d of Array.isArray(list) ? list : []) {
      if (d && d.dateJour) days[d.dateJour] = d.codeJour || 0;
    }
    // Entre 0 h et 6 h le 1er septembre, la journée en cours appartient à la
    // saison précédente.
    if (!(slot.day in days)) {
      const d = await getJSON(`/jourTempo/${slot.day}`).catch(() => null);
      if (d && d.dateJour) days[d.dateJour] = d.codeJour || 0;
    }
    return { season, days, stats, now, savedAt: Date.now() };
  }

  // ===== Cache =====
  // Affichage immédiat au retour sur la page (et hors ligne), puis données
  // fraîches. Une saison tient en quelques Ko.
  const CACHE_KEY = 'octane-tempo';
  function loadCache() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY)); } catch { return null; }
  }
  function saveCache(data) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(data)); } catch {}
  }

  // Appelle onData(données, { fromCache }) avec le cache s'il y en a un, puis
  // avec les données fraîches ; onError(err, cacheDisponible) si l'appel
  // échoue. Renvoie la promesse des données fraîches.
  async function load({ onData, onError } = {}) {
    const cached = loadCache();
    if (cached && cached.days && onData) onData(cached, { fromCache: true });
    try {
      const fresh = await fetchAll();
      saveCache(fresh);
      if (onData) onData(fresh, { fromCache: false });
      return fresh;
    } catch (err) {
      if (onError) onError(err, !!(cached && cached.days));
      return null;
    }
  }

  // ===== Lecture des données =====
  // Code couleur d'une journée (0 si inconnue ou pas encore annoncée).
  const codeOn = (data, iso) => (data && data.days && data.days[iso]) || 0;

  // Prix du créneau en cours d'après la grille, comparé à celui de l'API.
  // Renvoie l'écart (prix de l'API) s'il dépasse un dixième de centime.
  function checkGrid(data) {
    const n = data && data.now;
    if (!n || typeof n.tarifKwh !== 'number' || !COLORS[n.codeCouleur]) return null;
    // Créneau : le libellé (« Blanc-HC ») d'abord, plus parlant que le code
    // (relevé en décembre 2026 : 1 = heures pleines, 0 = heures creuses).
    const hc = /-HC$/i.test(n.libTarif || '') || (!/-HP$/i.test(n.libTarif || '') && n.codeHoraire !== 1);
    const ours = priceFor(n.codeCouleur, hc);
    return Math.abs(ours - n.tarifKwh) > 0.001 ? { api: n.tarifKwh, ours, label: n.libTarif } : null;
  }

  // Jours consommés et restants de chaque couleur : /stats de l'API, sinon
  // compte des journées passées de la liste.
  function quotas(data, date = new Date()) {
    const s = data && data.stats;
    if (s && s.periode === data.season && typeof s.joursRougesConsommes === 'number') {
      return {
        bleu: { used: s.joursBleusConsommes, left: s.joursBleusRestants },
        blanc: { used: s.joursBlancsConsommes, left: s.joursBlancsRestants },
        rouge: { used: s.joursRougesConsommes, left: s.joursRougesRestants }
      };
    }
    const today = tempoDay(date);
    const used = { bleu: 0, blanc: 0, rouge: 0 };
    for (const [iso, code] of Object.entries((data && data.days) || {})) {
      if (iso <= today && COLORS[code]) used[COLORS[code].id]++;
    }
    const out = {};
    for (const id of ['bleu', 'blanc', 'rouge']) out[id] = { used: used[id], left: Math.max(0, QUOTAS[id] - used[id]) };
    return out;
  }

  const api = {
    API, TARIFS_DATE, COLORS, UNKNOWN, COLOR_ORDER, CHEAPEST, QUOTAS, HC_START, HC_END, ANNOUNCE_HOUR,
    colorOf, priceFor, parisParts, addDays, isHCHour, tempoDay, currentSlot, seasonOf, msUntilHour,
    fetchAll, load, loadCache, codeOn, checkGrid, quotas
  };
  root.Tempo = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

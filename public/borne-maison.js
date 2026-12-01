// Page Borne maison : couleur Tempo de la journée en cours et de la suivante,
// prix du kWh en ce moment, conseil, grille, quotas et calendrier de la
// saison. Données et règles horaires : tempo.js. Thème : site.js ; socle
// (échappement, service worker) : core.js.

const $dayNow = document.getElementById('dayNow');
const $dayNext = document.getElementById('dayNext');
const $advice = document.getElementById('advice');
const $gridBody = document.getElementById('gridBody');
const $gridFoot = document.getElementById('gridFoot');
const $quotas = document.getElementById('quotas');
const $calendar = document.getElementById('calendar');
const $calMonths = document.getElementById('calMonths');
const $calTitle = document.getElementById('calTitle');
const $status = document.getElementById('tempoStatus');

// ===== Formats =====
const DATE_LONG = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const MONTH_SHORT = new Intl.DateTimeFormat('fr-FR', { month: 'short', timeZone: 'UTC' });
const TIME = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' });
const DAY_TIME = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' });
const utcDate = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const frDate = (iso) => DATE_LONG.format(utcDate(iso));
const cents = (p) => (p * 100).toFixed(2).replace('.', ',');
function duration(ms) {
  const min = Math.max(1, Math.round(ms / 60000));
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h} h ${String(m).padStart(2, '0')}` : `${m} min`;
}

// ===== Journée en cours et suivante =====
// Entre minuit et 6 h, la journée Tempo en cours est celle de la veille :
// les cartes le disent (« Jusqu'à 6 h » / « À partir de 6 h ») plutôt que de
// parler d'aujourd'hui et de demain.
function renderDays(data, now) {
  const slot = Tempo.currentSlot(now);
  const cur = Tempo.colorOf(Tempo.codeOn(data, slot.day));
  const next = Tempo.colorOf(Tempo.codeOn(data, slot.next));
  const price = Tempo.priceFor(cur.code, slot.hc);

  $dayNow.dataset.color = cur.id;
  $dayNow.innerHTML = `
    <div class="tempo-day-head">
      <span class="tempo-kicker">${slot.beforeSix ? 'Jusqu’à 6 h' : 'Aujourd’hui'}</span>
      <span class="tempo-date">${esc(frDate(slot.day))}</span>
    </div>
    <div class="tempo-day-color"><span class="tempo-swatch tempo-swatch-lg" data-color="${cur.id}"></span><span class="tempo-day-name">${esc(cur.code ? cur.nom : 'Couleur inconnue')}</span></div>
    <div class="tempo-day-now">
      <span class="tempo-slot" data-slot="${slot.hc ? 'hc' : 'hp'}">${slot.hc ? `Heures creuses · jusqu’à ${Tempo.HC_END} h` : `Heures pleines · jusqu’à ${Tempo.HC_START} h`}</span>
      <span class="tempo-price">${price != null ? cents(price) : '—'}<span class="tempo-unit">c€/kWh</span></span>
      <span class="tempo-cap">prix du kWh en ce moment</span>
    </div>`;

  let note;
  if (next.code) {
    note = `Heures pleines ${cents(next.hp)} · heures creuses ${cents(next.hc)} c€/kWh`;
  } else if (slot.hour < Tempo.ANNOUNCE_HOUR) {
    note = `Annoncée vers ${Tempo.ANNOUNCE_HOUR} h, dans ${duration(Tempo.msUntilHour(Tempo.ANNOUNCE_HOUR, now))}`;
  } else {
    note = 'Annonce imminente : RTE la publie en fin de matinée.';
  }
  $dayNext.dataset.color = next.id;
  $dayNext.innerHTML = `
    <div class="tempo-day-head">
      <span class="tempo-kicker">${slot.beforeSix ? 'À partir de 6 h' : 'Demain'}</span>
      <span class="tempo-date">${esc(frDate(slot.next))}</span>
    </div>
    <div class="tempo-day-color"><span class="tempo-swatch tempo-swatch-lg" data-color="${next.id}"></span><span class="tempo-day-name${next.code ? '' : ' is-pending'}">${esc(next.code ? next.nom : 'Pas encore annoncée')}</span></div>
    <p class="tempo-day-note">${esc(note)}</p>`;
}

// ===== Conseil =====
// Pensé pour la recharge d'une voiture : le gros usage qu'on peut décaler.
// Rapport heures pleines / heures creuses d'un jour rouge : 0,7295 / 0,1615,
// soit 4,5.
function adviceFor(curCode, hc) {
  const ratio = Tempo.COLORS[3].hp / Tempo.COLORS[3].hc;
  const x = ratio.toFixed(1).replace('.', ',');
  switch (curCode) {
    case 3: return hc
      ? { level: 'moyen', title: 'Jour rouge, mais en heures creuses', detail: 'Jusqu’à 6 h, le kWh est presque au prix d’un jour blanc : la nuit reste le bon moment pour recharger.' }
      : { level: 'danger', title: 'Jour rouge : reporte la recharge', detail: `Jusqu’à 22 h, le kWh coûte ${x} fois plus cher qu’en heures creuses. Voiture, lave-linge, chauffe-eau : décale tout ce qui peut attendre.` };
    case 2: return hc
      ? { level: 'bon', title: 'Jour blanc, heures creuses : c’est correct', detail: 'Bon moment pour recharger la voiture : le kWh est à peine plus cher qu’un jour bleu.' }
      : { level: 'moyen', title: 'Jour blanc : tarif intermédiaire', detail: 'Mieux vaut attendre 22 h pour lancer la recharge.' };
    case 1: return hc
      ? { level: 'bon', title: 'Jour bleu, heures creuses : feu vert', detail: 'C’est le tarif le plus bas de l’année : le moment idéal pour recharger la voiture.' }
      : { level: 'bon', title: 'Jour bleu : le kWh est bon marché', detail: 'Bon tarif toute la journée ; à partir de 22 h, il baisse encore.' };
    default: return { level: 'neutre', title: 'Couleur du jour indisponible', detail: 'Impossible de connaître la couleur de la journée pour le moment.' };
  }
}

function renderAdvice(data, now) {
  const slot = Tempo.currentSlot(now);
  const curCode = Tempo.codeOn(data, slot.day);
  const nextCode = Tempo.codeOn(data, slot.next);
  const a = adviceFor(curCode, slot.hc);
  // Ce que la journée suivante change à la décision.
  let tip = '';
  if (nextCode === 3 && (slot.hc || slot.hour >= 12)) tip = 'Demain est un jour rouge : recharge la voiture cette nuit.';
  else if (nextCode === 1 && curCode !== 1 && slot.hc) tip = 'Demain est un jour bleu : la nuit prochaine sera encore moins chère.';
  const countdown = slot.hc
    ? `Fin des heures creuses dans ${duration(Tempo.msUntilHour(Tempo.HC_END, now))}`
    : `Heures creuses dans ${duration(Tempo.msUntilHour(Tempo.HC_START, now))}`;
  $advice.dataset.level = a.level;
  $advice.innerHTML = `
    <span class="tempo-kicker"><span class="tempo-dot" aria-hidden="true"></span>Faut-il consommer maintenant ?</span>
    <h2 class="tempo-advice-title" id="adviceTitle">${esc(a.title)}</h2>
    <p class="tempo-advice-detail">${esc(a.detail)}</p>
    ${tip ? `<p class="tempo-advice-tip">${esc(tip)}</p>` : ''}
    ${curCode ? `<span class="tag tag-neutral tempo-countdown">${esc(countdown)}</span>` : ''}`;
}

// ===== Grille tarifaire =====
function renderGrid(data, now) {
  const slot = Tempo.currentSlot(now);
  const curCode = Tempo.codeOn(data, slot.day);
  $gridBody.innerHTML = Tempo.COLOR_ORDER.map(code => {
    const c = Tempo.COLORS[code];
    const hpCur = code === curCode && !slot.hc;
    const hcCur = code === curCode && slot.hc;
    return `<tr>
      <th scope="row"><span class="tempo-swatch" data-color="${c.id}"></span>${c.nom}</th>
      <td class="${hpCur ? 'is-current' : ''}"${hpCur ? ' aria-current="true"' : ''}>${cents(c.hp)}</td>
      <td class="${hcCur ? 'is-current' : ''}"${hcCur ? ' aria-current="true"' : ''}>${cents(c.hc)}</td>
    </tr>`;
  }).join('');
  const gap = Tempo.checkGrid(data);
  $gridFoot.innerHTML =
    `En c€/kWh TTC, tarif réglementé en vigueur depuis le ${esc(Tempo.TARIFS_DATE)}, quelle que soit la puissance souscrite. ` +
    `${curCode ? 'La case surlignée est le tarif qui s’applique en ce moment. ' : ''}` +
    '<a href="https://particulier.edf.fr/fr/accueil/gestion-contrat/options/tempo.html" target="_blank" rel="noopener">Vérifier sur edf.fr</a>' +
    (gap ? `<span class="tempo-grid-warn">Le service Tempo annonce ${esc(cents(gap.api))} c€/kWh pour ce créneau (${esc(gap.label)}), contre ${esc(cents(gap.ours))} dans cette grille : les tarifs ont peut-être changé.</span>` : '');
}

// ===== Quotas =====
function renderQuotas(data, now) {
  const q = Tempo.quotas(data, now);
  $quotas.innerHTML = ['rouge', 'blanc', 'bleu'].map(id => {
    const { used, left } = q[id];
    const total = used + left || Tempo.QUOTAS[id];
    const pct = Math.min(100, (used / total) * 100);
    const name = id.charAt(0).toUpperCase() + id.slice(1);
    return `<div class="tempo-quota">
      <div class="tempo-quota-head">
        <span class="tempo-quota-name"><span class="tempo-swatch" data-color="${id}"></span>${name}</span>
        <span class="tempo-quota-count"><strong>${used}</strong> / ${total}</span>
      </div>
      <div class="tempo-bar" role="progressbar" aria-label="Jours ${id}s passés" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${used}"><span data-color="${id}" style="width:${pct.toFixed(1)}%"></span></div>
      <div class="tempo-quota-left">${left} jour${left > 1 ? 's' : ''} restant${left > 1 ? 's' : ''}</div>
    </div>`;
  }).join('');
}

// ===== Calendrier =====
// Toute la saison, du 1er septembre au 31 août, une colonne par semaine (du
// lundi au dimanche), comme un calendrier de contributions. Les jours à
// venir restent neutres ; la journée en cours est cerclée.
function renderCalendar(data, now) {
  const startYear = Number(data.season.split('-')[0]);
  const start = `${startYear}-09-01`;
  const end = `${startYear + 1}-08-31`;
  const today = Tempo.tempoDay(now);
  const lead = (utcDate(start).getUTCDay() + 6) % 7; // lundi = 0
  const cells = [];
  const months = [];
  for (let i = 0; i < lead; i++) cells.push('<span class="tempo-cal-cell is-pad"></span>');
  let n = 0;
  for (let iso = start; iso <= end; iso = Tempo.addDays(iso, 1), n++) {
    const code = Tempo.codeOn(data, iso);
    const c = Tempo.colorOf(code);
    const state = code ? c.id : iso > today ? 'futur' : 'inconnu';
    const label = code ? c.nom : iso > today ? 'à venir' : 'couleur inconnue';
    cells.push(`<span class="tempo-cal-cell${iso === today ? ' is-today' : ''}" data-color="${state}" title="${esc(`${frDate(iso)} : ${label}`)}"></span>`);
    if (iso.endsWith('-01')) {
      months.push(`<span style="grid-column:${Math.floor((lead + n) / 7) + 1}">${esc(MONTH_SHORT.format(utcDate(iso)).replace('.', ''))}</span>`);
    }
  }
  $calendar.innerHTML = cells.join('');
  $calMonths.innerHTML = months.join('');
  $calTitle.textContent = `Calendrier de la saison ${data.season.replace('-', '–')}`;
}

// ===== Simulateur de recharge =====
// Voiture (catalogue ou saisie), charge de départ et d'arrivée, borne ; à un
// autre contrat que Tempo, le tarif. Calculs : recharge.js. Les choix sont
// retenus d'une visite à l'autre.
const STORE_KEY = 'octane-maison';
const DEFAULTS = {
  contrat: 'tempo', tarif: 'base', hc: Recharge.HC_DEFAULT, prix: Recharge.TRV.base,
  vehicule: 'renault-zoe-52', batterie: 52, ac: 11, from: 20, to: 80, borne: Recharge.BORNE_DEFAULT
};
const state = (() => {
  try { return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(STORE_KEY)) || {}) }; } catch { return { ...DEFAULTS }; }
})();
function saveState() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch {}
}
const isTempo = () => state.contrat !== 'autre';

const $simBrand = document.getElementById('simBrand');
const $simModel = document.getElementById('simModel');
const $simModelField = document.getElementById('simModelField');
const $simCustom = document.getElementById('simCustom');
const $simBattery = document.getElementById('simBattery');
const $simAc = document.getElementById('simAc');
const $simRange = document.getElementById('simRange');
const $simFrom = document.getElementById('simFrom');
const $simTo = document.getElementById('simTo');
const $simFromOut = document.getElementById('simFromOut');
const $simToOut = document.getElementById('simToOut');
const $simPower = document.getElementById('simPower');
const $simTariffKind = document.getElementById('simTariffKind');
const $simHc = document.getElementById('simHc');
const $simHcSelects = ['simHc1a', 'simHc1b', 'simHc2a', 'simHc2b'].map(id => document.getElementById(id));
const $simPerso = document.getElementById('simPerso');
const $simPrice = document.getElementById('simPrice');
const $simResults = document.getElementById('simResults');
const $contractRadios = document.querySelectorAll('input[name="contrat"]');
const $contractHint = document.getElementById('contractHint');

const euros = (v) => `${v.toFixed(2).replace('.', ',')} €`;
const kwh1 = (v) => `${v.toFixed(1).replace('.', ',')} kWh`;
const kwText = (v) => `${Number.isInteger(v) ? v : v.toFixed(1).replace('.', ',')} kW`;
const parseNum = (s) => parseFloat(String(s).replace(',', '.'));

// --- Voiture ---
let vehicles = [];
async function loadVehicles() {
  try {
    const res = await fetch('data/ev/vehicules.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    vehicles = (await res.json()).vehicules || [];
  } catch (err) {
    console.warn('Catalogue des voitures indisponible', err);
    vehicles = []; // il reste « Autre voiture », à saisir
  }
  const brands = [...new Set(vehicles.map(v => v.marque))].sort((a, b) => a.localeCompare(b, 'fr'));
  $simBrand.innerHTML = brands.map(b => `<option value="${esc(b)}">${esc(b)}</option>`).join('') +
    '<option value="">Autre voiture</option>';
  const current = vehicles.find(v => v.id === state.vehicule);
  $simBrand.value = current ? current.marque : '';
  fillModels();
}
function fillModels() {
  const brand = $simBrand.value;
  const list = vehicles.filter(v => v.marque === brand);
  $simModel.innerHTML = list.map(v => `<option value="${esc(v.id)}">${esc(`${v.modele} · ${v.version}`)}</option>`).join('');
  if (list.some(v => v.id === state.vehicule)) $simModel.value = state.vehicule;
  else if (list.length) state.vehicule = list[0].id;
  else state.vehicule = 'autre';
  $simModelField.hidden = !list.length;
  $simCustom.hidden = !!list.length;
  $simBattery.value = String(state.batterie);
  $simAc.value = String(state.ac);
}
function currentVehicle() {
  const v = state.vehicule !== 'autre' && vehicles.find(x => x.id === state.vehicule);
  return v || { id: 'autre', modele: 'Ta voiture', version: '', batterie: state.batterie, ac: state.ac };
}

// --- Niveaux de charge : double curseur, 5 points d'écart au moins ---
function syncRange(changed) {
  let from = Math.min(95, +$simFrom.value);
  let to = Math.max(5, +$simTo.value);
  if (to - from < 5) {
    if (changed === 'from') to = Math.min(100, from + 5);
    else from = Math.max(0, to - 5);
  }
  $simFrom.value = String(from);
  $simTo.value = String(to);
  $simRange.style.setProperty('--from', `${from}%`);
  $simRange.style.setProperty('--to', `${to}%`);
  $simFromOut.textContent = `${from} %`;
  $simToOut.textContent = `${to} %`;
  // Le curseur qu'on vient de bouger passe dessus : deux curseurs proches
  // restent attrapables.
  $simFrom.style.zIndex = changed === 'from' ? '2' : '1';
  $simTo.style.zIndex = changed === 'from' ? '1' : '2';
  state.from = from;
  state.to = to;
}

// --- Tarif hors Tempo ---
function hcRanges() {
  return (state.hc || []).filter(r => Array.isArray(r) && r.length === 2 && r[0] !== r[1]);
}
function fillTariffFields() {
  const { base, hp, hc } = Recharge.TRV;
  const c = (v) => cents(v);
  $simTariffKind.options[0].textContent = `Base, tarif réglementé · ${c(base)} c€/kWh`;
  $simTariffKind.options[1].textContent = `Heures creuses, tarif réglementé · ${c(hp)} / ${c(hc)} c€/kWh`;
  const hours = Array.from({ length: 24 }, (_, h) => `<option value="${h}">${h} h</option>`).join('');
  $simHcSelects.forEach((sel, i) => { sel.innerHTML = (i === 2 ? '<option value="">aucune</option>' : '') + hours; });
  const [r1 = Recharge.HC_DEFAULT[0], r2] = hcRanges();
  $simHcSelects[0].value = String(r1[0]);
  $simHcSelects[1].value = String(r1[1]);
  $simHcSelects[2].value = r2 ? String(r2[0]) : '';
  $simHcSelects[3].value = r2 ? String(r2[1]) : '0';
  $simPrice.value = String(state.prix);
}
function syncTariff() {
  state.tarif = $simTariffKind.value;
  $simHc.hidden = state.tarif !== 'hphc';
  $simPerso.hidden = state.tarif !== 'perso';
  const [a, b, c, d] = $simHcSelects.map(s => s.value);
  state.hc = [[+a, +b]];
  if (c !== '') state.hc.push([+c, +d]);
  $simHcSelects[3].disabled = c === '';
  const p = parseNum($simPrice.value);
  if (p >= 0.05 && p <= 1.5) state.prix = p;
}

// --- Résultats ---
const HC_LENGTH_MS = (24 - Tempo.HC_START + Tempo.HC_END) * 3600000; // 8 h

function scenarioWhen(s) {
  return { tonight: 'ce soir à 22 h', next: s.label.startsWith('Demain') ? 'demain soir à 22 h' : 'la nuit prochaine', hc: s.label.replace('Programmée ', '') }[s.id] || '';
}
function scenarioSub(s) {
  if (s.id === 'flat') return s.sub;
  if (!isTempo()) return s.hc ? 'en heures creuses' : 'en heures pleines';
  const c = Tempo.colorOf(s.code);
  const color = c.code ? `jour ${c.nom.toLowerCase()}` : 'couleur pas encore annoncée';
  return s.id === 'now' ? `${color} · heures ${s.hc ? 'creuses' : 'pleines'}` : `${color} · heures creuses`;
}
function costText(s) {
  return s.uncertain ? `${euros(s.min)} – ${euros(s.max)}` : euros(s.min);
}

// Même recharge, payée entièrement dans chaque créneau de chaque couleur.
function tempoCompareHtml(c) {
  const slot = Tempo.currentSlot();
  const curCode = data ? Tempo.codeOn(data, slot.day) : 0;
  const rows = Tempo.COLOR_ORDER.map(code => {
    const col = Tempo.COLORS[code];
    const cell = (hc) => {
      const cur = code === curCode && hc === slot.hc;
      return `<td class="${cur ? 'is-current' : ''}">${euros(c.kwhGrid * (hc ? col.hc : col.hp))}</td>`;
    };
    return `<tr><th scope="row"><span class="tempo-swatch" data-color="${col.id}"></span>${col.nom}</th>${cell(false)}${cell(true)}</tr>`;
  }).join('');
  return `<h3 class="sim-h">La même recharge, selon la couleur</h3>
    <table class="table tempo-grid sim-compare">
      <thead><tr><th scope="col">Couleur</th><th scope="col">Heures pleines</th><th scope="col">Heures creuses</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function renderSim() {
  const v = currentVehicle();
  const c = Recharge.chargeOf({ batterie: v.batterie, ac: v.ac, from: state.from, to: state.to, borneKw: state.borne });
  if (!(v.batterie > 0) || !(c.kwhGrid > 0)) {
    $simResults.innerHTML = '<p class="sim-empty">Indique la batterie de ta voiture pour lancer le calcul.</p>';
    return;
  }

  let scenarios = null;
  let fit = '';
  let compare = '';
  let tariffNote;
  if (isTempo()) {
    if (data) scenarios = Recharge.tempoScenarios(c, data);
    fit = c.ms <= HC_LENGTH_MS
      ? 'Tient dans les heures creuses (8 h, de 22 h à 6 h).'
      : `Dépasse les heures creuses de ${duration(c.ms - HC_LENGTH_MS)} : la fin se paie en heures pleines.`;
    compare = tempoCompareHtml(c);
    tariffNote = `tarif Tempo du ${Tempo.TARIFS_DATE}`;
  } else if (state.tarif === 'hphc') {
    const ranges = hcRanges();
    scenarios = Recharge.hphcScenarios(c, ranges);
    const longest = Recharge.longestHc(ranges) * 3600000;
    if (longest) {
      fit = c.ms <= longest
        ? `Tient dans ta plus longue plage d'heures creuses (${Recharge.longestHc(ranges)} h).`
        : `Dépasse ta plus longue plage d'heures creuses de ${duration(c.ms - longest)} : la fin se paie en heures pleines.`;
    }
    const { hp, hc } = Recharge.TRV;
    compare = `<h3 class="sim-h">La même recharge, selon le créneau</h3>
      <table class="table tempo-grid sim-compare"><tbody>
        <tr><th scope="row">Tout en heures pleines</th><td>${euros(c.kwhGrid * hp)}</td></tr>
        <tr><th scope="row">Tout en heures creuses</th><td>${euros(c.kwhGrid * hc)}</td></tr>
      </tbody></table>`;
    tariffNote = `tarif réglementé heures creuses du ${Recharge.TRV.date}`;
  } else {
    const perso = state.tarif === 'perso';
    const price = perso ? state.prix : Recharge.TRV.base;
    const cost = c.kwhGrid * price;
    scenarios = [{ id: 'flat', label: 'À n’importe quelle heure', sub: `${cents(price)} c€/kWh`, min: cost, max: cost, uncertain: false }];
    tariffNote = perso ? 'prix du kWh saisi' : `tarif réglementé Base du ${Recharge.TRV.date}`;
  }

  // Recharge trop longue pour une nuit sur une prise : ce qu'apporterait une
  // wallbox 7,4 kW (dans la limite de la voiture).
  const night = isTempo() ? HC_LENGTH_MS : Recharge.longestHc(hcRanges()) * 3600000;
  if (fit && state.borne < 7.4 && night && c.ms > night) {
    const wb = Recharge.chargeOf({ batterie: v.batterie, ac: v.ac, from: state.from, to: state.to, borneKw: 7.4 });
    if (wb.ms < c.ms * 0.8) fit += ` Sur une wallbox 7,4 kW, elle prendrait ${duration(wb.ms)}.`;
  }

  // Le moins cher, au pire des cas quand une couleur n'est pas annoncée.
  const best = scenarios && scenarios.reduce((a, b) => (b.max < a.max - 0.005 ? b : a));
  const now = scenarios && scenarios.find(s => s.id === 'now');
  const gain = best && now && best !== now ? now.min - best.max : 0;

  const key = best
    ? `<div class="sim-key">
        <span class="tempo-kicker">${scenarios.length > 1 ? 'Le moins cher' : 'Coût de la recharge'}</span>
        <span class="sim-cost">${esc(costText(best))}</span>
        <span class="sim-cost-sub">${esc(scenarios.length > 1 ? `${best.label} · ${scenarioSub(best)}` : `${v.modele}, de ${state.from} à ${state.to} %`)}</span>
      </div>`
    : `<div class="sim-key"><span class="tempo-kicker">Coût de la recharge</span><span class="sim-cost-sub">Couleurs Tempo indisponibles pour le moment : coût par créneau ci-dessous.</span></div>`;

  const list = scenarios && scenarios.length > 1
    ? `<ul class="sim-scenarios">${scenarios.map(s => `
        <li class="${s === best ? 'is-best' : ''}">
          <span class="sim-sc-label">${esc(s.label)}<span class="sim-sc-sub">${esc(scenarioSub(s))}</span></span>
          <span class="sim-sc-cost">${esc(costText(s))}${s.uncertain ? '<span class="sim-sc-sub">selon la couleur</span>' : ''}</span>
        </li>`).join('')}</ul>`
    : '';

  $simResults.innerHTML = `
    ${key}
    <dl class="sim-facts">
      <div><dt>Énergie</dt><dd><strong>${kwh1(c.kwhBattery)}</strong> dans la batterie, ${kwh1(c.kwhGrid)} au compteur</dd></div>
      <div><dt>Durée</dt><dd><strong>${duration(c.ms)}</strong> à ${kwText(c.powerKw)}${c.powerKw < state.borne ? ', la puissance maximale de la voiture' : ''}</dd></div>
      ${fit ? `<div><dt>Créneau</dt><dd>${esc(fit)}</dd></div>` : ''}
    </dl>
    ${gain >= 0.05 ? `<p class="sim-saving">${euros(gain)} d’économie en lançant la recharge ${esc(scenarioWhen(best))} plutôt que maintenant.</p>` : ''}
    ${list}
    ${compare}
    <p class="tempo-foot">Rendement de recharge de ${Math.round(c.rendement * 100)} % (pertes de la borne et du chargeur), puissance constante, ${esc(tariffNote)}, abonnement non compris.</p>`;
}

function syncAndRender() {
  saveState();
  renderSim();
}

function initSimulator() {
  $simPower.innerHTML = Recharge.BORNES.map(b => `<option value="${b.kw}">${esc(b.label)}</option>`).join('');
  $simPower.value = String(state.borne);
  if (!$simPower.value) { state.borne = Recharge.BORNE_DEFAULT; $simPower.value = String(state.borne); }
  $simFrom.value = String(state.from);
  $simTo.value = String(state.to);
  syncRange('to');
  fillTariffFields();
  $simTariffKind.value = state.tarif;
  syncTariff();

  $simBrand.addEventListener('change', () => { fillModels(); syncAndRender(); });
  $simModel.addEventListener('change', () => { state.vehicule = $simModel.value; syncAndRender(); });
  [[$simBattery, 'batterie', 5, 150], [$simAc, 'ac', 1, 22]].forEach(([el, key, min, max]) => {
    el.addEventListener('input', () => {
      const v = parseNum(el.value);
      if (v >= min && v <= max) { state[key] = v; syncAndRender(); }
    });
  });
  $simFrom.addEventListener('input', () => { syncRange('from'); syncAndRender(); });
  $simTo.addEventListener('input', () => { syncRange('to'); syncAndRender(); });
  $simPower.addEventListener('change', () => { state.borne = +$simPower.value; syncAndRender(); });
  [$simTariffKind, ...$simHcSelects].forEach(el => el.addEventListener('change', () => { syncTariff(); syncAndRender(); }));
  $simPrice.addEventListener('input', () => { syncTariff(); syncAndRender(); });

  $simResults.innerHTML = '<p class="sim-empty">Chargement des voitures…</p>';
  loadVehicles().then(renderSim);
}

// --- Contrat ---
// Hors Tempo, toute la partie Tempo disparaît (classe no-tempo sur <body>)
// et la page n'interroge même pas le service des couleurs.
function applyContract() {
  const autre = !isTempo();
  document.body.classList.toggle('no-tempo', autre);
  $contractRadios.forEach(r => { r.checked = r.value === (autre ? 'autre' : 'tempo'); });
  $contractHint.textContent = autre
    ? 'Les informations Tempo sont masquées : la recharge est calculée à ton tarif.'
    : 'Pas à l’option Tempo ? Choisis « Autre contrat » : la recharge sera calculée à ton tarif.';
  if (!autre) {
    if (data) renderAll();
    if (needsRefresh()) refresh();
  }
  renderSim();
}
$contractRadios.forEach(r => r.addEventListener('change', () => {
  state.contrat = r.value === 'autre' ? 'autre' : 'tempo';
  saveState();
  applyContract();
}));

// ===== Orchestration =====
let data = null;
let loading = false;

function renderAll() {
  if (!data) return;
  const now = new Date();
  renderDays(data, now);
  renderAdvice(data, now);
  renderGrid(data, now);
  renderQuotas(data, now);
  renderCalendar(data, now);
}

function setStatus(state) {
  const when = data ? new Date(data.savedAt) : null;
  const sameDay = when && Tempo.parisParts(when).iso === Tempo.parisParts().iso;
  const stamp = when ? (sameDay ? `à ${TIME.format(when)}` : `le ${DAY_TIME.format(when)}`) : '';
  const source = 'Couleurs publiées par RTE, via <a href="https://www.api-couleur-tempo.fr" target="_blank" rel="noopener">api-couleur-tempo.fr</a>';
  if (state === 'live') {
    $status.innerHTML = `${source} · mises à jour ${esc(stamp)}.`;
  } else if (state === 'stale') {
    $status.innerHTML = `${source}. Service injoignable : couleurs connues ${esc(stamp)}. <button type="button" class="btn btn-secondary btn-sm" data-retry>Réessayer</button>`;
  } else if (state === 'error') {
    $status.innerHTML = `Impossible de récupérer les couleurs Tempo. Vérifie ta connexion. <button type="button" class="btn btn-secondary btn-sm" data-retry>Réessayer</button>`;
    $advice.dataset.level = 'neutre';
    $advice.querySelector('.tempo-advice-title').textContent = 'Couleur du jour indisponible';
    [$dayNow, $dayNext].forEach(el => { el.innerHTML = '<p class="tempo-day-note">Couleur indisponible pour le moment.</p>'; });
  } else {
    $status.innerHTML = `${source}.`;
  }
}

function refresh() {
  if (loading) return;
  loading = true;
  Tempo.load({
    onData(d, { fromCache }) {
      data = d;
      renderAll();
      renderSim();
      setStatus(fromCache ? 'cache' : 'live');
    },
    onError(err, hasCache) {
      console.warn('Tempo : couleurs indisponibles', err);
      setStatus(hasCache ? 'stale' : 'error');
    }
  }).finally(() => { loading = false; });
}

// Nouvel appel quand les données ont pu changer : la couleur du lendemain
// tombe en fin de matinée, la journée change à 6 h, et l'onglet a pu rester
// ouvert longtemps.
function needsRefresh() {
  if (!data) return true;
  const slot = Tempo.currentSlot();
  const age = Date.now() - data.savedAt;
  if (!(slot.day in data.days) || data.season !== Tempo.seasonOf(slot.next)) return true;
  if (!Tempo.codeOn(data, slot.next) && slot.hour >= 10 && age > 10 * 60000) return true;
  return age > 60 * 60000;
}

$status.addEventListener('click', (e) => {
  if (e.target.closest('[data-retry]')) refresh();
});
// Créneau, prix, comptes à rebours et scénarios du simulateur suivent
// l'heure. Hors Tempo, seul le simulateur compte.
function tick() {
  if (isTempo()) {
    renderAll();
    if (needsRefresh()) refresh();
  }
  renderSim();
}
setInterval(tick, 60000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') tick();
});

initSimulator();
applyContract();

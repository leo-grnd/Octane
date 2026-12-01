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
// Créneau, prix et comptes à rebours suivent l'heure.
setInterval(() => {
  renderAll();
  if (needsRefresh()) refresh();
}, 60000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  renderAll();
  if (needsRefresh()) refresh();
});

refresh();

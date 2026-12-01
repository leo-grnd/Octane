// Page Électrique : les bornes de recharge publiques autour d'un lieu, triées
// au plus proche ou au plus rapide, avec leur prix quand on le connaît.
//
// Données : base nationale des IRVE (consolidation data.gouv.fr), servie par
// Open Data Réseaux Énergies (Opendatasoft, CORS ouvert, sans clé). Socle
// commun (champ adresse, géocodage, erreurs, cache) : core.js. Prix :
// ev-tarifs.js. Thème : site.js.

// Éléments
const $address = document.getElementById('address');
const $radius = document.getElementById('radius');
const $prise = document.getElementById('prise');
const $kwMin = document.getElementById('kwMin');
const $searchBtn = document.getElementById('searchBtn');
const $geolocBtn = document.getElementById('geolocBtn');
const $results = document.getElementById('results');
const $resultsTop = document.getElementById('resultsTop');
const $resultsTitle = document.getElementById('resultsTitle');
const $resultsCount = document.getElementById('resultsCount');
const $stationList = document.getElementById('stationList');
const $stationMap = document.getElementById('stationMap');
const $viewList = document.getElementById('viewList');
const $viewMap = document.getElementById('viewMap');
const $triRadios = document.querySelectorAll('input[name="tri"]');

SERVICE_NAMES.bornes = 'le service des bornes de recharge';

// ===== Réglages de la recherche =====
const RADIUS_DEFAULT = 5;
const RADIUS_MAX = 20; // au-delà, une grande ville dépasse 5 000 bornes
const PRISES = {
  type2: { field: 'prise_type_2', label: 'Type 2' },
  ccs: { field: 'prise_type_combo_ccs', label: 'Combo CCS' },
  chademo: { field: 'prise_type_chademo', label: 'CHAdeMO' }
};
const KW_STEPS = [22, 50, 150];

function clampRadius(v) {
  const r = parseInt(v, 10);
  if (!Number.isFinite(r) || r <= 0) return RADIUS_DEFAULT;
  return Math.min(RADIUS_MAX, Math.max(1, r));
}
function getTri() {
  const r = document.querySelector('input[name="tri"]:checked');
  return r && r.value === 'rapide' ? 'rapide' : 'proche';
}
function setTri(tri) {
  const r = document.querySelector(`input[name="tri"][value="${tri === 'rapide' ? 'rapide' : 'proche'}"]`);
  if (r) r.checked = true;
}
function getFilters() {
  const prise = PRISES[$prise.value] ? $prise.value : '';
  const kw = parseInt($kwMin.value, 10);
  return { prise, kwMin: KW_STEPS.includes(kw) ? kw : 0 };
}
function setFilters({ prise, kwMin }) {
  $prise.value = PRISES[prise] ? prise : '';
  $kwMin.value = KW_STEPS.includes(Number(kwMin)) ? String(kwMin) : '0';
}

// ===== Appel de la base IRVE =====
// Une ligne par point de charge, mais regroupées côté serveur (`group_by`)
// par station, puissance, prises et prix : la réponse ne porte que ce qui
// change d'un groupe à l'autre, avec le nombre de points de charge.
//
// Le champ géographique `coordonneesxy` a latitude et longitude inversées sur
// une partie des données (within_distance n'y trouve rien) : on filtre sur un
// rectangle autour du lieu avec les coordonnées corrigées par la
// consolidation, puis on coupe au rayon exact par haversine.
//
// Un `group_by` admet 20 000 groupes par requête : Paris dans 20 km en compte
// 5 000 (230 Ko compressés), d'où une seule requête et le plafond de rayon.
const IRVE_URL = 'https://odre.opendatasoft.com/api/explore/v2.1/catalog/datasets/bornes-irve/records';
const IRVE_FIELDS = [
  'id_station_itinerance', 'nom_station', 'adresse_station', 'nom_operateur', 'nom_enseigne',
  'consolidated_latitude', 'consolidated_longitude', 'puissance_nominale', 'tarification', 'gratuit',
  'prise_type_2', 'prise_type_combo_ccs', 'prise_type_chademo', 'prise_type_ef',
  'horaires', 'condition_acces', 'paiement_cb'
];
const IRVE_LIMIT = 20000;
// Booléens saisis en texte, toutes casses confondues (« true », « True »,
// « TRUE », « 1 »…), selon le producteur.
const TRUE_SQL = "('true','True','TRUE','1')";

// Cache en mémoire de la page : une réponse urbaine (plusieurs Mo une fois
// décompressée) dépasserait le quota de sessionStorage.
const bornesCache = new Map();

async function fetchBornes(lat, lon, radiusKm, { prise, kwMin }) {
  const dLat = radiusKm / 111.32;
  const dLon = radiusKm / (111.32 * Math.cos(lat * Math.PI / 180));
  const where = [
    `consolidated_latitude >= ${(lat - dLat).toFixed(5)}`,
    `consolidated_latitude <= ${(lat + dLat).toFixed(5)}`,
    `consolidated_longitude >= ${(lon - dLon).toFixed(5)}`,
    `consolidated_longitude <= ${(lon + dLon).toFixed(5)}`
  ];
  if (prise) where.push(`${PRISES[prise].field} in ${TRUE_SQL}`);
  // Filtre grossier : quelques producteurs déclarent en watts (22000), d'où
  // un second filtre une fois les puissances normalisées (normKw).
  if (kwMin) where.push(`puissance_nominale >= ${kwMin}`);
  const params = new URLSearchParams({
    select: [...IRVE_FIELDS, 'count(distinct id_pdc_itinerance) as pdc', 'count(*) as lignes', 'max(date_maj) as maj'].join(','),
    where: where.join(' AND '),
    group_by: IRVE_FIELDS.join(','),
    limit: String(IRVE_LIMIT)
  });
  const url = `${IRVE_URL}?${params}`;
  if (bornesCache.has(url)) return bornesCache.get(url);
  const res = await fetchWithRetry(signal => fetch(url, { signal }), { timeoutMs: 15000 });
  if (!res.ok) throw httpError(res, 'bornes');
  const rows = (await res.json()).results || [];
  const out = { rows, truncated: rows.length >= IRVE_LIMIT };
  bornesCache.set(url, out);
  return out;
}

// ===== Nettoyage des données =====
const isTrue = (v) => /^(true|1)$/i.test(String(v == null ? '' : v).trim());

// Puissance en kW. Quelques producteurs déclarent en watts : au-delà de
// 1 000, on divise. Hors de 1–500 kW, la valeur est inexploitable.
function normKw(v) {
  let kw = Number(v);
  if (!Number.isFinite(kw) || kw <= 0) return null;
  if (kw >= 1000) kw /= 1000;
  return kw >= 1 && kw <= 500 ? Math.round(kw * 10) / 10 : null;
}

// Accents abîmés par un mauvais encodage chez certains producteurs
// (« R�seau », « Accčs »). Les cas fréquents sont réparés ; un reste de
// caractère de remplacement devient « é », l'accent de loin le plus courant.
const MOJIBAKE = [
  [/R�seau/g, 'Réseau'],
  [/�lectrique/g, 'électrique'],
  [/Acc(?:�|č)s/g, 'Accès'],
  [/ķ/g, 'é']
];
function fixText(s) {
  if (s == null) return '';
  let t = String(s).replace(/\s+/g, ' ').trim();
  for (const [re, to] of MOJIBAKE) t = t.replace(re, to);
  return t.replace(/�/g, 'é');
}

// « IZIVIA » → « Izivia », « 10 AVENUE DES TROIS CARDINAUX » → « 10 Avenue
// des Trois Cardinaux ». Les mots de liaison passent en minuscules ; les
// autres sigles courts et les mots à chiffres restent tels quels (EDF, EV55).
const PARTICLES = new Set(['de', 'des', 'du', 'la', 'le', 'les', 'et', 'à', 'au', 'aux', 'en', 'sur', 'sous']);
function smartCase(s) {
  if (!s || s !== s.toUpperCase() || !/[A-ZÀ-Þ]{4}/.test(s)) return s;
  return s.split(' ').map((w, i) => {
    const lower = w.toLowerCase();
    if (i > 0 && PARTICLES.has(lower)) return lower;
    if (lower === 'rue') return 'Rue';
    if (/^[dl]['’]/.test(lower) && w.length > 2) return lower.slice(0, 2) + lower.charAt(2).toUpperCase() + lower.slice(3);
    return (w.length <= 3 || /\d/.test(w)) ? w : w.charAt(0) + lower.slice(1);
  }).join(' ');
}

// Nom sans suffixe d'identifiant ni forme juridique : « Freshmile | FR*FR1 »
// → « Freshmile », « Greenflux Assets B.V. » → « Greenflux Assets ».
function cleanName(s) {
  return smartCase(fixText(s)
    .replace(/\s*\|\s*FR\*?\w*$/i, '')
    .replace(/[\s,]+(SAS|SASU|SARL|SA|GmbH|B\.?V\.?)$/i, '')
    .trim());
}
const cleanOperator = cleanName;

// Nom du réseau affiché en titre : le nom usuel d'un grand réseau, sinon
// l'enseigne (plus parlante que la raison sociale) quand elle reste courte,
// sinon l'opérateur.
function networkName(op, ens) {
  const known = EvTarifs.operatorTariff(op, ens);
  if (known) return known.nom;
  const e = cleanName(fixText(ens).replace(/^r[ée]seau\s+(de recharge\s+)?(du\s+groupe\s+)?/i, ''));
  if (e && e.length <= 28) return e.charAt(0).toUpperCase() + e.slice(1);
  return cleanOperator(op) || e || 'Borne sans nom';
}

// Identifiant d'itinérance exploitable (« FRELCPPARGMV »), sinon null :
// certains producteurs écrivent « Non concerné » ou rien.
function validId(id) {
  const s = String(id || '').trim();
  return /^FR[\w*]{3,}/i.test(s) && !/concern/i.test(s) ? s.toUpperCase() : null;
}
const opKeyOf = (op) => cleanOperator(op).toLowerCase();

// ===== Regroupement en lieux =====
// Pour quelqu'un qui cherche où recharger, une borne est un lieu. La base
// en a souvent plusieurs au même endroit, pour deux raisons :
//  - un même site déclaré en plusieurs stations (un parking ChargePoint de
//    Lyon : cinq identifiants au même point) : on additionne ;
//  - le même site déclaré deux fois, par deux producteurs, à des dates
//    éloignées (Izivia en 2025 et en 2026) : seule la déclaration la plus
//    récente compte, sinon les points de charge seraient comptés deux fois.
// Même opérateur à moins de SITE_MERGE_M mètres = même lieu ; une
// déclaration antérieure de plus de SUPERSEDED_DAYS à la plus récente est
// considérée comme remplacée.
const SITE_MERGE_M = 30;
const SUPERSEDED_DAYS = 180;
const GRID_DEG = 0.0005; // ≈ 55 m : les voisins à 30 m sont dans les 9 cases autour

const tarifMemo = new Map();
function parseTarifMemo(text) {
  if (!tarifMemo.has(text)) tarifMemo.set(text, EvTarifs.parseTarif(text));
  return tarifMemo.get(text);
}

// Palier de puissance d'un lieu : ses points de charge, ses prises, ses prix
// lus et les textes de prix déclarés tels quels (montrés dans la fiche).
function addLevel(levels, kw, row) {
  const key = kw == null ? '?' : String(kw);
  let lvl = levels.get(key);
  if (!lvl) { lvl = { kw, pdc: 0, prises: new Set(), tarifs: [], raw: new Set() }; levels.set(key, lvl); }
  lvl.pdc += row.pdc;
  row.prises.forEach(p => lvl.prises.add(p));
  if (row.tarif) lvl.tarifs.push(row.tarif);
  if (row.raw) lvl.raw.add(row.raw);
  return lvl;
}

// Ordre d'affichage : la prise de recharge rapide d'abord.
const PRISE_ORDER = ['ccs', 'type2', 'chademo', 'ef'];

function rowPrises(r) {
  const out = [];
  if (isTrue(r.prise_type_combo_ccs)) out.push('ccs');
  if (isTrue(r.prise_type_2)) out.push('type2');
  if (isTrue(r.prise_type_chademo)) out.push('chademo');
  if (isTrue(r.prise_type_ef)) out.push('ef');
  return out;
}

function buildStations(rows, lat0, lon0, radiusKm, kwMin) {
  // 1) Stations déclarées (identifiant d'itinérance, ou opérateur + position)
  const records = new Map();
  for (const r of rows) {
    const lat = Number(r.consolidated_latitude);
    const lon = Number(r.consolidated_longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const kw = normKw(r.puissance_nominale);
    if (kwMin && (kw == null || kw < kwMin)) continue;
    const opKey = opKeyOf(r.nom_operateur);
    const key = validId(r.id_station_itinerance) || `${opKey}@${lat.toFixed(5)},${lon.toFixed(5)}`;
    let rec = records.get(key);
    if (!rec) {
      rec = {
        opKey, lat, lon, maj: '',
        operateur: r.nom_operateur, enseigne: r.nom_enseigne,
        nomStation: r.nom_station, adresse: r.adresse_station,
        horaires: r.horaires, acces: r.condition_acces,
        gratuit: false, cb: false, levels: new Map()
      };
      records.set(key, rec);
    }
    if ((r.maj || '') > rec.maj) rec.maj = r.maj || '';
    if (isTrue(r.gratuit)) rec.gratuit = true;
    if (isTrue(r.paiement_cb)) rec.cb = true;
    addLevel(rec.levels, kw, {
      pdc: r.pdc || r.lignes || 1,
      prises: rowPrises(r),
      tarif: parseTarifMemo(r.tarification),
      raw: fixText(r.tarification)
    });
  }

  // 2) Lieux : la déclaration la plus récente d'abord, les autres s'y
  // rattachent ou sont écartées (voir plus haut).
  const sorted = [...records.values()].sort((a, b) => (b.maj > a.maj ? 1 : b.maj < a.maj ? -1 : 0));
  const grid = new Map();
  const sites = [];
  const cell = (lat, lon) => [Math.floor(lat / GRID_DEG), Math.floor(lon / GRID_DEG)];
  const supersededMs = SUPERSEDED_DAYS * 86400000;
  for (const rec of sorted) {
    const [cy, cx] = cell(rec.lat, rec.lon);
    let site = null;
    for (let dy = -1; dy <= 1 && !site; dy++) {
      for (let dx = -1; dx <= 1 && !site; dx++) {
        for (const s of grid.get(`${cy + dy}:${cx + dx}`) || []) {
          if (s.opKey === rec.opKey && haversine(s.lat, s.lon, rec.lat, rec.lon) * 1000 <= SITE_MERGE_M) { site = s; break; }
        }
      }
    }
    if (!site) {
      sites.push(rec);
      const k = `${cy}:${cx}`;
      grid.set(k, [...(grid.get(k) || []), rec]);
      continue;
    }
    if (site.maj && rec.maj && Date.parse(site.maj) - Date.parse(rec.maj) > supersededMs) continue;
    for (const lvl of rec.levels.values()) {
      const target = addLevel(site.levels, lvl.kw, { pdc: lvl.pdc, prises: [...lvl.prises] });
      target.tarifs.push(...lvl.tarifs);
      lvl.raw.forEach(t => target.raw.add(t));
    }
    site.gratuit = site.gratuit || rec.gratuit;
    site.cb = site.cb || rec.cb;
  }

  // 3) Vue de chaque lieu, coupée au rayon exact
  const out = [];
  for (const s of sites) {
    const distance = haversine(lat0, lon0, s.lat, s.lon);
    if (distance > radiusKm + 0.05) continue;
    const levels = [...s.levels.values()].sort((a, b) => (b.kw || 0) - (a.kw || 0));
    const prises = PRISE_ORDER.filter(p => levels.some(l => l.prises.has(p)));
    const title = networkName(s.operateur, s.enseigne);
    const adresse = smartCase(fixText(s.adresse).replace(/[\s,]+france$/i, ''));
    out.push({
      lat: s.lat,
      lon: s.lon,
      distance,
      title,
      nomStation: stationLabel(s.nomStation, title, adresse),
      adresse,
      ville: cityOf(adresse),
      operateur: cleanOperator(s.operateur),
      levels,
      kwMax: levels.length ? levels[0].kw : null,
      pdc: levels.reduce((n, l) => n + l.pdc, 0),
      prises,
      price: stationPrice(s, levels),
      reserved: /r[ée]serv/i.test(fixText(s.acces)),
      acces: fixText(s.acces),
      horaires: fixText(s.horaires),
      cb: s.cb,
      maj: s.maj
    });
  }
  return out;
}

// Nom de la station sous le titre, s'il apprend quelque chose : ni un
// identifiant (« FR*ABC*E123 »), ni la répétition du réseau, ni celle de
// l'adresse (« DEC04 - 110 Rue Emile Zola » au 110 rue Émile-Zola).
const bare = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
function stationLabel(name, title, adresse) {
  // « ENGIE Vianeo - Parking Indigo Neuilly » sous le titre « Engie Vianeo » :
  // le réseau en tête du nom ne fait que se répéter.
  const words = String(title).split(/\s+/).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const prefix = new RegExp(`^${words.join('[\\s.\\-]+')}\\s*[-–:|·]\\s*`, 'i');
  const n = smartCase(fixText(name).replace(prefix, ''));
  if (!n || /^[A-Z0-9*_\-.\s]+$/.test(n) && /\d/.test(n)) return null;
  // « Zunder/304328 », « Freshmile France/MCNYGZ » : un identifiant interne.
  const tail = n.includes('/') ? n.split('/').pop().trim() : '';
  if (/^[\w-]{5,}$/.test(tail) && (/\d/.test(tail) || tail === tail.toUpperCase())) return null;
  if (bare(n) === bare(title)) return null;
  const street = bare(String(adresse || '').split(/\b\d{5}\b/)[0]);
  return street.length > 5 && bare(n).includes(street) ? null : n;
}
function cityOf(adresse) {
  const m = /\b\d{5}\s+(.+)$/.exec(adresse || '');
  return m ? smartCase(m[1]) : null;
}

// ===== Prix d'un lieu =====
// Le prix publié par la borne prime (fourchette si ses puissances ont des
// prix différents) ; à défaut, gratuité déclarée, prix à la minute, puis tarif
// de référence du réseau (« estimé »). Sinon : non communiqué.
function stationPrice(s, levels) {
  const all = levels.flatMap(l => l.tarifs);
  const kwh = all.filter(t => t.kind === 'kwh');
  if (kwh.length) {
    return {
      kind: 'published',
      min: Math.min(...kwh.map(t => t.min)),
      max: Math.max(...kwh.map(t => t.max)),
      extras: kwh.some(t => t.extras)
    };
  }
  if (s.gratuit || all.some(t => t.kind === 'free')) return { kind: 'free' };
  const time = all.find(t => t.kind === 'time');
  if (time) return { kind: 'time', perMin: time.perMin };
  const op = EvTarifs.operatorTariff(s.operateur, s.enseigne);
  if (op) return { kind: 'estimated', min: op.min, max: op.max, network: op.nom };
  return null;
}

// ===== Tri =====
// Au plus proche : la distance. Au plus rapide : la puissance maximale du
// lieu, puis la distance à puissance égale. Le prix ne sert jamais au tri :
// il n'est connu que pour une partie des bornes.
function sortStations(list, tri) {
  const byDist = (a, b) => a.distance - b.distance;
  return [...list].sort(tri === 'rapide'
    ? (a, b) => (b.kwMax || 0) - (a.kwMax || 0) || byDist(a, b)
    : byDist);
}

// ===== Affichage =====
const ICONS = {
  pin: '<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',
  zap: '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
  navigation: '<polygon points="3 11 22 2 13 21 11 13 3 11"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>'
};
function icon(name) {
  return `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
}

const PRISE_LABELS = { ccs: 'Combo CCS', type2: 'Type 2', chademo: 'CHAdeMO', ef: 'Prise domestique' };
const fmtNum = (v, d = 1) => (Number.isInteger(v) ? String(v) : v.toFixed(d).replace('.', ','));

// Classe de puissance : normale (courant alternatif, jusqu'à 22 kW), rapide,
// ultra-rapide (150 kW et plus).
function kwClass(kw) {
  if (kw == null) return 'unknown';
  if (kw <= 22) return 'ac';
  return kw < 150 ? 'dc' : 'hpc';
}
const KW_CLASS_LABELS = { ac: 'Normale', dc: 'Rapide', hpc: 'Ultra-rapide', unknown: 'Puissance inconnue' };
function kwTag(kw) {
  const cls = kwClass(kw);
  return `<span class="kw-tag is-${cls}" title="${KW_CLASS_LABELS[cls]}">${kw == null ? '? kW' : `${fmtNum(kw)} kW`}</span>`;
}

function distParts(km) {
  if (km < 1) return { value: String(Math.max(10, Math.round(km * 100) * 10)), unit: 'm' };
  return { value: fmtNum(Math.round(km * 10) / 10), unit: 'km' };
}
const distText = (km) => { const d = distParts(km); return `${d.value} ${d.unit}`; };

// Monogramme du réseau, sur la pastille neutre du design system : initiales
// des deux premiers mots (« Power Dot » → PD), initiale seule sinon.
function networkBadge(title) {
  const words = String(title).split(/[\s.\-]+/).filter(w => /[a-zà-ÿ]/i.test(w));
  const mono = words.length > 1 ? (words[0][0] + words[1][0]) : (words[0] ? words[0][0] : '—');
  return `<span class="brand-badge brand-badge-neutral" aria-hidden="true">${esc(mono.toUpperCase())}</span>`;
}

// Prix d'un lieu : valeur et unité séparées, pour le tableau comme pour le
// bloc en tête. `estimated` : tarif de référence du réseau, jamais celui de
// la borne elle-même.
function priceView(p) {
  const fmt = (v) => v.toFixed(2).replace('.', ',');
  const range = (min, max) => Math.abs(max - min) < 0.005 ? fmt(min) : `${fmt(min)}–${fmt(max)}`;
  if (!p) return { cls: 'is-none', value: '—', unit: 'prix non communiqué', aria: 'prix non communiqué' };
  if (p.kind === 'free') return { cls: 'is-free', value: 'Gratuit', unit: '', aria: 'gratuit' };
  if (p.kind === 'time') return { cls: '', value: fmt(p.perMin), unit: '€/min', aria: `${fmt(p.perMin)} euro par minute` };
  // Pas de « ≈ » : la police du site ne l'a pas, il tomberait dans une police
  // de secours. « estimé » et le ton atténué suffisent ; le lecteur d'écran
  // dit « environ ».
  if (p.kind === 'estimated') {
    return {
      cls: 'is-estimated',
      value: range(p.min, p.max),
      unit: '€/kWh · estimé',
      aria: `environ ${range(p.min, p.max)} euro par kilowattheure, tarif public ${p.network} estimé`,
      title: `Tarif public sans abonnement du réseau ${p.network} (relevé ${EvTarifs.TARIFS_DATE}) : la borne ne publie pas son prix.`
    };
  }
  return {
    cls: '',
    value: range(p.min, p.max),
    unit: p.extras ? '€/kWh + frais' : '€/kWh',
    aria: `${range(p.min, p.max)} euro par kilowattheure${p.extras ? ', plus des frais à la minute ou à la session' : ''}`,
    title: p.extras ? 'Prix publié par la borne, avec des frais en plus (à la minute, à la session ou au démarrage).' : 'Prix publié par la borne.'
  };
}
function priceHtml(p) {
  const v = priceView(p);
  return `<span class="ev-price ${v.cls}"${v.title ? ` title="${esc(v.title)}"` : ''}>` +
    `<span class="ev-price-value">${esc(v.value)}</span>${v.unit ? `<span class="ev-price-unit">${esc(v.unit)}</span>` : ''}</span>`;
}

function prisesText(prises) {
  return prises.map(p => PRISE_LABELS[p]).join(' · ');
}

// Bloc en tête : la plus proche ou la plus rapide, selon le tri. Même gabarit
// que le bloc « Le moins cher » de la page carburant ; la grande valeur est
// celle du tri (la distance ou la puissance).
function buildTopBlock(s, tri) {
  const rapide = tri === 'rapide' && s.kwMax != null;
  const d = distParts(s.distance);
  const big = rapide ? { value: fmtNum(s.kwMax), unit: 'kW' } : d;
  const sub = [s.nomStation, s.adresse].filter(Boolean);
  const el = document.createElement('article');
  el.className = 'winner ev-winner';
  el.innerHTML = `
    <div class="winner-main">
      <span class="winner-tag">${icon(rapide ? 'zap' : 'pin')}${rapide ? 'La plus rapide' : 'La plus proche'}</span>
      <div class="winner-price">${esc(big.value)}<span class="winner-unit">${esc(big.unit)}</span></div>
      <div class="ev-winner-price">${s.price ? priceHtml(s.price) : '<span class="ev-price is-none"><span class="ev-price-unit">Prix non communiqué</span></span>'}</div>
    </div>
    <div class="winner-info">
      <div class="winner-title">${networkBadge(s.title)}<h3 class="winner-name">${esc(s.title)}</h3></div>
      ${sub.length ? `<div class="winner-addr">${esc(sub.join(' · '))}</div>` : ''}
      <div class="winner-facts">
        ${rapide
          ? `<span><span class="winner-num">${esc(d.value)}</span> ${d.unit === 'm' ? 'm' : 'km'} à vol d’oiseau</span>`
          : `<span><span class="winner-num">${s.kwMax != null ? esc(fmtNum(s.kwMax)) : '?'}</span> kW au maximum</span>`}
        <span><span class="winner-num">${s.pdc}</span> point${s.pdc > 1 ? 's' : ''} de charge</span>
      </div>
      <div class="ev-tags">
        ${s.levels.map(l => kwTag(l.kw)).join('')}
        ${s.prises.length ? `<span class="ev-prises">${esc(prisesText(s.prises))}</span>` : ''}
        ${s.reserved ? `<span class="ev-reserved">${icon('lock')}Accès réservé</span>` : ''}
      </div>
      <div class="winner-actions">
        <a class="btn btn-primary" href="${esc(directionsUrl(s.lat, s.lon, s.title))}" target="_blank" rel="noopener">${icon('navigation')}Itinéraire</a>
        <button type="button" class="btn btn-secondary" data-show-map>Voir sur la carte</button>
        <button type="button" class="btn btn-secondary" data-station-idx="0">Détails</button>
      </div>
    </div>
  `;
  return el;
}

// Une ligne du tableau : rang, réseau et adresse, distance, puissance
// maximale, prix. Sur téléphone, la ligne se replie comme celle des stations
// carburant : la distance passe sous le nom, le prix sous la puissance.
function buildRow(s, i) {
  const pv = priceView(s.price);
  const wideSub = [s.nomStation, s.adresse].filter(Boolean).join(' · ');
  const phoneSub = [distText(s.distance), s.ville].filter(Boolean).join(' · ');
  const tr = document.createElement('tr');
  tr.className = 'station-row ev-row';
  tr.dataset.stationIdx = String(i);
  tr.setAttribute('tabindex', '0');
  tr.setAttribute('role', 'button');
  tr.setAttribute('aria-label', `Voir les détails : ${s.title}, à ${distText(s.distance)}, ` +
    `${s.kwMax != null ? `${fmtNum(s.kwMax)} kilowatts au maximum` : 'puissance inconnue'}, ${pv.aria}`);
  tr.innerHTML = `
    <td class="col-rank">${String(i + 1).padStart(2, '0')}</td>
    <td class="col-station">
      <div class="station-id">
        ${networkBadge(s.title)}
        <span class="station-name">${esc(s.title)}${s.reserved ? `<span class="row-lock" title="Accès réservé (clients, résidents…)">${icon('lock')}</span>` : ''}</span>
        <span class="station-sub station-sub-wide">${esc(wideSub)}</span><span class="station-sub station-sub-phone">${esc(phoneSub)}</span>
      </div>
    </td>
    <td class="col-dist">${esc(distText(s.distance))}</td>
    <td class="col-price">${kwTag(s.kwMax)}</td>
    <td class="col-extra">${priceHtml(s.price)}</td>
  `;
  return tr;
}

// Squelette du bloc en tête, comme la page carburant : il occupe la place du
// résultat, qui s'affiche sans saut de mise en page.
function renderSkeletons() {
  $stationList.setAttribute('aria-busy', 'true');
  $results.classList.remove('hidden');
  $results.classList.add('is-loading');
  $resultsTitle.innerHTML = '<span class="sk sk-meta"></span>';
  $resultsCount.textContent = '';
  $resultsTop.innerHTML = `
    <div class="winner winner-skeleton" aria-hidden="true">
      <div class="winner-main"><div class="sk sk-tag"></div><div class="sk sk-price"></div></div>
      <div class="winner-info"><div class="sk sk-name"></div><div class="sk sk-addr"></div><div class="sk sk-btn"></div></div>
    </div>
  `;
  $stationList.innerHTML = '';
}

// Commune seule dans la ligne de méta, comme la page carburant.
function placeName(label) {
  const m = /\b\d{5}\s+(.+)$/.exec(label || '');
  return m ? m[1] : label;
}

const STATIONS_VISIBLE = 10;
let rowsExpanded = false;
let current = null; // { stations, sorted, label, radiusKm, prise, kwMin, truncated, lat, lon }
let currentView = 'list';

function renderResults() {
  if (!current) return;
  const { stations, prise, kwMin, radiusKm } = current;
  const tri = getTri();
  const sorted = sortStations(stations, tri);
  current.sorted = sorted; // rangs de la liste, de la carte et de la fiche
  const total = sorted.length;
  if (currentView === 'map') renderMap();

  $results.classList.remove('is-loading');
  $resultsTop.innerHTML = '';
  $stationList.innerHTML = '';
  $stationList.setAttribute('aria-busy', 'false');
  $resultsTitle.textContent = [
    'Bornes',
    placeName(current.label),
    `${radiusKm} km`,
    prise ? PRISES[prise].label : null,
    kwMin ? `≥ ${kwMin} kW` : null,
    `${total} lieu${total > 1 ? 'x' : ''}`
  ].filter(Boolean).join(' · ');

  $resultsCount.textContent = current.truncated
    ? 'Trop de bornes dans ce rayon : la liste est incomplète, réduis le rayon.'
    : '';

  if (!total) {
    $resultsTop.appendChild(buildEmptyNotice());
    return;
  }

  $resultsTop.appendChild(buildTopBlock(sorted[0], tri));
  const rest = sorted.slice(1);
  if (!rest.length) return;
  const shown = rowsExpanded ? rest.length : Math.min(rest.length, STATIONS_VISIBLE - 1);
  const card = document.createElement('div');
  card.className = 'list-card';
  const table = document.createElement('table');
  table.className = 'station-table ev-table';
  table.innerHTML = `
    <thead>
      <tr>
        <th class="col-rank">Nº</th>
        <th class="col-station">Borne</th>
        <th class="col-dist">Distance</th>
        <th class="col-price">Puissance</th>
        <th class="col-extra">Prix</th>
      </tr>
    </thead>
    <tbody></tbody>
  `;
  const tbody = table.querySelector('tbody');
  rest.slice(0, shown).forEach((s, i) => tbody.appendChild(buildRow(s, i + 1)));
  card.appendChild(table);
  if (rest.length > shown) {
    const n = rest.length - shown;
    const foot = document.createElement('div');
    foot.className = 'list-more';
    foot.innerHTML = `<button type="button" class="btn btn-secondary btn-sm">${n > 1 ? `Afficher les ${n} autres bornes` : 'Afficher la dernière borne'}</button>`;
    foot.querySelector('button').addEventListener('click', () => { rowsExpanded = true; renderResults(); }, { once: true });
    card.appendChild(foot);
  }
  $stationList.appendChild(card);
}

// Aucune borne : proposer d'élargir le rayon, ou de retirer les filtres.
function buildEmptyNotice() {
  const { radiusKm, prise, kwMin } = current;
  const filtered = !!(prise || kwMin);
  const nextR = Math.min(RADIUS_MAX, radiusKm * 2);
  const node = document.createElement('div');
  node.className = 'notice';
  const what = filtered ? 'Aucune borne ne correspond à tes filtres' : 'Aucune borne publique';
  node.innerHTML = `${icon('info')}<p>${what} dans un rayon de ${radiusKm} km.</p>
    <div class="notice-actions">
      ${nextR > radiusKm ? `<button type="button" class="btn btn-primary btn-sm" data-widen>Élargir à ${nextR} km</button>` : ''}
      ${filtered ? '<button type="button" class="btn btn-secondary btn-sm" data-unfilter>Retirer les filtres</button>' : ''}
    </div>`;
  const widen = node.querySelector('[data-widen]');
  if (widen) widen.addEventListener('click', () => { $radius.value = String(nextR); doSearch(); }, { once: true });
  const unfilter = node.querySelector('[data-unfilter]');
  if (unfilter) unfilter.addEventListener('click', () => { setFilters({ prise: '', kwMin: 0 }); savePrefs(); doSearch(); }, { once: true });
  return node;
}

// ===== Carte =====
// Fond Plan IGN et regroupements de core.js. Chaque épingle porte la
// puissance maximale du lieu, en ton de sa classe (neutre, encre, accent
// cerclé) ; la première du tri est en accent plein, avec son rang, comme la
// moins chère sur la page carburant. Le cadrage suit les dix premiers lieux
// de la liste et le point de recherche : sur tout le rayon, on ne verrait que
// des regroupements lointains.
let map = null;
let markersLayer = null;
let topLayer = null;
let userMarker = null;
const MAP_FIT_COUNT = 10;

function ensureMap() {
  if (map || typeof L === 'undefined') return map;
  map = createBaseMap($stationMap);
  if (!map) return null;
  markersLayer = createClusterLayer().addTo(map);
  topLayer = L.layerGroup().addTo(map);
  // Bouton « Détails » des bulles : Leaflet bloque la propagation des clics
  // hors de la bulle, d'où un écouteur posé à chaque ouverture.
  map.on('popupopen', (e) => {
    const btn = e.popup.getElement() && e.popup.getElement().querySelector('[data-station-idx]');
    if (!btn) return;
    btn.addEventListener('click', () => openSheetByIndex(parseInt(btn.dataset.stationIdx, 10), btn));
  });
  return map;
}

function renderMap() {
  if (!current || !current.sorted) return;
  const m = ensureMap();
  if (!m) return;
  // La carte a pu changer de taille pendant qu'elle était masquée.
  m.invalidateSize();
  markersLayer.clearLayers();
  topLayer.clearLayers();
  if (userMarker) { m.removeLayer(userMarker); userMarker = null; }

  const { lat, lon, sorted } = current;
  userMarker = L.marker([lat, lon], {
    icon: L.divIcon({ className: 'map-me', html: '<span></span>', iconSize: [16, 16] }),
    title: 'Point de recherche',
    keyboard: false
  }).addTo(m).bindPopup('Point de recherche');

  const bounds = L.latLngBounds([[lat, lon]]);
  sorted.forEach((s, i) => {
    const first = i === 0;
    const kw = s.kwMax != null ? `${fmtNum(s.kwMax)} kW` : '?';
    const label = first ? `01 · ${kw}` : kw;
    const marker = L.marker([s.lat, s.lon], {
      icon: L.divIcon({
        className: 'map-pin',
        html: `<div class="pin ${first ? 'pin-best' : `pin-ev-${kwClass(s.kwMax)}`}"><span class="pin-label">${esc(label)}</span></div>`,
        iconSize: null,
        popupAnchor: [0, first ? -44 : -36]
      }),
      title: `${s.title}, ${kw}, à ${distText(s.distance)}`,
      zIndexOffset: first ? 1000 : 0
    });
    const pv = priceView(s.price);
    marker.bindPopup(`
      <div class="pop">
        <div class="pop-head">${networkBadge(s.title)}<strong class="pop-name">${esc(s.title)}</strong></div>
        ${s.adresse ? `<div class="pop-addr">${esc(s.adresse)}</div>` : ''}
        <div class="pop-facts"><span class="pop-price">${esc(kw)}</span><span>${esc(distText(s.distance))}</span>` +
          `<span>${esc(pv.value)}${pv.unit ? ` ${esc(pv.unit)}` : ''}</span></div>
        ${s.reserved ? '<div class="pop-stale">Accès réservé</div>' : ''}
        <button type="button" class="btn btn-secondary btn-sm" data-station-idx="${i}">Détails</button>
      </div>`, { minWidth: 220 });
    (first ? topLayer : markersLayer).addLayer(marker);
    if (i < MAP_FIT_COUNT) bounds.extend([s.lat, s.lon]);
  });

  if (sorted.length) m.fitBounds(bounds, { padding: [30, 30], maxZoom: 16 });
  else m.setView([lat, lon], 13);
  setTimeout(() => m.invalidateSize(), 80);
}

function setView(view) {
  currentView = view;
  $stationList.classList.toggle('hidden', view !== 'list');
  $stationMap.classList.toggle('hidden', view !== 'map');
  [[$viewList, 'list'], [$viewMap, 'map']].forEach(([btn, name]) => {
    btn.classList.toggle('active', view === name);
    btn.setAttribute('aria-selected', String(view === name));
  });
  if (view === 'map') renderMap();
}
// Choix d'un onglet : la page descend jusqu'au panneau, sinon il s'ouvre
// sous le bloc en tête, souvent hors de l'écran.
function showView(view) {
  setView(view);
  (view === 'map' ? $stationMap : $stationList).scrollIntoView({ behavior: 'smooth', block: 'start' });
}
$viewList.addEventListener('click', () => showView('list'));
$viewMap.addEventListener('click', () => showView('map'));

// ===== Fiche détail d'une borne =====
// Même panneau que la page carburant (centré sur ordinateur, feuille montante
// sur téléphone). Tout ce que la base dit du lieu, et d'où vient son prix.
const $stationSheet = document.getElementById('stationSheet');
const $sheetContent = $stationSheet.querySelector('.sheet-content');
const $sheetPanel = $stationSheet.querySelector('.sheet-panel');
let lastSheetTrigger = null;

const DATE_FMT = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
const OLD_DECLARATION_DAYS = 365;

// Horaires au format OpenStreetMap (« Mo-Fr 09:00-19:00,Sat 09:00-18:00 »),
// remis en français ; « 24/7 » et équivalents en clair.
const DAYS = { mo: 'lun.', tu: 'mar.', we: 'mer.', th: 'jeu.', fr: 'ven.', sa: 'sam.', sat: 'sam.', su: 'dim.', sun: 'dim.' };
function horairesText(h) {
  if (!h) return null;
  if (/^(24\/7|mo-su 00:00-(00:00|24:00))$/i.test(h.trim())) return '24 h/24, 7 j/7';
  return h.replace(/\b(Mo|Tu|We|Th|Fr|Sat?|Sun?)\b/gi, d => DAYS[d.toLowerCase()] || d)
    .replace(/(\.)-(\w)/g, '$1–$2')
    .replace(/,\s*/g, ' · ');
}

// Phrase qui explique d'où vient le prix affiché.
function priceExplanation(p) {
  if (!p) return 'Cette borne ne publie pas son prix et son réseau n’a pas de tarif public de référence : vérifie-le sur place ou dans l’application de l’opérateur.';
  if (p.kind === 'free') return 'Déclarée gratuite par son exploitant.';
  if (p.kind === 'time') return 'Prix à la minute : le coût au kWh dépend de la puissance acceptée par ta voiture.';
  if (p.kind === 'estimated') {
    return `Tarif public sans abonnement du réseau ${p.network}, relevé en ${EvTarifs.TARIFS_DATE}. ` +
      'La borne ne publie pas son prix : vérifie-le sur place ou dans l’application.';
  }
  return p.extras
    ? 'Prix publié par la borne, avec des frais en plus (à la minute, à la session ou au démarrage).'
    : 'Prix publié par la borne dans la base nationale.';
}

// Textes de prix déclarés, tels quels : un lien vers une grille tarifaire,
// ou une formule que le site n'a pas su lire. Les exports JSON d'opérateur,
// illisibles, sont omis.
function declaredTariffsHtml(s) {
  const texts = [...new Set(s.levels.flatMap(l => [...l.raw]))].filter(t => t && t[0] !== '{').slice(0, 3);
  if (!texts.length) return '';
  const items = texts.map(t => {
    if (/^https?:\/\/\S+$/i.test(t)) {
      let host = t;
      try { host = new URL(t).hostname.replace(/^www\./, ''); } catch {}
      return `<li><a href="${esc(t)}" target="_blank" rel="noopener nofollow">Grille tarifaire · ${esc(host)}</a></li>`;
    }
    return `<li>${esc(t.length > 220 ? `${t.slice(0, 217)}…` : t)}</li>`;
  }).join('');
  return `<section class="sheet-section"><h3>Tarif déclaré par la borne</h3><ul class="ev-declared">${items}</ul></section>`;
}

function buildSheetContent(s) {
  const pv = priceView(s.price);
  const d = distParts(s.distance);
  const cls = kwClass(s.kwMax);
  const sub = [s.nomStation, s.adresse].filter(Boolean);

  const levels = s.levels.map(l => {
    const kwh = l.tarifs.filter(t => t.kind === 'kwh');
    const price = kwh.length
      ? EvTarifs.formatKwh(Math.min(...kwh.map(t => t.min)), Math.max(...kwh.map(t => t.max)))
      : '';
    return `<li>${kwTag(l.kw)}<span class="ev-level-pdc">× ${l.pdc}</span>` +
      `<span class="ev-level-prises">${esc(prisesText(PRISE_ORDER.filter(p => l.prises.has(p))) || 'Prise non précisée')}</span>` +
      `${price ? `<span class="ev-level-price">${esc(price)}</span>` : ''}</li>`;
  }).join('');

  const majDate = s.maj ? new Date(s.maj) : null;
  const majOk = majDate && !isNaN(majDate);
  const old = majOk && (Date.now() - majDate) / 86400000 > OLD_DECLARATION_DAYS;
  const facts = [
    ['Accès', s.acces || null],
    ['Horaires', horairesText(s.horaires)],
    ['Carte bancaire', s.cb ? 'Acceptée sur place' : 'Non déclarée (badge ou application)'],
    ['Opérateur', s.operateur && s.operateur.toLowerCase() !== s.title.toLowerCase() ? s.operateur : null],
    ['Mise à jour', majOk ? `Déclarée le ${DATE_FMT.format(majDate)}` : null]
  ].filter(([, v]) => v);

  return `
    <header class="sheet-header">
      <div class="sheet-title-row">${networkBadge(s.title)}<h2 id="sheetTitle">${esc(s.title)}</h2></div>
      ${sub.length ? `<div class="sheet-addr">${esc(sub.join(' · '))}</div>` : ''}
    </header>
    <div class="sheet-key">
      <div class="sheet-key-price">
        <span class="sheet-key-fuel">${esc(KW_CLASS_LABELS[cls])}</span>
        <span class="sheet-key-value">${s.kwMax != null ? esc(fmtNum(s.kwMax)) : '?'}<span class="sheet-key-unit">kW max</span></span>
        <span class="ev-sheet-pdc">${s.pdc} point${s.pdc > 1 ? 's' : ''} de charge</span>
      </div>
      <div class="sheet-key-dist">
        <span class="sheet-key-num">${esc(d.value)} ${esc(d.unit)}</span>
        <span>à vol d’oiseau</span>
      </div>
    </div>
    ${s.reserved ? `<div class="sheet-warn">${icon('lock')}<p>Accès réservé : borne de parking, d’hôtel ou de commerce, souvent limitée à ses clients ou résidents.</p></div>` : ''}
    ${old ? `<div class="sheet-note">${icon('info')}<p>Déclaration ancienne : la borne a peut-être changé depuis. À vérifier sur place.</p></div>` : ''}
    <div class="sheet-actions">
      <a class="btn btn-primary" href="${googleMapsUrl(s.lat, s.lon)}" target="_blank" rel="noopener">${icon('navigation')}Google Maps</a>
      <a class="btn btn-secondary" href="${wazeUrl(s.lat, s.lon)}" target="_blank" rel="noopener">Waze</a>
      ${s.adresse ? `<button type="button" class="btn btn-secondary sheet-copy" data-copy="${esc(s.adresse)}">Copier l'adresse</button>` : ''}
    </div>
    <section class="sheet-section">
      <h3>Prix</h3>
      <div class="ev-sheet-price">
        <span class="ev-price ${pv.cls}"><span class="ev-price-value">${esc(s.price ? pv.value : 'Non communiqué')}</span>${s.price && pv.unit ? `<span class="ev-price-unit">${esc(pv.unit)}</span>` : ''}</span>
        <p>${esc(priceExplanation(s.price))}</p>
      </div>
    </section>
    ${declaredTariffsHtml(s)}
    <section class="sheet-section">
      <h3>Points de charge</h3>
      <ul class="sheet-others ev-levels">${levels}</ul>
    </section>
    ${facts.length ? `<section class="sheet-section"><h3>Informations</h3><dl class="ev-facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl></section>` : ''}
  `;
}

function openStationSheet(s, triggerEl) {
  $sheetContent.innerHTML = buildSheetContent(s);
  $stationSheet.classList.remove('hidden');
  $stationSheet.setAttribute('aria-hidden', 'false');
  document.body.classList.add('sheet-open');
  lastSheetTrigger = triggerEl || null;
  setTimeout(() => $sheetPanel.focus(), 30);
  const copyBtn = $sheetContent.querySelector('.sheet-copy');
  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(copyBtn.dataset.copy || '');
        const prev = copyBtn.textContent;
        copyBtn.textContent = '✓ Copié';
        setTimeout(() => { copyBtn.textContent = prev; }, 1500);
      } catch {
        copyBtn.textContent = 'Copie impossible';
      }
    });
  }
}
function openSheetByIndex(idx, triggerEl) {
  const s = current && current.sorted && current.sorted[idx];
  if (s) openStationSheet(s, triggerEl);
}
function closeStationSheet() {
  $stationSheet.classList.add('hidden');
  $stationSheet.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('sheet-open');
  if (lastSheetTrigger && typeof lastSheetTrigger.focus === 'function') lastSheetTrigger.focus();
  lastSheetTrigger = null;
}
$stationSheet.addEventListener('click', (e) => {
  if (e.target.closest('[data-close="1"]')) closeStationSheet();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$stationSheet.classList.contains('hidden')) closeStationSheet();
});

// Points d'entrée de la fiche : une ligne du tableau ou le bouton « Détails »
// du bloc en tête (data-station-idx). « Voir sur la carte » ouvre l'onglet.
function openFromEvent(e) {
  const trigger = e.target.closest('[data-station-idx]');
  if (!trigger) return;
  if (e.target.closest('a') && e.target.closest('a') !== trigger) return;
  const idx = parseInt(trigger.dataset.stationIdx, 10);
  if (!isNaN(idx)) openSheetByIndex(idx, trigger);
}
$results.addEventListener('click', (e) => {
  if (e.target.closest('[data-show-map]')) { showView('map'); return; }
  openFromEvent(e);
});
$results.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('.station-row')) {
    e.preventDefault();
    openFromEvent(e);
  }
});

// ===== Recherche =====
let currentSearchToken = 0;
let searchBusy = false;
function setSearchBusy(busy, { spinner = true } = {}) {
  searchBusy = busy;
  $searchBtn.disabled = busy;
  $geolocBtn.disabled = busy;
  setCtaLoading(busy && spinner);
}
function setCtaLoading(on) {
  $searchBtn.setAttribute('aria-busy', String(on));
}

async function runSearch(lat, lon, label) {
  const radiusKm = clampRadius($radius.value);
  $radius.value = String(radiusKm);
  const filters = getFilters();
  const token = ++currentSearchToken;
  rowsExpanded = false;
  setCtaLoading(true);
  try {
    showStatus(`Recherche des bornes dans un rayon de ${radiusKm} km autour de ${label}...`);
    renderSkeletons();
    const { rows, truncated } = await fetchBornes(lat, lon, radiusKm, filters);
    if (token !== currentSearchToken) return;
    const stations = buildStations(rows, lat, lon, radiusKm, filters.kwMin);
    hideStatus();
    current = { stations, label, radiusKm, ...filters, truncated, lat, lon };
    renderResults();
    $results.scrollIntoView({ behavior: 'smooth', block: 'start' });
    saveLastSearch($address.value.trim() || label, radiusKm, filters);
    savePrefs();
  } catch (err) {
    if (token !== currentSearchToken) return;
    $stationList.setAttribute('aria-busy', 'false');
    $stationList.innerHTML = '';
    $resultsTop.innerHTML = '';
    $results.classList.remove('is-loading');
    $results.classList.add('hidden');
    console.error(err);
    showStatusAction(friendlyError(err, 'bornes'), 'Réessayer', () => { hideStatus(); runSearch(lat, lon, label); });
  } finally {
    if (token === currentSearchToken) setCtaLoading(searchBusy);
  }
}

// Champ adresse et résolution de l'adresse : core.js. Seul « Chercher »
// lance une recherche ; le tri, lui, s'applique aussitôt aux résultats.
const placeField = setupPlaceField({
  input: $address,
  suggestions: document.getElementById('suggestions'),
  geolocBtn: $geolocBtn,
  isBusy: () => searchBusy,
  setBusy: setSearchBusy
});

function doSearch() {
  return searchFromAddress({
    input: $address,
    placeField,
    isBusy: () => searchBusy,
    setBusy: setSearchBusy,
    beforeSearch: updateUrlParams,
    run: (place) => runSearch(place.lat, place.lon, place.label)
  });
}
$searchBtn.addEventListener('click', doSearch);

// ===== Couleur Tempo en cours (encart « Borne maison ? ») =====
// « Tempo : Blanc » plutôt qu'« aujourd'hui » : entre minuit et 6 h, la
// couleur qui s'applique est celle de la veille (tempo.js). Sans réponse du
// service, l'encart reste tel quel.
const $tempoChip = document.getElementById('tempoChip');
function renderTempoChip(data) {
  const slot = Tempo.currentSlot();
  const c = Tempo.colorOf(Tempo.codeOn(data, slot.day));
  if (!c.code) return;
  const price = Tempo.priceFor(c.code, slot.hc);
  $tempoChip.innerHTML = `<span class="tempo-swatch" data-color="${c.id}"></span>` +
    `<span>Tempo : <strong>${esc(c.nom)}</strong></span>` +
    `<span class="tempo-chip-price">${(price * 100).toFixed(2).replace('.', ',')} c€/kWh en ce moment (heures ${slot.hc ? 'creuses' : 'pleines'})</span>`;
  $tempoChip.hidden = false;
}
// Pas de pastille pour qui a indiqué un autre contrat sur Borne maison.
const tempoSubscriber = (() => {
  try { return (JSON.parse(localStorage.getItem('octane-maison')) || {}).contrat !== 'autre'; } catch { return true; }
})();
if (typeof Tempo !== 'undefined' && $tempoChip && tempoSubscriber) Tempo.load({ onData: renderTempoChip });

// ===== Préférences, lien de partage, dernière recherche =====
// Filtres et tri retenus d'une visite à l'autre ; l'URL les porte pour le
// partage (?q=…&r=…&prise=…&kw=…&tri=…), et prime sur les préférences.
const PREFS_KEY = 'octane-ev-prefs';
const LAST_SEARCH_KEY = 'octane-ev-last-search';
const LAST_SEARCH_TTL = 24 * 60 * 60 * 1000;

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ ...getFilters(), tri: getTri(), r: clampRadius($radius.value) }));
  } catch {}
}
function loadPrefs() {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch { return {}; }
}
function saveLastSearch(q, r, filters) {
  try { localStorage.setItem(LAST_SEARCH_KEY, JSON.stringify({ q, r, ...filters, tri: getTri(), ts: Date.now() })); } catch {}
}
function loadLastSearch() {
  try {
    const d = JSON.parse(localStorage.getItem(LAST_SEARCH_KEY));
    return d && d.q && Date.now() - d.ts <= LAST_SEARCH_TTL ? d : null;
  } catch { return null; }
}

function updateUrlParams() {
  const params = new URLSearchParams();
  const q = $address.value.trim();
  if (q) params.set('q', q);
  params.set('r', String(clampRadius($radius.value)));
  const { prise, kwMin } = getFilters();
  if (prise) params.set('prise', prise);
  if (kwMin) params.set('kw', String(kwMin));
  if (getTri() === 'rapide') params.set('tri', 'rapide');
  history.replaceState(null, '', `${location.pathname}?${params}${location.hash}`);
}

function showResumeBanner(last) {
  const filters = [last.prise && PRISES[last.prise] ? PRISES[last.prise].label : null, last.kwMin ? `≥ ${last.kwMin} kW` : null].filter(Boolean);
  const banner = document.createElement('div');
  banner.className = 'resume-banner';
  banner.innerHTML = `
    <span class="icon-chip icon-chip-sm" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg></span>
    <p class="resume-text">Reprendre ta dernière recherche : bornes autour de <strong>${esc(last.q)}</strong> (${esc(last.r)} km${filters.length ? ` · ${esc(filters.join(' · '))}` : ''})</p>
    <div class="resume-actions">
      <button type="button" class="btn btn-primary btn-sm resume-go">Reprendre</button>
      <button type="button" class="icon-btn icon-btn-sm resume-dismiss" aria-label="Ignorer"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>
    </div>
  `;
  const hero = document.querySelector('.hero');
  if (hero && hero.parentNode) hero.parentNode.insertBefore(banner, hero);
  banner.querySelector('.resume-go').addEventListener('click', () => {
    $address.value = last.q;
    $radius.value = String(clampRadius(last.r));
    setFilters(last);
    setTri(last.tri);
    banner.remove();
    doSearch();
  });
  banner.querySelector('.resume-dismiss').addEventListener('click', () => banner.remove());
}

// Au chargement : URL > préférences > défauts ; une adresse dans l'URL lance
// la recherche, sinon on propose de reprendre la dernière.
(function applyUrlParams() {
  const params = new URLSearchParams(location.search);
  const prefs = loadPrefs();
  $radius.value = String(clampRadius(params.get('r') || prefs.r || RADIUS_DEFAULT));
  setFilters({
    prise: params.has('prise') ? params.get('prise') : prefs.prise,
    kwMin: params.has('kw') ? params.get('kw') : prefs.kwMin
  });
  setTri(params.get('tri') || prefs.tri);
  const q = params.get('q');
  if (q) {
    $address.value = q;
    setTimeout(doSearch, 50);
    return;
  }
  const last = loadLastSearch();
  if (last) showResumeBanner(last);
})();

// Tri : appliqué aussitôt aux résultats affichés, sans nouvel appel.
$triRadios.forEach(r => r.addEventListener('change', () => {
  savePrefs();
  updateUrlParams();
  rowsExpanded = false;
  renderResults();
}));
// Filtres et rayon : retenus, appliqués à la prochaine recherche.
[$prise, $kwMin, $radius].forEach(el => el.addEventListener('change', () => {
  if (el === $radius) $radius.value = String(clampRadius($radius.value));
  savePrefs();
  updateUrlParams();
}));

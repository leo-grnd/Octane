// Socle commun des pages outils d'Octane (carburant, bornes de recharge,
// borne maison) : échappement, barre d'état, erreurs réseau lisibles, cache,
// géocodage, champ adresse (autocomplétion, recherches récentes,
// géolocalisation), fond de carte, bandeau hors ligne et service worker.
//
// Script classique chargé en `defer` AVANT le script de la page : ses
// fonctions sont globales. Un nom déclaré ici ne doit donc pas être redéclaré
// par une page (SyntaxError « already been declared »).

// Échappe une valeur avant de l'injecter dans du HTML. À appliquer à tout ce qui
// vient de l'extérieur : APIs (adresses, villes, libellés BAN), localStorage et
// saisie utilisateur. Les données sont gouvernementales donc le risque
// d'injection est faible, mais une apostrophe dans une adresse — « Avenue de
// l'Opéra » — suffit déjà à casser un attribut title="…" ou data-copy="…".
// L'esperluette doit être remplacée en premier, sinon on double-échappe.
function esc(value) {
  if (value == null) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function capitalize(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

// ===== Barre d'état =====
// Chaque page outil porte un <div id="status" class="status hidden">.
// `msg` et `actionLabel` sont du texte brut par contrat — aucun appelant ne
// passe de balise —, donc on échappe ici plutôt qu'à chaque point d'appel.
function statusEl() { return document.getElementById('status'); }

function showStatus(msg, isError = false) {
  const el = statusEl();
  el.classList.remove('hidden');
  el.classList.toggle('error', isError);
  el.innerHTML = isError ? esc(msg) : `<span class="loader"></span>${esc(msg)}`;
}

function hideStatus() {
  statusEl().classList.add('hidden');
}

// Affiche un état d'erreur dans la barre de status AVEC une action de
// rattrapage cliquable. Pour les blocages côté utilisateur (géoloc refusée,
// 0 résultat, fetch raté), un cul-de-sac sans suite tue l'usage.
function showStatusAction(msg, actionLabel, onClick) {
  const el = statusEl();
  el.classList.remove('hidden');
  el.classList.add('error');
  el.innerHTML = `<span>${esc(msg)}</span> <button type="button" class="btn btn-secondary btn-sm status-cta">${esc(actionLabel)}</button>`;
  const btn = el.querySelector('.status-cta');
  if (btn && onClick) btn.addEventListener('click', onClick, { once: true });
}

// ===== Erreurs réseau lisibles =====
// Les messages bruts (« Failed to fetch », « HTTP 503 », « API carburants:
// 429 ») ne disent rien à l'utilisateur. Le cas qui compte le plus pour un
// lancement public est le 429 : l'API prix limite chaque IP à 50 000 appels
// par jour, et les opérateurs mobiles partagent une même IP entre de nombreux
// abonnés (CGNAT). L'API expose son compteur via CORS, ce qui permet de dire
// précisément quand la recherche refonctionnera.
// Une page peut ajouter son propre service (SERVICE_NAMES.xxx = '…').
const SERVICE_NAMES = {
  prix: 'le service officiel des prix',
  adresses: 'le service d’adresses de l’IGN'
};
const RESET_FMT = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' });

// Erreur HTTP d'une réponse non-ok, déjà formulée pour l'utilisateur. Pas de
// retry sur 429 (fetchWithRetry ne rejoue que les 5xx) : un quota épuisé ne se
// débloquera pas en quelques secondes.
function httpError(res, service) {
  const name = SERVICE_NAMES[service];
  if (res.status === 429) {
    const remaining = res.headers.get('X-RateLimit-Remaining');
    // Format Opendatasoft : « 2026-10-02 00:00:00+00:00 »
    const reset = new Date(String(res.headers.get('X-RateLimit-Reset') || '').replace(' ', 'T'));
    if (remaining === '0' && !isNaN(reset)) {
      return new Error(`${capitalize(name)} limite le nombre de recherches par réseau, et la limite du jour ` +
        `est atteinte pour le tien. Elle se réinitialise à ${RESET_FMT.format(reset)}.`);
    }
    return new Error(`Trop de recherches en peu de temps depuis ton réseau. Réessaie dans quelques minutes.`);
  }
  if (res.status >= 500) {
    return new Error(`${capitalize(name)} est momentanément indisponible (erreur ${res.status}). Réessaie dans un instant.`);
  }
  return new Error(`${capitalize(name)} a refusé la requête (erreur ${res.status}).`);
}

// Traduit une erreur levée pendant un appel réseau. Les messages déjà
// lisibles (httpError, « Adresse introuvable »…) passent tels quels.
function friendlyError(err, service) {
  const name = SERVICE_NAMES[service];
  if (err && err.name === 'AbortError') {
    return `${capitalize(name)} met trop de temps à répondre. Réessaie dans un instant.`;
  }
  // Libellés d'échec réseau de fetch selon le moteur : Chromium, Firefox, WebKit.
  if (err instanceof TypeError && /Failed to fetch|NetworkError|Load failed/i.test(err.message)) {
    return `Impossible de joindre ${name}. Vérifie ta connexion puis réessaie.`;
  }
  // 5xx persistant après les retries de fetchWithRetry
  const http = /^HTTP (\d{3})$/.exec(err && err.message);
  if (http) return `${capitalize(name)} est momentanément indisponible (erreur ${http[1]}). Réessaie dans un instant.`;
  return (err && err.message) || 'Erreur inattendue.';
}

// Retry générique avec backoff exponentiel + timeout global. À utiliser pour
// les APIs publiques sans redondance native (BAN, Opendatasoft).
async function fetchWithRetry(fetcher, { tries = 3, backoff = [400, 1200, 2500], timeoutMs = 8000 } = {}) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetcher(ctrl.signal);
      clearTimeout(t);
      // On ne retry que les 5xx / erreurs réseau — 4xx c'est une vraie erreur.
      if (res.status >= 500 && res.status < 600) { lastErr = new Error(`HTTP ${res.status}`); }
      else return res;
    } catch (err) {
      clearTimeout(t);
      lastErr = err;
    }
    if (i < tries - 1) await new Promise(r => setTimeout(r, backoff[i] || 2500));
  }
  throw lastErr;
}

// ===== Géométrie =====
// Distance Haversine (km)
function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ===== Cache =====
// Cache léger (sessionStorage pour les données vivantes, localStorage pour OSM stable)
function cacheGet(store, key, ttlMs) {
  try {
    const raw = store.getItem(key);
    if (!raw) return null;
    const { ts, data } = JSON.parse(raw);
    if (Date.now() - ts > ttlMs) { store.removeItem(key); return null; }
    return data;
  } catch { return null; }
}
function cacheSet(store, key, data) {
  const payload = JSON.stringify({ ts: Date.now(), data });
  try {
    store.setItem(key, payload);
  } catch (err) {
    // QuotaExceededError : on purge les entrées les plus vieilles (hist:*, fuel:*,
    // geo:*, drive:*) puis on retente une fois. Sans ça, le cache se bloque
    // silencieusement et toutes les écritures suivantes échouent aussi.
    // Les préfixes sont versionnés (hist2:, drive3:, fuel2:…), d'où le `\d*` :
    // une liste en dur laissait échapper le plus gros poste de cache dès qu'un
    // schéma changeait de version.
    if (err && (err.name === 'QuotaExceededError' || err.code === 22 || err.code === 1014)) {
      const victims = [];
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (!k || !/^(hist\d*:|fuel\d*:|geo\d*:|drive\d*:)/.test(k)) continue;
        try {
          const { ts } = JSON.parse(store.getItem(k)) || {};
          victims.push({ k, ts: ts || 0 });
        } catch { victims.push({ k, ts: 0 }); }
      }
      victims.sort((a, b) => a.ts - b.ts);
      const toDrop = Math.max(1, Math.floor(victims.length / 2));
      victims.slice(0, toDrop).forEach(v => { try { store.removeItem(v.k); } catch {} });
      try { store.setItem(key, payload); } catch {}
    }
  }
}

// ===== Géocodage =====
const TTL_GEO = 24 * 60 * 60 * 1000;   // adresse → coords stable

// Géocodage : Base Adresse Nationale, servie par la Géoplateforme de l'IGN.
// L'ancienne adresse `api-adresse.data.gouv.fr` est fermée depuis le 31/01/2026
// (en-têtes `Sunset` / `Deprecation`) ; elle répondait encore mais pouvait
// s'éteindre à tout moment. Même moteur, même format GeoJSON, mêmes scores —
// vérifié requête par requête — donc les entrées de cache restent valables.
const GEOCODER_URL = 'https://data.geopf.fr/geocodage/search';

// `geo2:` = v2 du schéma : la sélection du résultat privilégie la commune.
// Les entrées v1 pointent potentiellement sur le mauvais lieu, on change donc
// de préfixe plutôt que d'attendre 24 h d'expiration.
function geoCacheKey(address) {
  return `geo2:${address.toLowerCase().trim()}`;
}

// BAN classe parfois une VOIE homonyme au-dessus de la commune cherchée, à un
// millième de score près. « Avignon » renvoyait ainsi la rue Avignon de
// Combourg (0,9570) plutôt que la ville d'Avignon (0,9562) — 800 km d'écart.
// Même piège pour « Bourges » (→ Laroque-d'Olmes, Ariège) et « Châteauroux »
// (→ Tonnay-Charente). À score quasi équivalent, on privilégie donc la commune.
// Sans risque pour les recherches d'adresse précise : dès que la requête
// contient une voie ou un numéro, BAN ne remonte aucune commune dans son top 5.
const GEO_MUNICIPALITY_TOLERANCE = 0.02;
function pickBestGeoFeature(features) {
  const top = features[0];
  if (!top) return null;
  if (top.properties && top.properties.type === 'municipality') return top;
  const topScore = (top.properties && top.properties.score) || 0;
  const municipality = features.find(f =>
    f.properties &&
    f.properties.type === 'municipality' &&
    topScore - (f.properties.score || 0) <= GEO_MUNICIPALITY_TOLERANCE
  );
  return municipality || top;
}

async function geocode(address) {
  const key = geoCacheKey(address);
  const cached = cacheGet(localStorage, key, TTL_GEO);
  if (cached) return cached;
  // limit=5 (et non 1) : il faut voir les suivants pour repérer la commune
  // homonyme coiffée au poteau par une voie.
  const url = `${GEOCODER_URL}?q=${encodeURIComponent(address)}&limit=5`;
  const res = await fetchWithRetry(signal => fetch(url, { signal }));
  if (!res.ok) throw httpError(res, 'adresses');
  const data = await res.json();
  const best = pickBestGeoFeature(data.features || []);
  if (!best) throw new Error('Adresse introuvable');
  const [lon, lat] = best.geometry.coordinates;
  const result = { lat, lon, label: best.properties.label };
  cacheSet(localStorage, key, result);
  return result;
}

// Adresse la plus proche d'une position, pour remplir le champ après une
// géolocalisation (« 15 Place de l'Horloge 84000 Avignon » plutôt que des
// coordonnées). Même service que le géocodage ; position arrondie à 4
// décimales (~10 m). Facultatif : null en cas d'échec, l'appelant garde alors
// les coordonnées.
const REVERSE_GEOCODER_URL = 'https://data.geopf.fr/geocodage/reverse';
async function reverseGeocode(lat, lon) {
  try {
    const url = `${REVERSE_GEOCODER_URL}?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&limit=1`;
    const res = await fetchWithRetry(signal => fetch(url, { signal }), { tries: 1, timeoutMs: 4000 });
    if (!res.ok) return null;
    const feature = ((await res.json()).features || [])[0];
    return (feature && feature.properties && feature.properties.label) || null;
  } catch {
    return null;
  }
}

// ===== Itinéraires =====
// URL Google Maps pour itinéraire depuis la position de l'utilisateur
function directionsUrl(lat, lon, label) {
  const dest = `${lat.toFixed(6)},${lon.toFixed(6)}`;
  const q = encodeURIComponent(label || dest);
  return `https://www.google.com/maps/dir/?api=1&destination=${dest}&destination_place_id=&travelmode=driving&query=${q}`;
}
// Liens deep-link natifs : Google Maps + Waze ouvrent l'app si installée, sinon le web.
function googleMapsUrl(lat, lon) {
  return `https://www.google.com/maps/dir/?api=1&destination=${lat.toFixed(6)},${lon.toFixed(6)}&travelmode=driving`;
}
function wazeUrl(lat, lon) {
  return `https://waze.com/ul?ll=${lat.toFixed(6)}%2C${lon.toFixed(6)}&navigate=yes`;
}

// ===== Recherches récentes =====
// Partagées par toutes les pages outils : une adresse cherchée pour le
// carburant se retrouve dans les suggestions de la page bornes.
const HISTORY_KEY = 'octane-history';
const HISTORY_MAX = 5;
function loadHistory() { try { return JSON.parse(localStorage.getItem(HISTORY_KEY)) || []; } catch { return []; } }
function pushHistory(query, label) {
  const norm = (query || '').trim();
  if (!norm) return;
  const hist = loadHistory().filter(h => h.q.toLowerCase() !== norm.toLowerCase());
  hist.unshift({ q: norm, label: label || norm, ts: Date.now() });
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(hist.slice(0, HISTORY_MAX))); } catch {}
}

// ===== Champ adresse =====
// Autocomplétion BAN, recherches récentes et bouton de géolocalisation à trois
// états, branchés sur les éléments d'une page :
//   input      <input role="combobox"> dans un `.field`
//   suggestions <ul role="listbox">
//   geolocBtn  bouton `.geo-btn` avec `.geo-label` et `.geo-sub`
//   isBusy / setBusy(busy, { spinner }) : verrou de recherche de la page
//
// Seul « Chercher » lance une recherche : choisir une suggestion, une
// recherche récente ou sa position ne fait que remplir l'adresse, pour ne pas
// couper quelqu'un qui règle encore ses filtres. Le lieu choisi est retenu ici,
// et `picked(texte)` le rend tant que le champ n'a pas été retouché (une
// position sans adresse retrouvée n'aurait sinon que « 43.94920, 4.80590 » à
// géocoder).
function setupPlaceField({ input, suggestions, geolocBtn, isBusy = () => false, setBusy = () => {} }) {
  let pickedPlace = null; // { text, lat, lon, label, fromGeoloc }
  let suggestionIdx = -1;
  let lastSuggestionQuery = '';
  let shownFeatures = null; // suggestions BAN affichées (sélection au clavier)
  const field = input.closest('.field') || input.parentNode;

  function closeSuggestions() {
    suggestions.classList.add('hidden');
    suggestions.innerHTML = '';
    input.setAttribute('aria-expanded', 'false');
    suggestionIdx = -1;
  }

  function highlightSuggestion(idx) {
    const items = suggestions.querySelectorAll('li');
    items.forEach((li, i) => li.setAttribute('aria-selected', i === idx ? 'true' : 'false'));
    if (idx >= 0 && items[idx]) items[idx].scrollIntoView({ block: 'nearest' });
    suggestionIdx = idx;
  }

  async function fetchSuggestions(q) {
    try {
      const url = `${GEOCODER_URL}?q=${encodeURIComponent(q)}&limit=6&autocomplete=1`;
      const res = await fetch(url);
      if (!res.ok) return [];
      const data = await res.json();
      return data.features || [];
    } catch { return []; }
  }

  function renderSuggestions(features) {
    if (!features.length) { closeSuggestions(); return; }
    suggestions.innerHTML = features.map((f, i) => {
      const label = f.properties.label || '';
      const context = f.properties.context || '';
      return `<li role="option" data-idx="${i}" aria-selected="false">${esc(label)}<span class="sg-ctx">${esc(context)}</span></li>`;
    }).join('');
    suggestions.classList.remove('hidden');
    input.setAttribute('aria-expanded', 'true');
    suggestionIdx = -1;
    // Click (utilise mousedown pour devancer le blur)
    suggestions.querySelectorAll('li').forEach((li, i) => {
      li.addEventListener('mousedown', e => {
        e.preventDefault();
        selectSuggestion(features[i]);
      });
    });
    shownFeatures = features;
  }

  // Suggestion choisie : l'adresse est remplie, la recherche attend « Chercher ».
  function selectSuggestion(feature) {
    const label = feature.properties.label;
    const [lon, lat] = feature.geometry.coordinates;
    input.value = label;
    closeSuggestions();
    pickedPlace = { text: label, lat, lon, label };
    // Cache le géocodage pour éviter un nouvel appel BAN
    cacheSet(localStorage, geoCacheKey(label), { lat, lon, label });
  }

  function renderHistory() {
    const hist = loadHistory();
    if (!hist.length) { closeSuggestions(); return; }
    suggestions.innerHTML =
      `<li class="sg-history" aria-hidden="true">Recherches récentes</li>` +
      hist.map((h, i) =>
        `<li role="option" class="sg-hist-item" data-idx="${i}" aria-selected="false">${esc(h.label)}</li>`
      ).join('');
    suggestions.classList.remove('hidden');
    input.setAttribute('aria-expanded', 'true');
    suggestionIdx = -1;
    shownFeatures = null; // Entrée ne doit pas reprendre d'anciennes suggestions
    suggestions.querySelectorAll('li.sg-hist-item').forEach((li, i) => {
      li.addEventListener('mousedown', e => {
        e.preventDefault();
        input.value = hist[i].q;
        pickedPlace = null;
        closeSuggestions();
      });
    });
  }

  const debouncedSuggest = debounce(async (q) => {
    if (q !== lastSuggestionQuery) return; // une frappe plus récente a pris la main
    if (q.length < 3) { closeSuggestions(); return; }
    const features = await fetchSuggestions(q);
    if (q !== lastSuggestionQuery) return;
    renderSuggestions(features);
  }, 220);

  input.addEventListener('input', () => {
    const q = input.value.trim();
    lastSuggestionQuery = q;
    if (q.length === 0) { renderHistory(); return; }
    if (q.length < 3) { closeSuggestions(); return; }
    debouncedSuggest(q);
  });

  input.addEventListener('focus', () => {
    if (!input.value.trim()) renderHistory();
  });

  input.addEventListener('keydown', e => {
    const items = suggestions.querySelectorAll('li');
    const open = !suggestions.classList.contains('hidden') && items.length > 0;

    if (e.key === 'ArrowDown' && open) {
      e.preventDefault();
      highlightSuggestion((suggestionIdx + 1) % items.length);
    } else if (e.key === 'ArrowUp' && open) {
      e.preventDefault();
      highlightSuggestion((suggestionIdx - 1 + items.length) % items.length);
    } else if (e.key === 'Escape' && open) {
      closeSuggestions();
    } else if (e.key === 'Enter') {
      // Entrée choisit la suggestion surlignée, sans chercher : sur téléphone,
      // c'est aussi la touche qui ferme le clavier en fin de saisie.
      if (open && suggestionIdx >= 0 && shownFeatures?.[suggestionIdx]) {
        e.preventDefault();
        selectSuggestion(shownFeatures[suggestionIdx]);
      } else {
        closeSuggestions();
      }
    }
  });

  input.addEventListener('blur', () => {
    // Léger délai pour laisser passer le mousedown des items
    setTimeout(closeSuggestions, 150);
  });

  document.addEventListener('click', e => {
    if (!field.contains(e.target)) closeSuggestions();
  });

  // Bouton de géolocalisation : trois états, comme la maquette. Une fois la
  // position utilisée, la seconde ligne montre l'adresse retrouvée ; retaper
  // une adresse le ramène au repos.
  const geoLabel = geolocBtn.querySelector('.geo-label');
  const geoSub = geolocBtn.querySelector('.geo-sub');
  const GEO_TEXT = {
    idle: ['Utiliser ma position actuelle', 'Remplit l’adresse automatiquement'],
    busy: ['Localisation en cours…', 'Autorise l’accès à ta position'],
    done: ['Position actuelle utilisée', 'Coordonnées GPS']
  };
  function setGeoState(state, sub) {
    geoLabel.textContent = GEO_TEXT[state][0];
    geoSub.textContent = sub || GEO_TEXT[state][1];
    geolocBtn.classList.toggle('is-done', state === 'done');
  }
  input.addEventListener('input', () => {
    if (geolocBtn.classList.contains('is-done')) setGeoState('idle');
    // Adresse retouchée : le lieu choisi ne vaut plus, « Chercher » géocodera.
    if (pickedPlace && input.value.trim() !== pickedPlace.text) pickedPlace = null;
  });

  geolocBtn.addEventListener('click', () => {
    if (isBusy()) return;
    if (!navigator.geolocation) {
      showStatusAction(
        'Géolocalisation non supportée par ton navigateur.',
        'Saisir une adresse',
        () => { hideStatus(); input.focus(); }
      );
      return;
    }
    setBusy(true, { spinner: false });
    setGeoState('busy');
    showStatus('Récupération de ta position...');
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude: lat, longitude: lon } = pos.coords;
        const address = await reverseGeocode(lat, lon);
        const text = address || `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
        input.value = text;
        setGeoState('done', address);
        // La position remplit l'adresse ; « Chercher » partira de la position
        // exacte plutôt que du numéro de rue retrouvé.
        pickedPlace = { text, lat, lon, label: address || 'ta position actuelle', fromGeoloc: true };
        if (address) cacheSet(localStorage, geoCacheKey(address), { lat, lon, label: address });
        hideStatus();
        setBusy(false);
      },
      (err) => {
        setGeoState('idle');
        // err.code 1 = PERMISSION_DENIED, 2 = POSITION_UNAVAILABLE, 3 = TIMEOUT
        const isDenied = err.code === 1;
        const msg = isDenied
          ? 'Géolocalisation refusée. Tu peux saisir une adresse à la place.'
          : `Position indisponible (${err.message}).`;
        showStatusAction(msg, 'Saisir une adresse', () => {
          hideStatus();
          input.focus();
          input.select();
        });
        setBusy(false);
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });

  return {
    // Lieu choisi (suggestion, recherche récente ou position) s'il correspond
    // encore au texte du champ, sinon null : « Chercher » géocodera.
    picked(text) { return pickedPlace && pickedPlace.text === text ? pickedPlace : null; }
  };
}

// ===== Recherche d'adresse =====
// Résout le champ adresse en lieu, puis passe la main à la recherche de la
// page. Partagé par les pages outils pour que la validation, le géocodage et
// les messages d'erreur restent identiques partout.
//   run(place) : lance la recherche de la page à partir de { lat, lon, label }
//   beforeSearch() : appelé une fois l'adresse validée (URL de partage…)
async function searchFromAddress({ input, placeField, isBusy, setBusy, run, beforeSearch }) {
  if (isBusy()) return;
  const address = input.value.trim();
  const picked = placeField.picked(address);
  // Le géocodeur refuse les requêtes de moins de 3 caractères (400) ; les
  // communes à nom très court (Eu, Ay, Y…) passent avec leur code postal.
  if (!address || address.length < 3) {
    showStatus('Entre au moins 3 caractères (pour une commune très courte, ajoute son code postal : « Eu 76260 »)', true);
    return;
  }
  if (beforeSearch) beforeSearch();
  setBusy(true);
  try {
    let place = picked;
    if (!place) {
      showStatus('Localisation de l\'adresse...');
      place = await geocode(address);
    }
    if (!place.fromGeoloc) pushHistory(address, place.label);
    await run(place);
  } catch (err) {
    showStatusAction(
      friendlyError(err, 'adresses'),
      'Réessayer',
      () => { hideStatus(); searchFromAddress({ input, placeField, isBusy, setBusy, run, beforeSearch }); }
    );
  } finally {
    setBusy(false);
  }
}

// ===== Fond de carte =====
// Fond Plan IGN (Géoplateforme) plutôt que les serveurs de tuiles d'OSM, dont
// la politique d'usage interdit le trafic intensif sans accord préalable — un
// passage médiatique suffirait à faire bloquer la carte. Service public,
// gratuit et sans clé ; il ne couvre que la France (404 au-delà des
// frontières, ce qui laisse le fond neutre de la carte). Désaturé en CSS pour
// laisser la couleur aux seuls marqueurs.
function createBaseMap(el, { extraAttribution = '' } = {}) {
  if (typeof L === 'undefined') return null;
  const m = L.map(el, { scrollWheelZoom: true, zoomControl: true });
  L.tileLayer('https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0' +
    '&LAYER=GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2&STYLE=normal&FORMAT=image/png' +
    '&TILEMATRIXSET=PM_0_19&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}', {
    attribution: '&copy; <a href="https://www.ign.fr/">IGN</a> – Géoplateforme' +
      (extraAttribution ? ` · ${extraAttribution}` : ''),
    maxZoom: 19
  }).addTo(m);
  return m;
}

// Cluster si le plugin a chargé, sinon layerGroup simple. Les regroupements
// sont dessinés par Octane (pastille sombre au nombre de points) plutôt que
// par la feuille du plugin, aux couleurs étrangères au design system.
function createClusterLayer() {
  return (typeof L.markerClusterGroup === 'function')
    ? L.markerClusterGroup({
        showCoverageOnHover: false,
        spiderfyOnMaxZoom: true,
        maxClusterRadius: 50,
        iconCreateFunction: (cluster) => L.divIcon({
          className: 'map-cluster',
          html: `<span>${cluster.getChildCount()}</span>`,
          iconSize: [36, 36]
        })
      })
    : L.layerGroup();
}

// ===== Détection offline =====
// On s'appuie sur navigator.onLine + les events online/offline. Ça couvre le
// cas "WiFi coupé" sans tracking bidon. Pas d'alerte quand on est online au
// reload — uniquement si la connexion chute pendant la session.
(function () {
  const banner = document.getElementById('offlineBanner');
  if (!banner) return;
  const sync = () => banner.classList.toggle('hidden', navigator.onLine);
  window.addEventListener('offline', sync);
  window.addEventListener('online', sync);
  sync();
})();

// ===== Service Worker (PWA) =====
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(err => console.warn('SW register failed:', err));
  });
}

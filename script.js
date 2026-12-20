// =====================================================================
// MANGA READER — script.js
// Aplikasi baca manga statis (vanilla JS) dengan data dari MangaDex API.
// Semua teks UI berbahasa Indonesia.
// =====================================================================

// =====================================================================
// KONFIGURASI API (ubah di sini kalau mau pakai Cloudflare Worker)
// =====================================================================
// Alamat dasar API MangaDex. Kalau browser kamu diblokir (CORS / anti-bot),
// ganti nilai ini dengan URL Cloudflare Worker milikmu, contoh:
// const API_BASE = 'https://manga-proxy.namakamu.workers.dev';
const API_BASE = 'https://manga-proxy.anandasunilanandasunil.workers.dev/api';

// Server gambar sampul MangaDex (bisa juga diarahkan ke proxy jika perlu).
const COVER_BASE = 'https://manga-proxy.anandasunilanandasunil.workers.dev/cover';

// Endpoint laporan MangaDex@Home. Menurut dokumentasi resmi alamatnya
// api.mangadex.network/report (bukan api.mangadex.org/at-home/report).
const REPORT_URL = 'https://api.mangadex.network/report';
const REPORT_ENABLED = true;

// Pengaturan pencarian & daftar chapter
const SEARCH_DEFAULT = 'Crows';
const SEARCH_LIMIT = 20;
const CHAPTER_PAGE_SIZE = 10;

// Kunci penyimpanan localStorage
const STORAGE_KEYS = {
  favorites: 'mangareader:favorites',
  history: 'mangareader:history',
  positions: 'mangareader:positions',
  quality: 'mangareader:quality'
};

// Label status manga dalam bahasa Indonesia
const STATUS_LABEL = {
  ongoing: 'Berjalan',
  completed: 'Tamat',
  hiatus: 'Hiatus',
  cancelled: 'Dibatalkan'
};

// Label bahasa chapter
const LANGUAGE_LABEL = {
  id: 'Indonesia',
  en: 'English'
};

// =====================================================================
// ELEMEN & STATE GLOBAL
// =====================================================================
const app = document.getElementById('app');
const toastEl = document.getElementById('toast');

let currentQuery = SEARCH_DEFAULT;
let viewToken = 0;        // penanda tampilan aktif agar respons lama diabaikan
let cleanupFns = [];      // fungsi pembersih saat pindah halaman (mis. simpan posisi)
let searchRequestId = 0;
let toastTimer = null;

// =====================================================================
// UTILITAS UMUM
// =====================================================================

// Ambil elemen pertama dalam root
function $(selector, root = document) {
  return root.querySelector(selector);
}

// Escape teks supaya aman dimasukkan ke HTML (mencegah XSS)
function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Ambil teks dari objek localized MangaDex (utamakan "id", lalu "en", lalu bahasa lain)
function pickText(obj) {
  if (!obj) return '';
  if (typeof obj === 'string') return obj.trim();
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const text = pickText(item);
      if (text) return text;
    }
    return '';
  }
  if (typeof obj !== 'object') return '';
  for (const lang of ['id', 'en']) {
    if (typeof obj[lang] === 'string' && obj[lang].trim()) return obj[lang].trim();
  }
  for (const key of Object.keys(obj)) {
    if (typeof obj[key] === 'string' && obj[key].trim()) return obj[key].trim();
  }
  return '';
}

// Judul manga: judul utama, lalu altTitles jika kosong
function getTitle(manga) {
  const attrs = (manga && manga.attributes) || {};
  const main = pickText(attrs.title);
  if (main) return main;
  if (Array.isArray(attrs.altTitles)) {
    for (const alt of attrs.altTitles) {
      if (alt && (alt.id || alt.en)) return alt.id || alt.en;
    }
    for (const alt of attrs.altTitles) {
      const text = pickText(alt);
      if (text) return text;
    }
  }
  return 'Tanpa judul';
}

function statusLabel(status) {
  return STATUS_LABEL[status] || status || 'Tidak diketahui';
}

function statusClass(status) {
  return Object.prototype.hasOwnProperty.call(STATUS_LABEL, status)
    ? 'status-' + status
    : 'status-unknown';
}

function languageLabel(code) {
  if (!code) return 'Tidak diketahui';
  return LANGUAGE_LABEL[code] || String(code).toUpperCase();
}

// URL sampul: {COVER_BASE}/covers/{mangaId}/{fileName}.{512|256}.jpg
function getCoverUrl(manga, size = 512) {
  const rel = (manga.relationships || []).find((r) => r.type === 'cover_art');
  const fileName = rel && rel.attributes && rel.attributes.fileName;
  if (!fileName) return '';
  return `${COVER_BASE}/covers/${encodeURIComponent(manga.id)}/${encodeURIComponent(fileName)}.${size}.jpg`;
}

// Nama orang (author/artist) dari relationships
function getPeopleNames(manga, type) {
  return (manga.relationships || [])
    .filter((r) => r.type === type && r.attributes && r.attributes.name)
    .map((r) => r.attributes.name);
}

// Nama grup scanlation dari relationships chapter
function getGroupNames(chapter) {
  return (chapter.relationships || [])
    .filter((r) => r.type === 'scanlation_group' && r.attributes && r.attributes.name)
    .map((r) => r.attributes.name);
}

// Label nomor chapter, mis. "Vol. 4 • Bab 12" atau "Bab 1"
function chapterNumberLabel(chapter) {
  const attrs = (chapter && chapter.attributes) || {};
  const hasChapter = attrs.chapter != null && String(attrs.chapter).trim() !== '';
  const hasVolume = attrs.volume != null && String(attrs.volume).trim() !== '' && String(attrs.volume) !== '0';
  if (hasChapter && hasVolume) return `Vol. ${attrs.volume} • Bab ${attrs.chapter}`;
  if (hasChapter) return `Bab ${attrs.chapter}`;
  if (hasVolume) return `Vol. ${attrs.volume}`;
  return 'Tanpa nomor';
}

// Label singkat untuk tombol navigasi chapter
function chapterShortLabel(chapter) {
  const attrs = (chapter && chapter.attributes) || {};
  if (attrs.chapter != null && String(attrs.chapter).trim() !== '') return `Bab ${attrs.chapter}`;
  if (attrs.title) return String(attrs.title);
  return 'Chapter';
}

// Pastikan URL eksternal hanya http/https sebelum dipakai sebagai tautan
function safeExternalUrl(rawUrl) {
  if (!rawUrl) return '';
  try {
    const url = new URL(String(rawUrl), window.location.href);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
  } catch (_) {
    // URL tidak valid
  }
  return '';
}

// Decode komponen hash dengan aman
function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch (_) {
    return value;
  }
}

// Tampilkan toast singkat di bawah layar
function showToast(message) {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2200);
}

// =====================================================================
// PENYIMPANAN LOKAL (localStorage) — selalu dibungkus try/catch
// =====================================================================
function readStore(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

function writeStore(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (_) {
    // localStorage bisa penuh atau diblokir (mode privat)
    return false;
  }
}

function getFavorites() {
  const data = readStore(STORAGE_KEYS.favorites, {});
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

function isFavorite(mangaId) {
  return Object.prototype.hasOwnProperty.call(getFavorites(), mangaId);
}

// Tambah/hapus favorit; mengembalikan true jika sekarang menjadi favorit
function toggleFavorite(manga) {
  const favorites = getFavorites();
  if (favorites[manga.id]) {
    delete favorites[manga.id];
    writeStore(STORAGE_KEYS.favorites, favorites);
    return false;
  }
  favorites[manga.id] = {
    id: manga.id,
    title: getTitle(manga),
    cover: getCoverUrl(manga, 256),
    status: (manga.attributes && manga.attributes.status) || '',
    addedAt: Date.now()
  };
  writeStore(STORAGE_KEYS.favorites, favorites);
  return true;
}

function getHistory() {
  const data = readStore(STORAGE_KEYS.history, {});
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

// Simpan/refresh riwayat baca; batasi 40 entri terbaru
function saveHistoryEntry(entry) {
  const history = getHistory();
  history[entry.chapterId] = entry;
  const keys = Object.keys(history).sort((a, b) => (history[b].updatedAt || 0) - (history[a].updatedAt || 0));
  keys.slice(40).forEach((key) => delete history[key]);
  writeStore(STORAGE_KEYS.history, history);
}

function getPositions() {
  const data = readStore(STORAGE_KEYS.positions, {});
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

function getPosition(chapterId) {
  const pos = getPositions()[chapterId];
  return pos && typeof pos === 'object' && typeof pos.page === 'number' ? pos : null;
}

// Simpan posisi terakhir dibaca per chapter: indeks halaman + pecahan halaman
function savePosition(chapterId, page, fraction) {
  const positions = getPositions();
  positions[chapterId] = { page, fraction, updatedAt: Date.now() };
  const keys = Object.keys(positions).sort((a, b) => (positions[b].updatedAt || 0) - (positions[a].updatedAt || 0));
  keys.slice(200).forEach((key) => delete positions[key]);
  writeStore(STORAGE_KEYS.positions, positions);
}

function getQuality() {
  return readStore(STORAGE_KEYS.quality, 'saver') === 'full' ? 'full' : 'saver';
}

function setQuality(quality) {
  writeStore(STORAGE_KEYS.quality, quality);
}

// =====================================================================
// AKSES API MANGADEX
// =====================================================================
function buildApiUrl(path, params) {
  const url = new URL(API_BASE + path);
  if (params) {
    for (const key of Object.keys(params)) {
      const value = params[key];
      if (value === undefined || value === null) continue;
      if (Array.isArray(value)) {
        value.forEach((item) => url.searchParams.append(key, String(item)));
      } else {
        url.searchParams.set(key, String(value));
      }
    }
  }
  return url.toString();
}

// Ubah respons fetch menjadi JSON; beri pesan error yang jelas
async function parseApiResponse(res) {
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch (_) {
    data = null;
  }
  if (!data) {
    if (res.status === 403 || res.status === 429) {
      throw new Error(`MangaDex menolak permintaan (HTTP ${res.status}). Jika ini terjadi di browser, gunakan proxy Cloudflare Worker dengan mengubah API_BASE di script.js.`);
    }
    throw new Error(`Respons API tidak valid (HTTP ${res.status}).`);
  }
  if (!res.ok || data.result === 'error') {
    const first = data.errors && data.errors[0];
    const detail = (first && (first.detail || first.title)) || `HTTP ${res.status}`;
    throw new Error('MangaDex: ' + detail);
  }
  return data;
}

async function apiGet(path, params) {
  const res = await fetch(buildApiUrl(path, params), {
    headers: { Accept: 'application/json' }
  });
  return parseApiResponse(res);
}

// Parameter standar untuk daftar chapter (feed) sebuah manga
function feedParams(language, limit, offset) {
  return {
    'translatedLanguage[]': language,
    limit,
    offset,
    'order[chapter]': 'asc',
    'order[volume]': 'asc',
    'includes[]': 'scanlation_group',
    'contentRating[]': ['safe', 'suggestive', 'erotica', 'pornographic']
  };
}

// Cari chapter sebelum & sesudah chapter ini (bahasa yang sama)
async function findNeighbors(mangaId, language, chapterId) {
  const limit = 100;
  let offset = 0;
  let total = Infinity;
  let previousFromLastPage = null;

  while (offset < total) {
    const data = await apiGet(`/manga/${encodeURIComponent(mangaId)}/feed`, feedParams(language, limit, offset));
    total = typeof data.total === 'number' ? data.total : 0;
    const list = data.data || [];
    if (!list.length) break;

    const index = list.findIndex((item) => item.id === chapterId);
    if (index !== -1) {
      const prev = index > 0 ? list[index - 1] : previousFromLastPage;
      let next = index < list.length - 1 ? list[index + 1] : null;
      if (!next && offset + list.length < total) {
        const nextData = await apiGet(`/manga/${encodeURIComponent(mangaId)}/feed`, feedParams(language, 1, offset + list.length));
        next = (nextData.data && nextData.data[0]) || null;
      }
      return { prev: prev || null, next: next || null };
    }

    previousFromLastPage = list[list.length - 1];
    offset += list.length;
  }
  return { prev: null, next: null };
}

// =====================================================================
// TEMPLATE KECIL (HTML)
// =====================================================================

// Gambar sampul dengan placeholder jika URL kosong
function coverHtml(url, alt, className, options = {}) {
  if (!url) {
    return `<div class="img-fallback ${className}" role="img" aria-label="${esc(alt)}">Sampul tidak tersedia</div>`;
  }
  const loading = options.eager ? 'eager' : 'lazy';
  return `<img class="${className}" src="${esc(url)}" alt="${esc(alt)}" loading="${loading}" decoding="async" data-fallback="cover">`;
}

// Jika gambar sampul gagal dimuat, ganti dengan kotak placeholder
document.addEventListener('error', (event) => {
  const img = event.target;
  if (!(img instanceof HTMLImageElement) || !img.dataset.fallback) return;
  const fallback = document.createElement('div');
  fallback.className = 'img-fallback ' + img.className;
  fallback.setAttribute('role', 'img');
  fallback.setAttribute('aria-label', img.alt || 'Gambar tidak tersedia');
  fallback.textContent = 'Sampul tidak tersedia';
  img.replaceWith(fallback);
}, true);

function loadingHtml(message = 'Memuat...') {
  return `<div class="state"><span class="spinner" aria-hidden="true"></span><span>${esc(message)}</span></div>`;
}

function emptyState(message) {
  return `<div class="state">${esc(message)}</div>`;
}

function errorHtml(message) {
  return `<div class="state state-error">
    <p><strong>Terjadi kesalahan.</strong></p>
    <p>${esc(message)}</p>
    <button type="button" class="btn btn-primary retry-btn">Coba lagi</button>
  </div>`;
}

function externalCardHtml(url, creditText) {
  return `<section class="external-card">
    <div class="external-icon" aria-hidden="true">↗</div>
    <h2>Chapter eksternal</h2>
    <p>Chapter ini tidak memiliki gambar di MangaDex dan hanya tersedia di situs resmi.</p>
    <a class="btn btn-primary btn-lg" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Buka di sumber resmi</a>
    <p class="small">Kredit: ${esc(creditText)}</p>
  </section>`;
}

// =====================================================================
// ROUTER BERBASIS HASH (#/search, #/manga/ID, #/read/ID)
// =====================================================================
function addCleanup(fn) {
  cleanupFns.push(fn);
}

function runCleanup() {
  const fns = cleanupFns;
  cleanupFns = [];
  fns.forEach((fn) => {
    try {
      fn();
    } catch (_) {
      // abaikan error saat membersihkan tampilan lama
    }
  });
}

function handleRoute() {
  runCleanup();
  viewToken += 1;
  const token = viewToken;
  const hash = window.location.hash || '#/search';
  window.scrollTo(0, 0);

  if (hash === '#/search') {
    renderSearch(token);
    return;
  }

  const mangaMatch = hash.match(/^#\/manga\/([^/?#]+)$/);
  if (mangaMatch) {
    renderDetail(safeDecode(mangaMatch[1]), token);
    return;
  }

  const readMatch = hash.match(/^#\/read\/([^/?#]+)$/);
  if (readMatch) {
    renderReader(safeDecode(readMatch[1]), token);
    return;
  }

  // Rute tidak dikenal → kembali ke halaman pencarian
  history.replaceState(null, '', '#/search');
  renderSearch(token);
}

// =====================================================================
// HALAMAN PENCARIAN (#/search)
// =====================================================================
function mangaCardHtml(manga, favorites) {
  const title = getTitle(manga);
  const status = (manga.attributes && manga.attributes.status) || '';
  const cover = getCoverUrl(manga, 512);
  const isFav = favorites && favorites[manga.id];
  return `<a class="manga-card" href="#/manga/${encodeURIComponent(manga.id)}">
    <div class="card-cover-wrap">
      ${coverHtml(cover, 'Sampul ' + title, 'card-cover')}
      ${isFav ? '<span class="fav-mark" title="Favorit" aria-label="Favorit">★</span>' : ''}
    </div>
    <div class="card-body">
      <h3 class="card-title">${esc(title)}</h3>
      <span class="status-badge ${statusClass(status)}">${esc(statusLabel(status))}</span>
    </div>
  </a>`;
}

// Bagian "Lanjut Baca" dan "Favorit" di halaman pencarian
function renderHomeSections() {
  const area = $('#home-sections');
  if (!area) return;

  const favorites = getFavorites();
  const favoriteList = Object.values(favorites).sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  const history = getHistory();
  const positions = getPositions();
  const historyList = Object.values(history)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, 5);

  let html = '';

  if (historyList.length) {
    const items = historyList.map((item) => {
      const pos = positions[item.chapterId];
      const pageText = pos && typeof pos.page === 'number' ? ` • Halaman ${pos.page + 1}` : '';
      return `<li>
        <a class="history-item" href="#/read/${encodeURIComponent(item.chapterId)}">
          <span class="history-main">
            <span class="history-title">${esc(item.mangaTitle || 'Tanpa judul')}</span>
            <span class="history-meta">${esc(item.chapterLabel || 'Chapter')}${item.chapterTitle ? ' — ' + esc(item.chapterTitle) : ''}${pageText}</span>
          </span>
          <span class="history-arrow" aria-hidden="true">Lanjut →</span>
        </a>
      </li>`;
    }).join('');

    html += `<section class="home-section" aria-labelledby="history-heading">
      <div class="section-head"><h2 id="history-heading">Lanjut Baca</h2></div>
      <ul class="history-list">${items}</ul>
    </section>`;
  }

  if (favoriteList.length) {
    const items = favoriteList.map((fav) => `<a class="fav-mini" href="#/manga/${encodeURIComponent(fav.id)}">
      ${coverHtml(fav.cover, fav.title, 'fav-cover')}
      <span class="fav-title">${esc(fav.title)}</span>
    </a>`).join('');

    html += `<section class="home-section" aria-labelledby="favorites-heading">
      <div class="section-head">
        <h2 id="favorites-heading">Favorit</h2>
        <span class="muted small">${favoriteList.length} judul</span>
      </div>
      <div class="fav-row">${items}</div>
    </section>`;
  }

  area.innerHTML = html;
}

function renderSearch(token) {
  app.innerHTML = `<div class="container">
    <form id="search-form" class="search-form" role="search">
      <input id="search-input" type="search" name="q" placeholder="Cari judul manga..."
        aria-label="Cari judul manga" value="${esc(currentQuery)}" autocomplete="off" enterkeyhint="search">
      <button type="submit" class="btn btn-primary">Cari</button>
    </form>
    <div id="home-sections"></div>
    <section aria-labelledby="results-heading">
      <div class="section-head">
        <h2 id="results-heading">Hasil Pencarian</h2>
        <span id="results-count" class="muted small"></span>
      </div>
      <div id="results-area"></div>
    </section>
  </div>`;

  renderHomeSections();

  const form = $('#search-form');
  const input = $('#search-input');
  const resultsArea = $('#results-area');

  // Satu listener untuk tombol "Coba lagi" dan "Muat lebih banyak"
  resultsArea.addEventListener('click', (event) => {
    const retryBtn = event.target.closest('.retry-btn');
    if (retryBtn) {
      searchManga(currentQuery, true, token);
      return;
    }
    const moreBtn = event.target.closest('#load-more');
    if (moreBtn && !moreBtn.disabled) {
      searchManga(currentQuery, false, token);
    }
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const query = input.value.trim();
    if (!query) {
      resultsArea.innerHTML = emptyState('Masukkan judul manga yang ingin dicari.');
      $('#results-count').textContent = '';
      resultsArea.dataset.nextOffset = '0';
      return;
    }
    currentQuery = query;
    input.blur();
    searchManga(currentQuery, true, token);
  });

  searchManga(currentQuery, true, token);
}

async function searchManga(query, reset, token) {
  const area = $('#results-area');
  const countEl = $('#results-count');
  if (!area || !countEl) return;

  const requestId = ++searchRequestId;
  const offset = reset ? 0 : Number(area.dataset.nextOffset || 0);

  if (reset) {
    area.innerHTML = loadingHtml('Mencari manga...');
    countEl.textContent = '';
    area.dataset.nextOffset = '0';
  } else {
    const moreBtn = $('#load-more');
    if (moreBtn) {
      moreBtn.disabled = true;
      moreBtn.textContent = 'Memuat...';
    }
  }

  try {
    const data = await apiGet('/manga', {
      title: query,
      limit: SEARCH_LIMIT,
      offset,
      'includes[]': 'cover_art',
      'contentRating[]': ['safe', 'suggestive'],
      'order[relevance]': 'desc'
    });

    if (requestId !== searchRequestId || token !== viewToken) return;

    const items = data.data || [];
    const total = typeof data.total === 'number' ? data.total : items.length;
    const favorites = getFavorites();
    const cards = items.map((manga) => mangaCardHtml(manga, favorites)).join('');

    if (reset) {
      area.innerHTML = items.length
        ? `<div class="manga-grid" id="manga-grid">${cards}</div><div class="load-more-wrap" id="load-more-wrap"></div>`
        : emptyState('Manga tidak ditemukan. Coba kata kunci lain.');
    } else {
      const grid = $('#manga-grid');
      if (grid) grid.insertAdjacentHTML('beforeend', cards);
    }

    const loaded = offset + items.length;
    area.dataset.nextOffset = String(loaded);
    countEl.textContent = total ? `${loaded} dari ${total} judul` : '';

    const wrap = $('#load-more-wrap');
    if (wrap) {
      wrap.innerHTML = loaded < total
        ? '<button type="button" class="btn" id="load-more">Muat lebih banyak</button>'
        : '';
    }
  } catch (err) {
    if (requestId !== searchRequestId || token !== viewToken) return;

    if (reset) {
      area.innerHTML = errorHtml(err.message);
    } else {
      const moreBtn = $('#load-more');
      if (moreBtn) {
        moreBtn.disabled = false;
        moreBtn.textContent = 'Coba lagi';
      }
      showToast('Gagal memuat lebih banyak: ' + err.message);
    }
  }
}

// =====================================================================
// HALAMAN DETAIL (#/manga/ID)
// =====================================================================
function chaptersHtml(data, state) {
  const list = data.data || [];
  const total = typeof data.total === 'number' ? data.total : list.length;

  if (!list.length) {
    return emptyState(state.lang === 'id'
      ? 'Belum ada chapter bahasa Indonesia untuk manga ini. Coba bahasa English.'
      : 'Belum ada chapter bahasa English untuk manga ini.');
  }

  const totalPages = Math.max(1, Math.ceil(total / state.limit));
  const page = Math.floor(state.offset / state.limit) + 1;

  const items = list.map((chapter) => {
    const attrs = chapter.attributes || {};
    const groups = getGroupNames(chapter);
    const title = attrs.title ? String(attrs.title) : '';
    const pages = typeof attrs.pages === 'number' ? attrs.pages : 0;
    const external = !!attrs.externalUrl;
    return `<li>
      <a class="chapter-item" href="#/read/${encodeURIComponent(chapter.id)}">
        <span class="chapter-num">${esc(chapterNumberLabel(chapter))}</span>
        <span class="chapter-info">
          <span class="chapter-title">${esc(title || 'Tanpa judul')}${external ? ' <span class="badge-external">Eksternal</span>' : ''}</span>
          <span class="chapter-meta">${groups.length ? 'Grup: ' + esc(groups.join(', ')) : 'Tanpa grup scanlation'}${pages ? ' • ' + pages + ' halaman' : ''}</span>
        </span>
        <span class="chapter-arrow" aria-hidden="true">›</span>
      </a>
    </li>`;
  }).join('');

  const pagination = totalPages > 1 ? `<div class="pagination">
    <button type="button" class="btn btn-small" data-page-dir="-1" ${page <= 1 ? 'disabled' : ''}>← Sebelumnya</button>
    <span class="pagination-info">Halaman ${page} dari ${totalPages}</span>
    <button type="button" class="btn btn-small" data-page-dir="1" ${page >= totalPages ? 'disabled' : ''}>Berikutnya →</button>
  </div>` : '';

  const langLabel = state.lang === 'id' ? 'Bahasa Indonesia' : 'English';
  return `<p class="muted small chapter-total">${total} chapter • ${langLabel}</p>
    <ul class="chapter-list">${items}</ul>
    ${pagination}`;
}

async function renderDetail(mangaId, token) {
  app.innerHTML = `<div class="container">${loadingHtml('Memuat detail manga...')}</div>`;

  let manga;
  try {
    const data = await apiGet(`/manga/${encodeURIComponent(mangaId)}`, {
      'includes[]': ['cover_art', 'author', 'artist']
    });
    manga = data.data;
  } catch (err) {
    if (token !== viewToken) return;
    app.innerHTML = `<div class="container">
      <a class="back-link" href="#/search">← Kembali ke pencarian</a>
      ${errorHtml(err.message)}
    </div>`;
    const retryBtn = $('.retry-btn');
    if (retryBtn) retryBtn.addEventListener('click', () => {
      if (token === viewToken) renderDetail(mangaId, token);
    });
    return;
  }

  if (token !== viewToken) return;

  const attrs = manga.attributes || {};
  const title = getTitle(manga);
  const cover = getCoverUrl(manga, 512);
  const status = attrs.status || '';
  const authors = getPeopleNames(manga, 'author');
  const artists = getPeopleNames(manga, 'artist');
  const description = pickText(attrs.description) || 'Belum ada deskripsi.';
  const descriptionHtml = description.split(/\n+/).map((paragraph) => `<p>${esc(paragraph)}</p>`).join('');
  const tags = (attrs.tags || [])
    .map((tag) => pickText(tag.attributes && tag.attributes.name))
    .filter(Boolean);
  const favorite = isFavorite(manga.id);

  app.innerHTML = `<div class="container detail-view">
    <a class="back-link" href="#/search">← Kembali ke pencarian</a>
    <article class="detail-card">
      <div class="detail-hero">
        <div class="detail-cover-wrap">
          ${coverHtml(cover, 'Sampul ' + title, 'detail-cover', { eager: true })}
        </div>
        <div class="detail-info">
          <h1 class="detail-title">${esc(title)}</h1>
          <div class="badge-row">
            <span class="status-badge ${statusClass(status)}">${esc(statusLabel(status))}</span>
            ${attrs.year ? `<span class="meta-pill">${esc(attrs.year)}</span>` : ''}
          </div>
          ${authors.length ? `<p class="detail-people"><span>Penulis:</span> ${esc(authors.join(', '))}</p>` : ''}
          ${artists.length ? `<p class="detail-people"><span>Ilustrator:</span> ${esc(artists.join(', '))}</p>` : ''}
          <button type="button" id="fav-btn" class="btn fav-btn ${favorite ? 'is-active' : ''}" aria-pressed="${favorite ? 'true' : 'false'}">${favorite ? '★ Favorit' : '☆ Tambah ke Favorit'}</button>
        </div>
      </div>

      <section class="detail-section" aria-labelledby="desc-heading">
        <h2 id="desc-heading">Sinopsis</h2>
        <div class="detail-desc">${descriptionHtml}</div>
      </section>

      ${tags.length ? `<section class="detail-section" aria-labelledby="tags-heading">
        <h2 id="tags-heading">Tag</h2>
        <div class="tag-list">${tags.map((tag) => `<span class="tag">${esc(tag)}</span>`).join('')}</div>
      </section>` : ''}
    </article>

    <section class="chapters-section" aria-labelledby="chapters-heading">
      <div class="section-head chapters-head">
        <h2 id="chapters-heading">Daftar Chapter</h2>
        <div class="lang-switch" role="group" aria-label="Pilih bahasa chapter">
          <button type="button" class="lang-btn active" data-lang="id" aria-pressed="true">Indonesia</button>
          <button type="button" class="lang-btn" data-lang="en" aria-pressed="false">English</button>
        </div>
      </div>
      <div id="chapters-area">${loadingHtml('Memuat chapter...')}</div>
    </section>
  </div>`;

  // Tombol favorit
  const favBtn = $('#fav-btn');
  favBtn.addEventListener('click', () => {
    const added = toggleFavorite(manga);
    favBtn.classList.toggle('is-active', added);
    favBtn.setAttribute('aria-pressed', added ? 'true' : 'false');
    favBtn.textContent = added ? '★ Favorit' : '☆ Tambah ke Favorit';
    showToast(added ? 'Ditambahkan ke favorit' : 'Dihapus dari favorit');
  });

  // State daftar chapter
  const state = { lang: 'id', offset: 0, limit: CHAPTER_PAGE_SIZE };
  let chapterRequest = 0;
  const chaptersArea = $('#chapters-area');

  const loadChapters = async () => {
    const requestId = ++chapterRequest;
    chaptersArea.innerHTML = loadingHtml('Memuat chapter...');
    try {
      const data = await apiGet(`/manga/${encodeURIComponent(manga.id)}/feed`, feedParams(state.lang, state.limit, state.offset));
      if (requestId !== chapterRequest || token !== viewToken) return;
      chaptersArea.innerHTML = chaptersHtml(data, state);
    } catch (err) {
      if (requestId !== chapterRequest || token !== viewToken) return;
      chaptersArea.innerHTML = errorHtml(err.message);
    }
  };

  // Delegasi klik: tombol halaman & tombol "Coba lagi"
  chaptersArea.addEventListener('click', (event) => {
    const retryBtn = event.target.closest('.retry-btn');
    if (retryBtn) {
      loadChapters();
      return;
    }
    const pageBtn = event.target.closest('[data-page-dir]');
    if (!pageBtn || pageBtn.disabled) return;
    const direction = Number(pageBtn.dataset.pageDir);
    state.offset = Math.max(0, state.offset + direction * state.limit);
    loadChapters();
    const heading = $('#chapters-heading');
    if (heading) heading.scrollIntoView({ block: 'start', behavior: 'smooth' });
  });

  // Ganti bahasa chapter (id / en)
  app.querySelectorAll('.lang-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const language = btn.dataset.lang;
      if (language === state.lang) return;
      state.lang = language;
      state.offset = 0;
      app.querySelectorAll('.lang-btn').forEach((other) => {
        const active = other.dataset.lang === language;
        other.classList.toggle('active', active);
        other.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      loadChapters();
    });
  });

  loadChapters();
}

// =====================================================================
// HALAMAN PEMBACA (#/read/ID)
// =====================================================================
async function renderReader(chapterId, token) {
  app.innerHTML = `<div class="container">${loadingHtml('Memuat chapter...')}</div>`;

  let chapter;
  try {
    const data = await apiGet(`/chapter/${encodeURIComponent(chapterId)}`, {
      'includes[]': ['manga', 'scanlation_group']
    });
    chapter = data.data;
  } catch (err) {
    if (token !== viewToken) return;
    app.innerHTML = `<div class="container">
      <a class="back-link" href="#/search">← Kembali</a>
      ${errorHtml(err.message)}
    </div>`;
    const retryBtn = $('.retry-btn');
    if (retryBtn) retryBtn.addEventListener('click', () => {
      if (token === viewToken) renderReader(chapterId, token);
    });
    return;
  }

  if (token !== viewToken) return;

  const attrs = chapter.attributes || {};
  const mangaRel = (chapter.relationships || []).find((r) => r.type === 'manga');
  const mangaId = mangaRel ? mangaRel.id : '';
  const mangaTitle = mangaRel && mangaRel.attributes ? (pickText(mangaRel.attributes.title) || 'Manga') : 'Manga';
  const groups = getGroupNames(chapter);
  const creditText = groups.length ? groups.join(', ') : 'Tidak dicantumkan';
  const label = chapterNumberLabel(chapter);
  const chapterTitle = attrs.title ? String(attrs.title) : '';
  const language = attrs.translatedLanguage || '';
  const externalUrl = safeExternalUrl(attrs.externalUrl);
  const pageCount = typeof attrs.pages === 'number' ? attrs.pages : 0;
  const isExternalOnly = !!externalUrl && pageCount === 0;
  const currentChapterId = chapter.id || chapterId;

  // Simpan ke riwayat baca
  saveHistoryEntry({
    chapterId: currentChapterId,
    mangaId,
    mangaTitle,
    chapterLabel: label,
    chapterTitle,
    language,
    group: groups.join(', '),
    updatedAt: Date.now()
  });

  const qualityBtnHtml = isExternalOnly
    ? ''
    : '<button type="button" id="quality-toggle" class="btn btn-small toggle-btn" aria-pressed="false" title="Ganti kualitas gambar">Kualitas penuh</button>';

  app.innerHTML = `<div class="reader-view">
    <div class="reader-toolbar">
      <div class="reader-toolbar-inner">
        <a class="icon-btn" href="${mangaId ? '#/manga/' + encodeURIComponent(mangaId) : '#/search'}" aria-label="Kembali ke detail manga" title="Kembali ke detail">←</a>
        <div class="reader-heading">
          <strong>${esc(label)}</strong>
          <span>${esc(mangaTitle)}</span>
        </div>
        ${qualityBtnHtml}
      </div>
    </div>
    <div class="reader-wrap">
      <div class="reader-info">
        <h1>${esc(label)}${chapterTitle ? ' — ' + esc(chapterTitle) : ''}</h1>
        <p class="reader-credit">Kredit scanlation: <strong>${esc(creditText)}</strong></p>
        <p class="muted small">Bahasa: ${esc(languageLabel(language))}${isExternalOnly ? '' : ' • <span id="quality-label">Kualitas: Hemat data</span>'}</p>
      </div>
      <div id="reader-content">${loadingHtml(isExternalOnly ? 'Menyiapkan tautan...' : 'Memuat halaman...')}</div>
      <nav class="reader-nav" id="reader-nav" aria-label="Navigasi chapter">
        <button type="button" class="btn nav-btn" disabled>← Bab sebelumnya</button>
        <button type="button" class="btn nav-btn" disabled>Bab berikutnya →</button>
      </nav>
    </div>
  </div>`;

  const contentEl = $('#reader-content');
  const navEl = $('#reader-nav');

  // Navigasi bab sebelumnya / berikutnya
  navEl.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-chapter-id]');
    if (!btn || btn.disabled) return;
    window.location.hash = '#/read/' + encodeURIComponent(btn.dataset.chapterId);
  });

  const renderNav = (prev, next) => {
    const prevBtn = prev
      ? `<button type="button" class="btn nav-btn" data-chapter-id="${esc(prev.id)}" title="Bab sebelumnya">← ${esc(chapterShortLabel(prev))}</button>`
      : '<button type="button" class="btn nav-btn" disabled>← Bab sebelumnya</button>';
    const nextBtn = next
      ? `<button type="button" class="btn nav-btn" data-chapter-id="${esc(next.id)}" title="Bab berikutnya">${esc(chapterShortLabel(next))} →</button>`
      : '<button type="button" class="btn nav-btn" disabled>Bab berikutnya →</button>';
    navEl.innerHTML = prevBtn + nextBtn;
  };

  if (mangaId && language) {
    findNeighbors(mangaId, language, currentChapterId)
      .then(({ prev, next }) => {
        if (token === viewToken) renderNav(prev, next);
      })
      .catch(() => {
        // Biarkan tombol nonaktif jika pencarian tetangga gagal
      });
  }

  // Chapter eksternal saja (tanpa gambar): tampilkan tombol ke sumber resmi
  if (isExternalOnly) {
    contentEl.innerHTML = externalCardHtml(externalUrl, creditText);
    return;
  }

  // Ambil daftar gambar dari MangaDex@Home
  let atHome;
  try {
    atHome = await apiGet(`/at-home/server/${encodeURIComponent(currentChapterId)}`);
  } catch (err) {
    if (token !== viewToken) return;
    const fallbackLink = externalUrl
      ? `<p><a class="btn btn-primary" href="${esc(externalUrl)}" target="_blank" rel="noopener noreferrer">Buka di sumber resmi</a></p>`
      : '';
    contentEl.innerHTML = `<div class="state state-error">
      <p><strong>Gagal memuat halaman chapter.</strong></p>
      <p>${esc(err.message)}</p>
      ${fallbackLink}
      <button type="button" class="btn" id="retry-reader">Coba lagi</button>
    </div>`;
    const retryBtn = $('#retry-reader', contentEl);
    if (retryBtn) retryBtn.addEventListener('click', () => {
      if (token === viewToken) renderReader(chapterId, token);
    });
    return;
  }

  if (token !== viewToken) return;

  const baseUrl = String(atHome.baseUrl || '').replace(/\/+$/, '');
  const chapterHash = (atHome.chapter && atHome.chapter.hash) || '';
  const saverFiles = (atHome.chapter && atHome.chapter.dataSaver) || [];
  const fullFiles = (atHome.chapter && atHome.chapter.data) || [];

  if (!baseUrl || !chapterHash || (!saverFiles.length && !fullFiles.length)) {
    contentEl.innerHTML = externalUrl
      ? externalCardHtml(externalUrl, creditText)
      : emptyState('Chapter ini tidak memiliki halaman gambar.');
    return;
  }

  let currentQuality = getQuality();

  const filesFor = (quality) => {
    if (quality === 'full') return fullFiles.length ? fullFiles : saverFiles;
    return saverFiles.length ? saverFiles : fullFiles;
  };

  // Bangun URL gambar: data-saver (default) atau data (kualitas penuh)
  const pageUrl = (index, quality) => {
    const files = filesFor(quality);
    const file = files[index];
    if (!file) return '';
    const folder = quality === 'full' && fullFiles.length ? 'data' : 'data-saver';
    return `${baseUrl}/${folder}/${chapterHash}/${encodeURIComponent(file)}`;
  };

  const externalNote = externalUrl
    ? `<div class="external-note"><a class="btn btn-small" href="${esc(externalUrl)}" target="_blank" rel="noopener noreferrer">Buka di sumber resmi</a></div>`
    : '';
  contentEl.innerHTML = `${externalNote}<div class="reader-pages" id="reader-pages"></div>`;
  const pagesEl = $('#reader-pages', contentEl);
  const qualityBtn = $('#quality-toggle');
  const qualityLabel = $('#quality-label');

  // --- Laporan MangaDex@Home (best effort, error diabaikan) ---
  function reportImage(url, success, startedAt) {
    if (!REPORT_ENABLED || !url) return;

    // Menurut dokumentasi, hanya laporkan gambar dari server @Home
    // (base URL yang bukan *.mangadex.org)
    try {
      const host = new URL(url).hostname;
      if (host === 'mangadex.org' || host.endsWith('.mangadex.org')) return;
    } catch (_) {
      return;
    }

    let bytes = 0;
    let duration = 0;
    const cached = false; // <img> tidak bisa membaca header X-Cache

    try {
      const entries = performance.getEntriesByName(url);
      const entry = entries[entries.length - 1];
      if (entry) {
        if (success) bytes = Math.round(entry.encodedBodySize || entry.transferSize || 0);
        duration = Math.round(entry.duration || 0);
      }
    } catch (_) {
      // abaikan
    }

    if (!duration && Number.isFinite(startedAt)) {
      duration = Math.max(0, Math.round(performance.now() - startedAt));
    }

    try {
      fetch(REPORT_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, success, bytes, duration, cached }),
        keepalive: true
      }).catch(() => {});
    } catch (_) {
      // abaikan
    }
  }

  // --- Elemen gambar halaman ---
  const totalPages = Math.max(saverFiles.length, fullFiles.length);
  const imgEls = [];

  function clearPageError(img) {
    const figure = img.parentElement;
    if (figure) {
      const oldError = figure.querySelector('.page-error');
      if (oldError) oldError.remove();
    }
    img.classList.remove('is-failed');
  }

  function showPageError(img, index) {
    img.classList.add('is-failed');
    const figure = img.parentElement;
    if (!figure || figure.querySelector('.page-error')) return;
    const box = document.createElement('div');
    box.className = 'page-error';
    const line1 = document.createElement('span');
    line1.textContent = `Halaman ${index + 1} gagal dimuat.`;
    const line2 = document.createElement('span');
    line2.className = 'small';
    line2.textContent = 'Coba ganti kualitas atau muat ulang halaman.';
    box.appendChild(line1);
    box.appendChild(line2);
    figure.appendChild(box);
  }

  function onPageLoad(img) {
    const url = img.dataset.url || '';
    clearPageError(img);
    reportImage(url, true, Number(img.dataset.startedAt) || undefined);
  }

  function onPageError(img, index) {
    if (!img.getAttribute('src')) return;
    const url = img.dataset.url || '';
    showPageError(img, index);
    reportImage(url, false, Number(img.dataset.startedAt) || undefined);
  }

  function setPageSrc(img, index) {
    const url = pageUrl(index, currentQuality);
    clearPageError(img);
    if (!url) {
      img.removeAttribute('src');
      img.dataset.url = '';
      showPageError(img, index);
      return;
    }
    img.dataset.url = url;
    img.dataset.startedAt = String(performance.now());
    img.src = url; // memicu event load/error
  }

  for (let index = 0; index < totalPages; index++) {
    const figure = document.createElement('figure');
    figure.className = 'page-figure';
    figure.dataset.index = String(index);

    const img = document.createElement('img');
    img.className = 'page-img';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.alt = `Halaman ${index + 1}`;
    img.addEventListener('load', () => onPageLoad(img));
    img.addEventListener('error', () => onPageError(img, index));

    figure.appendChild(img);
    pagesEl.appendChild(figure);
    imgEls.push(img);
  }

  function applyQualityUi() {
    const isFull = currentQuality === 'full';
    if (qualityBtn) {
      qualityBtn.setAttribute('aria-pressed', isFull ? 'true' : 'false');
      qualityBtn.classList.toggle('is-active', isFull);
    }
    if (qualityLabel) {
      qualityLabel.textContent = 'Kualitas: ' + (isFull ? 'Penuh' : 'Hemat data');
    }
  }

  // Pasang src awal (data-saver by default)
  imgEls.forEach((img, index) => setPageSrc(img, index));
  applyQualityUi();

  // Toggle kualitas: hemat data <-> kualitas penuh
  if (qualityBtn) {
    qualityBtn.addEventListener('click', () => {
      currentQuality = currentQuality === 'full' ? 'saver' : 'full';
      setQuality(currentQuality);
      applyQualityUi();
      imgEls.forEach((img, index) => setPageSrc(img, index));
      showToast(currentQuality === 'full' ? 'Kualitas penuh aktif' : 'Mode hemat data aktif');
    });
  }

  // --- Simpan & pulihkan posisi terakhir dibaca ---
  const toolbar = $('.reader-toolbar');
  let positionTimer = null;
  let lastSavedKey = '';

  function computePosition() {
    const figures = pagesEl.querySelectorAll('.page-figure');
    if (!figures.length) return null;
    const toolbarHeight = toolbar ? toolbar.getBoundingClientRect().height : 0;
    const line = toolbarHeight + Math.max(120, window.innerHeight * 0.3);
    let current = 0;
    for (let i = 0; i < figures.length; i++) {
      const rect = figures[i].getBoundingClientRect();
      if (rect.bottom > line) {
        current = i;
        break;
      }
      current = i;
    }
    const rect = figures[current].getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (line - rect.top) / Math.max(rect.height, 1)));
    return { page: current, fraction };
  }

  function savePositionNow() {
    clearTimeout(positionTimer);
    positionTimer = null;
    const pos = computePosition();
    if (!pos) return;
    const key = pos.page + ':' + Math.round(pos.fraction * 100);
    if (key === lastSavedKey) return;
    lastSavedKey = key;
    savePosition(currentChapterId, pos.page, pos.fraction);
  }

  function scheduleSavePosition() {
    if (positionTimer) return;
    positionTimer = setTimeout(savePositionNow, 300);
  }

  const onPageHide = () => savePositionNow();
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') savePositionNow();
  };

  window.addEventListener('scroll', scheduleSavePosition, { passive: true });
  window.addEventListener('pagehide', onPageHide);
  document.addEventListener('visibilitychange', onVisibilityChange);

  addCleanup(() => {
    clearTimeout(positionTimer);
    savePositionNow();
    window.removeEventListener('scroll', scheduleSavePosition);
    window.removeEventListener('pagehide', onPageHide);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  });

  // Pulihkan posisi terakhir (jika chapter ini pernah dibaca)
  const saved = getPosition(currentChapterId);
  if (saved) {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (token !== viewToken) return;
        const figures = pagesEl.querySelectorAll('.page-figure');
        if (!figures.length) return;
        const index = Math.min(Math.max(0, saved.page), figures.length - 1);
        const target = figures[index];
        const rect = target.getBoundingClientRect();
        const toolbarHeight = toolbar ? toolbar.getBoundingClientRect().height : 0;
        const line = toolbarHeight + Math.max(120, window.innerHeight * 0.3);
        const fraction = Math.min(1, Math.max(0, Number(saved.fraction) || 0));
        const targetY = window.scrollY + rect.top + fraction * rect.height - line;
        window.scrollTo(0, Math.max(0, targetY));
      });
    });
  }
}

// =====================================================================
// SERVICE WORKER (PWA)
// =====================================================================
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch((err) => {
      console.warn('Service worker gagal didaftarkan:', err);
    });
  });
}

// =====================================================================
// MULAI APLIKASI
// =====================================================================
function init() {
  // Pastikan hash awal selalu #/search supaya routing konsisten
  if (!window.location.hash || window.location.hash === '#' || window.location.hash === '#/') {
    history.replaceState(null, '', '#/search');
  }
  window.addEventListener('hashchange', handleRoute);
  handleRoute();
  registerServiceWorker();
}

init();

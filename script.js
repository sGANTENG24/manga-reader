// =====================================================================
// MANGA READER — script.js
// Aplikasi baca manga statis (vanilla JS) dengan data dari BacaKomik.
// Semua teks UI berbahasa Indonesia.
// =====================================================================

// =====================================================================
// KONFIGURASI API
// =====================================================================
// Endpoint REST BacaKomik. Server mengizinkan CORS dari browser, jadi
// aplikasi statis bisa mengambil data langsung tanpa proxy.
const API_BASE = 'https://bacakomik.cx/wp-json';
const SITE_URL = 'https://bacakomik.cx/';

// Pengaturan pencarian & daftar chapter
const SEARCH_DEFAULT = 'Crows';
const CHAPTER_PAGE_SIZE = 10;

// Kunci penyimpanan localStorage
const STORAGE_KEYS = {
  favorites: 'mangareader:bacakomik:favorites',
  history: 'mangareader:bacakomik:history',
  positions: 'mangareader:bacakomik:positions',
  chapterManga: 'mangareader:bacakomik:chapter-manga'
};

// Label status manga dalam bahasa Indonesia
const STATUS_LABEL = {
  ongoing: 'Berjalan',
  completed: 'Tamat',
  hiatus: 'Hiatus',
  cancelled: 'Dibatalkan'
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

// Samakan status dari BacaKomik ("Completed", "Ongoing", dst.)
function normalizeStatus(status) {
  const value = String(status == null ? '' : status).trim().toLowerCase();
  if (!value) return '';
  if (value === 'completed' || value === 'complete' || value === 'tamat' || value === 'end') return 'completed';
  if (value === 'ongoing' || value === 'berjalan') return 'ongoing';
  if (value === 'hiatus') return 'hiatus';
  if (value === 'cancelled' || value === 'canceled' || value === 'dibatalkan') return 'cancelled';
  return value;
}

function statusLabel(status) {
  const key = normalizeStatus(status);
  return STATUS_LABEL[key] || (status ? String(status) : 'Tidak diketahui');
}

function statusClass(status) {
  const key = normalizeStatus(status);
  return Object.prototype.hasOwnProperty.call(STATUS_LABEL, key)
    ? 'status-' + key
    : 'status-unknown';
}

// Ambil parameter query dari URL BacaKomik (mis. id=1965)
function parseIdFromUrl(rawUrl, key = 'id') {
  if (!rawUrl) return '';
  try {
    const url = new URL(String(rawUrl), SITE_URL);
    return url.searchParams.get(key) || '';
  } catch (_) {
    return '';
  }
}

// URL chapter BacaKomik berbentuk:
// https://omikc4st.site/?page=chapter&manga_id=1965&id=1967
function parseChapterLink(rawUrl) {
  if (!rawUrl) return null;
  try {
    const url = new URL(String(rawUrl), SITE_URL);
    const id = url.searchParams.get('id');
    if (!id) return null;
    return {
      id,
      mangaId: url.searchParams.get('manga_id') || ''
    };
  } catch (_) {
    return null;
  }
}

function genreNames(genres) {
  if (!Array.isArray(genres)) return [];
  const names = [];
  for (const genre of genres) {
    const name = typeof genre === 'string' ? genre : (genre && genre.name);
    if (name && String(name).trim()) names.push(String(name).trim());
  }
  return names;
}

function yearNames(years) {
  if (!Array.isArray(years)) return [];
  const names = [];
  for (const year of years) {
    const name = typeof year === 'string' ? year : (year && year.name);
    if (name && String(name).trim()) names.push(String(name).trim());
  }
  return names;
}

// Normalisasi hasil pencarian BacaKomik menjadi bentuk yang dipakai UI
function normalizeSearchManga(item) {
  if (!item || typeof item !== 'object') return null;
  const id = parseIdFromUrl(item.url, 'id');
  if (!id) return null;
  return {
    id,
    title: String(item.title || 'Tanpa judul').trim(),
    cover: item.img || '',
    coverSmall: item.img || '',
    type: item.type || '',
    status: '',
    score: item.score == null ? '' : String(item.score),
    genres: genreNames(item.genre),
    years: [],
    author: '',
    artist: '',
    synopsis: '',
    latestChapter: item.chapter == null ? '' : String(item.chapter).trim(),
    chapters: []
  };
}

// Normalisasi detail manga BacaKomik
function normalizeMangaDetail(raw, id) {
  const chapters = [];
  if (Array.isArray(raw.data)) {
    for (const chapter of raw.data) {
      if (!chapter || typeof chapter !== 'object') continue;
      const chapterId = parseIdFromUrl(chapter.url, 'id');
      if (!chapterId) continue;
      chapters.push({
        id: chapterId,
        number: chapter.chapter == null ? '' : String(chapter.chapter).trim()
      });
    }
  }
  return {
    id: String(id || ''),
    title: String(raw.title || 'Tanpa judul').trim(),
    cover: raw.cover || raw.img || '',
    coverSmall: raw.img || raw.cover || '',
    type: raw.type || '',
    status: normalizeStatus(raw.status),
    statusRaw: raw.status || '',
    score: raw.score == null ? '' : String(raw.score),
    author: raw.author ? String(raw.author).trim() : '',
    artist: raw.artist ? String(raw.artist).trim() : '',
    genres: genreNames(raw.genre),
    years: yearNames(raw.years),
    synopsis: raw.synopsis ? String(raw.synopsis).trim() : '',
    chapters
  };
}

// Judul manga dari judul chapter, mis. "Crows Chapter 1" -> "Crows"
function deriveMangaTitle(chapterTitle) {
  const title = String(chapterTitle || '').trim();
  if (!title) return '';
  const stripped = title
    .replace(/\s+chapter\s+.*$/i, '')
    .replace(/\s+ch\.?\s*\d.*$/i, '')
    .trim();
  return stripped || title;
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
    title: manga.title,
    cover: manga.coverSmall || manga.cover,
    status: manga.status || '',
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

// Petakan chapterId -> mangaId supaya rute #/read/ID tetap bisa kembali
// ke detail manga walau chapter tidak punya tautan prev/next.
function getChapterMangaId(chapterId) {
  const map = readStore(STORAGE_KEYS.chapterManga, {});
  if (!map || typeof map !== 'object' || Array.isArray(map)) return '';
  return map[chapterId] ? String(map[chapterId]) : '';
}

function saveChapterMangaId(chapterId, mangaId) {
  if (!chapterId || !mangaId) return;
  const stored = readStore(STORAGE_KEYS.chapterManga, {});
  const map = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  const key = String(chapterId);
  const value = String(mangaId);
  if (map[key] === value) return;
  map[key] = value;
  const keys = Object.keys(map);
  if (keys.length > 500) keys.slice(0, keys.length - 400).forEach((oldKey) => delete map[oldKey]);
  writeStore(STORAGE_KEYS.chapterManga, map);
}

// =====================================================================
// AKSES API BACAKOMIK
// =====================================================================
function buildApiUrl(path, params) {
  const url = new URL(API_BASE + path);
  if (params) {
    for (const key of Object.keys(params)) {
      const value = params[key];
      if (value === undefined || value === null) continue;
      url.searchParams.set(key, String(value));
    }
  }
  // Cache server BacaKomik bisa menyajikan respons tanpa header CORS.
  // Parameter unik memaksa permintaan baru yang melewati PHP dan mendapat CORS.
  url.searchParams.set('_', Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
  return url.toString();
}

// Ubah respons fetch menjadi JSON; beri pesan error yang jelas
async function parseApiResponse(res) {
  const text = await res.text();
  const trimmed = text.trim();
  let data = null;
  if (trimmed) {
    try {
      data = JSON.parse(trimmed);
    } catch (_) {
      data = null;
    }
  }
  if (data === null) {
    if (!res.ok) {
      throw new Error(`BacaKomik: HTTP ${res.status}`);
    }
    // BacaKomik mengembalikan body kosong untuk ID manga/chapter yang tidak ada.
    if (!trimmed) return null;
    throw new Error(`Respons BacaKomik tidak valid (HTTP ${res.status}).`);
  }
  if (!res.ok) {
    const detail = (data && (data.message || data.code)) || `HTTP ${res.status}`;
    throw new Error('BacaKomik: ' + detail);
  }
  if (data && typeof data === 'object' && !Array.isArray(data) && data.code && data.message) {
    throw new Error('BacaKomik: ' + data.message);
  }
  return data;
}

async function apiGet(path, params) {
  const res = await fetch(buildApiUrl(path, params), {
    headers: { Accept: 'application/json' },
    cache: 'no-store'
  });
  return parseApiResponse(res);
}

async function searchBacaKomik(query) {
  const data = await apiGet('/apk/search', { s: query });
  if (!Array.isArray(data)) return [];
  return data.map(normalizeSearchManga).filter(Boolean);
}

async function fetchMangaDetail(mangaId) {
  const data = await apiGet(`/apk/manga/${encodeURIComponent(mangaId)}`);
  const raw = Array.isArray(data) ? data[0] : data;
  if (!raw || typeof raw !== 'object' || !raw.title) {
    throw new Error('Manga tidak ditemukan di BacaKomik.');
  }
  return normalizeMangaDetail(raw, mangaId);
}

// Ambil URL gambar halaman dari konten HTML postingan chapter (cadangan).
function extractPostImages(html) {
  if (!html) return [];
  const doc = new DOMParser().parseFromString(String(html), 'text/html');
  const urls = [];
  const seen = new Set();
  for (const img of doc.querySelectorAll('img')) {
    let src = '';
    for (const attr of ['src', 'data-src', 'data-lazy-src']) {
      const value = (img.getAttribute(attr) || '').trim();
      if (/^https?:\/\//i.test(value)) {
        src = value;
        break;
      }
    }
    if (!src || seen.has(src)) continue;
    seen.add(src);
    urls.push(src);
  }
  return urls;
}

// Sebagian chapter lama di BacaKomik masih memakai URL gambar cdn.statically.io
// yang endpoint /img/-nya sudah dinonaktifkan (403). Ambil daftar gambar
// alternatif dari REST WordPress postingan chapter tersebut.
async function fetchChapterFallbackImages(chapterId) {
  try {
    const post = await apiGet(`/wp/v2/posts/${encodeURIComponent(chapterId)}`);
    if (!post || typeof post !== 'object') return [];
    const content = post.content && (post.content.rendered || post.content);
    return extractPostImages(typeof content === 'string' ? content : '');
  } catch (_) {
    return [];
  }
}

function chapterImagesNeedFallback(images) {
  if (!Array.isArray(images) || !images.length) return true;
  return images.some((url) => {
    try {
      const host = new URL(String(url)).hostname;
      return host === 'cdn.statically.io' || host === 'gaimgame.pics';
    } catch (_) {
      return false;
    }
  });
}

// Server gambar chapter BacaKomik menolak permintaan lintas situs
// (header Sec-Fetch-Site: cross-site), jadi URL gambar diteruskan lewat
// WordPress.com Photon (i0.wp.com) yang juga dipakai BacaKomik untuk sampul.
// Beberapa CDN (komikcdn.me / cdn.statically.io) sudah bisa diakses langsung
// dan justru gagal jika dilewatkan Photon.
function chapterImageUrl(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!url) return '';
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) return url;
    const host = parsed.hostname;
    if (host === 'i0.wp.com' || host === 'i2.wp.com') return url;
    if (host === 'bacakomik.cx' || host.endsWith('.wp.com')) return url;
    if (host === 'komikcdn.me' || host === 'cdn.statically.io') return url;
    return `https://i0.wp.com/${parsed.host}${parsed.pathname}${parsed.search}`;
  } catch (_) {
    return url;
  }
}

async function fetchChapter(chapterId, mangaId) {
  // Parameter manga_id tidak wajib untuk endpoint chapter; isi 0 jika belum tahu.
  const ownerId = mangaId ? encodeURIComponent(mangaId) : '0';
  const data = await apiGet(`/apk/manga/${ownerId}/${encodeURIComponent(chapterId)}`);
  if (!data || typeof data !== 'object' || !Array.isArray(data.image)) {
    throw new Error('Chapter tidak ditemukan di BacaKomik.');
  }
  if (chapterImagesNeedFallback(data.image)) {
    const fallbackImages = await fetchChapterFallbackImages(chapterId);
    if (fallbackImages.length) data.image = fallbackImages;
  }
  return data;
}

// =====================================================================
// TEMPLATE KECIL (HTML)
// =====================================================================

// Gambar sampul dengan placeholder jika URL kosong.
// referrerpolicy="no-referrer" menjaga privasi dan menghindari hotlink.
function coverHtml(url, alt, className, options = {}) {
  if (!url) {
    return `<div class="img-fallback ${className}" role="img" aria-label="${esc(alt)}">Sampul tidak tersedia</div>`;
  }
  const loading = options.eager ? 'eager' : 'lazy';
  return `<img class="${className}" src="${esc(url)}" alt="${esc(alt)}" loading="${loading}" decoding="async" referrerpolicy="no-referrer" data-fallback="cover">`;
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
  const title = manga.title;
  const cover = manga.coverSmall || manga.cover;
  const isFav = favorites && favorites[manga.id];
  const badgeText = manga.type || statusLabel(manga.status);
  const badgeClass = manga.type ? 'status-unknown' : statusClass(manga.status);
  const metaParts = [];
  if (manga.latestChapter) metaParts.push(`${manga.latestChapter} bab`);
  if (manga.score) metaParts.push(`★ ${manga.score}`);
  const meta = metaParts.join(' • ');
  return `<a class="manga-card" href="#/manga/${encodeURIComponent(manga.id)}">
    <div class="card-cover-wrap">
      ${coverHtml(cover, 'Sampul ' + title, 'card-cover')}
      ${isFav ? '<span class="fav-mark" title="Favorit" aria-label="Favorit">★</span>' : ''}
    </div>
    <div class="card-body">
      <h3 class="card-title">${esc(title)}</h3>
      <div class="card-meta">
        ${badgeText ? `<span class="status-badge ${badgeClass}">${esc(badgeText)}</span>` : ''}
        ${meta ? `<span class="muted small">${esc(meta)}</span>` : ''}
      </div>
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

  resultsArea.addEventListener('click', (event) => {
    const retryBtn = event.target.closest('.retry-btn');
    if (retryBtn) searchManga(currentQuery, token);
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const query = input.value.trim();
    if (!query) {
      resultsArea.innerHTML = emptyState('Masukkan judul manga yang ingin dicari.');
      $('#results-count').textContent = '';
      return;
    }
    currentQuery = query;
    input.blur();
    searchManga(currentQuery, token);
  });

  searchManga(currentQuery, token);
}

async function searchManga(query, token) {
  const area = $('#results-area');
  const countEl = $('#results-count');
  if (!area || !countEl) return;

  const requestId = ++searchRequestId;
  area.innerHTML = loadingHtml('Mencari manga...');
  countEl.textContent = '';

  try {
    const items = await searchBacaKomik(query);

    if (requestId !== searchRequestId || token !== viewToken) return;

    const favorites = getFavorites();
    const cards = items.map((manga) => mangaCardHtml(manga, favorites)).join('');

    area.innerHTML = items.length
      ? `<div class="manga-grid" id="manga-grid">${cards}</div>`
      : emptyState('Manga tidak ditemukan. Coba kata kunci lain.');
    countEl.textContent = items.length ? `${items.length} judul` : '';
  } catch (err) {
    if (requestId !== searchRequestId || token !== viewToken) return;
    area.innerHTML = errorHtml(err.message);
  }
}

// =====================================================================
// HALAMAN DETAIL (#/manga/ID)
// =====================================================================
function chaptersHtml(manga, state) {
  const all = manga.chapters || [];
  if (!all.length) return emptyState('Belum ada chapter untuk manga ini.');

  const total = all.length;
  const totalPages = Math.max(1, Math.ceil(total / state.limit));
  const page = Math.floor(state.offset / state.limit) + 1;
  const list = all.slice(state.offset, state.offset + state.limit);

  const items = list.map((chapter) => {
    const number = chapter.number || '';
    const shortLabel = number ? `Bab ${number}` : 'Chapter';
    const title = number ? `Chapter ${number}` : 'Chapter';
    return `<li>
      <a class="chapter-item" href="#/read/${encodeURIComponent(chapter.id)}" data-chapter-id="${esc(chapter.id)}" data-manga-id="${esc(manga.id)}">
        <span class="chapter-num">${esc(shortLabel)}</span>
        <span class="chapter-info">
          <span class="chapter-title">${esc(title)}</span>
          <span class="chapter-meta">Bahasa Indonesia</span>
        </span>
        <span class="chapter-arrow" aria-hidden="true">›</span>
      </a>
    </li>`;
  }).join('');

  const pagination = totalPages > 1 ? `<div class="pagination">
    <button type="button" class="btn btn-small" data-page-target="1" aria-label="Ke halaman pertama" ${page <= 1 ? 'disabled' : ''}>« Awal</button>
    <button type="button" class="btn btn-small" data-page-dir="-1" ${page <= 1 ? 'disabled' : ''}>← Sebelumnya</button>
    <span class="pagination-info">Halaman ${page} dari ${totalPages}</span>
    <button type="button" class="btn btn-small" data-page-dir="1" ${page >= totalPages ? 'disabled' : ''}>Berikutnya →</button>
    <button type="button" class="btn btn-small" data-page-target="${totalPages}" aria-label="Ke halaman terakhir" ${page >= totalPages ? 'disabled' : ''}>Akhir »</button>
  </div>` : '';

  return `<p class="muted small chapter-total">${total} chapter • Bahasa Indonesia</p>
    <ul class="chapter-list">${items}</ul>
    ${pagination}`;
}

async function renderDetail(mangaId, token) {
  app.innerHTML = `<div class="container">${loadingHtml('Memuat detail manga...')}</div>`;

  let manga;
  try {
    manga = await fetchMangaDetail(mangaId);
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

  const title = manga.title;
  const cover = manga.cover || manga.coverSmall;
  const description = manga.synopsis || 'Belum ada sinopsis.';
  const descriptionHtml = description
    .split(/\n+/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map((paragraph) => `<p>${esc(paragraph)}</p>`)
    .join('');
  const tags = manga.genres;
  const favorite = isFavorite(manga.id);

  const badges = [];
  if (manga.status) {
    badges.push(`<span class="status-badge ${statusClass(manga.status)}">${esc(statusLabel(manga.status))}</span>`);
  }
  if (manga.type) badges.push(`<span class="meta-pill">${esc(manga.type)}</span>`);
  if (manga.score) badges.push(`<span class="meta-pill">★ ${esc(manga.score)}</span>`);
  if (manga.years.length) badges.push(`<span class="meta-pill">${esc(manga.years[0])}</span>`);

  app.innerHTML = `<div class="container detail-view">
    <a class="back-link" href="#/search">← Kembali ke pencarian</a>
    <article class="detail-card">
      <div class="detail-hero">
        <div class="detail-cover-wrap">
          ${coverHtml(cover, 'Sampul ' + title, 'detail-cover', { eager: true })}
        </div>
        <div class="detail-info">
          <h1 class="detail-title">${esc(title)}</h1>
          <div class="badge-row">${badges.join('')}</div>
          ${manga.author ? `<p class="detail-people"><span>Penulis:</span> ${esc(manga.author)}</p>` : ''}
          ${manga.artist ? `<p class="detail-people"><span>Ilustrator:</span> ${esc(manga.artist)}</p>` : ''}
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
      </div>
      <div id="chapters-area"></div>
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

  // Daftar chapter (data sudah ikut di respons detail)
  const state = { offset: 0, limit: CHAPTER_PAGE_SIZE };
  const chaptersArea = $('#chapters-area');
  const totalPages = Math.max(1, Math.ceil((manga.chapters || []).length / state.limit));

  const renderChapters = () => {
    chaptersArea.innerHTML = chaptersHtml(manga, state);
  };

  chaptersArea.addEventListener('click', (event) => {
    const chapterLink = event.target.closest('.chapter-item');
    if (chapterLink) {
      saveChapterMangaId(chapterLink.dataset.chapterId, chapterLink.dataset.mangaId || manga.id);
      return;
    }
    const currentPage = Math.floor(state.offset / state.limit) + 1;
    let nextPage = null;

    const targetBtn = event.target.closest('[data-page-target]');
    if (targetBtn) {
      if (targetBtn.disabled) return;
      nextPage = Number(targetBtn.dataset.pageTarget);
    } else {
      const pageBtn = event.target.closest('[data-page-dir]');
      if (!pageBtn || pageBtn.disabled) return;
      const direction = Number(pageBtn.dataset.pageDir);
      nextPage = currentPage + direction;
    }

    if (!Number.isFinite(nextPage)) return;
    nextPage = Math.min(totalPages, Math.max(1, nextPage));
    if (nextPage === currentPage) return;
    state.offset = (nextPage - 1) * state.limit;
    renderChapters();
    const heading = $('#chapters-heading');
    if (heading) heading.scrollIntoView({ block: 'start', behavior: 'smooth' });
  });

  renderChapters();
}

// =====================================================================
// HALAMAN PEMBACA (#/read/ID)
// =====================================================================
async function renderReader(chapterId, token) {
  app.innerHTML = `<div class="container">${loadingHtml('Memuat chapter...')}</div>`;

  const knownMangaId = getChapterMangaId(chapterId);
  let chapter;
  try {
    chapter = await fetchChapter(chapterId, knownMangaId);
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

  const prevLink = parseChapterLink(chapter.prev);
  const nextLink = parseChapterLink(chapter.next);
  const mangaId = (prevLink && prevLink.mangaId) || (nextLink && nextLink.mangaId) || knownMangaId || '';
  const currentChapterId = String(chapterId);

  if (mangaId) {
    saveChapterMangaId(currentChapterId, mangaId);
    if (prevLink) saveChapterMangaId(prevLink.id, mangaId);
    if (nextLink) saveChapterMangaId(nextLink.id, mangaId);
  }

  const chapterNumber = chapter.chapter == null ? '' : String(chapter.chapter).trim();
  const label = chapterNumber ? `Bab ${chapterNumber}` : 'Chapter';
  const fullTitle = chapter.title ? String(chapter.title).trim() : '';
  const mangaTitle = deriveMangaTitle(fullTitle) || 'Manga';
  const images = Array.isArray(chapter.image)
    ? chapter.image.filter((url) => typeof url === 'string' && url.trim())
    : [];

  // Simpan ke riwayat baca
  saveHistoryEntry({
    chapterId: currentChapterId,
    mangaId,
    mangaTitle,
    chapterLabel: label,
    chapterTitle: fullTitle,
    language: 'id',
    group: 'BacaKomik',
    updatedAt: Date.now()
  });

  app.innerHTML = `<div class="reader-view">
    <div class="reader-toolbar">
      <div class="reader-toolbar-inner">
        <a class="icon-btn" href="${mangaId ? '#/manga/' + encodeURIComponent(mangaId) : '#/search'}" aria-label="Kembali ke detail manga" title="Kembali ke detail">←</a>
        <div class="reader-heading">
          <strong>${esc(label)}</strong>
          <span>${esc(mangaTitle)}</span>
        </div>
      </div>
    </div>
    <div class="reader-wrap">
      <div class="reader-info">
        <h1>${esc(fullTitle || label)}</h1>
        <p class="reader-credit">Sumber: <strong>BacaKomik</strong></p>
        <p class="muted small">Bahasa: Indonesia</p>
      </div>
      <div id="reader-content"></div>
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
    if (mangaId) saveChapterMangaId(btn.dataset.chapterId, mangaId);
    window.location.hash = '#/read/' + encodeURIComponent(btn.dataset.chapterId);
  });

  const renderNav = (prev, next) => {
    const prevBtn = prev
      ? `<button type="button" class="btn nav-btn" data-chapter-id="${esc(prev.id)}" title="Bab sebelumnya">← Bab sebelumnya</button>`
      : '<button type="button" class="btn nav-btn" disabled>← Bab sebelumnya</button>';
    const nextBtn = next
      ? `<button type="button" class="btn nav-btn" data-chapter-id="${esc(next.id)}" title="Bab berikutnya">Bab berikutnya →</button>`
      : '<button type="button" class="btn nav-btn" disabled>Bab berikutnya →</button>';
    navEl.innerHTML = prevBtn + nextBtn;
  };

  renderNav(prevLink, nextLink);

  if (!images.length) {
    contentEl.innerHTML = emptyState('Chapter ini tidak memiliki halaman gambar.');
    return;
  }

  contentEl.innerHTML = '<div class="reader-pages" id="reader-pages"></div>';
  const pagesEl = $('#reader-pages', contentEl);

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
    line2.textContent = 'Coba muat ulang halaman.';
    box.appendChild(line1);
    box.appendChild(line2);
    figure.appendChild(box);
  }

  function setPageSrc(img, index) {
    const url = images[index] || '';
    clearPageError(img);
    if (!url) {
      img.removeAttribute('src');
      img.dataset.url = '';
      showPageError(img, index);
      return;
    }
    img.dataset.url = url;
    img.src = chapterImageUrl(url);
  }

  const imgEls = [];
  for (let index = 0; index < images.length; index++) {
    const figure = document.createElement('figure');
    figure.className = 'page-figure';
    figure.dataset.index = String(index);

    const img = document.createElement('img');
    img.className = 'page-img';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.alt = `Halaman ${index + 1}`;
    // Jangan kirim Referer demi privasi dan kompatibilitas server gambar.
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('load', () => clearPageError(img));
    img.addEventListener('error', () => {
      if (!img.getAttribute('src')) return;
      showPageError(img, index);
    });

    figure.appendChild(img);
    pagesEl.appendChild(figure);
    imgEls.push(img);
  }

  imgEls.forEach((img, index) => setPageSrc(img, index));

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

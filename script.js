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

// Fitur terjemahan halaman (khusus chapter English):
// Worker proxy untuk terjemahan EN -> ID dan proxy gambar untuk OCR.
const TRANSLATE_URL = 'https://manga-proxy.anandasunilanandasunil.workers.dev/translate';
const IMAGE_PROXY_URL = 'https://manga-proxy.anandasunilanandasunil.workers.dev/img';

// Tesseract.js dimuat saat dibutuhkan saja (tidak otomatis saat halaman dibuka).
// Semua versi dikunci agar perilaku stabil.
const TESSERACT_VERSION = '7.0.0';
const TESSERACT_CORE_VERSION = '7.0.0';
const TESSERACT_LANG_VERSION = '1.0.0';
const TESSERACT_SCRIPT_URL = `https://cdn.jsdelivr.net/npm/tesseract.js@${TESSERACT_VERSION}/dist/tesseract.min.js`;
const TESSERACT_WORKER_URL = `https://cdn.jsdelivr.net/npm/tesseract.js@${TESSERACT_VERSION}/dist/worker.min.js`;
const TESSERACT_CORE_PATH = `https://cdn.jsdelivr.net/npm/tesseract.js-core@${TESSERACT_CORE_VERSION}`;
const TESSERACT_LANG_PATH = `https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng@${TESSERACT_LANG_VERSION}/4.0.0_best_int`;

// Batas OCR & terjemahan
const OCR_MAX_WIDTH = 1600;
const OCR_UPSCALE_BELOW = 1000;
const OCR_UPSCALE_MAX = 2;
const OCR_MIN_CONFIDENCE = 60;
// Pada mode SPARSE_TEXT, Tesseract sering memecah satu bubble menjadi beberapa
// blok per baris. Baris dengan confidence 30-59 tetap dipakai selama nanti
// bergabung dengan bubble yang confidence akhirnya >= 60.
const OCR_MIN_LINE_CONFIDENCE = 30;
// Padding kotak overlay (persen lebar/tinggi halaman) agar latar terjemahan
// menutup teks asli dan memberi ruang lebih untuk teks Indonesia yang panjang.
const OCR_BOX_PAD_X = 0.02;
const OCR_BOX_PAD_Y = 0.012;
const OCR_MIN_OVERLAY_FONT = 12;
const TRANSLATE_MAX_CHARS = 500;
const TRANSLATE_MAX_TEXTS = 40;

// Pengaturan pencarian & daftar chapter
const SEARCH_DEFAULT = 'Crows';
const SEARCH_LIMIT = 20;
const CHAPTER_PAGE_SIZE = 10;

// Kunci penyimpanan localStorage
const STORAGE_KEYS = {
  favorites: 'mangareader:favorites',
  history: 'mangareader:history',
  positions: 'mangareader:positions',
  quality: 'mangareader:quality',
  translations: 'mangareader:translations'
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
// TERJEMAHAN HALAMAN (OCR Tesseract.js + Worker terjemahan)
// =====================================================================

// Cache hasil terjemahan per chapterId + indeks halaman.
// Hanya menyimpan teks dan koordinat (persen), TIDAK pernah menyimpan gambar.
function getTranslationCache(chapterId, pageIndex) {
  const store = readStore(STORAGE_KEYS.translations, {});
  if (!store || typeof store !== 'object' || Array.isArray(store)) return null;
  const entry = store[`${chapterId}:${pageIndex}`];
  if (!entry || entry.v !== 2 || !Array.isArray(entry.blocks)) return null;
  const blocks = [];
  for (const block of entry.blocks) {
    if (!block || typeof block !== 'object') return null;
    const coordsOk = [block.x, block.y, block.w, block.h].every((n) => typeof n === 'number' && Number.isFinite(n));
    if (!coordsOk || typeof block.source !== 'string' || typeof block.translated !== 'string') return null;
    blocks.push({
      x: block.x,
      y: block.y,
      w: block.w,
      h: block.h,
      source: block.source,
      translated: block.translated
    });
  }
  return { blocks };
}

function saveTranslationCache(chapterId, pageIndex, blocks) {
  const raw = readStore(STORAGE_KEYS.translations, {});
  const store = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const cleanBlocks = blocks.map((block) => ({
    x: block.x,
    y: block.y,
    w: block.w,
    h: block.h,
    source: String(block.source || ''),
    translated: String(block.translated || '')
  }));
  store[`${chapterId}:${pageIndex}`] = {
    v: 2,
    blocks: cleanBlocks,
    updatedAt: Date.now()
  };
  // Batasi jumlah halaman tersimpan supaya localStorage tidak penuh
  const keys = Object.keys(store).sort((a, b) => {
    const timeA = store[a] && typeof store[a] === 'object' ? (store[a].updatedAt || 0) : 0;
    const timeB = store[b] && typeof store[b] === 'object' ? (store[b].updatedAt || 0) : 0;
    return timeB - timeA;
  });
  keys.slice(200).forEach((key) => delete store[key]);
  writeStore(STORAGE_KEYS.translations, store);
}

// Muat script Tesseract.js dari jsDelivr hanya saat tombol terjemahan diklik
let tesseractScriptPromise = null;
function loadTesseractScript() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  if (tesseractScriptPromise) return tesseractScriptPromise;

  tesseractScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = TESSERACT_SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      if (window.Tesseract) {
        resolve(window.Tesseract);
      } else {
        tesseractScriptPromise = null;
        script.remove();
        reject(new Error('Tesseract.js gagal dimuat.'));
      }
    };
    script.onerror = () => {
      tesseractScriptPromise = null;
      script.remove();
      reject(new Error('Gagal memuat Tesseract.js dari jsDelivr.'));
    };
    document.head.appendChild(script);
  });

  return tesseractScriptPromise;
}

// Ambil gambar halaman untuk OCR dengan crossOrigin="anonymous" (CORS didukung
// server @Home). Jika gagal, coba lewat proxy /img?u= milik Worker.
function loadImageForOcr(url) {
  const load = (src) => new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => {
      if (!img.naturalWidth || !img.naturalHeight) {
        reject(new Error('Ukuran gambar tidak valid.'));
        return;
      }
      resolve(img);
    };
    img.onerror = () => reject(new Error('Gambar gagal dimuat.'));
    img.src = src;
  });

  return load(url).catch(() => {
    const proxyUrl = `${IMAGE_PROXY_URL}?u=${encodeURIComponent(url)}`;
    return load(proxyUrl).catch(() => {
      throw new Error('Gambar halaman gagal dimuat untuk OCR.');
    });
  });
}

// Kirim semua teks satu halaman dalam SATU request POST /translate
async function translateTexts(texts) {
  const limited = texts.map((text) => String(text).slice(0, TRANSLATE_MAX_CHARS));
  const res = await fetch(TRANSLATE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ texts: limited })
  });

  const raw = await res.text();
  let data = null;
  try {
    data = JSON.parse(raw);
  } catch (_) {
    data = null;
  }

  if (!res.ok) {
    throw new Error(`Server terjemahan menolak permintaan (HTTP ${res.status}).`);
  }
  if (!data || !Array.isArray(data.translations)) {
    throw new Error('Respons terjemahan tidak valid.');
  }
  if (data.translations.length !== limited.length) {
    throw new Error('Jumlah terjemahan tidak sesuai dengan jumlah teks.');
  }

  const translations = data.translations.map((item) => (typeof item === 'string' ? item.trim() : ''));
  if (translations.some((item) => !item)) {
    throw new Error('Terjemahan kosong dari server.');
  }
  return translations;
}

// Ubah teks ALL-CAPS menjadi sentence case, rapikan spasi & tanda baca
function normalizeOcrText(text) {
  let result = String(text || '').replace(/\s+/g, ' ').trim();
  if (!result) return '';

  // Tesseract kadang membaca huruf I kapital sebagai tanda pipa "|".
  result = result.replace(/(^|\s)\|(?=\s|$)/g, '$1I');
  // "AS 1 RECALL" -> "AS I RECALL" (angka 1 sering tertukar dengan huruf I)
  result = result.replace(/\b(as)\s+1\b/gi, '$1 I');

  const upperCount = (result.match(/\p{Lu}/gu) || []).length;
  const lowerCount = (result.match(/\p{Ll}/gu) || []).length;
  // Teks ALL-CAPS (atau hampir seluruhnya kapital, mis. satu kata bocor huruf kecil)
  if (upperCount > 0 && lowerCount <= upperCount * 0.2) {
    result = result.toLowerCase();
    result = result.replace(/(^|[.!?]\s+)(\p{L})/gu, (match, prefix, letter) => prefix + letter.toUpperCase());
  }

  // Rapikan kata ganti "i" yang berdiri sendiri
  result = result.replace(/\bi\b/g, 'I');
  result = result.replace(/\bi('m|'ve|'ll|'d)\b/gi, (match, suffix) => `I${suffix.toLowerCase()}`);

  result = result.replace(/\s+([,.!?;:])/g, '$1');
  return result.trim();
}

// Deteksi blok yang isinya kebanyakan simbol / bukan huruf
function isMostlySymbols(text) {
  const compact = String(text || '').replace(/\s+/g, '');
  if (!compact) return true;
  const letters = (compact.match(/\p{L}/gu) || []).length;
  if (letters === 0) return true;
  const meaningful = (compact.match(/[\p{L}\p{N}]/gu) || []).length;
  return meaningful / compact.length < 0.5;
}

function clampNumber(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function roundCoord(value) {
  return Math.round(value * 100) / 100;
}

// Kumpulkan baris-baris OCR mentah yang layak dipertimbangkan.
// Pada mode SPARSE_TEXT, satu "block" Tesseract umumnya hanya satu baris;
// karena itu saringan confidence < 60 dilakukan lagi pada blok bubble akhir
// setelah baris-baris berdekatan digabung.
function collectOcrLines(data) {
  if (!data) return [];

  const lines = [];
  const rawBlocks = Array.isArray(data.blocks) ? data.blocks : [];
  rawBlocks.forEach((block) => {
    if (!block) return;
    const blockConfidence = typeof block.confidence === 'number' && Number.isFinite(block.confidence)
      ? block.confidence
      : null;
    if (blockConfidence !== null && blockConfidence < OCR_MIN_LINE_CONFIDENCE) return;

    const paragraphs = Array.isArray(block.paragraphs) && block.paragraphs.length
      ? block.paragraphs
      : [{ lines: block.lines || [], confidence: blockConfidence }];

    paragraphs.forEach((paragraph) => {
      const paraConfidence = paragraph && typeof paragraph.confidence === 'number' && Number.isFinite(paragraph.confidence)
        ? paragraph.confidence
        : blockConfidence;
      if (paraConfidence !== null && paraConfidence < OCR_MIN_LINE_CONFIDENCE) return;

      const paraLines = Array.isArray(paragraph && paragraph.lines) ? paragraph.lines : [];
      paraLines.forEach((line) => {
        const text = String((line && line.text) || '').replace(/\s+/g, ' ').trim();
        const bbox = line && line.bbox;
        if (!text || !bbox) return;
        if (![bbox.x0, bbox.y0, bbox.x1, bbox.y1].every((n) => typeof n === 'number' && Number.isFinite(n))) return;
        if (bbox.x1 <= bbox.x0 || bbox.y1 <= bbox.y0) return;
        const lineConfidence = typeof line.confidence === 'number' && Number.isFinite(line.confidence)
          ? line.confidence
          : (paraConfidence !== null ? paraConfidence : 0);
        if (lineConfidence < OCR_MIN_LINE_CONFIDENCE) return;
        // Saring noise per baris lebih dulu supaya tidak mengganggu penggabungan bubble
        if (isMostlySymbols(text)) return;
        // Efek suara Jepang yang terbaca sebagai awalan "\" biasanya noise OCR
        if (text.startsWith('\\')) return;
        const alnumCount = (text.match(/[\p{L}\p{N}]/gu) || []).length;
        if (alnumCount < 2) return;
        lines.push({
          text,
          confidence: lineConfidence,
          bbox: { x0: bbox.x0, y0: bbox.y0, x1: bbox.x1, y1: bbox.y1 }
        });
      });
    });
  });
  return lines;
}

// Cek apakah baris confidence rendah berada dalam satu kolom/bubble dengan
// baris lain yang lebih yakin; hanya baris seperti ini yang layak di-OCR ulang.
function hasConfidentNeighbor(line, lines) {
  const lb = line.bbox;
  const lh = Math.max(1, lb.y1 - lb.y0);
  for (const other of lines) {
    if (other === line || other.confidence < OCR_MIN_CONFIDENCE) continue;
    const ob = other.bbox;
    const oh = Math.max(1, ob.y1 - ob.y0);
    const vGap = lb.y0 >= ob.y1 ? lb.y0 - ob.y1 : (ob.y0 >= lb.y1 ? ob.y0 - lb.y1 : 0);
    if (vGap > Math.max(lh, oh) * 1.6) continue;
    const overlap = Math.min(lb.x1, ob.x1) - Math.max(lb.x0, ob.x0);
    const minWidth = Math.max(1, Math.min(lb.x1 - lb.x0, ob.x1 - ob.x0));
    const hGap = Math.max(lb.x0, ob.x0) - Math.min(lb.x1, ob.x1);
    if (overlap > minWidth * 0.15 || hGap <= Math.min(lh, oh) * 0.8) return true;
  }
  return false;
}

// OCR ulang baris yang confidence-nya agak rendah (mis. "WHAT" yang kehilangan
// apostrof-S) dengan crop yang diperbesar. Hanya mengganti jika hasil baru jelas
// lebih yakin dan masih berupa lanjutan teks yang sama.
async function refineOcrLinesWithCrops(worker, canvas, lines, isCancelled) {
  if (!worker || !canvas || !lines || !lines.length) return;
  const candidates = lines.filter((line) => line.confidence < OCR_MIN_CONFIDENCE && hasConfidentNeighbor(line, lines));
  if (!candidates.length) return;

  const Tesseract = window.Tesseract;
  const psm = Tesseract && Tesseract.PSM && Tesseract.PSM.SINGLE_LINE ? Tesseract.PSM.SINGLE_LINE : '7';
  const sparse = Tesseract && Tesseract.PSM && Tesseract.PSM.SPARSE_TEXT ? Tesseract.PSM.SPARSE_TEXT : '11';

  try {
    await worker.setParameters({
      tessedit_pageseg_mode: psm,
      preserve_interword_spaces: '1'
    });
  } catch (_) {
    return;
  }

  try {
    for (const line of candidates) {
      if (isCancelled && isCancelled()) break;
      const b = line.bbox;
      const lh = Math.max(1, b.y1 - b.y0);
      const padX = Math.max(12, lh * 0.6);
      const padY = Math.max(8, lh * 0.35);
      const sx = Math.max(0, Math.floor(b.x0 - padX));
      const sy = Math.max(0, Math.floor(b.y0 - padY));
      const sw = Math.min(canvas.width - sx, Math.ceil((b.x1 - b.x0) + padX * 2));
      const sh = Math.min(canvas.height - sy, Math.ceil((b.y1 - b.y0) + padY * 2));
      if (sw < 8 || sh < 8) continue;

      const crop = document.createElement('canvas');
      const up = Math.min(2, Math.max(1, OCR_MAX_WIDTH / Math.max(1, sw)));
      crop.width = Math.max(1, Math.round(sw * up));
      crop.height = Math.max(1, Math.round(sh * up));
      const cctx = crop.getContext('2d');
      if (!cctx) continue;
      cctx.imageSmoothingEnabled = true;
      cctx.imageSmoothingQuality = 'high';
      cctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, crop.width, crop.height);

      let res = null;
      try {
        res = await worker.recognize(crop, {}, { blocks: false, text: true });
      } catch (_) {
        continue;
      }
      const refinedText = String((res && res.data && res.data.text) || '').replace(/\s+/g, ' ').trim();
      const refinedConf = res && res.data && typeof res.data.confidence === 'number' && Number.isFinite(res.data.confidence)
        ? res.data.confidence
        : 0;
      if (!refinedText || refinedConf < OCR_MIN_CONFIDENCE || isMostlySymbols(refinedText)) continue;
      if ((refinedText.match(/[\p{L}\p{N}]/gu) || []).length < 2) continue;

      const oldText = line.text.trim();
      const oldUpper = oldText.toUpperCase();
      const newUpper = refinedText.toUpperCase();
      const isContinuation = newUpper.startsWith(oldUpper) || oldUpper.startsWith(newUpper);
      if (refinedText.length >= oldText.length && isContinuation && refinedConf > line.confidence + 10) {
        line.text = refinedText;
        line.confidence = refinedConf;
      }
    }
  } finally {
    try {
      await worker.setParameters({
        tessedit_pageseg_mode: sparse,
        preserve_interword_spaces: '1'
      });
    } catch (_) {
      // Abaikan; parameter akan diatur lagi saat worker dibuat
    }
  }
}

// Gabungkan baris-baris OCR yang berdekatan menjadi blok bubble, saring blok
// akhir dengan confidence < 60 atau yang kebanyakan simbol.
// Hasil koordinat dalam persen terhadap ukuran gambar/canvas.
function buildOcrBlocks(lines, canvasWidth, canvasHeight) {
  if (!Array.isArray(lines) || !lines.length || !canvasWidth || !canvasHeight) return [];

  // Urutkan dari atas ke bawah, lalu kiri ke kanan
  const sorted = lines.slice().sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
  const groups = [];

  for (const line of sorted) {
    const lb = line.bbox;
    const lh = Math.max(1, lb.y1 - lb.y0);
    let bestGroup = null;
    let bestGap = Infinity;

    for (const group of groups) {
      const gb = group.bbox;
      const gh = Math.max(1, gb.y1 - gb.y0);
      const avgLineHeight = group.heightSum / group.lines.length;
      const vGap = lb.y0 - gb.y1;
      // Pakai tinggi baris terkecil agar judul/teks besar tidak ikut menempel ke bubble lain
      const maxVGap = Math.min(lh, avgLineHeight) * 0.9;
      if (vGap < -Math.min(lh, gh) * 0.5 || vGap > maxVGap) continue;

      const overlap = Math.min(gb.x1, lb.x1) - Math.max(gb.x0, lb.x0);
      const minWidth = Math.max(1, Math.min(gb.x1 - gb.x0, lb.x1 - lb.x0));
      const hGap = Math.max(gb.x0, lb.x0) - Math.min(gb.x1, lb.x1);
      const sameColumn = overlap > minWidth * 0.2 || hGap <= Math.min(lh, avgLineHeight) * 0.7;
      if (!sameColumn) continue;

      if (vGap < bestGap) {
        bestGroup = group;
        bestGap = vGap;
      }
    }

    if (bestGroup) {
      bestGroup.lines.push(line);
      bestGroup.bbox = {
        x0: Math.min(bestGroup.bbox.x0, lb.x0),
        y0: Math.min(bestGroup.bbox.y0, lb.y0),
        x1: Math.max(bestGroup.bbox.x1, lb.x1),
        y1: Math.max(bestGroup.bbox.y1, lb.y1)
      };
      bestGroup.heightSum += lh;
    } else {
      groups.push({
        lines: [line],
        bbox: { x0: lb.x0, y0: lb.y0, x1: lb.x1, y1: lb.y1 },
        heightSum: lh
      });
    }
  }

  // Gabungkan baris bubble menjadi satu teks; kata yang terpotong tanda hubung
  // di akhir baris (mis. "CLEAN-" + "ING") disambung kembali tanpa spasi.
  function joinOcrLines(groupLines) {
    let text = '';
    for (const line of groupLines) {
      const part = line.text;
      if (!text) {
        text = part;
      } else if (/[-\u2010\u2011]$/.test(text) && /^\p{L}/u.test(part)) {
        text = text.replace(/[-\u2010\u2011]$/, '') + part;
      } else {
        text = `${text} ${part}`;
      }
    }
    return text.replace(/\s+/g, ' ').trim();
  }

  const blocks = [];
  const padX = canvasWidth * OCR_BOX_PAD_X;
  const padY = canvasHeight * OCR_BOX_PAD_Y;
  for (const group of groups) {
    group.lines.sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
    const text = joinOcrLines(group.lines);
    if (!text || isMostlySymbols(text)) continue;
    const alnumCount = (text.match(/[\p{L}\p{N}]/gu) || []).length;
    if (alnumCount < 3 && !/[?!]/.test(text)) continue;

    let weightSum = 0;
    let confidenceSum = 0;
    for (const line of group.lines) {
      const weight = Math.max(1, line.text.length);
      confidenceSum += line.confidence * weight;
      weightSum += weight;
    }
    const confidence = weightSum ? confidenceSum / weightSum : 0;
    if (confidence < OCR_MIN_CONFIDENCE) continue;

    const b = group.bbox;
    const x0 = Math.max(0, b.x0 - padX);
    const y0 = Math.max(0, b.y0 - padY);
    const x1 = Math.min(canvasWidth, b.x1 + padX);
    const y1 = Math.min(canvasHeight, b.y1 + padY);
    const x = clampNumber((x0 / canvasWidth) * 100, 0, 100);
    const y = clampNumber((y0 / canvasHeight) * 100, 0, 100);
    const x2 = clampNumber((x1 / canvasWidth) * 100, 0, 100);
    const y2 = clampNumber((y1 / canvasHeight) * 100, 0, 100);
    const w = Math.min(100 - x, x2 - x);
    const h = Math.min(100 - y, y2 - y);
    if (w < 0.8 || h < 0.5) continue;

    blocks.push({
      x: roundCoord(x),
      y: roundCoord(y),
      w: roundCoord(w),
      h: roundCoord(h),
      text
    });
  }

  // Urutan baca: atas ke bawah, lalu kiri ke kanan
  blocks.sort((a, b) => a.y - b.y || a.x - b.x);
  return blocks;
}

// Versi sinkron untuk kompatibilitas / pengujian: data OCR -> blok bubble
function extractOcrBlocks(data, canvasWidth, canvasHeight) {
  return buildOcrBlocks(collectOcrLines(data), canvasWidth, canvasHeight);
}

// Worker /translate membatasi maksimal 40 teks per request. Jika blok satu
// halaman lebih dari itu, gabungkan pasangan blok terdekat supaya semua teks
// tetap dikirim dalam SATU request.
function mergeBlocksToLimit(blocks, limit) {
  const list = blocks.map((block) => ({ ...block }));
  while (list.length > limit) {
    let bestI = 0;
    let bestJ = 1;
    let bestGap = Infinity;

    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        const dx = Math.max(0, Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w)));
        const dy = Math.max(0, Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h)));
        const gap = Math.hypot(dx, dy);
        if (gap < bestGap) {
          bestGap = gap;
          bestI = i;
          bestJ = j;
        }
      }
    }

    const a = list[bestI];
    const b = list[bestJ];
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const x2 = Math.max(a.x + a.w, b.x + b.w);
    const y2 = Math.max(a.y + a.h, b.y + b.h);
    const first = (a.y < b.y || (a.y === b.y && a.x <= b.x)) ? a : b;
    const second = first === a ? b : a;

    list[bestI] = {
      x: roundCoord(x),
      y: roundCoord(y),
      w: roundCoord(Math.min(100 - x, x2 - x)),
      h: roundCoord(Math.min(100 - y, y2 - y)),
      text: `${first.text} ${second.text}`.replace(/\s+/g, ' ').trim()
    };
    list.splice(bestJ, 1);
  }
  list.sort((a, b) => a.y - b.y || a.x - b.x);
  return list;
}

// Sesuaikan ukuran font teks terjemahan agar muat di dalam kotak overlay.
// Jika font jadi terlalu kecil (< OCR_MIN_OVERLAY_FONT), kotak diperbesar
// perlahan di sekitar titik tengahnya (tetap di dalam halaman) agar teks
// Indonesia yang lebih panjang tetap nyaman dibaca dan tidak terpotong.
function fitOverlayText(el) {
  if (!el || !el.clientWidth || !el.clientHeight) return;
  const hasBase = el.dataset && el.dataset.baseLeft !== undefined;
  if (hasBase) {
    el.style.left = `${el.dataset.baseLeft}%`;
    el.style.top = `${el.dataset.baseTop}%`;
    el.style.width = `${el.dataset.baseWidth}%`;
    el.style.height = `${el.dataset.baseHeight}%`;
  }

  const findBestFont = () => {
    const maxFont = Math.max(8, Math.min(48, Math.round(el.clientHeight * 0.75)));
    let low = 4;
    let high = maxFont;
    let best = 0;
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      el.style.fontSize = `${mid}px`;
      if (el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1) {
        best = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return best;
  };

  let best = findBestFont();
  if (best >= OCR_MIN_OVERLAY_FONT || !hasBase) {
    el.style.fontSize = `${Math.max(4, best)}px`;
    return;
  }

  const baseLeft = parseFloat(el.dataset.baseLeft);
  const baseTop = parseFloat(el.dataset.baseTop);
  const baseWidth = parseFloat(el.dataset.baseWidth);
  const baseHeight = parseFloat(el.dataset.baseHeight);
  if (![baseLeft, baseTop, baseWidth, baseHeight].every((n) => Number.isFinite(n))) {
    el.style.fontSize = `${Math.max(4, best)}px`;
    return;
  }

  const centerX = baseLeft + baseWidth / 2;
  const centerY = baseTop + baseHeight / 2;
  const baseBottom = baseTop + baseHeight;
  const maxWidth = Math.min(100, baseWidth * 1.4);
  const maxHeight = Math.min(100, baseHeight * 2.2);
  let chosenFont = best;

  for (let step = 1; step <= 10; step++) {
    const t = step / 10;
    const width = baseWidth + (maxWidth - baseWidth) * t;
    const height = baseHeight + (maxHeight - baseHeight) * t;
    const left = clampNumber(centerX - width / 2, 0, Math.max(0, 100 - width));
    let top = clampNumber(centerY - height / 2, 0, Math.max(0, 100 - height));
    // Blok dekat tepi atas/bawah halaman diperluas ke arah dalam saja supaya
    // tidak menabrak toolbar/toggle di atas gambar atau terpotong tepi bawah.
    if (baseTop < 12) top = Math.min(baseTop, Math.max(0, 100 - height));
    if (baseBottom > 88) top = Math.max(0, baseBottom - height);
    el.style.left = `${roundCoord(left)}%`;
    el.style.top = `${roundCoord(top)}%`;
    el.style.width = `${roundCoord(width)}%`;
    el.style.height = `${roundCoord(height)}%`;

    chosenFont = findBestFont();
    if (chosenFont >= OCR_MIN_OVERLAY_FONT) break;
  }
  el.style.fontSize = `${Math.max(4, chosenFont)}px`;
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
  // Tombol terjemahan hanya untuk chapter berbahasa English yang punya gambar
  const canTranslate = language === 'en' && !isExternalOnly;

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
    if (canTranslate) {
      const figure = img.closest('.page-figure');
      if (figure) {
        const index = Number(figure.dataset.index);
        requestAnimationFrame(() => fitPageOverlay(index));
      }
    }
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
    if (canTranslate) figure.appendChild(createTranslateToolsEl());
    pagesEl.appendChild(figure);
    imgEls.push(img);
  }

  // --- Terjemahan halaman (hanya chapter English) ---
  let translationDisposed = false;
  let translationBusy = false;
  let ocrWorker = null;
  let ocrWorkerPromise = null;
  let ocrProgressSink = null;

  function createTranslateToolsEl() {
    const tools = document.createElement('div');
    tools.className = 'page-tools';
    tools.innerHTML = `
      <button type="button" class="btn btn-small translate-page-btn">Terjemahkan halaman ini</button>
      <div class="page-view-toggle" role="group" aria-label="Pilih tampilan halaman" hidden>
        <button type="button" class="view-btn" data-view="original" aria-pressed="false">Asli</button>
        <button type="button" class="view-btn" data-view="translated" aria-pressed="false">Terjemahan</button>
      </div>
      <div class="page-translate-status" role="status" hidden></div>
      <div class="page-translate-error" role="alert" hidden>
        <span class="page-translate-error-text"></span>
        <button type="button" class="btn btn-small retry-translate-btn">Coba lagi</button>
      </div>`;
    return tools;
  }

  function getPageFigure(index) {
    return pagesEl.querySelector(`.page-figure[data-index="${index}"]`);
  }

  function getPagePart(index, selector) {
    const figure = getPageFigure(index);
    return figure ? figure.querySelector(selector) : null;
  }

  function setTranslateStatus(index, message) {
    const statusEl = getPagePart(index, '.page-translate-status');
    if (!statusEl) return;
    if (!message) {
      statusEl.hidden = true;
      statusEl.textContent = '';
      return;
    }
    statusEl.hidden = false;
    statusEl.textContent = message;
  }

  function clearTranslateError(index) {
    const errorEl = getPagePart(index, '.page-translate-error');
    if (!errorEl) return;
    errorEl.hidden = true;
    const textEl = errorEl.querySelector('.page-translate-error-text');
    if (textEl) textEl.textContent = '';
  }

  function showTranslateError(index, message) {
    setTranslateStatus(index, '');
    const errorEl = getPagePart(index, '.page-translate-error');
    if (!errorEl) return;
    errorEl.hidden = false;
    const textEl = errorEl.querySelector('.page-translate-error-text');
    if (textEl) textEl.textContent = message;
  }

  function setAllTranslateBusy(busy, activeIndex) {
    pagesEl.querySelectorAll('.translate-page-btn').forEach((btn) => {
      const figure = btn.closest('.page-figure');
      const index = figure ? Number(figure.dataset.index) : -1;
      btn.disabled = busy;
      btn.textContent = busy && index === activeIndex ? 'Memproses...' : 'Terjemahkan halaman ini';
    });
  }

  function fitPageOverlay(index) {
    const figure = getPageFigure(index);
    if (!figure) return;
    figure.querySelectorAll('.translation-block').forEach(fitOverlayText);
  }

  function fitAllOverlays() {
    pagesEl.querySelectorAll('.translation-block').forEach(fitOverlayText);
  }

  function setPageView(index, view) {
    const figure = getPageFigure(index);
    if (!figure) return;
    const overlay = figure.querySelector('.page-overlay');
    if (!overlay) return;

    const showTranslated = view !== 'original';
    figure.dataset.translationView = showTranslated ? 'translated' : 'original';
    overlay.hidden = !showTranslated;

    figure.querySelectorAll('.page-view-toggle .view-btn').forEach((btn) => {
      const active = btn.dataset.view === (showTranslated ? 'translated' : 'original');
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    if (showTranslated) requestAnimationFrame(() => fitPageOverlay(index));
  }

  // Tampilkan overlay terjemahan untuk satu halaman
  function showPageTranslation(index, blocks) {
    const figure = getPageFigure(index);
    if (!figure) return;
    const tools = figure.querySelector('.page-tools');
    const toggle = figure.querySelector('.page-view-toggle');

    figure.querySelectorAll('.page-overlay').forEach((el) => el.remove());
    clearTranslateError(index);

    if (!blocks || !blocks.length) {
      if (toggle) toggle.hidden = true;
      setTranslateStatus(index, 'Tidak ada teks yang bisa diterjemahkan di halaman ini.');
      return;
    }

    // Setelah berhasil diterjemahkan, tombol proses awal tidak diperlukan lagi;
    // menyisakan toggle yang lebih ringkas mengurangi tumpang tindih dengan
    // bubble di pojok kanan atas halaman.
    const translateBtn = figure.querySelector('.translate-page-btn');
    if (translateBtn) translateBtn.hidden = true;

    const overlay = document.createElement('div');
    overlay.className = 'page-overlay';
    overlay.setAttribute('lang', 'id');
    blocks.forEach((block) => {
      const item = document.createElement('div');
      item.className = 'translation-block';
      item.dataset.baseLeft = String(block.x);
      item.dataset.baseTop = String(block.y);
      item.dataset.baseWidth = String(block.w);
      item.dataset.baseHeight = String(block.h);
      item.style.left = `${block.x}%`;
      item.style.top = `${block.y}%`;
      item.style.width = `${block.w}%`;
      item.style.height = `${block.h}%`;
      item.textContent = block.translated;
      overlay.appendChild(item);
    });

    if (tools) figure.insertBefore(overlay, tools);
    else figure.appendChild(overlay);

    if (toggle) toggle.hidden = false;
    setTranslateStatus(index, '');
    setPageView(index, 'translated');
  }

  // Satu worker Tesseract per tampilan pembaca; dibuat saat pertama kali dibutuhkan
  function getOcrWorker() {
    if (ocrWorker) return Promise.resolve(ocrWorker);
    if (!ocrWorkerPromise) {
      ocrWorkerPromise = (async () => {
        const Tesseract = await loadTesseractScript();
        const worker = await Tesseract.createWorker('eng', 1, {
          workerPath: TESSERACT_WORKER_URL,
          corePath: TESSERACT_CORE_PATH,
          langPath: TESSERACT_LANG_PATH,
          logger: (message) => {
            if (!ocrProgressSink || !message) return;
            const status = String(message.status || '');
            const percent = typeof message.progress === 'number' ? Math.round(message.progress * 100) : 0;
            if (status.includes('recognizing text')) {
              ocrProgressSink(`Membaca teks... ${percent}%`);
            } else if (status.includes('loading language')) {
              ocrProgressSink('Memuat data bahasa Inggris...');
            } else if (status.includes('loading tesseract core')) {
              ocrProgressSink('Memuat mesin OCR...');
            } else if (status.includes('initializing')) {
              ocrProgressSink('Menyiapkan OCR...');
            }
          }
        });

        if (translationDisposed) {
          await worker.terminate().catch(() => {});
          throw new Error('Dibatalkan');
        }

        try {
          await worker.setParameters({
            // SPARSE_TEXT jauh lebih cocok untuk manga: teks tersebar di banyak
            // bubble, bukan satu kolom teks seperti dokumen biasa.
            tessedit_pageseg_mode: Tesseract.PSM.SPARSE_TEXT,
            preserve_interword_spaces: '1'
          });
        } catch (_) {
          // Parameter tambahan bersifat opsional
        }

        ocrWorker = worker;
        return worker;
      })();

      ocrWorkerPromise.catch(() => {
        ocrWorkerPromise = null;
      });
    }
    return ocrWorkerPromise;
  }

  // Proses satu halaman: OCR -> normalisasi teks -> satu POST terjemahan -> overlay
  async function translatePage(index) {
    if (translationDisposed || !canTranslate) return;
    if (translationBusy) {
      showToast('Halaman lain sedang diterjemahkan. Tunggu sebentar.');
      return;
    }

    const figure = getPageFigure(index);
    if (!figure) return;

    // Pakai cache jika halaman ini sudah pernah diterjemahkan
    const cached = getTranslationCache(currentChapterId, index);
    if (cached) {
      showPageTranslation(index, cached.blocks);
      return;
    }

    const imgUrl = imgEls[index] && imgEls[index].dataset.url;
    if (!imgUrl) {
      showTranslateError(index, 'Gambar halaman belum tersedia. Coba lagi setelah gambar selesai dimuat.');
      return;
    }

    translationBusy = true;
    setAllTranslateBusy(true, index);
    clearTranslateError(index);
    setTranslateStatus(index, 'Menyiapkan gambar...');
    ocrProgressSink = null;

    try {
      // 1) Muat gambar untuk OCR dengan crossOrigin="anonymous" (CORS didukung)
      const ocrImage = await loadImageForOcr(imgUrl);
      if (translationDisposed) throw new Error('Dibatalkan');

      // 2) Gambar ke canvas: perkecil sampai lebar maksimal ~1600px; halaman
      // kecil (umumnya manga beresolusi 700-900px) diperbesar maksimal 2x agar
      // teks bubble kecil lebih mudah dibaca OCR, tetap tidak melebihi 1600px.
      const canvas = document.createElement('canvas');
      const naturalWidth = Math.max(1, ocrImage.naturalWidth);
      const naturalHeight = Math.max(1, ocrImage.naturalHeight);
      let scale = Math.min(1, OCR_MAX_WIDTH / naturalWidth);
      if (scale === 1 && naturalWidth < OCR_UPSCALE_BELOW) {
        scale = Math.min(OCR_UPSCALE_MAX, OCR_MAX_WIDTH / naturalWidth);
      }
      canvas.width = Math.max(1, Math.round(naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(naturalHeight * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas tidak didukung browser ini.');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(ocrImage, 0, 0, canvas.width, canvas.height);
      if (translationDisposed) throw new Error('Dibatalkan');

      // 3) OCR dengan Tesseract.js (berjalan di web worker, bahasa "eng")
      ocrProgressSink = (message) => {
        if (!translationDisposed) setTranslateStatus(index, message);
      };
      setTranslateStatus(index, 'Menyiapkan mesin OCR...');
      const worker = await getOcrWorker();
      if (translationDisposed) throw new Error('Dibatalkan');
      setTranslateStatus(index, 'Membaca teks pada halaman...');
      const Tesseract = window.Tesseract;
      const sparseMode = Tesseract && Tesseract.PSM && Tesseract.PSM.SPARSE_TEXT ? Tesseract.PSM.SPARSE_TEXT : '11';
      const autoMode = Tesseract && Tesseract.PSM && Tesseract.PSM.AUTO ? Tesseract.PSM.AUTO : '3';
      // Pastikan mode SPARSE_TEXT dipakai untuk halaman ini (worker dipakai ulang
      // antarhalaman). Mode ini paling cocok untuk bubble manga yang tersebar.
      try {
        await worker.setParameters({ tessedit_pageseg_mode: sparseMode, preserve_interword_spaces: '1' });
      } catch (_) {
        // Parameter tambahan bersifat opsional
      }
      let result = await worker.recognize(canvas, {}, { blocks: true, text: true });
      let ocrLines = collectOcrLines(result && result.data);
      // Sebagian halaman (mis. teks sangat sedikit/bersih) tidak terbaca oleh
      // SPARSE_TEXT; coba mode AUTO sebagai cadangan sebelum menyerah.
      if (!ocrLines.length && !translationDisposed) {
        try {
          await worker.setParameters({ tessedit_pageseg_mode: autoMode, preserve_interword_spaces: '1' });
          result = await worker.recognize(canvas, {}, { blocks: true, text: true });
          ocrLines = collectOcrLines(result && result.data);
        } catch (_) {
          // Biarkan daftar baris kosong; halaman akan dianggap tanpa teks
        }
      }
      ocrProgressSink = null;
      if (translationDisposed) throw new Error('Dibatalkan');

      // 4) Perbaiki baris low-confidence di dalam bubble, lalu gabungkan
      // menjadi blok teks + koordinat
      await refineOcrLinesWithCrops(worker, canvas, ocrLines, () => translationDisposed);
      if (translationDisposed) throw new Error('Dibatalkan');
      const rawBlocks = buildOcrBlocks(ocrLines, canvas.width, canvas.height);
      let usable = [];
      for (const block of rawBlocks) {
        const normalized = normalizeOcrText(block.text);
        if (normalized) usable.push({ ...block, text: normalized });
      }

      if (!usable.length) {
        saveTranslationCache(currentChapterId, index, []);
        setTranslateStatus(index, 'Tidak ada teks yang bisa diterjemahkan di halaman ini.');
        return;
      }

      // Pastikan jumlah teks tidak melebihi batas Worker (tetap satu request)
      if (usable.length > TRANSLATE_MAX_TEXTS) {
        usable = mergeBlocksToLimit(usable, TRANSLATE_MAX_TEXTS);
      }

      // 5) Kirim semua blok halaman dalam SATU POST /translate
      setTranslateStatus(index, 'Menerjemahkan teks...');
      const translations = await translateTexts(usable.map((block) => block.text));
      if (translationDisposed) throw new Error('Dibatalkan');

      const blocks = usable.map((block, i) => ({
        x: block.x,
        y: block.y,
        w: block.w,
        h: block.h,
        source: block.text,
        translated: translations[i]
      }));

      // 6) Simpan cache (teks + koordinat saja) lalu tampilkan overlay
      saveTranslationCache(currentChapterId, index, blocks);
      showPageTranslation(index, blocks);
    } catch (err) {
      if (translationDisposed) return;
      ocrProgressSink = null;
      showTranslateError(index, (err && err.message) ? err.message : 'Terjemahan gagal.');
    } finally {
      if (!translationDisposed) {
        ocrProgressSink = null;
        translationBusy = false;
        setAllTranslateBusy(false);
      }
    }
  }

  // Klik tombol terjemahan, "Coba lagi", dan toggle "Asli / Terjemahan"
  pagesEl.addEventListener('click', (event) => {
    if (!canTranslate) return;

    const translateBtn = event.target.closest('.translate-page-btn');
    if (translateBtn) {
      const figure = translateBtn.closest('.page-figure');
      if (figure) translatePage(Number(figure.dataset.index));
      return;
    }

    const retryBtn = event.target.closest('.retry-translate-btn');
    if (retryBtn) {
      const figure = retryBtn.closest('.page-figure');
      if (figure) translatePage(Number(figure.dataset.index));
      return;
    }

    const viewBtn = event.target.closest('.view-btn');
    if (viewBtn) {
      const figure = viewBtn.closest('.page-figure');
      if (figure) setPageView(Number(figure.dataset.index), viewBtn.dataset.view);
    }
  });

  const onTranslationResize = () => fitAllOverlays();
  window.addEventListener('resize', onTranslationResize, { passive: true });

  addCleanup(() => {
    translationDisposed = true;
    ocrProgressSink = null;
    translationBusy = false;
    window.removeEventListener('resize', onTranslationResize);

    const workerToTerminate = ocrWorker;
    ocrWorker = null;
    const promiseToTerminate = ocrWorkerPromise;
    ocrWorkerPromise = null;

    if (workerToTerminate) workerToTerminate.terminate().catch(() => {});
    if (promiseToTerminate) {
      promiseToTerminate
        .then((worker) => {
          if (worker && worker !== workerToTerminate) worker.terminate().catch(() => {});
        })
        .catch(() => {});
    }
  });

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

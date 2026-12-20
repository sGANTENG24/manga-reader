// =====================================================================
// SERVICE WORKER — Manga Reader
// Tugasnya HANYA menyimpan "app shell" (HTML, CSS, JS, manifest, ikon)
// supaya aplikasi bisa dibuka saat offline.
// Respons API MangaDex dan gambar manga TIDAK pernah di-cache di sini,
// karena URL gambar MangaDex bisa kedaluwarsa dan tidak boleh disimpan.
// =====================================================================

// Naikkan angka versi ini setiap kali file app shell diubah,
// supaya cache lama dihapus dan file baru diambil.
const CACHE_NAME = 'manga-reader-shell-v2';

// Daftar file app shell (semua path relatif terhadap lokasi sw.js).
const APP_SHELL = [
  './',
  './index.html',
  './style.css',
  './script.js',
  './manifest.json',
  './icon.svg',
  './icon-192.png',
  './icon-512.png'
];

// URL absolut index.html, dipakai sebagai cadangan saat offline.
const INDEX_URL = new URL('./index.html', self.location.href).href;

// 1) Saat instalasi: simpan semua file app shell ke cache.
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

// 2) Saat aktif: hapus cache lama dari versi sebelumnya.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

// 3) Saat ada request: hanya tangani file app shell dari origin sendiri.
self.addEventListener('fetch', (event) => {
  const request = event.request;

  // Hanya request GET yang bisa di-cache.
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Request ke domain lain (API MangaDex, cover, server gambar @Home)
  // dibiarkan lewat apa adanya — TIDAK disentuh service worker.
  if (url.origin !== self.location.origin) return;

  // Hanya tangani request di dalam scope aplikasi (mis. /manga-reader/).
  const scopePath = new URL(self.registration.scope).pathname;
  if (!url.pathname.startsWith(scopePath)) return;

  // Navigasi halaman (mis. membuka ./ atau ./index.html):
  // cache dulu, kalau tidak ada baru ambil dari jaringan.
  if (request.mode === 'navigate') {
    event.respondWith(
      caches.match(INDEX_URL).then((cached) => cached || fetch(request))
    );
    return;
  }

  // File app shell lain (CSS, JS, ikon, manifest): cache dulu,
  // kalau tidak ada baru ambil dari jaringan. Respons tidak disimpan otomatis.
  event.respondWith(
    caches.match(request).then((cached) => cached || fetch(request))
  );
});

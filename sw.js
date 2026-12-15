/**
 * QuadTube Service Worker
 * - アプリシェル（同一オリジンの静的ファイル）のみをネットワーク優先でキャッシュ
 * - YouTube（https://www.youtube.com 等）の外部通信には一切介入しない
 * - Web Share Target のクエリ付き起動（./?text=... 等）にも対応する
 */

const CACHE_NAME = 'quadtube-shell-v11';
const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './assets/icon.svg',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './css/style.css',
  './js/app.js',
  './js/storage.js',
  './js/parser.js',
  './js/player.js',
  './js/presets.js',
  './js/search.js',
  './js/monitor.js',
  './js/tablet.js',
  './js/qr.js',
  './js/share_qr.js',
  './js/ui.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        APP_SHELL_ASSETS.map((asset) =>
          cache.add(new Request(asset, { cache: 'reload' })).catch(() => cache.add(asset))
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // 外部ドメイン（YouTube埋め込み・API通信など）には一切干渉しない
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(request)
      .then((response) => {
        // クエリ文字列を含まない静的アセットのみキャッシュを更新
        if (response && response.status === 200 && response.type === 'basic' && !url.search) {
          const cloned = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, cloned));
        }
        return response;
      })
      .catch(async () => {
        const directMatch = await caches.match(request);
        if (directMatch) return directMatch;

        // 共有ターゲット起動（./?text=... 等）でオフライン時もアプリシェルを返す
        if (request.mode === 'navigate') {
          const fallback = (await caches.match('./index.html')) || (await caches.match('./'));
          if (fallback) return fallback;
        }
        return new Response('オフラインです', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      })
  );
});

/* 家游汇 · 离线外壳。只缓存同源页面与静态资源，不缓存登录、AI 与第三方接口数据。 */
const VERSION = 'jyh-shell-20261218e';
const PRECACHE = [
  '/',
  '/today.html',
  '/elder.html',
  '/plan.html',
  `/css/style.css?v=${VERSION}`,
  `/css/companion.css?v=${VERSION}`,
  `/js/i18n.js?v=${VERSION}`,
  `/js/common.js?v=${VERSION}`,
  `/js/day-data.js?v=${VERSION}`,
  `/js/today.js?v=${VERSION}`,
  `/js/elder.js?v=${VERSION}`,
  `/js/plan.js?v=${VERSION}`,
  `/js/plan-map.js?v=${VERSION}`,
  '/images/brand-mark-512.png',
  '/site.webmanifest'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    await Promise.all(PRECACHE.map(async (url) => {
      try {
        const response = await fetch(url);
        if (response.ok) await cache.put(url, response);
      } catch (error) { /* 单个静态资源失败不应阻止离线外壳安装 */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith('jyh-shell-') && key !== VERSION).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/sw.js') return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const copy = response.clone();
          event.waitUntil(caches.open(VERSION).then((cache) => cache.put(request, copy)));
        }
        return response;
      } catch (error) {
        const cache = await caches.open(VERSION);
        return (await cache.match(request, { ignoreSearch: true }))
          || (await cache.match('/today.html'))
          || Response.error();
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) {
      event.waitUntil(fetch(request).then((response) => {
        if (response.ok) return cache.put(request, response.clone());
      }).catch(() => undefined));
      return cached;
    }
    try {
      const response = await fetch(request);
      if (response.ok) event.waitUntil(cache.put(request, response.clone()));
      return response;
    } catch (error) {
      return Response.error();
    }
  })());
});

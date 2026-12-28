// 폰 알림(웹 푸시) 받기. 보내는 쪽: GitHub Actions tools/upload_push.py (업로드가 늦은 사람에게 매일)
// 아이폰은 사파리 "홈 화면에 추가"로 설치한 앱에서만 알림을 받을 수 있다(iOS 16.4+)
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data ? event.data.text() : '' }; }
  event.waitUntil(self.registration.showNotification(data.title || '우리 가계부', {
    body: data.body || '',
    tag: data.tag || 'jdv',          // 같은 종류 알림은 한 장으로 덮어쓴다(매일 쌓이지 않게)
    data: { url: data.url || self.registration.scope },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || self.registration.scope;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
    const open = windows.find((client) => client.url.startsWith(self.registration.scope));
    if (open) { open.navigate(url); return open.focus(); }
    return self.clients.openWindow(url);
  }));
});

// 처음 켤 때 빨리 뜨게(2026-12-08): 이름에 해시가 붙어 내용이 절대 안 바뀌는 앱 파일(assets/)과 아이콘만 폰에 저장해 두고 바로 쓴다.
// 로딩이 빨리 끝나면 크롬이 화면 맨 위에 그리는 로딩 막대도 짧아진다. index.html·장부 데이터(Supabase)는 늘 네트워크(서버 최신, 새 버전 안내도 그대로).
// 예전의 빈 fetch 처리기는 모든 요청을 서비스 워커로 돌려 오히려 느리게 해서 없앴다
const ASSET_CACHE = 'jdv-assets-v1';
const ASSET_LIMIT = 20;   // 배포마다 새 이름 파일이 쌓이므로 오래된 것부터 버린다(한 판은 앱 파일 3개와 아이콘 6개)
async function remember(cache, request, response) {
  await cache.put(request, response);
  const saved = await cache.keys();   // 넣은 순서
  for (const old of saved.slice(0, Math.max(0, saved.length - ASSET_LIMIT))) await cache.delete(old);
}
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil((async () => {
  for (const key of await caches.keys()) if (key.startsWith('jdv-assets-') && key !== ASSET_CACHE) await caches.delete(key);
  await self.clients.claim();
})()));
// 폰 공유 창에서 JDV 로 보낸 파일(manifest 의 share_target, 안드로이드 크롬만). 서버로 가지 않게 여기서 받아 이 폰에 잠깐 두고 앱을 연다.
// 꺼내 가져오는 쪽은 src/intake/sharedFiles.ts(캐시 이름·머리글 이름을 같이 고칠 것)
const SHARED_CACHE = 'jdv-shared-v1';
async function receiveShared(request) {
  try {
    const files = (await request.formData()).getAll('files').filter((item) => typeof item !== 'string');
    const cache = await caches.open(SHARED_CACHE);
    const now = Date.now();
    await Promise.all(files.map((file, index) => cache.put(`${self.registration.scope}shared/${now}-${index}`,
      new Response(file, { headers: { 'X-File-Name': encodeURIComponent(file.name), 'X-Shared-At': String(now) } }))));
  } catch (error) { console.error('공유 파일을 못 받음', error); }   // 못 받아도 앱은 연다(파일 고르기로 할 수 있게)
  return Response.redirect(self.registration.scope, 303);
}
// 켤 때 흰 줄 대책(app/index.html 참고): boot-gate.js 응답을 첫 그림이 나왔다는 알림까지 미룬다. 알림이 안 와도 상한이 지나면 보내 앱은 늘 열린다
const BOOT_GATE_MAX_MS = 1500;   // 500 이면 느리게 켜진 날(첫 그림 544ms, 폰 실측 2026-12-28) 문이 먼저 열려 대책이 안 걸렸다
const bootGates = new Map();   // 창 id → { opened, open }. 알림이 요청보다 먼저 올 수도 있어 둘 다 여기서 만든다
function bootGate(clientId) {
  if (!bootGates.has(clientId)) {
    const gate = {};
    gate.opened = new Promise((resolve) => { gate.open = resolve; });
    bootGates.set(clientId, gate);
    setTimeout(() => { gate.open(); bootGates.delete(clientId); }, BOOT_GATE_MAX_MS);
  }
  return bootGates.get(clientId);
}
self.addEventListener('message', (event) => { if (event.data === 'jdv:painted' && event.source) bootGate(event.source.id).open(); });
self.addEventListener('fetch', (event) => {
  if (event.request.url === `${self.registration.scope}boot-gate.js`) {
    event.respondWith(bootGate(event.clientId).opened.then(() => new Response('', { headers: { 'Content-Type': 'text/javascript' } })));
    return;
  }
  const url = new URL(event.request.url);
  if (event.request.method === 'POST' && url.href === `${self.registration.scope}share`) { event.respondWith(receiveShared(event.request)); return; }
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || !/\/(assets|icons)\//.test(url.pathname)) return;   // 그 밖은 브라우저가 그대로
  event.respondWith(caches.open(ASSET_CACHE).then(async (cache) => {
    const hit = await cache.match(event.request);
    if (hit) return hit;
    const response = await fetch(event.request);
    if (response.ok) event.waitUntil(remember(cache, event.request, response.clone()));
    return response;
  }));
});

const BASE = self.registration.scope;
const PREFIX = 'orabi-shell:' + BASE + ':';
const CACHE = PREFIX + '1.3.0';
const sdk = 'https://www.gstatic.com/firebasejs/10.12.0/';
const SHELL = ['./', './index.html', './app.js?v=1.3.0', './data.js?v=1.3.0', './style.css?v=1.3.0', './manifest.json', './assets/logo.webp', './assets/icon-192.png', './assets/icon-512.png'].map(p=>new URL(p,BASE).href).concat(['app','auth','firestore'].map(x=>sdk+'firebase-'+x+'-compat.js'));
self.addEventListener('install',e=>e.waitUntil((async()=>{const c=await caches.open(CACHE);await c.addAll(SHELL);await self.skipWaiting();})()));
self.addEventListener('activate',e=>e.waitUntil((async()=>{for(const k of await caches.keys())if(k.startsWith(PREFIX)&&k!==CACHE)await caches.delete(k);await self.clients.claim();})()));
self.addEventListener('fetch',e=>{if(e.request.method!=='GET')return;const u=new URL(e.request.url);const url=u.origin+u.pathname;
 if(e.request.mode==='navigate'&&[BASE,new URL('index.html',BASE).href].includes(url)){e.respondWith(fetch(e.request).catch(()=>caches.open(CACHE).then(c=>c.match(new URL('index.html',BASE).href))));return;}
 if(['https://fonts.googleapis.com','https://fonts.gstatic.com'].includes(u.origin)){
  e.respondWith((async()=>{const c=await caches.open(CACHE);const cached=await c.match(e.request);if(cached)return cached;const r=await fetch(e.request);if(r.ok||r.type==='opaque'){try{await c.put(e.request,r.clone());}catch{}}return r;})());return;
 }
 if(SHELL.includes(e.request.url)){e.respondWith(caches.open(CACHE).then(c=>c.match(e.request)).then(r=>r||fetch(e.request)));}
});

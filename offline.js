// The allowlist contains only immutable application files. Never cache scans or user requests.
importScripts('./assets.js')
const scope=self.registration.scope
const prefix='licencelens:'+scope+':'
const name=prefix+self.assetVersion
const urls=self.assets.map(file=>new URL(file,scope).href)
self.addEventListener('install',event=>{
  event.waitUntil(caches.open(name).then(cache=>cache.addAll(urls.map(url=>new Request(url,{cache:'reload'})))))
})
self.addEventListener('activate',event=>{
  event.waitUntil((async()=>{
    for(const key of await caches.keys())if(key.startsWith(prefix)&&key!==name)await caches.delete(key)
    await self.clients.claim()
  })())
})
self.addEventListener('fetch',event=>{
  const req=event.request
  if(req.method!=='GET')return
  const url=req.url===scope?scope+'index.html':req.url
  if(!urls.includes(url))return
  event.respondWith(caches.open(name).then(cache=>cache.match(url)).then(hit=>hit||fetch(req)))
})

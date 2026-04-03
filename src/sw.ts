/// <reference lib="webworker" />
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching'
import { clientsClaim } from 'workbox-core'
import { NavigationRoute, registerRoute } from 'workbox-routing'
import { Queue, } from 'workbox-background-sync'

declare let self: ServiceWorkerGlobalScope

// self.__WB_MANIFEST is the default injection point
precacheAndRoute(self.__WB_MANIFEST)

// clean old assets
cleanupOutdatedCaches()

let allowlist: RegExp[] | undefined
// in dev mode, we disable precaching to avoid caching issues
if (import.meta.env.DEV)
  allowlist = [/^\/$/]

// to allow work offline
registerRoute(new NavigationRoute(
  createHandlerBoundToURL('index.html'),
  { allowlist },
))

self.skipWaiting()
clientsClaim()


// CUSTOM SW
const CACHE_PRODUCTS = 'cache-products'
const CACHE_IMAGES = 'cache-images'
const FIRST_PAGE_URL = '/api/products?limit=9&offset=0'
const QUEUE_NAME = 'products-sync-queue'

type QueueEntry = {
  request: Request;
  meta?: any;
};

// Inicializamos la cola de background sync
const queue = new Queue(QUEUE_NAME, {
  maxRetentionTime: 24 * 60, // minutos: mantener peticiones hasta 24h
  onSync: async ({ queue }) => {
    console.log('Sync event triggered, reintentando peticiones...');
    let entry: QueueEntry | undefined;

    while ((entry = await queue.shiftRequest())) {
      try {
        const response = await fetch(entry.request);

        if (!response.ok) {
          // Si la respuesta es HTTP 4xx/5xx, no reintentamos
          console.warn('Error HTTP durante sync:', response.status, entry.request.url);
          continue; // pasamos a la siguiente petición
        }

        console.log('Petición reintentada con éxito:', entry.request.url);

        // Enviar mensaje a los clientes (ventanas/pestañas) notificando éxito
        const allClients = await self.clients.matchAll();
        allClients.forEach((client) => {
          client.postMessage({
            type: 'SYNC_COMPLETED',
            url: entry!.request.url,
          });
        });

      } catch (err) {
        console.error('No se pudo reintentar la petición por fallo de red:', entry.request.url, err);
        // Reinsertar al inicio de la cola para intentar más tarde
        await queue.unshiftRequest(entry);
        break; // salir del while para esperar otra sync
      }
    }
  },
})

// --- Install: precache inicial ---
self.addEventListener('install', (event: ExtendableEvent) => {
  event.waitUntil(
    (async () => {
      console.log('SW install: precaching ONLY first products page')
      const cacheProducts = await caches.open(CACHE_PRODUCTS)
      const cacheImages = await caches.open(CACHE_IMAGES)

      try {
        const resp = await fetch(`http://localhost:3000${FIRST_PAGE_URL}`)
        await cacheProducts.put(FIRST_PAGE_URL, resp.clone())

        // 🔥 Procesar imágenes correctamente desde el JSON
        const data: { products?: Array<{ images?: string[] }> } = await resp.clone().json()

        const imageUrls: string[] = []

        for (const product of data.products ?? []) {
          for (const img of product.images ?? []) {
            const fullUrl = `http://localhost:3000/api/files/product/${img}`
            imageUrls.push(fullUrl)
          }
        }

        await Promise.allSettled(
          imageUrls.map(async (url) => {
            try {
              const res = await fetch(url)
              await cacheImages.put(url, res.clone())
            } catch (e) {
              console.warn('Error cacheando imagen:', url)
            }
          })
        )

        console.log(`Cached ${imageUrls.length} imágenes iniciales`)


      } catch (e) {
        console.warn('No se pudo precachear productos o imágenes', e)
      }
    })()
  )
})

// --- Fetch handler ---
self.addEventListener('fetch', (event: FetchEvent) => {
  const url = event.request.url

  if (!url.includes('/api/products') && !url.includes('/api/files/product')) return

  event.respondWith(handleRequest(event))
})

const handleRequest = async (event: FetchEvent): Promise<Response> => {
  const url = event.request.url

  const isProduct = url.includes('/api/products')
  const isImage = url.includes('/api/files/product')

  const cache = await caches.open(isProduct ? CACHE_PRODUCTS : CACHE_IMAGES)

  // Aplicamos estrategia cache first para revisar si ya tenemos la pagina principal pre-cacheada
  if (url.endsWith(FIRST_PAGE_URL)) {
    const cached = await cache.match(FIRST_PAGE_URL)
    if (cached) return cached

    try {
      const response = await fetch(event.request)
      await cache.put(FIRST_PAGE_URL, response.clone())
      return response
    } catch {
      return new Response(JSON.stringify({ ok: false, message: 'Offline' }), {
        headers: { 'Content-Type': 'application/json' },
      })
    }
  }

  // Aplicamos estrtegia cache first
  if (isImage) {
    const cached = await cache.match(event.request)
    if (cached) return cached

    try {
      const response = await fetch(event.request)
      await cache.put(event.request, response.clone())
      return response
    } catch {
      const placeholder = await caches.match('/placeholder.svg')
      if (placeholder) return placeholder
      return new Response('', { status: 404 })
    }
  }

  // Aplicamos estrategia network first para controlar las peticiones a paginas de productos subsecuentes
  // try {
  //   const response = await fetch(event.request)
  //   await cache.put(event.request, response.clone())
  //   return response
  // } catch {
  //   const cached = await cache.match(event.request)
  //   if (cached) return cached

  //   return new Response(JSON.stringify({ ok: false, message: 'Offline' }), {
  //     headers: { 'Content-Type': 'application/json' },
  //   })
  // }

  // 🟡 Productos (otras páginas) → Network First + Background Sync 
  try {
    const response = await fetch(event.request)
    await cache.put(event.request, response.clone())
    return response
  } catch {
    // Si falla, lo agregamos a la cola para reintentar luego 
    try {
      await queue.pushRequest({ request: event.request })
      console.log(`Petición offline agregada a la cola: ${url}`)
    } catch (err) {
      console.error('Error agregando a la cola de sync', err)
    }

    // Intentamos servir cache si existe 
    const cached = await cache.match(event.request)
    if (cached) return cached
    return new Response(JSON.stringify(
      {
        ok: false,
        message: 'Offline, se guardó para reintentar'
      }
    ),
      {
        headers: { 'Content-Type': 'application/json' },
      })
  }
}
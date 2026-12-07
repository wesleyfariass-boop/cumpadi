// Service worker do Cumpadi (passageiro): só existe para o Chrome
// oferecer "Instalar app" / "Adicionar à tela inicial". Não faz cache:
// cada pedido vai direto para a rede, para o app estar sempre atualizado.
self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  event.respondWith(fetch(event.request));
});

'use strict';
/* Passageiro: pede a corrida, vê o preço por km, acompanha. */
const $ = (s) => document.querySelector(s);
const BRL = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

let minhaLocal = null;      // {lat, lng} do GPS
let estimativa = null;      // {origin, destination, km, price}
let fotoDataUrl = null;     // foto do passageiro (opcional), já redimensionada
let corridaId = localStorage.getItem('cumpadi-corrida') || null;
let timer = null;

async function api(path, opts) {
  const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...(opts || {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Erro. Tente de novo.');
  return j;
}

function msg(html, ok) {
  $('#msg').innerHTML = html ? `<div class="${ok ? 'ok' : 'erro'}">${html}</div>` : '';
}

function pontoOrigem() {
  if (minhaLocal) return { lat: minhaLocal.lat, lng: minhaLocal.lng, label: 'Minha localização' };
  return { text: $('#origem').value.trim() };
}

/* Foto do passageiro (opcional): redimensiona no celular antes de
 * enviar — no máximo 256 px no lado maior, JPEG 0.8 — pra ficar
 * leve e não estourar o limite do servidor (~300 KB). */
function processarFoto(file) {
  if (!file || !file.type.startsWith('image/')) { msg('Escolha uma foto.'); return; }
  const img = new Image();
  const url = URL.createObjectURL(file);
  img.onload = () => {
    const max = 256;
    const escala = Math.min(1, max / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * escala));
    const h = Math.max(1, Math.round(img.height * escala));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d').drawImage(img, 0, 0, w, h);
    URL.revokeObjectURL(url);
    fotoDataUrl = canvas.toDataURL('image/jpeg', 0.8);
    const prev = $('#fotoPreview');
    prev.src = fotoDataUrl;
    $('#fotoBox').classList.remove('hidden');
  };
  img.onerror = () => { URL.revokeObjectURL(url); msg('Não consegui ler essa foto. Tente outra.'); };
  img.src = url;
}

$('#foto').addEventListener('change', (e) => {
  const f = e.target.files && e.target.files[0];
  if (f) processarFoto(f);
});

$('#btnRemoverFoto').onclick = () => {
  fotoDataUrl = null;
  $('#foto').value = '';
  $('#fotoPreview').src = '';
  $('#fotoBox').classList.add('hidden');
};

$('#btnLocal').onclick = () => {
  if (!navigator.geolocation) { msg('Seu celular não tem localização. Digite o endereço.'); return; }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      minhaLocal = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      $('#origem').value = '📍 Minha localização (GPS)';
      $('#origem').disabled = true;
      msg('Localização pegada. Agora digite o destino.', true);
    },
    () => msg('Não consegui pegar sua localização. Digite o endereço de origem.'),
    { enableHighAccuracy: true, timeout: 10000 }
  );
};

$('#btnPreco').onclick = async () => {
  msg('');
  const destino = $('#destino').value.trim();
  if (!destino) { msg('Digite para onde você vai.'); return; }
  if (!minhaLocal && !$('#origem').value.trim()) { msg('Digite de onde você sai.'); return; }
  try {
    estimativa = await api('/api/public/estimate', {
      method: 'POST',
      body: JSON.stringify({ origin: pontoOrigem(), destination: { text: destino } }),
    });
    $('#precoValor').textContent = BRL(estimativa.price);
    $('#precoDetalhe').textContent = `${estimativa.km} km · R$ ${Number(estimativa.farePerKm).toFixed(2).replace('.', ',')} por km`;
    $('#precoBox').classList.remove('hidden');
  } catch (e) { msg(e.message); }
};

$('#btnPedir').onclick = async () => {
  const nome = $('#nome').value.trim();
  const fone = $('#fone').value.trim();
  if (!nome || fone.replace(/\D/g, '').length < 10) { msg('Informe seu nome e um WhatsApp válido.'); return; }
  if (!estimativa) { msg('Toque em "Ver preço" primeiro.'); return; }
  try {
    const r = await api('/api/rides', {
      method: 'POST',
      body: JSON.stringify({
        name: nome, phone: fone,
        origin: pontoOrigem(), destination: { text: $('#destino').value.trim() },
        payment: $('#pagamento').value,
        ...(fotoDataUrl ? { photo: fotoDataUrl } : {}),
      }),
    });
    corridaId = r.id;
    localStorage.setItem('cumpadi-corrida', String(r.id));
    localStorage.setItem('cumpadi-nome', nome);
    localStorage.setItem('cumpadi-fone', fone);
    $('#formCard').classList.add('hidden');
    $('#acompCard').classList.remove('hidden');
    acompanhar();
  } catch (e) { msg(e.message); }
};

const TEXTO = {
  requested: 'Procurando o motorista… ele já foi avisado. Aguarde.',
  accepted: 'O motorista aceitou e está a caminho de você.',
  arrived: 'O motorista chegou! Ele está te esperando.',
  on_trip: 'Corrida em andamento. Boa viagem!',
  finished: 'Corrida finalizada. Obrigado por viajar com o Cumpadi!',
  cancelled: 'Corrida cancelada.',
};

function pintarEtapas(status) {
  const ordem = ['requested', 'accepted', 'arrived', 'on_trip', 'finished'];
  const idx = ordem.indexOf(status);
  document.querySelectorAll('#etapas .etapa').forEach((el) => {
    const i = ordem.indexOf(el.dataset.e);
    el.classList.toggle('feita', i < idx);
    el.classList.toggle('ativa', i === idx);
  });
}

async function acompanhar() {
  if (!corridaId) return;
  try {
    const r = await api(`/api/rides/${corridaId}`);
    $('#corridaId').textContent = `#${r.id}`;
    $('#acOrigem').textContent = r.origin.label;
    $('#acDestino').textContent = r.destination.label;
    $('#acPreco').textContent = `${BRL(r.price)} · ${r.paymentMethod === 'pix' ? 'Pix' : 'Dinheiro'}`;
    $('#statusTexto').textContent = TEXTO[r.status] || '';
    pintarEtapas(r.status);
    $('#acMotorista').textContent = r.driver && r.driver.name ? `Motorista: ${r.driver.name}${r.driver.vehicle ? ' · ' + r.driver.vehicle : ''}` : '';
    // Pagamento só no fim da corrida: mostra o valor final com o Pix
    // (QR Code + copia-e-cola) ou o valor em dinheiro.
    const pag = $('#acPix');
    if (r.status === 'finished' && r.payment) {
      pag.classList.remove('hidden');
      if (r.payment.status === 'paid') {
        pag.innerHTML = `<div class="ok">✓ Pagamento confirmado. Obrigado!</div>`;
      } else if (r.payment.method === 'pix' && r.payment.qr) {
        pag.innerHTML = `<div class="card" style="text-align:center">
          <b>Pague ${BRL(r.payment.amount)} no Pix</b><br>
          <img src="${r.payment.qr}" alt="QR Code Pix" style="width:200px;height:200px;margin:8px 0">
          <p class="muted">Ou copie o código Pix:</p>
          <input id="pixCopia" readonly value="${r.payment.pixPayload}" style="font-size:11px">
          <button class="btn verde pequeno" id="btnCopiarPix">Copiar código Pix</button>
          <p class="muted">Chave Pix: ${r.payment.pixKey}</p></div>`;
        const btn = document.getElementById('btnCopiarPix');
        if (btn) btn.onclick = () => {
          const inp = document.getElementById('pixCopia');
          inp.select();
          if (navigator.clipboard) navigator.clipboard.writeText(inp.value);
          else document.execCommand('copy');
          btn.textContent = 'Copiado!';
        };
      } else {
        pag.innerHTML = `<div class="card" style="text-align:center">
          <b>Pague ${BRL(r.payment.amount)} em dinheiro</b><br>
          <span class="muted">Entregue o valor ao motorista.</span></div>`;
      }
    } else {
      pag.classList.add('hidden');
      pag.innerHTML = '';
    }
    const fim = ['finished', 'cancelled'].includes(r.status);
    $('#btnCancelar').classList.toggle('hidden', r.status !== 'requested');
    $('#btnNova').classList.toggle('hidden', !fim);
    if (fim) { clearInterval(timer); timer = null; }
  } catch (e) {
    $('#statusTexto').textContent = 'Não achei sua corrida. Peça outra.';
    clearInterval(timer); timer = null;
  }
}

$('#btnCancelar').onclick = async () => {
  try {
    await api(`/api/rides/${corridaId}/cancel`, { method: 'POST' });
    acompanhar();
  } catch (e) { msg(e.message); }
};

$('#btnNova').onclick = () => {
  localStorage.removeItem('cumpadi-corrida');
  corridaId = null;
  fotoDataUrl = null;
  $('#foto').value = '';
  $('#fotoPreview').src = '';
  $('#fotoBox').classList.add('hidden');
  $('#acompCard').classList.add('hidden');
  $('#formCard').classList.remove('hidden');
  $('#precoBox').classList.add('hidden');
  estimativa = null;
  msg('');
};

// Se já tem uma corrida em andamento, volta direto pro acompanhamento.
(function init() {
  const nome = localStorage.getItem('cumpadi-nome');
  const fone = localStorage.getItem('cumpadi-fone');
  if (nome) $('#nome').value = nome;
  if (fone) $('#fone').value = fone;
  if (corridaId) {
    $('#formCard').classList.add('hidden');
    $('#acompCard').classList.remove('hidden');
    acompanhar();
    timer = setInterval(acompanhar, 5000);
  }
})();

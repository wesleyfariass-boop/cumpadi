'use strict';
/* Passageiro: pede a corrida, vê o preço por km, acompanha. */
const $ = (s) => document.querySelector(s);
const BRL = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

let minhaLocal = null;      // {lat, lng} do GPS
let estimativa = null;      // {origin, destination, km, price}
let fotoDataUrl = null;     // foto de PERFIL do passageiro (opcional), já redimensionada
let perfilAtual = null;     // pré-cadastro salvo: {nome, fone, foto, endereco}
let perfilConta = null;     // perfil da CONTA logada (vem do servidor)
let contaToken = localStorage.getItem('cumpadi-conta-token') || null;
let corridaId = localStorage.getItem('cumpadi-corrida') || null;
let timer = null;

async function api(path, opts) {
  const headers = { 'Content-Type': 'application/json' };
  if (contaToken) headers.Authorization = 'Bearer ' + contaToken;
  const r = await fetch(path, { headers, ...(opts || {}) });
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
    // A foto é a foto de PERFIL: uma vez escolhida, ela já fica salva
    // no cadastro e é usada em toda corrida — não precisa escolher de
    // novo. O campo some e só volta com "Trocar foto".
    $('#foto').classList.add('hidden');
  };
  img.onerror = () => { URL.revokeObjectURL(url); msg('Não consegui ler essa foto. Tente outra.'); };
  img.src = url;
}

$('#foto').addEventListener('change', (e) => {
  const f = e.target.files && e.target.files[0];
  if (f) processarFoto(f);
});

$('#btnTrocarFoto').onclick = () => {
  $('#foto').classList.remove('hidden');
  $('#foto').click();
};

$('#btnRemoverFoto').onclick = () => {
  fotoDataUrl = null;
  if (perfilAtual) perfilAtual.foto = null;
  $('#foto').value = '';
  $('#foto').classList.remove('hidden');
  $('#fotoPreview').src = '';
  $('#fotoBox').classList.add('hidden');
};

/* ------------------------------------------------------------------ */
/* Pré-cadastro do passageiro: nome, WhatsApp, foto de perfil e        */
/* endereço (o endereço de casa, que vira a origem da próxima         */
/* corrida). Salvo no aparelho (localStorage) pra quem pede sem        */
/* conta. Quem tem conta, o cadastro fica no servidor e só ele vê     */
/* com a própria senha — o cadastro NÃO volta mais só digitando o      */
/* número, pra ninguém ver os dados de outra pessoa.                   */
/* ------------------------------------------------------------------ */

/* Conta do passageiro (login próprio): cria a conta com nome,
 * WhatsApp, senha, foto de perfil e endereço; entra com WhatsApp
 * + senha. O token fica salvo no aparelho e o perfil vem do
 * servidor — vale em qualquer aparelho, não só neste. */
function mostrarConta() {
  const logado = !!contaToken;
  $('#contaFora').classList.toggle('hidden', logado);
  $('#contaDentro').classList.toggle('hidden', !logado);
  if (logado && perfilConta) $('#contaNome').textContent = perfilConta.nome || '';
}

/* Preenche o formulário com o perfil da conta (nome, WhatsApp, foto
 * de perfil e endereço como origem). */
function aplicarPerfilConta(p) {
  perfilConta = p;
  if (!p) return;
  if (p.nome) $('#nome').value = p.nome;
  if (p.fone) $('#fone').value = p.fone;
  if (p.endereco) $('#origem').value = p.endereco;
  if (p.foto) {
    fotoDataUrl = p.foto;
    $('#fotoPreview').src = p.foto;
    $('#fotoBox').classList.remove('hidden');
    $('#foto').classList.add('hidden');
  }
  $('#salvarDados').checked = true;
  $('#perfilBox').classList.remove('hidden');
  perfilAtual = { nome: p.nome, fone: p.fone, foto: p.foto, endereco: p.endereco };
}

async function carregarPerfil() {
  if (!contaToken) return false;
  try {
    const p = await api('/api/passenger/profile');
    aplicarPerfilConta({ nome: p.name, fone: p.phone, foto: p.photo, endereco: p.address });
    mostrarConta();
    return true;
  } catch (e) {
    // Token vencido ou inválido: sai da conta e volta pro cadastro
    // salvo neste aparelho, se houver.
    sairConta(true);
    aplicarPerfil();
    return false;
  }
}

function entrarConta(token) {
  contaToken = token;
  localStorage.setItem('cumpadi-conta-token', token);
}

function sairConta(silencioso) {
  contaToken = null;
  perfilConta = null;
  localStorage.removeItem('cumpadi-conta-token');
  $('#contaNome').textContent = '';
  mostrarConta();
  if (!silencioso) {
    msg('Você saiu da sua conta.');
    aplicarPerfil();
  }
}

function dadosConta() {
  const nome = $('#nome').value.trim();
  const fone = $('#fone').value.trim();
  const senha = $('#senha').value;
  return { nome, fone, senha };
}

$('#btnEntrar').onclick = async () => {
  const { fone, senha } = dadosConta();
  if (fone.replace(/\D/g, '').length < 10) { msg('Digite seu WhatsApp pra entrar.'); return; }
  if (!senha) { msg('Digite sua senha.'); return; }
  try {
    const r = await api('/api/passenger/login', {
      method: 'POST',
      body: JSON.stringify({ phone: fone, password: senha }),
    });
    entrarConta(r.token);
    $('#senha').value = '';
    await carregarPerfil();
    msg(`Bem-vindo de volta, ${r.name}! Seus dados já estão preenchidos.`, true);
  } catch (e) { msg(e.message); }
};

$('#btnCriarConta').onclick = async () => {
  const { nome, fone, senha } = dadosConta();
  if (!nome || fone.replace(/\D/g, '').length < 10) { msg('Informe seu nome e um WhatsApp válido pra criar a conta.'); return; }
  if (senha.length < 4) { msg('Crie uma senha com pelo menos 4 letras ou números.'); return; }
  const endereco = (!minhaLocal && $('#origem').value.trim()) ? $('#origem').value.trim() : '';
  try {
    const r = await api('/api/passenger/register', {
      method: 'POST',
      body: JSON.stringify({
        name: nome, phone: fone, password: senha,
        ...(fotoDataUrl ? { photo: fotoDataUrl } : {}),
        ...(endereco ? { address: endereco } : {}),
      }),
    });
    entrarConta(r.token);
    $('#senha').value = '';
    await carregarPerfil();
    msg('Conta criada! Seus dados já ficam salvos pra próxima vez.', true);
  } catch (e) { msg(e.message); }
};

$('#btnSair').onclick = () => sairConta(false);

/* Salva as mudanças do formulário no cadastro da conta (nome, foto
 * de perfil e endereço). Só aparece quando ele está logado. */
$('#btnSalvarPerfil').onclick = async () => {
  const nome = $('#nome').value.trim();
  if (!nome) { msg('Informe seu nome.'); return; }
  const endereco = (!minhaLocal && $('#origem').value.trim()) ? $('#origem').value.trim() : '';
  try {
    const p = await api('/api/passenger/profile', {
      method: 'PUT',
      body: JSON.stringify({
        name: nome,
        ...(fotoDataUrl ? { photo: fotoDataUrl } : {}),
        ...(endereco ? { address: endereco } : { address: '' }),
      }),
    });
    aplicarPerfilConta({ nome: p.name, fone: p.phone, foto: p.photo, endereco: p.address });
    msg('Seus dados foram salvos na sua conta.', true);
  } catch (e) { msg(e.message); }
};

function lerPerfilSalvo() {
  try {
    const p = JSON.parse(localStorage.getItem('cumpadi-perfil') || 'null');
    if (p && typeof p === 'object') return p;
  } catch { /* perfil corrompido: ignora */ }
  // Migração das chaves antigas (só nome e WhatsApp).
  const nome = localStorage.getItem('cumpadi-nome');
  const fone = localStorage.getItem('cumpadi-fone');
  if (nome || fone) return { nome: nome || '', fone: fone || '', foto: null, endereco: '' };
  return null;
}

/* Salva o cadastro com o que está no formulário agora. O endereço
 * salvo é o que ele digitou em "De onde você sai?" — se ele usou o
 * GPS, o endereço antigo é mantido (o GPS não é endereço de casa). */
function salvarPerfil() {
  const nome = $('#nome').value.trim();
  const fone = $('#fone').value.trim();
  if (!nome || fone.replace(/\D/g, '').length < 10) return false;
  const endereco = (!minhaLocal && $('#origem').value.trim())
    ? $('#origem').value.trim()
    : (perfilAtual && perfilAtual.endereco) || '';
  const p = { nome, fone, foto: fotoDataUrl || (perfilAtual && perfilAtual.foto) || null, endereco };
  localStorage.setItem('cumpadi-perfil', JSON.stringify(p));
  localStorage.removeItem('cumpadi-nome');
  localStorage.removeItem('cumpadi-fone');
  perfilAtual = p;
  $('#perfilBox').classList.remove('hidden');
  return true;
}

/* Preenche o formulário com o cadastro salvo (nome, WhatsApp, foto
 * de perfil e endereço como origem). Não sobrescreve o que ele já
 * digitou. */
function aplicarPerfil() {
  const p = lerPerfilSalvo();
  perfilAtual = p;
  if (!p) return;
  if (p.nome && !$('#nome').value.trim()) $('#nome').value = p.nome;
  if (p.fone && !$('#fone').value.trim()) $('#fone').value = p.fone;
  if (p.endereco && !$('#origem').value.trim()) $('#origem').value = p.endereco;
  if (p.foto) {
    fotoDataUrl = p.foto;
    $('#fotoPreview').src = p.foto;
    $('#fotoBox').classList.remove('hidden');
    $('#foto').classList.add('hidden');
  }
  $('#salvarDados').checked = true;
  $('#perfilBox').classList.remove('hidden');
}

$('#btnEditarPerfil').onclick = () => {
  $('#foto').classList.remove('hidden');
  $('#nome').focus();
  msg('Edite seus dados e peça a corrida — eles serão salvos de novo.', true);
};

$('#btnApagarPerfil').onclick = () => {
  localStorage.removeItem('cumpadi-perfil');
  localStorage.removeItem('cumpadi-nome');
  localStorage.removeItem('cumpadi-fone');
  perfilAtual = null;
  fotoDataUrl = null;
  minhaLocal = null;
  $('#nome').value = '';
  $('#fone').value = '';
  $('#origem').value = '';
  $('#origem').disabled = false;
  $('#foto').value = '';
  $('#foto').classList.remove('hidden');
  $('#fotoPreview').src = '';
  $('#fotoBox').classList.add('hidden');
  $('#perfilBox').classList.add('hidden');
  $('#salvarDados').checked = false;
  msg('Seus dados foram apagados deste aparelho.');
};

/* A restauração do cadastro pelo WhatsApp sem login NÃO existe
 * mais: o cadastro só volta pra quem entra com a própria senha
 * (veja carregarPerfil). Sem login, o passageiro pede a corrida
 * digitando tudo, como convidado. */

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
  // O endereço que vai pro cadastro é o que ele digitou como origem;
  // se usou o GPS, manda o endereço já salvo (o GPS não é endereço).
  const enderecoEnvio = (!minhaLocal && $('#origem').value.trim())
    ? $('#origem').value.trim()
    : (perfilAtual && perfilAtual.endereco) || '';
  try {
    const r = await api('/api/rides', {
      method: 'POST',
      body: JSON.stringify({
        name: nome, phone: fone,
        origin: pontoOrigem(), destination: { text: $('#destino').value.trim() },
        payment: $('#pagamento').value,
        ...(fotoDataUrl ? { photo: fotoDataUrl } : {}),
        ...(enderecoEnvio ? { address: enderecoEnvio } : {}),
      }),
    });
    corridaId = r.id;
    localStorage.setItem('cumpadi-corrida', String(r.id));
    // Pré-cadastro: só salva quando ele marcou a caixa.
    if ($('#salvarDados').checked) salvarPerfil();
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
  minhaLocal = null;
  $('#foto').value = '';
  $('#fotoPreview').src = '';
  $('#fotoBox').classList.add('hidden');
  $('#foto').classList.remove('hidden');
  $('#origem').value = '';
  $('#origem').disabled = false;
  $('#acompCard').classList.add('hidden');
  $('#formCard').classList.remove('hidden');
  $('#precoBox').classList.add('hidden');
  estimativa = null;
  msg('');
  // Volta com o cadastro já preenchido — da conta logada, ou do
  // cadastro salvo neste aparelho — sem pedir tudo de novo.
  if (contaToken) carregarPerfil();
  else aplicarPerfil();
};

// Se já tem uma corrida em andamento, volta direto pro acompanhamento.
(async function init() {
  // Conta logada: preenche com o perfil do servidor. Sem conta:
  // preenche com o pré-cadastro salvo neste aparelho.
  mostrarConta();
  if (contaToken) await carregarPerfil();
  else aplicarPerfil();
  if (corridaId) {
    $('#formCard').classList.add('hidden');
    $('#acompCard').classList.remove('hidden');
    acompanhar();
    timer = setInterval(acompanhar, 5000);
  }
})();

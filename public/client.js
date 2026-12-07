'use strict';
/* Passageiro: pede a corrida, vê o preço por km, acompanha. */
const $ = (s) => document.querySelector(s);
const BRL = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

let minhaLocal = null;      // {lat, lng} do GPS
let estimativa = null;      // {origin, destination, km, price}
let fotoDataUrl = null;     // foto de PERFIL do passageiro (opcional), já redimensionada
let perfilAtual = null;     // pré-cadastro salvo: {nome, fone, foto, endereco}
let perfilConta = null;     // perfil da CONTA logada (vem do servidor)
let pontos = [];            // pontos de referência da cidade (do servidor)
let pontoOrigemSel = null;  // ponto escolhido pra origem (ou null)
let pontoDestinoSel = null; // ponto escolhido pra destino (ou null)
let contaToken = localStorage.getItem('cumpadi-conta-token') || null;
let corridaId = localStorage.getItem('cumpadi-corrida') || null;
let corridaFone = localStorage.getItem('cumpadi-corrida-fone') || null;
let timer = null;
let chatTimer = null;   // atualiza as mensagens do bate-papo
let esperaTimer = null; // atualiza a contagem da espera (1 s)
let chatWaitUntil = null; // fim da espera de 3 min, quando o motorista chega
let chatStatus = null;    // status da corrida no último acompanhamento
let chatAssinatura = '';  // última lista de mensagens pintada

/* Escapa texto do motorista antes de jogar no HTML. */
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtEspera(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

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
  // Manda o id do ponto junto: o servidor usa a coordenada salva
  // do ponto (sem depender do Nominatim achar o nome) e só usa o
  // texto como reserva se o id for desconhecido. O texto continua
  // indo junto pra compatibilidade com o formato antigo.
  if (pontoOrigemSel) return { pointId: pontoOrigemSel.id, text: pontoOrigemSel.address, label: pontoOrigemSel.name };
  return { text: $('#origem').value.trim() };
}

function pontoDestino() {
  if (pontoDestinoSel) return { pointId: pontoDestinoSel.id, text: pontoDestinoSel.address, label: pontoDestinoSel.name };
  return { text: $('#destino').value.trim() };
}

/* ------------------------------------------------------------------ */
/* Pontos de referência da cidade: praças, farmácias, mercados,       */
/* padarias, escolas... pra quem não sabe a rua exata. Escolher um    */
/* ponto preenche o endereço com o endereço dele — o preço é          */
/* calculado do mesmo jeito que um endereço digitado (R$ 2/km).      */
/* É opcional: digitar a rua continua funcionando como antes.         */
/* ------------------------------------------------------------------ */

function preencherSelectPonto(sel) {
  const el = $(sel);
  const atual = el.value;
  el.innerHTML = '<option value="">📍 Ponto de referência (opcional)</option>';
  for (const area of ['Pindorama', 'Coruripe']) {
    const daArea = pontos.filter((p) => p.area === area);
    if (!daArea.length) continue;
    const grupo = document.createElement('optgroup');
    grupo.label = area;
    for (const p of daArea) {
      const op = document.createElement('option');
      op.value = p.id;
      op.textContent = `${p.name} — ${p.type}`;
      grupo.appendChild(op);
    }
    el.appendChild(grupo);
  }
  el.value = atual;
}

async function carregarPontos() {
  try {
    const lista = await api('/api/public/points');
    if (Array.isArray(lista)) pontos = lista;
    preencherSelectPonto('#pontoOrigem');
    preencherSelectPonto('#pontoDestino');
  } catch { /* sem pontos, os campos de endereço continuam valendo */ }
}

function escolherPonto(sel, input, qual) {
  const el = $(sel);
  const p = pontos.find((x) => x.id === el.value) || null;
  if (qual === 'origem') {
    pontoOrigemSel = p;
    // Ponto escolhido vale mais que o GPS: limpa a localização.
    minhaLocal = null;
    $('#origem').disabled = false;
  } else {
    pontoDestinoSel = p;
  }
  if (p) $(input).value = p.address;
}

$('#pontoOrigem').addEventListener('change', () => escolherPonto('#pontoOrigem', '#origem', 'origem'));
$('#pontoDestino').addEventListener('change', () => escolherPonto('#pontoDestino', '#destino', 'destino'));

/* Sugestões visíveis enquanto digita: ao digitar no destino (ou na
 * origem), aparecem os pontos de referência que combinam com o que
 * foi digitado; tocar numa sugestão escolhe o ponto, igual ao
 * seletor. A lista é só um atalho — digitar a rua continua valendo. */

function normalizarTexto(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function filtrarPontos(lista, texto, limite) {
  const q = normalizarTexto(texto).trim();
  if (!q) return [];
  return (lista || []).filter((p) => normalizarTexto(p.name).includes(q)).slice(0, limite || 6);
}

function esconderSugestoes(qual) {
  const el = qual === 'origem' ? $('#sugOrigem') : $('#sugDestino');
  if (el) el.classList.add('hidden');
}

function mostrarSugestoes(qual) {
  const input = qual === 'origem' ? $('#origem') : $('#destino');
  const box = qual === 'origem' ? $('#sugOrigem') : $('#sugDestino');
  if (!input || !box) return;
  const lista = filtrarPontos(pontos, input.value);
  if (!lista.length) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  box.innerHTML = '';
  for (const p of lista) {
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = `<b>${esc(p.name)}</b><small>${esc(p.type)} · ${esc(p.area)}</small>`;
    // mousedown (não click): o toque entra antes do blur esconder a lista.
    b.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const sel = qual === 'origem' ? '#pontoOrigem' : '#pontoDestino';
      $(sel).value = p.id;
      escolherPonto(sel, qual === 'origem' ? '#origem' : '#destino', qual);
      esconderSugestoes(qual);
      input.focus();
    });
    box.appendChild(b);
  }
  box.classList.remove('hidden');
}

/* Digitou a rua à mão depois de escolher um ponto: o ponto sai,
 * vale o que ele digitou. */
$('#origem').addEventListener('input', () => {
  if (pontoOrigemSel) { pontoOrigemSel = null; $('#pontoOrigem').value = ''; }
  mostrarSugestoes('origem');
});
$('#destino').addEventListener('input', () => {
  if (pontoDestinoSel) { pontoDestinoSel = null; $('#pontoDestino').value = ''; }
  mostrarSugestoes('destino');
});
$('#origem').addEventListener('focus', () => mostrarSugestoes('origem'));
$('#destino').addEventListener('focus', () => mostrarSugestoes('destino'));
$('#origem').addEventListener('blur', () => setTimeout(() => esconderSugestoes('origem'), 150));
$('#destino').addEventListener('blur', () => setTimeout(() => esconderSugestoes('destino'), 150));
$('#origem').addEventListener('keydown', (e) => { if (e.key === 'Escape') esconderSugestoes('origem'); });
$('#destino').addEventListener('keydown', (e) => { if (e.key === 'Escape') esconderSugestoes('destino'); });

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
  pontoOrigemSel = null;
  $('#pontoOrigem').value = '';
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
  if (p.endereco) { pontoOrigemSel = null; $('#pontoOrigem').value = ''; }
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
  pontoOrigemSel = null;
  pontoDestinoSel = null;
  $('#pontoOrigem').value = '';
  $('#pontoDestino').value = '';
  esconderSugestoes('origem');
  esconderSugestoes('destino');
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
      // GPS vale pra origem: se tinha um ponto escolhido, ele sai.
      pontoOrigemSel = null;
      $('#pontoOrigem').value = '';
      esconderSugestoes('origem');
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
      body: JSON.stringify({ origin: pontoOrigem(), destination: pontoDestino() }),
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
        origin: pontoOrigem(), destination: pontoDestino(),
        payment: $('#pagamento').value,
        ...(fotoDataUrl ? { photo: fotoDataUrl } : {}),
        ...(enderecoEnvio ? { address: enderecoEnvio } : {}),
      }),
    });
    corridaId = r.id;
    localStorage.setItem('cumpadi-corrida', String(r.id));
    // O WhatsApp do pedido é a identidade do convidado no bate-papo.
    corridaFone = fone;
    localStorage.setItem('cumpadi-corrida-fone', fone);
    // Pré-cadastro: só salva quando ele marcou a caixa.
    if ($('#salvarDados').checked) salvarPerfil();
    $('#formCard').classList.add('hidden');
    $('#acompCard').classList.remove('hidden');
    acompanhar();
    iniciarPolling();
  } catch (e) { msg(e.message); }
};

/* Liga a atualização do acompanhamento (5 s), do bate-papo (3 s)
 * e da contagem da espera (1 s). Vale tanto pra quem acabou de
 * pedir a corrida quanto pra quem abriu a página com uma corrida
 * em andamento — sem duplicar os intervalos. */
function iniciarPolling() {
  if (timer) clearInterval(timer);
  if (chatTimer) clearInterval(chatTimer);
  if (esperaTimer) clearInterval(esperaTimer);
  timer = setInterval(acompanhar, 5000);
  chatTimer = setInterval(carregarChat, 3000);
  esperaTimer = setInterval(tickEspera, 1000);
}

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
    if (r.status === 'cancelled' && r.cancelReason === 'espera') {
      $('#statusTexto').textContent = 'O motorista esperou 3 minutos e cancelou a corrida. Peça outra quando estiver pronto.';
    }
    pintarEtapas(r.status);
    $('#acMotorista').textContent = r.driver && r.driver.name ? `Motorista: ${r.driver.name}${r.driver.vehicle ? ' · ' + r.driver.vehicle : ''}` : '';
    // Bate-papo: só abre depois que o motorista aceita. Some quando
    // a corrida termina ou é cancelada.
    const chatAberto = ['accepted', 'arrived', 'on_trip'].includes(r.status);
    $('#chatBox').classList.toggle('hidden', !chatAberto);
    chatStatus = r.status;
    chatWaitUntil = r.waitUntil || null;
    if (chatAberto) carregarChat();
    tickEspera();
    // Pagamento só no fim da corrida: mostra o valor final com o
    // copia-e-cola Pix ou o valor em dinheiro. A imagem do QR Code
    // fica SÓ no painel do motorista — aqui o passageiro paga pelo
    // copia-e-cola, sem a imagem do QR e sem a chave em texto.
    const pag = $('#acPix');
    if (r.status === 'finished' && r.payment) {
      pag.classList.remove('hidden');
      if (r.payment.status === 'paid') {
        pag.innerHTML = `<div class="ok">✓ Pagamento confirmado. Obrigado!</div>`;
      } else if (r.payment.method === 'pix' && r.payment.pixPayload) {
        pag.innerHTML = `<div class="card" style="text-align:center">
          <b>Pague ${BRL(r.payment.amount)} no Pix</b><br>
          <p class="muted">Ou copie o código Pix:</p>
          <input id="pixCopia" readonly value="${r.payment.pixPayload}" style="font-size:11px">
          <button class="btn verde pequeno" id="btnCopiarPix">Copiar código Pix</button></div>`;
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
    if (fim) {
      clearInterval(timer); timer = null;
      clearInterval(chatTimer); chatTimer = null;
      clearInterval(esperaTimer); esperaTimer = null;
    }
  } catch (e) {
    $('#statusTexto').textContent = 'Não achei sua corrida. Peça outra.';
    clearInterval(timer); timer = null;
  }
}

/* ------------------------------------------------------------------ */
/* Bate-papo com o motorista (só depois que ele aceita a corrida)     */
/*                                                                     */
/* Quem tem conta usa o próprio token; quem pediu como convidado      */
/* usa o WhatsApp do pedido (a identidade do convidado). A lista de   */
/* mensagens é atualizada a cada 3 s; a contagem da espera, a cada    */
/* segundo. Quando o motorista chega, ele tem no máximo 3 minutos    */
/* de espera — o passageiro vê a contagem e quando ela acaba.         */
/* ------------------------------------------------------------------ */

async function carregarChat() {
  if (!corridaId) return;
  const box = $('#chatMsgs');
  if (!box || $('#chatBox').classList.contains('hidden')) return;
  try {
    const q = contaToken ? '' : `?phone=${encodeURIComponent(corridaFone || '')}`;
    const msgs = await api(`/api/rides/${corridaId}/messages${q}`);
    const assinatura = JSON.stringify(msgs);
    if (assinatura === chatAssinatura) return;
    chatAssinatura = assinatura;
    box.innerHTML = msgs.length
      ? msgs.map((m) => `<div class="chat-msg${m.sender === 'passenger' ? ' eu' : ''}"><small>${m.sender === 'passenger' ? 'Você' : 'Motorista'}</small>${esc(m.text)}</div>`).join('')
      : '<p class="muted">Nenhuma mensagem ainda.</p>';
    box.scrollTop = box.scrollHeight;
  } catch { /* some na próxima volta */ }
}

async function enviarMsgChat() {
  if (!corridaId) return;
  const inp = $('#chatInput');
  const text = inp ? inp.value.trim() : '';
  if (!text) return;
  try {
    const body = { text };
    if (!contaToken && corridaFone) body.phone = corridaFone;
    await api(`/api/rides/${corridaId}/messages`, { method: 'POST', body: JSON.stringify(body) });
    if (inp) inp.value = '';
    carregarChat();
  } catch (e) { alert(e.message); }
}

$('#btnChatEnviar').onclick = enviarMsgChat;
$('#chatInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') enviarMsgChat(); });

/* Contagem da espera de 3 minutos (só quando o motorista chegou). */
function tickEspera() {
  const txt = $('#esperaTxt');
  if (!txt || $('#chatBox').classList.contains('hidden')) return;
  if (chatStatus !== 'arrived' || !chatWaitUntil) {
    txt.textContent = '';
    return;
  }
  const falta = new Date(chatWaitUntil).getTime() - Date.now();
  if (falta > 0) {
    txt.textContent = `O motorista chegou — tempo de espera: ${fmtEspera(falta)}`;
  } else {
    txt.textContent = 'O tempo de espera acabou.';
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
  pontoOrigemSel = null;
  pontoDestinoSel = null;
  $('#pontoOrigem').value = '';
  $('#pontoDestino').value = '';
  esconderSugestoes('origem');
  esconderSugestoes('destino');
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
  // Pontos de referência da cidade (pra quem não sabe a rua exata).
  carregarPontos();
  // Conta logada: preenche com o perfil do servidor. Sem conta:
  // preenche com o pré-cadastro salvo neste aparelho.
  mostrarConta();
  if (contaToken) await carregarPerfil();
  else aplicarPerfil();
  if (corridaId) {
    $('#formCard').classList.add('hidden');
    $('#acompCard').classList.remove('hidden');
    acompanhar();
    iniciarPolling();
  }
})();

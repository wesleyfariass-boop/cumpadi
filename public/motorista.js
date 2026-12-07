'use strict';
/* Tela do motorista — só o dono. Recebe a corrida, aceita/recusa, rota, chegou, finalizou. */
const $ = (s) => document.querySelector(s);
const BRL = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

let token = localStorage.getItem('cumpadi-token') || null;
let status = 'off'; // Livre | Em outra corrida | Off — o servidor é quem guarda
let recusadas = new Set(); // corridas recusadas nesta sessão (não tocam de novo)
let beepTimer = null;
let audioCtx = null;
let chatRideId = null;   // corrida com o bate-papo aberto
let chatRide = null;     // dados da corrida do bate-papo (nome, status, waitUntil)
let chatAssinatura = ''; // última lista de mensagens pintada (pra não redesenhar à toa)

/* Escapa texto do passageiro/motorista antes de jogar no HTML. */
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtEspera(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

async function api(path, opts) {
  const r = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    ...(opts || {}),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Erro. Tente de novo.');
  return j;
}

function bip() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.frequency.value = 880;
    o.connect(g); g.connect(audioCtx.destination);
    g.gain.setValueAtTime(0.2, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.4);
    o.start(); o.stop(audioCtx.currentTime + 0.45);
  } catch { /* sem som neste aparelho */ }
}

function tocarAlerta(ligado) {
  if (ligado && !beepTimer) {
    bip();
    if (navigator.vibrate) navigator.vibrate(200);
    beepTimer = setInterval(() => { bip(); if (navigator.vibrate) navigator.vibrate(200); }, 2500);
  } else if (!ligado && beepTimer) {
    clearInterval(beepTimer); beepTimer = null;
  }
}

function mapaUrl(r) {
  return `https://www.google.com/maps/dir/?api=1&origin=${r.origin.lat},${r.origin.lng}&destination=${r.destination.lat},${r.destination.lng}`;
}

async function acao(id, qual) {
  await api(`/api/driver/rides/${id}/${qual}`, { method: 'POST' });
  if (qual === 'refuse') recusadas.add(id);
  carregar();
}

function cardCorrida(r, nova) {
  const div = document.createElement('div');
  if (nova) {
    div.className = 'alerta';
    // Na oferta ele já vê quem é: foto e nome do passageiro, junto com
    // origem, destino e valor — pra decidir se aceita. O telefone só
    // aparece depois de aceitar.
    const foto = r.photo ? `<img src="${r.photo}" alt="Foto do passageiro" class="foto-passageiro">` : '';
    div.innerHTML = `
      <h2>🔔 CORRIDA NOVA!</h2>
      <p class="foto-linha">${foto}<span><b>${r.passenger.name}</b></span></p>
      <p><b>De:</b> ${r.origin.label}<br><b>Para:</b> ${r.destination.label}</p>
      <p class="valor">${BRL(r.price)} · ${r.distanceKm} km</p>
      <button class="btn verde" data-a="accept">✓ Aceitar corrida</button>
      <button class="btn branco" data-a="refuse">✕ Recusar</button>`;
  } else {
    div.className = 'corrida nova';
    const rota = (r.origin.lat && r.destination.lat)
      ? `<a class="btn pequeno preto" href="${mapaUrl(r)}" target="_blank" rel="noopener">🗺️ Abrir no mapa</a>` : '';
    const dinheiro = (r.status === 'arrived' && r.paymentMethod === 'dinheiro')
      ? `<p class="valor">💰 Receber em dinheiro: ${BRL(r.price)}</p>` : '';
    const pix = (r.status === 'arrived' && r.paymentMethod === 'pix')
      ? `<p>💳 Pagamento no Pix — o passageiro paga sua chave no fim.</p>` : '';
    let botoes = '';
    if (r.status === 'accepted') botoes = `<button class="btn verde" data-a="arrived">📍 Cheguei no cliente</button>`;
    if (r.status === 'arrived') botoes = `<button class="btn verde" data-a="start">🚕 Iniciar corrida</button>`;
    if (r.status === 'on_trip') botoes = `<button class="btn preto" data-a="finish">🏁 Finalizar corrida</button>`;
    // Foto do passageiro (quando ele mandou): aparece na oferta e
    // continua aqui depois de aceitar, pra você reconhecer quem é.
    const foto = r.photo ? `<img src="${r.photo}" alt="Foto do passageiro" class="foto-passageiro">` : '';
    div.innerHTML = `
      <h3>Corrida #${r.id} · ${r.status === 'accepted' ? 'ACEITA' : r.status === 'arrived' ? 'NO LOCAL' : 'EM CORRIDA'}</h3>
      <p class="foto-linha">${foto}<span><b>${r.passenger.name}</b> · <a href="tel:${r.passenger.phone}">${r.passenger.phone}</a></span></p>
      <p><b>De:</b> ${r.origin.label}<br><b>Para:</b> ${r.destination.label}</p>
      <p class="valor">${BRL(r.price)} · ${r.distanceKm} km · ${r.paymentMethod === 'pix' ? 'Pix' : 'Dinheiro'}</p>
      ${dinheiro}${pix}${rota}${botoes}`;
  }
  div.querySelectorAll('[data-a]').forEach((b) => {
    b.onclick = () => acao(r.id, b.dataset.a).catch((e) => alert(e.message));
  });
  return div;
}

/* Corrida finalizada de hoje ("A receber"): valor, e quando for Pix
 * o QR Code grande pra mostrar ao cliente pagar, com o copia-e-cola
 * e a chave Pix — o mesmo padrão da tela do passageiro. Dinheiro só
 * mostra o valor a receber. O botão "Pagamento recebido" continua. */
function cardHoje(r) {
  const pendente = r.paymentStatus === 'pending';
  const pag = r.payment || {};
  let cobranca = '';
  if (pendente && r.paymentMethod === 'pix') {
    if (pag.qr) {
      cobranca = `<div style="text-align:center">
        <p><b>Mostre o QR ao cliente para pagar ${BRL(pag.amount ?? r.price)}</b></p>
        <img src="${pag.qr}" alt="QR Code Pix" style="width:220px;height:220px;margin:8px 0">
        <p class="muted">Ou copie o código Pix:</p>
        <input id="pixCopia-${r.id}" readonly value="${esc(pag.pixPayload)}" style="font-size:11px">
        <button class="btn verde pequeno" data-copiar="${r.id}">Copiar código Pix</button>
        <p class="muted">Chave Pix: ${esc(pag.pixKey)}</p></div>`;
    } else {
      cobranca = `<p class="muted">Pix sem chave cadastrada — cadastre a chave Pix no ADM para gerar o QR.</p>`;
    }
  } else if (pendente) {
    cobranca = `<p class="valor">💰 Receber em dinheiro: ${BRL(r.price)}</p>`;
  }
  return `<div class="corrida"><p>#${r.id} — ${esc(r.passenger.name)} — <b>${BRL(r.price)}</b> (${r.paymentMethod === 'pix' ? 'Pix' : 'Dinheiro'}) — ${pendente ? '<b style="color:#d92323">A receber</b>' : '✓ Pago'}</p>
    ${cobranca}
    ${pendente ? `<button class="btn verde pequeno" data-pago="${r.id}">💰 Pagamento recebido</button>` : ''}</div>`;
}

async function carregar() {
  try {
    const rides = await api('/api/driver/rides');
    const novas = rides.filter((r) => r.status === 'requested' && !recusadas.has(r.id));
    const ativas = rides.filter((r) => ['accepted', 'arrived', 'on_trip'].includes(r.status));
    const hoje = rides.filter((r) => r.status === 'finished');

    // Alerta de corrida nova (só quando Livre)
    const box = $('#alertaBox');
    box.innerHTML = '';
    if (status === 'livre' && novas.length) {
      novas.forEach((r) => box.appendChild(cardCorrida(r, true)));
      tocarAlerta(true);
    } else {
      tocarAlerta(false);
      if (status === 'livre' && !novas.length && !ativas.length) {
        box.innerHTML = '<div class="card"><p class="muted">Nenhuma corrida aguardando. Quando um passageiro pedir, aparece aqui com som.</p></div>';
      }
      if (status === 'em_corrida') box.innerHTML = '<div class="card"><p class="muted">Você está em outra corrida. Nenhuma corrida nova chega até terminar.</p></div>';
      if (status === 'off') box.innerHTML = '<div class="card"><p class="muted">Você está off. Nenhuma corrida chega enquanto estiver off.</p></div>';
    }

    const cb = $('#corridaBox');
    cb.innerHTML = '';
    ativas.forEach((r) => cb.appendChild(cardCorrida(r, false)));

    // Bate-papo: só na corrida ativa (aceita). Some quando termina/cancela.
    const ativa = ativas[0] || null;
    if (ativa) mostrarChat(ativa);
    else limparChat();

    $('#listaHoje').innerHTML = hoje.length
      ? hoje.map(cardHoje).join('')
      : '<p class="muted">Nenhuma corrida finalizada ainda hoje.</p>';
    document.querySelectorAll('[data-pago]').forEach((b) => {
      b.onclick = () => api(`/api/driver/rides/${b.dataset.pago}/paid`, { method: 'POST' }).then(carregar).catch((e) => alert(e.message));
    });
    // Copiar o código Pix (mesmo padrão da tela do passageiro).
    document.querySelectorAll('[data-copiar]').forEach((b) => {
      b.onclick = () => {
        const inp = document.getElementById(`pixCopia-${b.dataset.copiar}`);
        if (!inp) return;
        inp.select();
        if (navigator.clipboard) navigator.clipboard.writeText(inp.value);
        else document.execCommand('copy');
        b.textContent = 'Copiado!';
      };
    });
  } catch (e) {
    if (String(e.message).includes('Não autorizado')) { sair(); }
  }
}

/* ------------------------------------------------------------------ */
/* Bate-papo com o passageiro (só depois de aceitar a corrida)        */
/*                                                                     */
/* A caixa do bate-papo fica FORA da lista de corridas: o carregar()  */
/* redesenha os cartões a cada 5 s, e se o bate-papo ficasse dentro   */
/* dele o campo de texto sumiria no meio da digitação. Aqui só a      */
/* lista de mensagens é atualizada (a cada 3 s), o campo fica.        */
/* "Cheguei!" avisa o passageiro de uma vez e já marca a chegada —    */
/* é daí que começam os 3 minutos de espera no local.                 */
/* ------------------------------------------------------------------ */

function mostrarChat(r) {
  if (chatRideId !== r.id) {
    chatRideId = r.id;
    chatAssinatura = '';
    $('#chatBox').innerHTML = `
      <div class="card">
        <h2>💬 Bate-papo — ${esc(r.passenger.name)}</h2>
        <p id="esperaTxt" class="muted"></p>
        <div id="chatMsgs" class="chat-msgs"><p class="muted">Nenhuma mensagem ainda.</p></div>
        <div class="chat-linha">
          <input id="chatInput" placeholder="Escreva uma mensagem..." autocomplete="off">
          <button class="btn verde pequeno" id="btnChatEnviar">Enviar</button>
        </div>
        <button class="btn verde" id="btnCheguei">📍 Cheguei!</button>
        <button class="btn vermelho hidden" id="btnCancelarEspera">✕ Cancelar por espera</button>
      </div>`;
    $('#btnChatEnviar').onclick = () => enviarMsg();
    $('#chatInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') enviarMsg(); });
    $('#btnCheguei').onclick = chegouRapido;
    $('#btnCancelarEspera').onclick = cancelarEspera;
    carregarChat();
  }
  chatRide = r;
  tickEspera();
}

function limparChat() {
  if (chatRideId === null) return;
  chatRideId = null;
  chatRide = null;
  chatAssinatura = '';
  $('#chatBox').innerHTML = '';
}

async function carregarChat() {
  if (!chatRideId) return;
  try {
    const msgs = await api(`/api/rides/${chatRideId}/messages`);
    const assinatura = JSON.stringify(msgs);
    if (assinatura === chatAssinatura) return;
    chatAssinatura = assinatura;
    const box = $('#chatMsgs');
    if (!box) return;
    box.innerHTML = msgs.length
      ? msgs.map((m) => `<div class="chat-msg${m.sender === 'driver' ? ' eu' : ''}"><small>${m.sender === 'driver' ? 'Você' : esc(chatRide ? chatRide.passenger.name : 'Passageiro')}</small>${esc(m.text)}</div>`).join('')
      : '<p class="muted">Nenhuma mensagem ainda.</p>';
    box.scrollTop = box.scrollHeight;
  } catch { /* some na próxima volta */ }
}

async function enviarMsg(texto) {
  if (!chatRideId) return;
  const inp = $('#chatInput');
  const text = (texto !== undefined ? texto : (inp ? inp.value : '')).trim();
  if (!text) return;
  try {
    await api(`/api/rides/${chatRideId}/messages`, { method: 'POST', body: JSON.stringify({ text }) });
    if (inp) inp.value = '';
    carregarChat();
  } catch (e) { alert(e.message); }
}

/* "Cheguei!": manda o aviso no bate-papo e já marca a chegada no
 * cliente — é daí que começam os 3 minutos de espera. Se a corrida
 * já estiver em outro passo, só manda o aviso. */
async function chegouRapido() {
  if (!chatRideId) return;
  try {
    await api(`/api/driver/rides/${chatRideId}/arrived`, { method: 'POST' });
  } catch { /* já chegou ou já saiu: só manda o aviso mesmo */ }
  await enviarMsg('Cheguei!');
  carregar();
}

/* Cancela por espera, só depois dos 3 minutos no local. */
async function cancelarEspera() {
  if (!chatRideId) return;
  if (!confirm('Cancelar essa corrida por espera? O passageiro não apareceu nos 3 minutos.')) return;
  try {
    await api(`/api/driver/rides/${chatRideId}/cancel-wait`, { method: 'POST' });
    carregar();
  } catch (e) { alert(e.message); }
}

/* Contagem da espera (atualizada a cada segundo): só aparece depois
 * de chegar no cliente; quando acaba, mostra o botão de cancelar. */
function tickEspera() {
  const txt = $('#esperaTxt');
  const btn = $('#btnCancelarEspera');
  if (!txt || !chatRide) return;
  if (chatRide.status !== 'arrived' || !chatRide.waitUntil) {
    txt.textContent = '';
    if (btn) btn.classList.add('hidden');
    return;
  }
  const falta = new Date(chatRide.waitUntil).getTime() - Date.now();
  if (falta > 0) {
    txt.textContent = `⏳ Tempo de espera: ${fmtEspera(falta)} (máximo 3 minutos)`;
    if (btn) btn.classList.add('hidden');
  } else {
    txt.textContent = '⏰ Tempo de espera acabou — o passageiro não apareceu.';
    if (btn) btn.classList.remove('hidden');
  }
}

const NOME_STATUS = { livre: 'Livre', em_corrida: 'Em outra corrida', off: 'Off' };

function pintarStatus() {
  $('#estadoTxt').textContent = NOME_STATUS[status] || 'Off';
  $('#btnLivre').classList.toggle('selecionado', status === 'livre');
  $('#btnOff').classList.toggle('selecionado', status === 'off');
}

async function mudarStatus(novo) {
  const r = await api('/api/driver/status', { method: 'POST', body: JSON.stringify({ status: novo }) });
  status = r.status;
  pintarStatus();
  carregar();
}

$('#btnLivre').onclick = () => mudarStatus('livre').catch((e) => alert(e.message));
$('#btnOff').onclick = () => mudarStatus('off').catch((e) => alert(e.message));

$('#btnLogin').onclick = async () => {
  const senha = $('#senha').value;
  if (!senha) return;
  try {
    const r = await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ password: senha }) });
    token = r.token;
    localStorage.setItem('cumpadi-token', token);
    mostrarPainel();
  } catch (e) {
    $('#msgLogin').innerHTML = `<div class="erro">${e.message}</div>`;
  }
};

function sair() {
  token = null;
  localStorage.removeItem('cumpadi-token');
  tocarAlerta(false);
  $('#painel').classList.add('hidden');
  $('#loginCard').classList.remove('hidden');
}

$('#btnSair').onclick = sair;

async function mostrarPainel() {
  $('#loginCard').classList.add('hidden');
  $('#painel').classList.remove('hidden');
  try {
    const st = await api('/api/driver/status');
    status = st.status;
  } catch { status = 'off'; }
  pintarStatus();
  carregar();
  setInterval(carregar, 5000);
  setInterval(carregarChat, 3000);
  setInterval(tickEspera, 1000);
}

// Destrava o som no primeiro toque (o navegador só toca som depois de um toque).
document.addEventListener('click', () => { if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume(); }, { once: true });

if (token) mostrarPainel();

'use strict';
/* Tela do motorista — só o dono. Recebe a corrida, aceita/recusa, rota, chegou, finalizou. */
const $ = (s) => document.querySelector(s);
const BRL = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

let token = localStorage.getItem('cumpadi-token') || null;
let status = 'off'; // Livre | Em outra corrida | Off — o servidor é quem guarda
let recusadas = new Set(); // corridas recusadas nesta sessão (não tocam de novo)
let beepTimer = null;
let audioCtx = null;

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

    $('#listaHoje').innerHTML = hoje.length
      ? hoje.map((r) => {
          const pendente = r.paymentStatus === 'pending';
          return `<div class="corrida"><p>#${r.id} — ${r.passenger.name} — <b>${BRL(r.price)}</b> (${r.paymentMethod === 'pix' ? 'Pix' : 'Dinheiro'}) — ${pendente ? '<b style="color:#d92323">A receber</b>' : '✓ Pago'}</p>
          ${pendente ? `<button class="btn verde pequeno" data-pago="${r.id}">💰 Pagamento recebido</button>` : ''}</div>`;
        }).join('')
      : '<p class="muted">Nenhuma corrida finalizada ainda hoje.</p>';
    document.querySelectorAll('[data-pago]').forEach((b) => {
      b.onclick = () => api(`/api/driver/rides/${b.dataset.pago}/paid`, { method: 'POST' }).then(carregar).catch((e) => alert(e.message));
    });
  } catch (e) {
    if (String(e.message).includes('Não autorizado')) { sair(); }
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
}

// Destrava o som no primeiro toque (o navegador só toca som depois de um toque).
document.addEventListener('click', () => { if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume(); }, { once: true });

if (token) mostrarPainel();

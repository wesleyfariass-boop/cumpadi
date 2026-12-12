'use strict';
/* Painel do dono: corridas do dia, relatório, tarifa e configurações. */
const $ = (s) => document.querySelector(s);
const BRL = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

let token = localStorage.getItem('cumpadi-token') || null;

async function api(path, opts) {
  const r = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    ...(opts || {}),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Erro. Tente de novo.');
  return j;
}

const STATUS = {
  requested: ['AGUARDANDO', 'novo'],
  accepted: ['ACEITA', 'aceito'],
  arrived: ['NO LOCAL', 'aceito'],
  on_trip: ['EM CORRIDA', 'aceito'],
  finished: ['FINALIZADA', 'aceito'],
  cancelled: ['CANCELADA', 'cinza'],
};

async function carregar() {
  try {
    const [rel, rides, cfg, pts, pass] = await Promise.all([
      api('/api/admin/reports'),
      api('/api/admin/rides'),
      api('/api/admin/settings'),
      api('/api/admin/points'),
      api('/api/admin/passengers'),
    ]);
    pintarPontos(pts);
    pintarPassageiros(pass);
    $('#kTotal').textContent = BRL(rel.total);
    $('#kCorridas').textContent = rel.rideCount;
    $('#kPag').textContent = (Object.entries(rel.byPayment).map(([k, v]) => `${k === 'pix' ? 'Pix' : 'Dinheiro'}: ${BRL(v)}`).join(' · ') || 'Sem corridas finalizadas hoje.')
      + (rel.amountToReceive > 0 ? ` · A receber: ${BRL(rel.amountToReceive)}` : '');
    $('#listaCorridas').innerHTML = rides.length ? rides.map((r) => {
      const [txt, cls] = STATUS[r.status] || [r.status, 'cinza'];
      const foto = r.photo ? `<img src="${r.photo}" alt="Foto do passageiro" class="foto-mini">` : '';
      return `<div class="corrida"><h3>#${r.id} · ${r.passenger.name} <span class="pill ${cls}">${txt}</span></h3>
        <p class="foto-linha">${foto}<span>${r.origin.label} → ${r.destination.label}</span></p>
        <p>${r.distanceKm} km · <b>${BRL(r.price)}</b> · ${r.paymentMethod === 'pix' ? 'Pix' : 'Dinheiro'}</p></div>`;
    }).join('') : '<p class="muted">Nenhuma corrida hoje ainda.</p>';
    if (document.activeElement !== $('#tarifa')) $('#tarifa').value = cfg.farePerKm;
    if (document.activeElement !== $('#nomeApp')) $('#nomeApp').value = cfg.appName;
    if (document.activeElement !== $('#nomeMotorista')) $('#nomeMotorista').value = cfg.driverName;
    if (document.activeElement !== $('#veiculo')) $('#veiculo').value = cfg.vehicle;
    if (document.activeElement !== $('#pix')) $('#pix').value = cfg.pixKey;
  } catch (e) {
    if (String(e.message).includes('Não autorizado')) sair();
  }
}

/* Passageiros cadastrados: a lista fica escondida e só aparece
 * quando o dono toca em "Ver lista", pra não ocupar a tela. */
function pintarPassageiros(pass) {
  const total = $('#totalPassageiros');
  const el = $('#listaPassageiros');
  if (!total || !el || !pass) return;
  total.textContent = `(${pass.accounts} com conta)`;
  el.innerHTML = pass.passengers.length ? pass.passengers.map((p) => {
    const foto = p.photo ? `<img src="${p.photo}" alt="Foto do passageiro" class="foto-mini">` : '';
    const selo = p.hasAccount
      ? '<span class="pill aceito">COM CONTA</span>'
      : '<span class="pill cinza">CONVIDADO</span>';
    return `<div class="corrida"><h3>${p.name} ${selo}</h3>
      <p class="foto-linha">${foto}<span>${p.phone}</span></p></div>`;
  }).join('') : '<p class="muted">Ninguém se cadastrou ainda.</p>';
}

$('#btnPassageiros').onclick = () => {
  const el = $('#listaPassageiros');
  const abrir = el.classList.contains('hidden');
  el.classList.toggle('hidden', !abrir);
  $('#btnPassageiros').textContent = abrir ? 'Esconder lista' : 'Ver lista';
};

/* A lista de pontos fica escondida atrás do botão "Ver pontos",
 * igual à lista de passageiros, pra não ocupar a tela. */
$('#btnPontos').onclick = () => {
  const el = $('#listaPontos');
  const abrir = el.classList.contains('hidden');
  el.classList.toggle('hidden', !abrir);
  $('#btnPontos').textContent = abrir ? 'Esconder pontos' : 'Ver pontos';
};

/* Pontos de referência: o dono cadastra um lugar conhecido (nome
 * + endereço) e ele aparece na lista do passageiro. Os pontos da
 * lista inicial não têm botão de remover — só os cadastrados. */
function pintarPontos(pts) {
  const el = $('#listaPontos');
  if (!el) return;
  if (!pts || !pts.length) {
    el.innerHTML = '<p class="muted">Nenhum ponto cadastrado.</p>';
    return;
  }
  el.innerHTML = pts.map((p) => {
    const remover = p.padrao ? '' : ` <button class="btn branco pequeno" data-ponto="${p.id}" type="button">✕ Tirar</button>`;
    return `<p><b>${p.name}</b> <span class="muted">(${p.area} · ${p.type}${p.padrao ? ' · lista inicial' : ''})</span><br>
      <span class="muted">${p.address}</span>${remover}</p>`;
  }).join('');
  el.querySelectorAll('[data-ponto]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        await api(`/api/admin/points/${btn.dataset.ponto}`, { method: 'DELETE' });
        $('#msgPonto').innerHTML = '<div class="ok">Ponto removido.</div>';
        carregar();
      } catch (e) {
        $('#msgPonto').innerHTML = `<div class="erro">${e.message}</div>`;
      }
    };
  });
}

$('#btnAddPonto').onclick = async () => {
  const nome = $('#pontoNome').value.trim();
  const endereco = $('#pontoEndereco').value.trim();
  if (!nome || !endereco) {
    $('#msgPonto').innerHTML = '<div class="erro">Informe o nome do lugar e o endereço.</div>';
    return;
  }
  try {
    await api('/api/admin/points', {
      method: 'POST',
      body: JSON.stringify({
        name: nome,
        address: endereco,
        area: $('#pontoArea').value,
        type: $('#pontoTipo').value,
      }),
    });
    $('#pontoNome').value = '';
    $('#pontoEndereco').value = '';
    $('#msgPonto').innerHTML = '<div class="ok">Ponto adicionado — já aparece pro passageiro.</div>';
    carregar();
  } catch (e) {
    $('#msgPonto').innerHTML = `<div class="erro">${e.message}</div>`;
  }
};

$('#btnSalvar').onclick = async () => {
  try {
    await api('/api/admin/settings', {
      method: 'PUT',
      body: JSON.stringify({
        farePerKm: Number($('#tarifa').value),
        appName: $('#nomeApp').value.trim(),
        driverName: $('#nomeMotorista').value.trim(),
        vehicle: $('#veiculo').value.trim(),
        pixKey: $('#pix').value.trim(),
        newPassword: $('#novaSenha').value || undefined,
      }),
    });
    $('#novaSenha').value = '';
    $('#msgCfg').innerHTML = '<div class="ok">Salvo.</div>';
    carregar();
  } catch (e) {
    $('#msgCfg').innerHTML = `<div class="erro">${e.message}</div>`;
  }
};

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
  $('#painel').classList.add('hidden');
  $('#loginCard').classList.remove('hidden');
}

$('#btnSair').onclick = sair;

function mostrarPainel() {
  $('#loginCard').classList.add('hidden');
  $('#painel').classList.remove('hidden');
  carregar();
  setInterval(carregar, 10000);
}

if (token) mostrarPainel();

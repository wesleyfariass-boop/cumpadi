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
    const [rel, rides, cfg] = await Promise.all([
      api('/api/admin/reports'),
      api('/api/admin/rides'),
      api('/api/admin/settings'),
    ]);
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

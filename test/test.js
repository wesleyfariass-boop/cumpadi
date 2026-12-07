'use strict';
/* Testes do Cumpadi Rides: servidor real + Postgres em memória (pg-mem).
 * Uso de coordenadas (lat/lng) — nenhum teste depende do Nominatim. */
const { newDb } = require('pg-mem');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const vm = require('vm');

let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) { pass++; console.log('  ok - ' + label); }
  else { fail++; console.log('  FALHOU - ' + label); }
}

async function main() {
  // Troca o Pool do 'pg' pelo da pg-mem antes de carregar o cumpadi.js.
  const db = newDb();
  const pgMem = db.adapters.createPg();
  const pgPath = require.resolve('pg');
  require.cache[pgPath] = {
    id: pgPath, filename: pgPath, loaded: true,
    exports: { ...require('pg'), Pool: pgMem.Pool },
  };

  const { app, initDb, haversineKm, priceForKm, pool, DEFAULT_POINTS } = require('../cumpadi.js');
  await initDb();
  const server = await new Promise((res) => {
    const s = app.listen(0, () => res(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const j = async (p, opts) => {
    const o = opts || {};
    const r = await fetch(base + p, {
      ...o,
      headers: { 'Content-Type': 'application/json', ...(o.headers || {}) },
    });
    const body = await r.json().catch(() => ({}));
    return { status: r.status, body };
  };
  const post = (p, body, headers) => j(p, { method: 'POST', body: JSON.stringify(body || {}), headers });

  console.log('== funções puras ==');
  const km = haversineKm({ lat: -9.75, lng: -36.0 }, { lat: -9.70, lng: -36.05 });
  ok(km > 5 && km < 10, `haversine ~7.8km (deu ${km.toFixed(2)})`);
  ok(priceForKm(5, 2).price === 10, 'preço 5km x R$2 = R$10');
  ok(priceForKm(2.345, 2).km === 2.35, 'km arredondado em 2 casas');
  ok(priceForKm(1, 2).price === 4.5, 'corrida de 1 km: preço mínimo R$4,50');
  ok(priceForKm(0.5, 2).price === 4.5, 'corrida de 0,5 km: preço mínimo R$4,50');
  ok(priceForKm(1.9, 2).price === 4.5, 'corrida de 1,9 km: preço mínimo R$4,50');
  ok(priceForKm(2, 2).price === 4.5, 'corrida de 2 km não fica abaixo do mínimo');
  ok(priceForKm(3, 2).price === 6, 'corrida de 3 km: R$6, acima do mínimo');

  console.log('== saúde e tarifa ==');
  ok((await j('/api/health')).body.ok === true, 'health 200 ok:true');
  const fare = await j('/api/public/fare');
  ok(fare.body.farePerKm === 2 && fare.body.appName === 'Cumpadi', 'tarifa R$2/km, nome Cumpadi');

  console.log('== estimativa e pedido ==');
  const origem = { lat: -9.7545, lng: -36.0466, label: 'Praça da Bíblia' };
  const destino = { lat: -9.7123, lng: -36.0289, label: 'Secretaria de Saúde' };
  const est = await post('/api/public/estimate', { origin: origem, destination: destino });
  ok(est.status === 200 && est.body.km > 0, `estimativa km=${est.body.km}`);
  ok(Math.abs(est.body.price - est.body.km * 2) < 0.02, 'preço da estimativa = km x R$2');
  const ruim = await post('/api/public/estimate', { origin: origem, destination: origem });
  ok(ruim.status === 200 && ruim.body.km === 0 && ruim.body.price === 4.5, 'mesmo lugar: 0 km, preço mínimo R$4,50');

  const badPhone = await post('/api/rides', { name: 'Ana', phone: '123', origin: origem, destination: destino });
  ok(badPhone.status === 400, 'telefone curto rejeitado (400)');
  const samePlace = await post('/api/rides', { name: 'Ana', phone: '82999111222', origin: origem, destination: origem });
  ok(samePlace.status === 400, 'origem = destino rejeitado (400)');

  const ride = await post('/api/rides', {
    name: 'Ana Silva', phone: '82999111222', origin: origem, destination: destino, payment: 'pix',
  });
  ok(ride.status === 201, 'pedido da corrida criado (201)');
  ok(ride.body.status === 'requested', 'corrida começa aguardando');
  ok(ride.body.price === est.body.price, 'preço do pedido = preço da estimativa');
  ok(!ride.body.payment, 'sem dados de pagamento antes do fim');
  const rideId = ride.body.id;

  console.log('== login do dono ==');
  const loginErrado = await post('/api/admin/login', { password: 'errada' });
  ok(loginErrado.status === 401, 'senha errada dá 401');
  const login = await post('/api/admin/login', { password: 'cumpadi123' });
  ok(login.status === 200 && login.body.token, 'login com cumpadi123 funciona');
  const auth = { Authorization: 'Bearer ' + login.body.token };

  console.log('== status do motorista: Livre, Em outra corrida, Off ==');
  const st0 = await j('/api/driver/status', { headers: auth });
  ok(st0.body.status === 'off', 'status inicial é Off');
  const stSemAuth = await j('/api/driver/status');
  ok(stSemAuth.status === 401, 'ver status exige login (401)');
  const stInvalido = await post('/api/driver/status', { status: 'banana' }, auth);
  ok(stInvalido.status === 400, 'status inválido dá 400');
  const stAuto = await post('/api/driver/status', { status: 'em_corrida' }, auth);
  ok(stAuto.status === 400, '"Em outra corrida" não pode ser apertado à mão (400)');
  const listaOff = await j('/api/driver/rides', { headers: auth });
  ok(listaOff.body.length === 0, 'Off: corrida aguardando não aparece pra ele');
  const stLivre = await post('/api/driver/status', { status: 'livre' }, auth);
  ok(stLivre.body.status === 'livre', 'mudar pra Livre funciona');
  const listaLivre = await j('/api/driver/rides', { headers: auth });
  ok(listaLivre.body.length === 1 && listaLivre.body[0].id === rideId, 'Livre: corrida aguardando aparece');

  console.log('== tela do motorista: só ele vê a corrida ==');
  const semAuth = await j('/api/driver/rides');
  ok(semAuth.status === 401, 'tela do motorista exige login (401)');
  const lista = await j('/api/driver/rides', { headers: auth });
  ok(lista.body.length === 1 && lista.body[0].id === rideId, 'só a corrida dele aparece pra ele');
  ok(lista.body[0].passenger.name === 'Ana Silva', 'ele vê nome e telefone do passageiro');

  console.log('== fluxo aceitar → chegou → iniciou → finalizou ==');
  const aceitou = await post(`/api/driver/rides/${rideId}/accept`, {}, auth);
  ok(aceitou.body.status === 'accepted', 'aceitou a corrida');
  const stEmCorrida = await j('/api/driver/status', { headers: auth });
  ok(stEmCorrida.body.status === 'em_corrida', 'aceitar mostra "Em outra corrida" sozinho');
  const aceitou2 = await post(`/api/driver/rides/${rideId}/accept`, {}, auth);
  ok(aceitou2.status === 409, 'aceitar de novo dá 409');
  const chegou = await post(`/api/driver/rides/${rideId}/arrived`, {}, auth);
  ok(chegou.body.status === 'arrived', 'chegou no cliente');
  const iniciou = await post(`/api/driver/rides/${rideId}/start`, {}, auth);
  ok(iniciou.body.status === 'on_trip', 'iniciou a corrida');
  const fim = await post(`/api/driver/rides/${rideId}/finish`, {}, auth);
  ok(fim.body.status === 'finished', 'finalizou a corrida');
  const stLivre2 = await j('/api/driver/status', { headers: auth });
  ok(stLivre2.body.status === 'livre', 'finalizar volta pra Livre sozinho');
  ok(fim.body.paymentStatus === 'pending', 'ao finalizar, pagamento continua pendente (não é dado como pago)');

  console.log('== pagamento só no fim (Pix: copia-e-cola pro passageiro, QR só pro motorista) ==');
  // Sem chave Pix cadastrada, não há QR — cadastra a chave no ADM.
  await j('/api/admin/settings', { method: 'PUT', headers: auth, body: JSON.stringify({ pixKey: '82991116249' }) });
  const track = await j(`/api/rides/${rideId}`);
  ok(track.body.status === 'finished', 'passageiro vê corrida finalizada');
  ok(track.body.payment && track.body.payment.method === 'pix', 'pagamento Pix aparece no fim');
  ok(track.body.payment.status === 'pending', 'pagamento pendente até o motorista confirmar');
  ok(typeof track.body.payment.pixPayload === 'string' && track.body.payment.pixPayload.startsWith('000201'), 'copia-e-cola Pix gerado');
  ok(/^00020126/.test(track.body.payment.pixPayload), 'payload Pix no formato BR Code');
  // A imagem do QR fica SÓ no painel do motorista: o passageiro
  // continua com o copia-e-cola, mas não recebe QR nem chave em texto.
  ok(!track.body.payment.qr, 'passageiro NÃO recebe a imagem do QR Code Pix');
  ok(!track.body.payment.pixKey, 'passageiro NÃO recebe a chave Pix em texto');
  // O motorista também vê a corrida finalizada de hoje, com o mesmo QR,
  // pra mostrar ao cliente pagar no fim da corrida.
  const listaMotorista = await j('/api/driver/rides', { headers: auth });
  const fimMotorista = listaMotorista.body.find((r) => r.id === rideId);
  ok(fimMotorista && fimMotorista.status === 'finished', 'motorista vê a corrida finalizada de hoje na lista');
  ok(fimMotorista && fimMotorista.payment && fimMotorista.payment.method === 'pix', 'motorista vê o pagamento Pix da corrida finalizada');
  ok(fimMotorista && typeof fimMotorista.payment.qr === 'string' && fimMotorista.payment.qr.startsWith('data:image/png'), 'motorista vê o QR Code Pix da corrida finalizada');
  ok(fimMotorista && fimMotorista.payment.pixPayload === track.body.payment.pixPayload, 'QR do motorista é o mesmo QR do passageiro');
  const pago = await post(`/api/driver/rides/${rideId}/paid`, {}, auth);
  ok(pago.body.paymentStatus === 'paid', 'motorista confirma "Pagamento recebido"');
  const track2 = await j(`/api/rides/${rideId}`);
  ok(track2.body.payment.status === 'paid', 'passageiro vê pagamento confirmado');
  const listaAposPago = await j('/api/driver/rides', { headers: auth });
  ok(!listaAposPago.body.some((r) => r.id === rideId), 'depois de confirmar, a corrida paga some da lista a receber');

  console.log('== pagar antes do fim é rejeitado ==');
  const ride2 = await post('/api/rides', {
    name: 'João', phone: '82999888777', origin: origem, destination: destino, payment: 'dinheiro',
  });
  const ride2Id = ride2.body.id;
  const pagoCedo = await post(`/api/driver/rides/${ride2Id}/paid`, {}, auth);
  ok(pagoCedo.status === 409, 'confirmar pagamento antes do fim dá 409');

  console.log('== recusa volta a aguardar; passageiro pode cancelar ==');
  const recusou = await post(`/api/driver/rides/${ride2Id}/refuse`, {}, auth);
  ok(recusou.body.status === 'requested', 'recusa volta a aguardar');
  const stAposRecusa = await j('/api/driver/status', { headers: auth });
  ok(stAposRecusa.body.status === 'livre', 'recusar mantém o status como estava (Livre)');
  const lista2 = await j('/api/driver/rides', { headers: auth });
  ok(lista2.body.some((r) => r.id === ride2Id && r.status === 'requested'), 'corrida recusada continua na lista aguardando');
  const cancelou = await post(`/api/rides/${ride2Id}/cancel`, {});
  ok(cancelou.body.ok === true, 'passageiro cancela a corrida aguardando');
  const track3 = await j(`/api/rides/${ride2Id}`);
  ok(track3.body.status === 'cancelled', 'corrida cancelada');

  console.log('== corrida em dinheiro: pagamento no fim sem Pix ==');
  const ride3 = await post('/api/rides', {
    name: 'Maria', phone: '82999777666', origin: origem, destination: destino, payment: 'dinheiro',
  });
  const ride3Id = ride3.body.id;
  await post(`/api/driver/rides/${ride3Id}/accept`, {}, auth);
  const stEmCorrida3 = await j('/api/driver/status', { headers: auth });
  ok(stEmCorrida3.body.status === 'em_corrida', 'aceitar a corrida 3 mostra "Em outra corrida"');
  const rideTmp = await post('/api/rides', {
    name: 'Temp', phone: '82999555444', origin: origem, destination: destino, payment: 'dinheiro',
  });
  const listaEmCorrida = await j('/api/driver/rides', { headers: auth });
  ok(!listaEmCorrida.body.some((r) => r.id === rideTmp.body.id), 'Em outra corrida: corrida nova não aparece pra ele');
  ok(listaEmCorrida.body.some((r) => r.id === ride3Id && r.status === 'accepted'), 'Em outra corrida: a corrida dele continua na lista');
  await post(`/api/driver/rides/${ride3Id}/arrived`, {}, auth);
  await post(`/api/driver/rides/${ride3Id}/finish`, {}, auth);
  const listaLivre3 = await j('/api/driver/rides', { headers: auth });
  ok(listaLivre3.body.some((r) => r.id === rideTmp.body.id && r.status === 'requested'), 'voltou pra Livre: corrida aguardando aparece');
  const fimMotorista3 = listaLivre3.body.find((r) => r.id === ride3Id);
  ok(fimMotorista3 && fimMotorista3.payment && fimMotorista3.payment.method === 'dinheiro', 'motorista vê o pagamento em dinheiro da corrida finalizada');
  ok(fimMotorista3 && !fimMotorista3.payment.qr, 'dinheiro não gera QR no painel do motorista');
  const cancTmp = await post(`/api/rides/${rideTmp.body.id}/cancel`, {});
  ok(cancTmp.body.ok === true, 'corrida temporária cancelada');
  const track4 = await j(`/api/rides/${ride3Id}`);
  ok(track4.body.payment.method === 'dinheiro' && track4.body.payment.status === 'pending', 'dinheiro: valor final aparece, pendente');
  ok(!track4.body.payment.qr && !track4.body.payment.pixPayload, 'dinheiro não gera QR nem copia-e-cola de Pix');

  console.log('== tarifa muda o preço das próximas corridas ==');
  await j('/api/admin/settings', { method: 'PUT', headers: auth, body: JSON.stringify({ farePerKm: 3 }) });
  const fare3 = await j('/api/public/fare');
  ok(fare3.body.farePerKm === 3, 'tarifa mudou pra R$3/km');
  const ride4 = await post('/api/rides', {
    name: 'Pedro', phone: '82999666555', origin: origem, destination: destino, payment: 'dinheiro',
  });
  ok(Math.abs(ride4.body.price - est.body.km * 3) < 0.03, 'nova corrida usa a tarifa nova');
  await j('/api/admin/settings', { method: 'PUT', headers: auth, body: JSON.stringify({ farePerKm: 2 }) });

  console.log('== ADM: corridas e relatório ==');
  const admRides = await j('/api/admin/rides', { headers: auth });
  ok(admRides.body.length === 5, 'ADM vê as 5 corridas do dia');
  const rel = await j('/api/admin/reports', { headers: auth });
  ok(rel.body.rideCount === 2, 'relatório conta só as 2 finalizadas');
  ok(rel.body.amountToReceive > 0, 'relatório mostra valor a receber (corrida 3 sem confirmação)');
  ok(rel.body.total > 0 && rel.body.byPayment.pix > 0 && rel.body.byPayment.dinheiro > 0, 'relatório soma por pagamento');
  ok(rel.body.daily === rel.body.total && rel.body.weekly >= rel.body.daily && rel.body.monthly >= rel.body.weekly,
    'ganhos: diário = total de hoje, semanal e mensal maiores ou iguais');

  console.log('== ganhos e apagar histórico ==');
  const [ty, tm, td] = rel.body.date.split('-').map(Number);
  const ontem = new Date(Date.UTC(ty, tm - 1, td) - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  await pool.query(`INSERT INTO rides (ride_date, passenger_name, passenger_phone, origin_label, origin_lat, origin_lng,
    dest_label, dest_lat, dest_lng, distance_km, price, fare_per_km, payment_method, payment_status, status)
    VALUES ($1, 'Ontem', '82999000000', 'A', -9.75, -36.04, 'B', -9.71, -36.02, 5, 10, 2, 'dinheiro', 'pending', 'finished')`, [ontem]);
  const hist = await j('/api/admin/history', { headers: auth });
  ok(hist.status === 200 && hist.body.some((r) => r.passenger.name === 'Ontem'), 'histórico lista a corrida de ontem');
  ok(!hist.body.some((r) => r.date === rel.body.date), 'histórico não traz as corridas de hoje');
  const relAntes = await j('/api/admin/reports', { headers: auth });
  ok(Math.abs(relAntes.body.weekly - (rel.body.weekly + 10)) < 0.01, 'ganho semanal soma os R$10 de ontem com o histórico guardado');
  ok(relAntes.body.daily === rel.body.daily, 'ganho diário não muda com a corrida de ontem');
  const apagar = await j('/api/admin/history', { method: 'DELETE', headers: auth });
  ok(apagar.status === 200 && apagar.body.ok === true, 'botão apagar histórico responde ok');
  const sobrou = await pool.query('SELECT COUNT(*) AS n FROM rides WHERE ride_date = $1', [ontem]);
  ok(Number(sobrou.rows[0].n) === 0, 'corrida de ontem foi apagada do histórico');
  const rel2 = await j('/api/admin/reports', { headers: auth });
  ok(rel2.body.daily === rel.body.daily, 'apagar histórico não muda o ganho diário');
  ok(Math.abs(rel2.body.weekly - (rel.body.weekly + 10)) < 0.01, 'ganho semanal guarda os R$10 de ontem');
  ok(Math.abs(rel2.body.monthly - (rel.body.monthly + 10)) < 0.01, 'ganho mensal guarda os R$10 de ontem');

  console.log('== senha nova ==');
  await j('/api/admin/settings', { method: 'PUT', headers: auth, body: JSON.stringify({ newPassword: 'nova1234' }) });
  const loginNovo = await post('/api/admin/login', { password: 'nova1234' });
  ok(loginNovo.status === 200, 'senha nova funciona');
  const loginVelho = await post('/api/admin/login', { password: 'cumpadi123' });
  ok(loginVelho.status === 401, 'senha velha não funciona mais');

  console.log('== foto do passageiro (opcional) ==');
  const fotoJpeg = 'data:image/jpeg;base64,' + Buffer.from('foto-teste').toString('base64');
  const rideFoto = await post('/api/rides', {
    name: 'Foto', phone: '82999111222', origin: origem, destination: destino, payment: 'dinheiro', photo: fotoJpeg,
  });
  ok(rideFoto.status === 201, 'corrida com foto criada (201)');
  const rideFotoId = rideFoto.body.id;
  const listaFoto = await j('/api/driver/rides', { headers: auth });
  const pendente = listaFoto.body.find((r) => r.id === rideFotoId);
  ok(pendente && pendente.photo === fotoJpeg, 'na oferta, a foto aparece pra ele antes de aceitar');
  ok(pendente && pendente.passenger.name === 'Foto', 'na oferta, o nome aparece pra ele antes de aceitar');
  ok(pendente && !pendente.passenger.phone, 'na oferta, o telefone fica escondido até aceitar');
  const aceitouFoto = await post(`/api/driver/rides/${rideFotoId}/accept`, {}, auth);
  ok(aceitouFoto.body.status === 'accepted' && aceitouFoto.body.photo === fotoJpeg, 'depois de aceitar, a foto aparece');
  ok(aceitouFoto.body.passenger.phone === '82999111222', 'depois de aceitar, o telefone aparece');
  const listaFoto2 = await j('/api/driver/rides', { headers: auth });
  ok(listaFoto2.body.some((r) => r.id === rideFotoId && r.photo === fotoJpeg), 'corrida aceita lista a foto');
  const semFoto = await post('/api/rides', {
    name: 'Sem Foto', phone: '82999111222', origin: origem, destination: destino, payment: 'dinheiro',
  });
  ok(semFoto.status === 201, 'corrida sem foto continua funcionando (201)');
  await post(`/api/rides/${semFoto.body.id}/cancel`, {});
  const fotoGrande = 'data:image/jpeg;base64,' + 'A'.repeat(500000);
  const grande = await post('/api/rides', {
    name: 'Grande', phone: '82999111222', origin: origem, destination: destino, payment: 'dinheiro', photo: fotoGrande,
  });
  ok(grande.status === 400, 'foto grande demais rejeitada (400)');
  const fotoRuim = await post('/api/rides', {
    name: 'Ruim', phone: '82999111222', origin: origem, destination: destino, payment: 'pix', photo: 'data:text/plain;base64,abcd',
  });
  ok(fotoRuim.status === 400, 'foto que não é imagem rejeitada (400)');
  const admFoto = await j('/api/admin/rides', { headers: auth });
  ok(admFoto.body.some((r) => r.id === rideFotoId && r.photo === fotoJpeg), 'ADM vê a foto da corrida');
  const fimFoto = await post(`/api/driver/rides/${rideFotoId}/finish`, {}, auth);
  ok(fimFoto.body.status === 'finished', 'corrida com foto finalizada (motorista volta pra Livre)');
  // Oferta sem foto: o nome aparece, sem foto, telefone escondido.
  const semFoto2 = await post('/api/rides', {
    name: 'Sem Foto 2', phone: '82999111222', origin: origem, destination: destino, payment: 'dinheiro',
  });
  ok(semFoto2.status === 201, 'corrida sem foto criada (201)');
  const listaSemFoto2 = await j('/api/driver/rides', { headers: auth });
  const pendenteSemFoto2 = listaSemFoto2.body.find((r) => r.id === semFoto2.body.id);
  ok(pendenteSemFoto2 && pendenteSemFoto2.passenger.name === 'Sem Foto 2', 'oferta sem foto: o nome aparece');
  ok(pendenteSemFoto2 && !pendenteSemFoto2.photo, 'oferta sem foto: sem foto, sem quebrar');
  ok(pendenteSemFoto2 && !pendenteSemFoto2.passenger.phone, 'oferta sem foto: telefone escondido');
  await post(`/api/rides/${semFoto2.body.id}/cancel`, {});

  console.log('== conta do passageiro (login próprio) ==');
  const fotoPerfil = 'data:image/jpeg;base64,' + Buffer.from('foto-perfil').toString('base64');
  // Corrida de convidado cria o perfil básico (sem senha).
  const ridePerfil = await post('/api/rides', {
    name: 'Cadastro', phone: '82999111333', origin: origem, destination: destino, payment: 'dinheiro',
    photo: fotoPerfil, address: 'Rua das Flores, 123',
  });
  ok(ridePerfil.status === 201, 'corrida com perfil criada (201)');
  // Sem login, o perfil NÃO pode ser lido por número nenhum.
  const perfilSemLogin = await j('/api/passenger/profile');
  ok(perfilSemLogin.status === 401, 'perfil sem login dá 401');
  const perfilAntigo = await j('/api/public/profile?phone=82999111333');
  ok(perfilAntigo.status === 404, 'restauração por número sem login não existe mais (404)');
  // Criar a conta com o mesmo número aproveita o cadastro: nome,
  // foto e endereço antigos são mantidos.
  const registro = await post('/api/passenger/register', {
    name: 'Cadastro', phone: '82999111333', password: 'senha1234',
  });
  ok(registro.status === 201 && registro.body.token, 'criar conta com o número do cadastro funciona (201)');
  ok(registro.body.name === 'Cadastro', 'conta criada mantém o nome do cadastro');
  ok(registro.body.photo === fotoPerfil, 'conta criada mantém a foto de perfil');
  ok(registro.body.address === 'Rua das Flores, 123', 'conta criada mantém o endereço');
  const tokenA = registro.body.token;
  const authA = { Authorization: 'Bearer ' + tokenA };
  const perfilA = await j('/api/passenger/profile', { headers: authA });
  ok(perfilA.status === 200 && perfilA.body.name === 'Cadastro', 'com o token, o próprio perfil volta (200)');
  ok(perfilA.body.photo === fotoPerfil, 'com o token, a foto de perfil volta');
  // A senha NÃO é guardada em texto: só o hash no banco.
  const hashRow = await pool.query('SELECT password_hash FROM passengers WHERE phone = $1', ['82999111333']);
  const hashEsperado = crypto.createHash('sha256').update('82999111333:senha1234').digest('hex');
  ok(hashRow.rows[0].password_hash === hashEsperado, 'senha guardada como hash, nunca em texto');
  ok(hashRow.rows[0].password_hash !== 'senha1234', 'o hash não é a senha em texto');
  // Criar conta de novo no mesmo número: 409. Senha curta: 400.
  const registro2 = await post('/api/passenger/register', {
    name: 'Cadastro', phone: '82999111333', password: 'outra1234',
  });
  ok(registro2.status === 409, 'criar conta duas vezes no mesmo número dá 409');
  const registroCurto = await post('/api/passenger/register', {
    name: 'Curto', phone: '82999111555', password: '123',
  });
  ok(registroCurto.status === 400, 'senha com menos de 4 caracteres dá 400');
  const registroFone = await post('/api/passenger/register', {
    name: 'Fone', phone: '123', password: 'senha1234',
  });
  ok(registroFone.status === 400, 'WhatsApp curto na conta dá 400');
  // Login: senha errada dá 401; senha certa dá token.
  const loginErradoP = await post('/api/passenger/login', { phone: '82999111333', password: 'errada' });
  ok(loginErradoP.status === 401, 'login com senha errada dá 401');
  const loginSemConta = await post('/api/passenger/login', { phone: '82999000000', password: 'senha1234' });
  ok(loginSemConta.status === 401, 'login sem conta dá 401');
  const loginP = await post('/api/passenger/login', { phone: '82999111333', password: 'senha1234' });
  ok(loginP.status === 200 && loginP.body.token, 'login com WhatsApp + senha funciona');
  // Outra conta não vê o perfil desta: cada token só vê o próprio.
  const registroB = await post('/api/passenger/register', {
    name: 'Outra Pessoa', phone: '82999111666', password: 'senha9999',
    photo: fotoPerfil, address: 'Rua B, 9',
  });
  ok(registroB.status === 201, 'segunda conta criada (201)');
  const authB = { Authorization: 'Bearer ' + registroB.body.token };
  const perfilB = await j('/api/passenger/profile', { headers: authB });
  ok(perfilB.body.name === 'Outra Pessoa' && perfilB.body.phone === '82999111666', 'o token B só vê o perfil B, nunca o A');
  const perfilA2 = await j('/api/passenger/profile', { headers: authA });
  ok(perfilA2.body.name === 'Cadastro' && perfilA2.body.phone === '82999111333', 'o token A continua vendo só o perfil A');
  // Editar o próprio cadastro: nome e endereço mudam; sem login dá 401.
  const putSemLogin = await j('/api/passenger/profile', { method: 'PUT', body: JSON.stringify({ name: 'X' }) });
  ok(putSemLogin.status === 401, 'editar perfil sem login dá 401');
  const putPerfil = await j('/api/passenger/profile', {
    method: 'PUT', headers: authA, body: JSON.stringify({ name: 'Cadastro Novo', address: 'Av. Principal, 456' }),
  });
  ok(putPerfil.status === 200 && putPerfil.body.name === 'Cadastro Novo', 'editar o próprio perfil funciona');
  ok(putPerfil.body.address === 'Av. Principal, 456', 'endereço do perfil atualizado');
  ok(putPerfil.body.photo === fotoPerfil, 'editar sem foto nova mantém a foto de perfil');
  // Corrida de CONVIDADO com o número de quem tem conta NÃO muda o
  // cadastro dele — senão qualquer um mudava os dados de outra pessoa.
  const fotoOutra = 'data:image/jpeg;base64,' + Buffer.from('foto-outra').toString('base64');
  const rideConvidado = await post('/api/rides', {
    name: 'Intruso', phone: '82999111333', origin: origem, destination: destino, payment: 'dinheiro',
    photo: fotoOutra, address: 'Rua do Intruso, 1',
  });
  ok(rideConvidado.status === 201, 'corrida de convidado com número de conta continua funcionando (201)');
  const perfilAposIntruso = await j('/api/passenger/profile', { headers: authA });
  ok(perfilAposIntruso.body.name === 'Cadastro Novo', 'corrida de convidado não muda o nome da conta');
  ok(perfilAposIntruso.body.photo === fotoPerfil, 'corrida de convidado não muda a foto da conta');
  ok(perfilAposIntruso.body.address === 'Av. Principal, 456', 'corrida de convidado não muda o endereço da conta');
  await post(`/api/rides/${rideConvidado.body.id}/cancel`, {});
  // Corrida LOGADA com o próprio número atualiza o cadastro dele.
  const rideLogada = await post('/api/rides', {
    name: 'Cadastro Logado', phone: '82999111333', origin: origem, destination: destino, payment: 'dinheiro',
    address: 'Rua Nova, 789',
  }, authA);
  ok(rideLogada.status === 201, 'corrida logada criada (201)');
  const perfilAposLogada = await j('/api/passenger/profile', { headers: authA });
  ok(perfilAposLogada.body.name === 'Cadastro Logado', 'corrida logada atualiza o nome da conta');
  ok(perfilAposLogada.body.address === 'Rua Nova, 789', 'corrida logada atualiza o endereço da conta');
  ok(perfilAposLogada.body.photo === fotoPerfil, 'corrida logada sem foto mantém a foto de perfil');
  await post(`/api/rides/${rideLogada.body.id}/cancel`, {});
  // Corrida sem login continua funcionando (convidado, sem cadastro).
  const rideSemConta = await post('/api/rides', {
    name: 'Sem Conta', phone: '82999111444', origin: origem, destination: destino, payment: 'dinheiro',
  });
  ok(rideSemConta.status === 201, 'corrida de convidado sem login continua funcionando (201)');
  const perfilSemConta = await j('/api/passenger/profile');
  ok(perfilSemConta.status === 401, 'convidado não tem perfil pra ler (401 sem login)');
  await post(`/api/rides/${rideSemConta.body.id}/cancel`, {});
  await post(`/api/rides/${ridePerfil.body.id}/cancel`, {});

  console.log('== bate-papo da corrida ==');
  const rideChat = await post('/api/rides', {
    name: 'Chat', phone: '82999111777', origin: origem, destination: destino, payment: 'dinheiro',
  });
  ok(rideChat.status === 201, 'corrida do bate-papo criada (201)');
  const rideChatId = rideChat.body.id;
  const guestChat = { phone: '82999111777' };
  // Antes de aceitar, o bate-papo não abre — nem pro motorista, nem pro passageiro.
  const msgAntesMotorista = await j(`/api/rides/${rideChatId}/messages`, { headers: auth });
  ok(msgAntesMotorista.status === 409, 'bate-papo antes de aceitar dá 409 pro motorista');
  const msgAntesPassageiro = await post(`/api/rides/${rideChatId}/messages`, { text: 'Oi', ...guestChat });
  ok(msgAntesPassageiro.status === 409, 'mensagem antes de aceitar dá 409');
  const aceitouChat = await post(`/api/driver/rides/${rideChatId}/accept`, {}, auth);
  ok(aceitouChat.body.status === 'accepted', 'aceitou a corrida do bate-papo');
  // Passageiro manda, motorista lê; motorista manda, passageiro lê.
  const msgP = await post(`/api/rides/${rideChatId}/messages`, { text: 'Oi, estou na porta', ...guestChat });
  ok(msgP.status === 201 && msgP.body.sender === 'passenger', 'passageiro manda mensagem (201)');
  const lidasMotorista = await j(`/api/rides/${rideChatId}/messages`, { headers: auth });
  ok(lidasMotorista.status === 200 && lidasMotorista.body.length === 1, 'motorista lê a mensagem do passageiro');
  ok(lidasMotorista.body[0].text === 'Oi, estou na porta', 'motorista lê o texto certo');
  const msgM = await post(`/api/rides/${rideChatId}/messages`, { text: 'Estou chegando' }, auth);
  ok(msgM.status === 201 && msgM.body.sender === 'driver', 'motorista manda mensagem (201)');
  const lidasPassageiro = await j(`/api/rides/${rideChatId}/messages?phone=82999111777`);
  ok(lidasPassageiro.status === 200 && lidasPassageiro.body.length === 2, 'passageiro lê as duas mensagens');
  ok(lidasPassageiro.body[1].sender === 'driver', 'passageiro vê a mensagem como do motorista');
  // Estranho não lê nem manda.
  const msgEstranho = await j(`/api/rides/${rideChatId}/messages?phone=82999000000`);
  ok(msgEstranho.status === 403, 'outro número não lê o bate-papo (403)');
  const msgEstranho2 = await post(`/api/rides/${rideChatId}/messages`, { text: 'sou estranho', phone: '82999000000' });
  ok(msgEstranho2.status === 403, 'outro número não manda mensagem (403)');
  const msgSemId = await j(`/api/rides/${rideChatId}/messages`);
  ok(msgSemId.status === 403, 'sem login e sem número, não lê o bate-papo (403)');
  // Outra conta logada não vê o bate-papo desta corrida.
  const msgOutraConta = await j(`/api/rides/${rideChatId}/messages`, { headers: authB });
  ok(msgOutraConta.status === 403, 'outra conta não lê o bate-papo (403)');
  // A própria conta do passageiro da corrida lê.
  const regChat = await post('/api/passenger/register', { name: 'Chat', phone: '82999111777', password: 'chat1234' });
  ok(regChat.status === 201, 'conta do passageiro da corrida criada (201)');
  const authChat = { Authorization: 'Bearer ' + regChat.body.token };
  const lidasConta = await j(`/api/rides/${rideChatId}/messages`, { headers: authChat });
  ok(lidasConta.status === 200 && lidasConta.body.length === 2, 'a própria conta lê o bate-papo');
  // Mensagem vazia e longa demais são rejeitadas.
  const msgVazia = await post(`/api/rides/${rideChatId}/messages`, { text: '   ', ...guestChat });
  ok(msgVazia.status === 400, 'mensagem vazia dá 400');
  const msgLonga = await post(`/api/rides/${rideChatId}/messages`, { text: 'x'.repeat(501), ...guestChat });
  ok(msgLonga.status === 400, 'mensagem com mais de 500 letras dá 400');

  console.log('== espera máxima de 3 minutos ==');
  const rideEspera = await post('/api/rides', {
    name: 'Espera', phone: '82999111888', origin: origem, destination: destino, payment: 'dinheiro',
  });
  const rideEsperaId = rideEspera.body.id;
  await post(`/api/driver/rides/${rideEsperaId}/accept`, {}, auth);
  // Cancelar por espera antes de chegar dá 409.
  const cancCedo1 = await post(`/api/driver/rides/${rideEsperaId}/cancel-wait`, {}, auth);
  ok(cancCedo1.status === 409, 'cancelar por espera antes de chegar dá 409');
  // Chegou: o fim da espera é a chegada + 3 minutos, e o passageiro vê.
  const chegouChat = await post(`/api/driver/rides/${rideChatId}/arrived`, {}, auth);
  ok(chegouChat.body.status === 'arrived', 'chegou no cliente da corrida do bate-papo');
  ok(chegouChat.body.waitUntil, 'corrida chegada mostra o fim da espera');
  const esperaMs = new Date(chegouChat.body.waitUntil).getTime() - new Date(chegouChat.body.arrivedAt).getTime();
  ok(Math.abs(esperaMs - 180000) < 2000, 'fim da espera = chegada + 3 minutos');
  const trackEspera = await j(`/api/rides/${rideChatId}`);
  ok(trackEspera.body.waitUntil === chegouChat.body.waitUntil, 'passageiro vê o fim da espera no acompanhamento');
  // Antes dos 3 minutos, cancelar por espera dá 409.
  const cancCedo2 = await post(`/api/driver/rides/${rideChatId}/cancel-wait`, {}, auth);
  ok(cancCedo2.status === 409, 'cancelar por espera antes dos 3 minutos dá 409');
  // Volta o relógio 4 minutos (sem esperar de verdade) e cancela.
  await pool.query('UPDATE rides SET arrived_at = $1 WHERE id = $2', [new Date(Date.now() - 4 * 60 * 1000), rideChatId]);
  const cancEspera = await post(`/api/driver/rides/${rideChatId}/cancel-wait`, {}, auth);
  ok(cancEspera.body.status === 'cancelled', 'depois dos 3 minutos, cancela por espera');
  ok(cancEspera.body.cancelReason === 'espera', 'cancelamento marcado como por espera');
  const stAposEspera = await j('/api/driver/status', { headers: auth });
  ok(stAposEspera.body.status === 'livre', 'cancelar por espera volta pra Livre');
  const trackCanc = await j(`/api/rides/${rideChatId}`);
  ok(trackCanc.body.status === 'cancelled' && trackCanc.body.cancelReason === 'espera', 'passageiro vê o cancelamento por espera');
  // Bate-papo fecha depois do cancelamento.
  const msgAposCanc = await j(`/api/rides/${rideChatId}/messages`, { headers: auth });
  ok(msgAposCanc.status === 409, 'bate-papo fecha depois do cancelamento (409)');
  const fimEspera = await post(`/api/driver/rides/${rideEsperaId}/finish`, {}, auth);
  ok(fimEspera.body.status === 'finished', 'corrida da espera finalizada (limpeza)');

  console.log('== pontos de referência da cidade ==');
  const pts = await j('/api/public/points');
  ok(pts.status === 200 && Array.isArray(pts.body), 'lista pública de pontos volta (200)');
  ok(pts.body.length === DEFAULT_POINTS.length, `lista pública tem os ${DEFAULT_POINTS.length} pontos iniciais`);
  const nomes = pts.body.map((p) => p.name);
  ok(nomes.includes('Praça da Bíblia'), 'lista tem a Praça da Bíblia');
  ok(nomes.includes('Secretaria de Saúde'), 'lista tem a Secretaria de Saúde');
  ok(nomes.includes('Farmácia Permanente') && nomes.includes('Farmácia Pague Menos'), 'lista tem farmácias');
  ok(nomes.includes('Mercado Público de Coruripe') && nomes.includes('Ponto Certo Supermercado'), 'lista tem mercados');
  ok(nomes.includes('Padaria Pop') && nomes.includes('Andrade Padaria & Pizzaria'), 'lista tem padarias');
  ok(nomes.includes('Escola Estadual Djalma Barros Siqueira') && nomes.includes('Escola Municipal Liége Gama Rocha'), 'lista tem escolas');
  ok(nomes.includes('Praia da Lagoa do Pau') && nomes.includes('Pontal de Coruripe'), 'lista tem praias');
  ok(pts.body.some((p) => p.area === 'Pindorama') && pts.body.some((p) => p.area === 'Coruripe'), 'lista tem pontos de Pindorama e de Coruripe');
  ok(pts.body.every((p) => p.name && p.address && p.type), 'todo ponto tem nome, endereço e tipo');
  ok(pts.body.every((p) => p.padrao === true), 'pontos iniciais são marcados como padrão');

  // Escolher um ponto como destino calcula o preço do mesmo jeito
  // que digitar o endereço dele: os dois passam pelo mesmo
  // {text} + geocodificação. O Nominatim é simulado (resposta
  // fixa) pra não depender da internet; as chamadas pro servidor
  // local passam direto.
  const fetchOriginal = global.fetch;
  global.fetch = async (url, opts) => {
    if (String(url).includes('nominatim.openstreetmap.org')) {
      return { ok: true, json: async () => [{ lat: '-9.7123', lon: '-36.0289', display_name: 'Ponto, Coruripe, AL' }] };
    }
    return fetchOriginal(url, opts);
  };
  const pontoBiblia = pts.body.find((p) => p.name === 'Praça da Bíblia');
  const estDigitado = await post('/api/public/estimate', { origin: origem, destination: { text: pontoBiblia.address } });
  const estPonto = await post('/api/public/estimate', { origin: origem, destination: { text: pontoBiblia.address, label: pontoBiblia.name } });
  ok(estDigitado.status === 200 && estPonto.status === 200, 'estimativa com endereço do ponto funciona (200)');
  ok(estPonto.body.km === estDigitado.body.km && estPonto.body.price === estDigitado.body.price, 'ponto escolhido e endereço digitado dão o mesmo preço');
  ok(estPonto.body.destination.label === 'Praça da Bíblia', 'estimativa com ponto mostra o nome do ponto');
  ok(Math.abs(estPonto.body.price - estPonto.body.km * 2) < 0.02, 'preço do ponto = km x R$2');
  // Corrida com ponto de referência como destino é criada direito.
  const ridePonto = await post('/api/rides', {
    name: 'Ponto', phone: '82999111999', origin: origem,
    destination: { text: pontoBiblia.address, label: pontoBiblia.name }, payment: 'dinheiro',
  });
  ok(ridePonto.status === 201, 'corrida com ponto como destino criada (201)');
  ok(ridePonto.body.destination.label === 'Praça da Bíblia', 'corrida guarda o nome do ponto como destino');
  ok(ridePonto.body.price === estPonto.body.price, 'preço da corrida com ponto = preço da estimativa');
  await post(`/api/rides/${ridePonto.body.id}/cancel`, {});
  global.fetch = fetchOriginal;

  console.log('== ADM: cadastrar e tirar pontos ==');
  const ptsSemAuth = await j('/api/admin/points');
  ok(ptsSemAuth.status === 401, 'listar pontos no ADM sem login dá 401');
  const addSemAuth = await post('/api/admin/points', { name: 'X', address: 'Rua Y, 1' });
  ok(addSemAuth.status === 401, 'cadastrar ponto sem login dá 401');
  const addSemNome = await post('/api/admin/points', { address: 'Rua Y, 1' }, auth);
  ok(addSemNome.status === 400, 'cadastrar ponto sem nome dá 400');
  const addPonto = await post('/api/admin/points', {
    name: 'Teste Ponto', address: 'Rua Teste, 1, Pindorama, Coruripe - AL', area: 'Pindorama', type: 'outro',
  }, auth);
  ok(addPonto.status === 201 && String(addPonto.body.id).startsWith('adm-'), 'dono cadastra ponto (201)');
  ok(addPonto.body.padrao === false, 'ponto do dono não é da lista inicial');
  const ptsComNovo = await j('/api/public/points');
  ok(ptsComNovo.body.some((p) => p.id === addPonto.body.id && p.name === 'Teste Ponto'), 'ponto do ADM aparece na lista do passageiro');
  ok(ptsComNovo.body.length === DEFAULT_POINTS.length + 1, 'lista pública cresce com o ponto do ADM');
  const delSemAuth = await j(`/api/admin/points/${addPonto.body.id}`, { method: 'DELETE' });
  ok(delSemAuth.status === 401, 'tirar ponto sem login dá 401');
  const delPadrao = await j('/api/admin/points/padrao-0', { method: 'DELETE', headers: auth });
  ok(delPadrao.status === 400, 'ponto da lista inicial não pode ser removido (400)');
  const delPonto = await j(`/api/admin/points/${addPonto.body.id}`, { method: 'DELETE', headers: auth });
  ok(delPonto.status === 200 && delPonto.body.ok === true, 'dono tira o ponto que cadastrou (200)');
  const ptsSemNovo = await j('/api/public/points');
  ok(!ptsSemNovo.body.some((p) => p.id === addPonto.body.id), 'ponto removido some da lista do passageiro');
  ok(ptsSemNovo.body.length === DEFAULT_POINTS.length, 'lista pública volta ao tamanho inicial');
  const delDeNovo = await j(`/api/admin/points/${addPonto.body.id}`, { method: 'DELETE', headers: auth });
  ok(delDeNovo.status === 404, 'tirar ponto que não existe dá 404');

  console.log('== endereços: pontos com coordenada e variações do Nominatim ==');
  // Todo ponto da lista inicial tem lat/lng válida na região de
  // Coruripe/Pindorama — nenhum depende do Nominatim achar o nome.
  const pts2 = await j('/api/public/points');
  ok(pts2.body.every((p) => typeof p.lat === 'number' && typeof p.lng === 'number' && p.lat > -10.5 && p.lat < -9.5 && p.lng > -36.6 && p.lng < -35.8),
    'todo ponto inicial tem coordenada válida na região de Coruripe');
  ok(DEFAULT_POINTS.every((p) => typeof p.lat === 'number' && typeof p.lng === 'number'),
    'todo DEFAULT_POINT tem lat/lng no código');

  // Ponto por id funciona SEM o Nominatim: o mock faz qualquer
  // chamada ao Nominatim explodir, e a estimativa mesmo assim
  // volta 200 — prova que a coordenada salva é usada.
  const fetchOrig2 = global.fetch;
  global.fetch = async (url, opts) => {
    if (String(url).includes('nominatim.openstreetmap.org')) throw new Error('Nominatim não pode ser chamado aqui');
    return fetchOrig2(url, opts);
  };
  const castro = pts2.body.find((p) => p.name === 'Praça Dr. Castro Azevedo');
  const mercado = pts2.body.find((p) => p.name === 'Mercado Público de Coruripe');
  const estPontoId = await post('/api/public/estimate', {
    origin: { pointId: castro.id, text: castro.address, label: castro.name },
    destination: { pointId: mercado.id, text: mercado.address, label: mercado.name },
  });
  ok(estPontoId.status === 200, 'estimativa Praça Dr. Castro Azevedo → Mercado Público por id funciona sem Nominatim');
  const kmEsperado = haversineKm({ lat: castro.lat, lng: castro.lng }, { lat: mercado.lat, lng: mercado.lng });
  ok(Math.abs(estPontoId.body.km - Math.round(kmEsperado * 100) / 100) < 0.01, 'preço do ponto por id usa as coordenadas salvas');
  ok(estPontoId.body.destination.label === 'Mercado Público de Coruripe', 'destino por id mostra o nome do ponto');
  // O mapa do motorista usa essas coordenadas: origem e destino
  // voltam com lat/lng válidos (o link do Google Maps é montado
  // com eles em motorista.js).
  ok(typeof estPontoId.body.origin.lat === 'number' && typeof estPontoId.body.destination.lat === 'number',
    'estimativa devolve lat/lng de origem e destino (abre no mapa)');
  // id de ponto desconhecido cai para o texto (compatibilidade).
  const estIdRuim = await post('/api/public/estimate', {
    origin: origem, destination: { pointId: 'padrao-9999', text: 'Rua X, 1, Coruripe, AL' },
  });
  ok(estIdRuim.status === 400, 'pointId desconhecido sem Nominatim não inventa coordenada (400)');
  global.fetch = fetchOrig2;

  // Variações do geocode: a 1ª busca volta vazia e a 2ª acerta —
  // o endereço digitado resolve mesmo assim (e sem duplicar o
  // ", Coruripe, AL" que já estava no texto).
  const fetchOrig3 = global.fetch;
  let chamadasNom = 0;
  global.fetch = async (url, opts) => {
    if (String(url).includes('nominatim.openstreetmap.org')) {
      chamadasNom++;
      if (chamadasNom === 1) return { ok: true, json: async () => [] };
      return { ok: true, json: async () => [{ lat: '-10.1273270', lon: '-36.1743937', display_name: 'Rua Lindolfo Simões, Coruripe, AL' }] };
    }
    return fetchOrig3(url, opts);
  };
  const estVar = await post('/api/public/estimate', {
    origin: origem, destination: { text: 'Rua Lindolfo Simões, 61, Centro, Coruripe - AL' },
  });
  ok(estVar.status === 200 && chamadasNom >= 2, 'endereço digitado resolve na 2ª variação do Nominatim');
  ok(Math.abs(estVar.body.destination.lat - (-10.1273270)) < 0.001, 'destino digitado ganha a coordenada da rua');
  global.fetch = fetchOrig3;

  // Endereço que não existe em nenhuma variação continua dando
  // 400 com a mensagem conhecida, sem quebrar a rota.
  const fetchOrig4 = global.fetch;
  global.fetch = async (url, opts) => {
    if (String(url).includes('nominatim.openstreetmap.org')) return { ok: true, json: async () => [] };
    return fetchOrig4(url, opts);
  };
  const estNada = await post('/api/public/estimate', {
    origin: origem, destination: { text: 'Rua Que Não Existe Xyz, 999, Coruripe, AL' },
  });
  ok(estNada.status === 400 && /Não achei esse endereço/.test(estNada.body.error || ''), 'endereço inexistente continua dando 400 com a mensagem certa');
  global.fetch = fetchOrig4;

  console.log('== sugestões de pontos e rótulo curto pro motorista ==');
  // A lógica de filtrar sugestões mora no client.js (navegador):
  // carrega o arquivo com stubs mínimos de DOM e testa a função pura.
  function elStub() {
    return {
      addEventListener() {}, removeEventListener() {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      style: {}, dataset: {}, value: '', textContent: '', innerHTML: '',
      focus() {}, click() {}, select() {}, appendChild() {},
    };
  }
  const caixa = {
    document: { querySelector: () => elStub(), querySelectorAll: () => [], createElement: () => elStub() },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: {},
    fetch: async () => ({ ok: false, json: async () => ({}) }),
    console, setInterval, clearInterval, setTimeout, clearTimeout,
    URL: { createObjectURL: () => '', revokeObjectURL: () => {} },
    Image: function () {},
  };
  vm.createContext(caixa);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, '..', 'public', 'client.js'), 'utf8')
      + '\n;globalThis.__testeCliente = { filtrarPontos, normalizarTexto };',
    caixa
  );
  const { filtrarPontos, normalizarTexto } = caixa.__testeCliente;
  const ptsLista = (await j('/api/public/points')).body;
  ok(filtrarPontos(ptsLista, 'praca').some((p) => p.name === 'Praça da Bíblia'), 'sugestão acha "Praça da Bíblia" digitando "praca" (sem acento)');
  ok(filtrarPontos(ptsLista, 'biblia').length === 1, 'sugestão "biblia" traz só a Praça da Bíblia');
  ok(filtrarPontos(ptsLista, 'FARMA').length > 0
    && filtrarPontos(ptsLista, 'FARMA').every((p) => normalizarTexto(p.name).includes('farma')),
    'sugestão "FARMA" (maiúsculo) só traz farmácias');
  ok(filtrarPontos(ptsLista, 'zzz').length === 0, 'sugestão sem combinação não traz nada');
  ok(filtrarPontos(ptsLista, '').length === 0, 'campo vazio não mostra sugestão');
  ok(filtrarPontos(ptsLista, 'a').length === 6, 'sugestão mostra no máximo 6 pontos');

  // Rótulo curto: o motorista vê só o nome do ponto, ou só o começo
  // do endereço digitado — sem bairro/cidade/CEP. O rótulo completo
  // continua guardado no banco e as coordenadas não mudam.
  await post('/api/driver/status', { status: 'livre' }, auth);
  const fetchOriginal3 = global.fetch;
  global.fetch = async (url, opts) => {
    if (String(url).includes('nominatim.openstreetmap.org')) {
      return { ok: true, json: async () => [{ lat: '-9.7123', lon: '-36.0289', display_name: 'Rua Lindolfo Simões, 431, Centro, Coruripe, AL, Brasil' }] };
    }
    return fetchOriginal3(url, opts);
  };
  const rideRua = await post('/api/rides', {
    name: 'Rua', phone: '82999111333', origin: origem,
    destination: { text: 'Rua Lindolfo Simões, 431' }, payment: 'dinheiro',
  });
  ok(rideRua.status === 201, 'corrida com rua digitada criada (201)');
  const listaMotoristaRua = await j('/api/driver/rides', { headers: auth });
  const vistaRua = listaMotoristaRua.body.find((r) => r.id === rideRua.body.id);
  ok(vistaRua && vistaRua.destination.label === 'Rua Lindolfo Simões', 'motorista vê só "Rua Lindolfo Simões", sem bairro/cidade/CEP');
  ok(vistaRua && vistaRua.destination.lat === -9.7123 && vistaRua.destination.lng === -36.0289, 'coordenadas da corrida com rua continuam exatas');
  const guardado = await pool.query('SELECT dest_label FROM rides WHERE id = $1', [rideRua.body.id]);
  ok(guardado.rows[0].dest_label === 'Rua Lindolfo Simões, 431', 'o que o passageiro digitou continua guardado no banco, sem o encurtamento');
  const ridePonto2 = await post('/api/rides', {
    name: 'Ponto2', phone: '82999111444', origin: origem,
    destination: { text: pontoBiblia.address, label: pontoBiblia.name }, payment: 'dinheiro',
  });
  const listaMotoristaPonto = await j('/api/driver/rides', { headers: auth });
  const vistaPonto = listaMotoristaPonto.body.find((r) => r.id === ridePonto2.body.id);
  ok(vistaPonto && vistaPonto.destination.label === 'Praça da Bíblia', 'motorista continua vendo só o nome do ponto');
  await post(`/api/rides/${rideRua.body.id}/cancel`, {});
  await post(`/api/rides/${ridePonto2.body.id}/cancel`, {});
  global.fetch = fetchOriginal3;


  server.close();
  console.log(`\n${pass} passaram, ${fail} falharam`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });

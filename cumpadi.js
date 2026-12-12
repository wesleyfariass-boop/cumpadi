/**
 * Cumpadi — app de corridas de passageiro (tipo 99), só o dono dirige.
 *
 * Um único servidor Express:
 *  - Passageiro em `/` (pede a corrida, vê o preço por km, acompanha)
 *  - Tela do motorista em `/motorista` (só o dono: recebe a corrida,
 *    aceita/recusa, rota, chegou, finalizou)
 *  - Painel do dono em `/admin` (corridas, tarifa R$/km, relatório do dia)
 *  - Banco Postgres via DATABASE_URL (Railway: referenciar o Postgres).
 *    Funciona também com o Postgres do Supabase (SSL já tratado no Pool).
 *  - Vercel (grátis): a entrada serverless é api/index.js, que importa
 *    este app sem escutar porta; ver vercel.json e o README.
 *    ATENÇÃO — como a Vercel trata este arquivo (mecanismo real,
 *    confirmado pelos logs ao vivo):
 *    O projeto está com o Framework Preset "Express" no painel da
 *    Vercel, e a detecção de Express da Vercel usa o campo "main" do
 *    package.json como entrada do servidor. Ela carrega esse arquivo
 *    como função serverless e exige que o export padrão seja uma
 *    função (o app Express) ou um servidor. A primeira versão se
 *    chamava server.js e exportava um objeto — 500 em "/" com
 *    "Invalid export found in module '/var/task/server.js'". Renomear
 *    para cumpadi.js NÃO adiantou: o erro só mudou para
 *    "/var/task/cumpadi.js", porque a detecção segue o "main", não o
 *    nome do arquivo. Por isso a correção é tripla: (1) o package.json
 *    NÃO tem mais campo "main"; (2) o export padrão deste arquivo É
 *    o próprio app Express (uma função), com pool/initDb/etc. pendurados
 *    nele como propriedades, então mesmo que a Vercel carregue este
 *    arquivo direto ele funciona; (3) no painel da Vercel, mudar o
 *    Framework Preset para "Other" (Settings → General), para a Vercel
 *    não tratar o projeto como Express e só construir api/index.js.
 *    Não adianta renomear o arquivo de novo — o gatilho é o "main".
 *
 * Regras de negócio (confirmadas pelo dono):
 *  - Só ele dirige: não há cadastro de motorista, nem oferta para vários.
 *    O pedido da corrida vai direto pra tela dele; ele aceita ou recusa.
 *  - Status do motorista: Livre, Em outra corrida (automático) ou Off.
 *    Livre recebe corridas; em outra corrida e Off não. Aceitar uma
 *    corrida mostra "Em outra corrida" sozinho; finalizar volta pra
 *    Livre sozinho. Ele nunca aperta "Em outra corrida" — não há botão.
 *    Preço e total são calculados no servidor, nunca no que o navegador manda.
 *  - Distância: geocodificação dos endereços no OpenStreetMap Nominatim
 *    (grátis, sem chave) + distância haversine. Com coordenadas (GPS do
 *    celular) não precisa geocodificar.
 *  - Pagamento: o passageiro escolhe Pix ou dinheiro ao pedir, mas só
 *    paga NO FIM da corrida: na tela de acompanhamento aparece o valor
 *    final com o Pix do dono (QR Code / copia-e-cola) ou o valor em
 *    dinheiro, e o motorista confirma com "Pagamento recebido".
 *    Nada é cobrado nem confirmado antes da corrida terminar.
 *  - Recusa: a corrida volta a ficar aguardando (o passageiro continua
 *    esperando e pode cancelar).
 */
'use strict';

const express = require('express');
const crypto = require('crypto');
const path = require('path');
const QRCode = require('qrcode');
const { Pool } = require('pg');

const PORT = process.env.PORT || 3000;
const TZ = 'America/Maceio';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'cumpadi123';
const TOKEN_SECRET = process.env.ADMIN_TOKEN_SECRET || crypto.randomBytes(32).toString('hex');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // Supabase exige SSL (assim como Railway/Render/Neon). A URL do Supabase
  // contém "supabase"; PGSSLMODE=require também liga o SSL.
  ssl: (process.env.DATABASE_URL && /railway|render|neon|supabase/i.test(process.env.DATABASE_URL))
      || process.env.PGSSLMODE === 'require'
    ? { rejectUnauthorized: false }
    : undefined,
});

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

/* Inicialização preguiçosa do banco, só nas rotas /api.
 * O Railway chama initDb() no boot (main), e api/index.js chama antes
 * de repassar a requisição — mas se a Vercel algum dia carregar este
 * arquivo direto como entrada (preset Express), nenhuma dessas duas
 * chamadas acontece. Este middleware garante que as tabelas existam
 * antes da primeira rota de API, em qualquer entrada: a promise é
 * memorizada, então inicializações concorrentes viram uma só, e se
 * falhar ela é descartada para tentar de novo na próxima requisição.
 * Fica só em /api para as páginas estáticas não dependerem do banco. */
let dbReady = null;
function ensureDb(req, res, next) {
  if (!dbReady) {
    dbReady = initDb().catch((err) => { dbReady = null; throw err; });
  }
  dbReady.then(() => next()).catch(next);
}
app.use('/api', ensureDb);

/* Páginas do motorista e do ADM. Os links de navegação de todas as
 * páginas apontam para /motorista e /admin (sem .html), e o
 * express.static sozinho NÃO resolve esses caminhos — ele só serve o
 * arquivo exato (/motorista.html). Sem estas rotas, /motorista e
 * /admin davam 404 e as telas do motorista e do ADM eram
 * inalcançáveis pelos próprios links do app. */
app.get('/motorista', (req, res) => res.sendFile(path.join(__dirname, 'public', 'motorista.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));

/* ------------------------------------------------------------------ */
/* Utilidades                                                          */
/* ------------------------------------------------------------------ */

const BRL = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function signToken(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyToken(token) {
  if (!token) return null;
  const [body, sig] = String(token).split('.');
  if (!body || !sig) return null;
  const expect = crypto.createHmac('sha256', TOKEN_SECRET).update(body).digest('base64url');
  if (!safeEqual(sig, expect)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!p.exp || Date.now() > p.exp) return null;
    return p;
  } catch { return null; }
}

function requireOwner(req, res, next) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  const p = verifyToken(token);
  if (!p || p.role !== 'owner') return res.status(401).json({ error: 'Não autorizado' });
  req.owner = p;
  next();
}

/* Senha do passageiro: mesmo approach do login do dono (sha256,
 * sem guardar a senha em texto), com o telefone misturado no hash
 * pra uma senha igual não dar o mesmo hash em duas contas. */
function passengerHash(phone, password) {
  return sha256(`${phone}:${password}`);
}

/* Login do passageiro: o token carrega role 'passenger' e o
 * telefone da conta. O passageiro só enxerga o próprio cadastro —
 * não há como pedir o perfil de outro número. */
function requirePassenger(req, res, next) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  const p = verifyToken(token);
  if (!p || p.role !== 'passenger' || !p.phone) return res.status(401).json({ error: 'Entre na sua conta.' });
  req.passenger = p;
  next();
}

/* Token de passageiro (opcional) que veio com a requisição, ou null.
 * Usado no pedido de corrida: quando o passageiro logado pede uma
 * corrida com o próprio número, o pré-cadastro é atualizado com os
 * dados da corrida. Sem token (convidado), não há atualização de
 * cadastro que já tenha senha — senão qualquer um poderia mudar o
 * cadastro de outra pessoa só pedindo uma corrida com o número dela. */
function passengerToken(req) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  const p = verifyToken(token);
  return (p && p.role === 'passenger' && p.phone) ? p : null;
}

/** Data/hora atuais no fuso. Retorna { date: 'YYYY-MM-DD', hhmm: 'HH:MM' }. */
function nowInTZ(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t).value;
  return { date: `${get('year')}-${get('month')}-${get('day')}`, hhmm: `${get('hour')}:${get('minute')}` };
}

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

/* Distância haversine em km entre dois pontos {lat, lng}. */
function haversineKm(a, b) {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const la1 = (a.lat * Math.PI) / 180;
  const la2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Geocodifica um endereço no Nominatim (OSM). Retorna {lat, lng, label} ou null. */
async function geocode(text) {
  const q = String(text || '').trim();
  if (!q) return null;
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=br&q=${encodeURIComponent(q + ', Coruripe, AL')}`;
  const r = await fetch(url, { headers: { 'User-Agent': 'CumpadiRides/1.0' } });
  if (!r.ok) return null;
  const arr = await r.json();
  if (!arr || !arr.length) return null;
  return { lat: Number(arr[0].lat), lng: Number(arr[0].lon), label: arr[0].display_name };
}

/**
 * Resolve um ponto: {lat, lng} direto, ou {text} geocodificado.
 * Retorna {lat, lng, label} ou lança Error('endereco_nao_encontrado').
 */
async function resolvePoint(p) {
  if (!p) throw new Error('endereco_invalido');
  if (typeof p.lat === 'number' && typeof p.lng === 'number') {
    return { lat: p.lat, lng: p.lng, label: p.label || 'Minha localização' };
  }
  if (typeof p.text === 'string' && p.text.trim()) {
    const g = await geocode(p.text);
    if (!g) throw new Error('endereco_nao_encontrado');
    // Quando o passageiro escolheu um ponto de referência, o rótulo
    // da corrida é o nome do ponto (ex.: "Praça da Bíblia") e o
    // endereço geocodificado é o endereço do ponto.
    return { lat: g.lat, lng: g.lng, label: (typeof p.label === 'string' && p.label.trim()) || p.text.trim() };
  }
  throw new Error('endereco_invalido');
}

function priceForKm(km, farePerKm) {
  const price = Math.round(km * Number(farePerKm) * 100) / 100;
  return { km: Math.round(km * 100) / 100, price };
}

/* Foto do passageiro (opcional): o navegador manda um data URL
 * (JPEG ou PNG, já redimensionado no cliente). Limite de ~300 KB
 * para a foto não estourar o banco nem o limite de 1 MB do JSON.
 * Retorna a string limpa, ou null quando não veio foto.
 * Lança Error('foto_invalida') ou Error('foto_grande'). */
const MAX_PHOTO_BYTES = 300 * 1024;
function validatePhoto(photo) {
  if (photo === undefined || photo === null || photo === '') return null;
  if (typeof photo !== 'string') throw new Error('foto_invalida');
  const p = photo.trim();
  const m = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(p);
  if (!m) throw new Error('foto_invalida');
  const bytes = Math.ceil(m[2].length * 3 / 4);
  if (bytes > MAX_PHOTO_BYTES) throw new Error('foto_grande');
  return p;
}

/* ------------------------------------------------------------------ */
/* Pontos de referência da cidade                                      */
/*                                                                     */
/* Muita gente não sabe a rua exata — então o passageiro pode         */
/* escolher um lugar conhecido (praça, farmácia, mercado, padaria,    */
/* escola...) em vez de digitar o endereço. Cada ponto tem nome e     */
/* endereço pesquisável em Pindorama ou Coruripe - AL. A lista        */
/* inicial é esta; o dono pode acrescentar e tirar pontos no ADM      */
/* (os pontos dele ficam no banco e se juntam a esta lista).           */
/* ------------------------------------------------------------------ */

const DEFAULT_POINTS = [
  // Pindorama
  { name: 'Praça da Bíblia', address: 'Praça da Bíblia, Pindorama, Coruripe - AL', area: 'Pindorama', type: 'praça' },
  { name: 'Secretaria de Saúde', address: 'Secretaria de Saúde, Pindorama, Coruripe - AL', area: 'Pindorama', type: 'saúde' },
  { name: 'Igreja Nossa Senhora Assunta ao Céu — Praça da Matriz', address: 'Praça da Matriz, Pindorama, Coruripe - AL', area: 'Pindorama', type: 'igreja' },
  { name: 'UBS Delfiro Moreno', address: 'Avenida Camacari, Pindorama, Coruripe - AL', area: 'Pindorama', type: 'saúde' },
  { name: 'Igreja Peniel', address: 'Igreja Peniel, Pindorama, Coruripe - AL', area: 'Pindorama', type: 'igreja' },
  { name: 'Cooperativa Pindorama', address: 'Avenida Vereador Jorge Venâncio Rocha dos Santos, Pindorama, Coruripe - AL', area: 'Pindorama', type: 'outro' },
  { name: 'Avenida Flamengo', address: 'Avenida Flamengo, Pindorama, Coruripe - AL', area: 'Pindorama', type: 'outro' },
  { name: 'Farmácia Central da Pindorama', address: 'Farmácia Central da Pindorama, Pindorama, Coruripe - AL', area: 'Pindorama', type: 'farmácia' },
  { name: 'M W Farma', address: 'Rua Centro Comercial Domerindo Luiz de Franca, 64, Colônia de Pindorama, Coruripe - AL', area: 'Pindorama', type: 'farmácia' },
  { name: 'FarmaLins Pindorama', address: 'Avenida Vereador Venâncio Rocha dos Santos, 362, Pindorama, Coruripe - AL', area: 'Pindorama', type: 'farmácia' },
  { name: 'Mercado Pindorama', address: 'Avenida Vereador Jorge Venâncio Rocha dos Santos, Pindorama, Coruripe - AL', area: 'Pindorama', type: 'mercado' },
  { name: 'Mercadinho Pindorama', address: 'Rua Getúlio Vargas, 82, Colônia Pindorama, Coruripe - AL', area: 'Pindorama', type: 'mercado' },
  { name: 'Mercado Pais e Filhos', address: 'Rua do México, 42, Pindorama, Coruripe - AL', area: 'Pindorama', type: 'mercado' },
  { name: 'JES Supermercado', address: 'Rua Tamandaré, 74, Pindorama, Coruripe - AL', area: 'Pindorama', type: 'mercado' },
  { name: 'Mercadinho Samara', address: 'Rua Getúlio Vargas, 22, Colônia Pindorama, Coruripe - AL', area: 'Pindorama', type: 'mercado' },
  { name: 'EMEB Profª Maria Rocha Santos Silva', address: 'EMEB Profª Maria Rocha Santos Silva, Pindorama, Coruripe - AL', area: 'Pindorama', type: 'escola' },
  { name: 'Creche Municipal Edelmo Raimundo de Azevedo Silva', address: 'Creche Municipal Edelmo Raimundo de Azevedo Silva, Pindorama, Coruripe - AL', area: 'Pindorama', type: 'escola' },
  // Coruripe (centro)
  { name: 'Praça Dr. Castro Azevedo', address: 'Praça Dr. Castro Azevedo, Centro, Coruripe - AL', area: 'Coruripe', type: 'praça' },
  { name: 'Igreja Matriz Nossa Senhora da Imaculada Conceição', address: 'Igreja Matriz Nossa Senhora da Imaculada Conceição, Praça Dr. Castro Azevedo, Centro, Coruripe - AL', area: 'Coruripe', type: 'igreja' },
  { name: 'Mercado Público de Coruripe', address: 'Mercado Público de Coruripe, Praça Dr. Castro Azevedo, Centro, Coruripe - AL', area: 'Coruripe', type: 'mercado' },
  { name: 'Pontal de Coruripe', address: 'Pontal de Coruripe, Coruripe - AL', area: 'Coruripe', type: 'praia' },
  { name: 'Praia da Lagoa do Pau', address: 'Praia da Lagoa do Pau, Coruripe - AL', area: 'Coruripe', type: 'praia' },
  { name: 'Farmácia Permanente', address: 'Rua Lindolfo Simões, 61, Centro, Coruripe - AL', area: 'Coruripe', type: 'farmácia' },
  { name: 'Farmácia Pague Menos', address: 'Rua Lindolfo Simões, 74, Centro, Coruripe - AL', area: 'Coruripe', type: 'farmácia' },
  { name: 'DroFarma', address: 'Rua Lindolfo Simões, 95, Centro, Coruripe - AL', area: 'Coruripe', type: 'farmácia' },
  { name: 'Farmácia Maurício', address: 'Rua Lindolfo Simões, 95, Centro, Coruripe - AL', area: 'Coruripe', type: 'farmácia' },
  { name: 'Farmácia do Baratinho', address: 'Rua Antônio Luiz dos Santos, 18, Centro, Coruripe - AL', area: 'Coruripe', type: 'farmácia' },
  { name: 'Drogaria Perpétuo Socorro', address: 'Alameda João Herculano de Souza, 96, Tércio Wanderley, Coruripe - AL', area: 'Coruripe', type: 'farmácia' },
  { name: 'Drogaria Top Farma', address: 'Avenida Luís Lima Beltrão, Coruripe - AL', area: 'Coruripe', type: 'farmácia' },
  { name: 'Rimed Farma', address: 'Avenida Luís Lima Beltrão, 68, Coruripe - AL', area: 'Coruripe', type: 'farmácia' },
  { name: 'Farmácia Central (SUS)', address: 'Rua das Vassouras, Centro, Coruripe - AL', area: 'Coruripe', type: 'farmácia' },
  { name: 'Ponto Certo Supermercado', address: 'Rua do Campo, 132, Botafogo, Coruripe - AL', area: 'Coruripe', type: 'mercado' },
  { name: 'Mercado Novo Horizonte', address: 'Rua Alameda Celso Amabilio, 338, Barro Preto 2, Coruripe - AL', area: 'Coruripe', type: 'mercado' },
  { name: 'Supermercado Alfa', address: 'Rua Antônio Luiz dos Santos, 345, Coruripe - AL', area: 'Coruripe', type: 'mercado' },
  { name: 'RJS Supermercado', address: 'Rua Manoel Adeildo da Silva Peroba, 11, Pontal de Coruripe, Coruripe - AL', area: 'Coruripe', type: 'mercado' },
  { name: 'Andrade Padaria & Pizzaria', address: 'Avenida Floriano Peixoto, 330, Centro, Coruripe - AL', area: 'Coruripe', type: 'padaria' },
  { name: 'Padaria Pop', address: 'Rua Dr. Manoel de Lima Castro, 347, Coruripe - AL', area: 'Coruripe', type: 'padaria' },
  { name: 'Panificação Sabor Real', address: 'Rua do Futuro, 330, Centro, Coruripe - AL', area: 'Coruripe', type: 'padaria' },
  { name: 'Padaria e Lanchonete Bom Gosto', address: 'Rua Cecília Araújo Lessa, 4, Quadra I, Coruripe - AL', area: 'Coruripe', type: 'padaria' },
  { name: 'Padaria da Quitéria', address: 'Conjunto Habitacional Joaquim Beltrão Siqueira, 56, Coruripe - AL', area: 'Coruripe', type: 'padaria' },
  { name: 'Escola Estadual Djalma Barros Siqueira', address: 'Rua Pernambuco Novo, Coruripe - AL', area: 'Coruripe', type: 'escola' },
  { name: 'Escola Estadual Deputado João Beltrão', address: 'Escola Estadual Deputado João Beltrão, Coruripe - AL', area: 'Coruripe', type: 'escola' },
  { name: 'Escola Municipal Liége Gama Rocha', address: 'Rua Lindolfo Simões, 431, Centro, Coruripe - AL', area: 'Coruripe', type: 'escola' },
  { name: 'Escola Municipal Engenheiro Guttemberg Breda Neto', address: 'Rua das Vassouras, Coruripe - AL', area: 'Coruripe', type: 'escola' },
  { name: 'Centro Educacional de Coruripe', address: 'Rua Pernambuco Novo, Coruripe - AL', area: 'Coruripe', type: 'escola' },
  { name: 'Escola Tia Ana', address: 'Rua Dr. Isaías Aranda, 312, Coruripe - AL', area: 'Coruripe', type: 'escola' },
  { name: 'Escola Técnica Irena Sendler', address: 'Avenida Anfrísio de Castro Lessa Santos, Coruripe - AL', area: 'Coruripe', type: 'escola' },
  { name: 'EMEB Buarque José da Silva', address: 'Rua da Liberdade, 56, Coruripe - AL', area: 'Coruripe', type: 'escola' },
];

/** Lista completa de pontos: os da lista inicial + os que o dono
 *  cadastrou no ADM (guardados no banco). Os do ADM vêm primeiro
 *  dentro de cada área, e cada ponto carrega `padrao` (true = da
 *  lista inicial, false = cadastrado pelo dono). */
async function getPoints() {
  const { rows } = await pool.query(
    'SELECT id, name, address, area, type FROM reference_points ORDER BY area, name'
  );
  const custom = rows.map((r) => ({
    id: `adm-${r.id}`, name: r.name, address: r.address,
    area: r.area || 'Coruripe', type: r.type || 'outro', padrao: false,
  }));
  const padrao = DEFAULT_POINTS.map((p, i) => ({ id: `padrao-${i}`, ...p, padrao: true }));
  return [...custom, ...padrao];
}

/* ------------------------------------------------------------------ */
/* Pix copia-e-cola (BR Code estático, padrão do Banco Central)        */
/* ------------------------------------------------------------------ */

function emv(id, value) {
  return id + String(value.length).padStart(2, '0') + value;
}

function pixPayload(key, amount, name, city) {
  const gui = emv('00', 'br.gov.bcb.pix') + emv('01', String(key));
  let p = '';
  p += emv('00', '01');                 // Payload Format Indicator
  p += emv('26', gui);                  // Merchant Account Information
  p += emv('52', '0000');               // MCC
  p += emv('53', '986');                // moeda BRL
  p += emv('54', Number(amount).toFixed(2));
  p += emv('58', 'BR');                 // país
  p += emv('59', String(name || 'Cumpadi').slice(0, 25));
  p += emv('60', String(city || 'Coruripe').slice(0, 15));
  p += emv('62', emv('05', 'CUMPADI'));
  p += '6304';
  const crc = crc16ccitt(p);
  return p + crc;
}

function crc16ccitt(str) {
  let crc = 0xffff;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1);
      crc &= 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/* ------------------------------------------------------------------ */
/* Banco: tabelas + seed                                               */
/* ------------------------------------------------------------------ */

async function initDbReal() {
  // Na Vercel, vários "cold starts" podem rodar este DDL ao mesmo tempo
  // contra o mesmo Postgres. O `CREATE TABLE IF NOT EXISTS` não é
  // atômico entre sessões: duas criando a tabela juntas colidem no
  // catálogo e uma delas falha com "duplicate key value violates unique
  // constraint 'pg_type_typname_nsp_index'" (a tabela cria um tipo
  // composto em pg_type). Isso não é erro de verdade — a outra sessão
  // criou a tabela — então esses códigos são engolidos e o seed segue.
  // Qualquer outro erro continua explodindo, como antes.
  try {
    await pool.query(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS rides (
      id SERIAL PRIMARY KEY,
      ride_date DATE NOT NULL,
      passenger_name TEXT NOT NULL,
      passenger_phone TEXT NOT NULL,
      origin_label TEXT NOT NULL,
      origin_lat DOUBLE PRECISION,
      origin_lng DOUBLE PRECISION,
      dest_label TEXT NOT NULL,
      dest_lat DOUBLE PRECISION,
      dest_lng DOUBLE PRECISION,
      distance_km NUMERIC(8,2) NOT NULL,
      price NUMERIC(10,2) NOT NULL,
      fare_per_km NUMERIC(6,2) NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'dinheiro',
      payment_status TEXT NOT NULL DEFAULT 'pending',
      status TEXT NOT NULL DEFAULT 'requested',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      accepted_at TIMESTAMPTZ,
      arrived_at TIMESTAMPTZ,
      started_at TIMESTAMPTZ,
      finished_at TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS passengers (
      phone TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      photo TEXT,
      address TEXT,
      password_hash TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS ride_messages (
      id SERIAL PRIMARY KEY,
      ride_id INTEGER NOT NULL,
      sender TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS reference_points (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      address TEXT NOT NULL,
      area TEXT NOT NULL DEFAULT 'Coruripe',
      type TEXT NOT NULL DEFAULT 'outro',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  } catch (err) {
    // 42710 duplicate_object, 42P07 duplicate_table, 23505 unique_violation
    if (!['42710', '42P07', '23505'].includes(err && err.code)) throw err;
  }
  // Coluna da foto do passageiro (adicionada depois do lançamento):
  // o CREATE TABLE acima não muda tabelas que já existem, então a
  // coluna entra por ALTER. Rodar de novo não pode quebrar: no
  // Postgres de verdade, coluna duplicada é o erro 42701; na pg-mem
  // dos testes o erro vem sem código, com "already exists" na
  // mensagem. Corrida entre cold starts cai nos mesmos códigos do DDL.
  try {
    await pool.query('ALTER TABLE rides ADD COLUMN passenger_photo TEXT');
  } catch (err) {
    const code = err && err.code;
    const msg = String((err && err.message) || '');
    if (!['42701', '42710', '42P07', '23505'].includes(code) && !/already exists/i.test(msg)) throw err;
  }
  // Senha do passageiro (login próprio, adicionado depois do
  // lançamento): mesma tolerância a coluna duplicada / corrida.
  try {
    await pool.query('ALTER TABLE passengers ADD COLUMN password_hash TEXT');
  } catch (err) {
    const code = err && err.code;
    const msg = String((err && err.message) || '');
    if (!['42701', '42710', '42P07', '23505'].includes(code) && !/already exists/i.test(msg)) throw err;
  }
  // Motivo do cancelamento (ex.: 'espera' quando ele cancela depois
  // dos 3 minutos de espera no local): mesma tolerância.
  try {
    await pool.query('ALTER TABLE rides ADD COLUMN cancel_reason TEXT');
  } catch (err) {
    const code = err && err.code;
    const msg = String((err && err.message) || '');
    if (!['42701', '42710', '42P07', '23505'].includes(code) && !/already exists/i.test(msg)) throw err;
  }
  await pool.query(`
    INSERT INTO settings (key, value) VALUES
      ('app_name', 'Cumpadi'),
      ('fare_per_km', '2.00'),
      ('driver_name', 'Cumpadi'),
      ('vehicle', ''),
      ('pix_key', ''),
      ('driver_status', 'off'),
      ('password_hash', $1)
    ON CONFLICT (key) DO NOTHING;
  `, [sha256(ADMIN_PASSWORD)]);
}

/* initDb() é memorizado por processo: a primeira chamada executa o DDL
 * e o seed, as seguintes devolvem a mesma promise. Isso importa por
 * dois motivos: (1) no serverless, api/index.js e o middleware
 * ensureDb chamariam initDb ao mesmo tempo num cold start — sem a
 * memoização, dois DDLs concorrentes colidiriam no catálogo do
 * Postgres; (2) o pg-mem dos testes não aceita rodar o mesmo
 * CREATE TABLE IF NOT EXISTS duas vezes (a segunda explode com
 * "NotSupported" nos constraints). Se falhar, a promise é descartada
 * para a próxima chamada tentar de novo. */
let dbInitPromise = null;
async function initDb() {
  if (!dbInitPromise) {
    dbInitPromise = initDbReal().catch((err) => { dbInitPromise = null; throw err; });
  }
  return dbInitPromise;
}

async function getSettings() {
  const { rows } = await pool.query('SELECT key, value FROM settings');
  const s = {};
  for (const r of rows) s[r.key] = r.value;
  return {
    appName: s.app_name || 'Cumpadi',
    farePerKm: Number(s.fare_per_km || 2),
    driverName: s.driver_name || 'Cumpadi',
    vehicle: s.vehicle || '',
    pixKey: s.pix_key || '',
    driverStatus: DRIVER_STATUSES.includes(s.driver_status) ? s.driver_status : 'off',
  };
}

const DRIVER_STATUSES = ['livre', 'em_corrida', 'off'];

/* Bate-papo e espera: a conversa só abre depois que o motorista
 * aceita a corrida; ao chegar no cliente, começa a espera máxima
 * de 3 minutos — passou disso, ele pode cancelar por espera. */
const CHAT_STATUSES = ['accepted', 'arrived', 'on_trip'];
const MAX_MSG_CHARS = 500;
const WAIT_MS = 3 * 60 * 1000;

function waitUntilFor(arrivedAt) {
  if (!arrivedAt) return null;
  return new Date(new Date(arrivedAt).getTime() + WAIT_MS).toISOString();
}

/** Grava o status do motorista (Livre / Em outra corrida / Off). */
async function setDriverStatus(status) {
  await pool.query(
    "INSERT INTO settings (key, value) VALUES ('driver_status', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
    [status]
  );
}

async function getPasswordHash() {
  const { rows } = await pool.query("SELECT value FROM settings WHERE key = 'password_hash'");
  return rows.length ? rows[0].value : sha256(ADMIN_PASSWORD);
}

/* Rótulo curto pro motorista e pro ADM: só o nome do ponto de
 * referência, ou o primeiro trecho do endereço digitado (rua, sem
 * bairro/cidade/CEP/país). O rótulo completo e as coordenadas ficam
 * guardados no banco — o mapa e o preço não mudam. Se o endereço
 * começar só com o número ("431, Rua..."), leva o número junto. */
function rotuloCurto(label) {
  const partes = String(label || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!partes.length) return String(label || '');
  if (/^\d+$/.test(partes[0]) && partes[1]) return `${partes[0]}, ${partes[1]}`;
  return partes[0];
}

function rideOut(r) {
  return {
    id: r.id,
    date: r.ride_date instanceof Date ? r.ride_date.toISOString().slice(0, 10) : String(r.ride_date).slice(0, 10),
    passenger: { name: r.passenger_name, phone: r.passenger_phone },
    photo: r.passenger_photo || null,
    origin: { label: rotuloCurto(r.origin_label), lat: r.origin_lat, lng: r.origin_lng },
    destination: { label: rotuloCurto(r.dest_label), lat: r.dest_lat, lng: r.dest_lng },
    distanceKm: Number(r.distance_km),
    price: Number(r.price),
    farePerKm: Number(r.fare_per_km),
    paymentMethod: r.payment_method,
    paymentStatus: r.payment_status,
    status: r.status,
    createdAt: r.created_at,
    acceptedAt: r.accepted_at,
    arrivedAt: r.arrived_at,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    // Fim da espera de 3 minutos, contada da chegada no cliente.
    waitUntil: waitUntilFor(r.arrived_at),
    cancelReason: r.cancel_reason || null,
  };
}

/* Só o que o passageiro pode ver (sem dados do dono). */
function ridePublic(r) {
  const o = rideOut(r);
  return {
    id: o.id,
    origin: o.origin,
    destination: o.destination,
    distanceKm: o.distanceKm,
    price: o.price,
    paymentMethod: o.paymentMethod,
    paymentStatus: o.paymentStatus,
    status: o.status,
    createdAt: o.createdAt,
    arrivedAt: o.arrivedAt,
    waitUntil: o.waitUntil,
    cancelReason: o.cancelReason,
  };
}

/* Pré-cadastro do passageiro: lembra nome, foto de perfil e
 * endereço por WhatsApp. A foto e o endereço só são atualizados
 * quando a corrida traz um novo; sem foto/endereço novo, o cadastro
 * antigo é mantido. Feito com SELECT + INSERT/UPDATE (em vez de ON
 * CONFLICT) porque a pg-mem dos testes não aceita ON CONFLICT com
 * COALESCE na tabela.
 *
 * SEGURANÇA: se o telefone já tem conta com senha (password_hash),
 * uma corrida de convidado NÃO atualiza o cadastro — só o próprio
 * passageiro logado (force=true, telefone do token igual ao da
 * corrida) pode atualizar. Sem isso, qualquer um mudaria o cadastro
 * de outra pessoa pedindo uma corrida com o número dela. */
async function upsertPassenger({ name, phone, photo, address }, opts) {
  const force = !!(opts && opts.force);
  const { rows } = await pool.query('SELECT * FROM passengers WHERE phone = $1', [phone]);
  if (!rows.length) {
    await pool.query(
      'INSERT INTO passengers (phone, name, photo, address, updated_at) VALUES ($1, $2, $3, $4, NOW())',
      [phone, name, photo || null, address || null]
    );
    return;
  }
  if (rows[0].password_hash && !force) return;
  await pool.query(
    `UPDATE passengers SET name = $2,
       photo = COALESCE($3, photo),
       address = COALESCE($4, address),
       updated_at = NOW() WHERE phone = $1`,
    [phone, name, photo || null, address || null]
  );
}

/* ------------------------------------------------------------------ */
/* Rotas públicas                                                      */
/* ------------------------------------------------------------------ */

app.get('/api/health', (req, res) => res.json({ ok: true }));

/* ------------------------------------------------------------------ */
/* Conta do passageiro (login próprio)                                 */
/*                                                                     */
/* O pré-cadastro era restaurado só digitando o WhatsApp — qualquer   */
/* um que soubesse o número via nome, foto e endereço de outra        */
/* pessoa. Agora o passageiro cria a própria conta (nome, WhatsApp,   */
/* senha, foto de perfil e endereço) e entra com WhatsApp + senha.    */
/* O perfil só é devolvido/alterado com o token da própria conta;     */
/* não há mais restauração por número sem login. A senha nunca é      */
/* guardada em texto — só o hash sha256, igual ao login do dono.      */
/* ------------------------------------------------------------------ */

/** Passageiro cria a própria conta. Se o número já tem cadastro de
 *  corrida de convidado (sem senha), o cadastro é aproveitado:
 *  a senha é definida e nome, foto e endereço antigos são mantidos. */
app.post('/api/passenger/register', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  const phone = String(b.phone || '').trim().replace(/\D/g, '');
  const password = String(b.password || '');
  if (!name || phone.length < 10) {
    return res.status(400).json({ error: 'Informe seu nome e um WhatsApp válido.' });
  }
  if (password.length < 4) {
    return res.status(400).json({ error: 'Crie uma senha com pelo menos 4 letras ou números.' });
  }
  let photo = null;
  try {
    photo = validatePhoto(b.photo);
  } catch (e) {
    if (e.message === 'foto_grande') {
      return res.status(400).json({ error: 'Foto muito grande. Tire outra foto.' });
    }
    return res.status(400).json({ error: 'Foto inválida. Envie uma foto JPG ou PNG.' });
  }
  const address = typeof b.address === 'string' ? b.address.trim().slice(0, 200) || null : null;
  const hash = passengerHash(phone, password);
  const { rows } = await pool.query('SELECT * FROM passengers WHERE phone = $1', [phone]);
  if (rows.length && rows[0].password_hash) {
    return res.status(409).json({ error: 'Esse WhatsApp já tem uma conta. Entre com sua senha.' });
  }
  if (rows.length) {
    await pool.query(
      `UPDATE passengers SET name = $2, password_hash = $3,
         photo = COALESCE($4, photo), address = COALESCE($5, address),
         updated_at = NOW() WHERE phone = $1`,
      [phone, name, hash, photo, address]
    );
  } else {
    await pool.query(
      'INSERT INTO passengers (phone, name, photo, address, password_hash, updated_at) VALUES ($1, $2, $3, $4, $5, NOW())',
      [phone, name, photo, address, hash]
    );
  }
  const token = signToken({ role: 'passenger', phone, exp: Date.now() + 30 * 24 * 3600 * 1000 });
  const { rows: fresh } = await pool.query('SELECT * FROM passengers WHERE phone = $1', [phone]);
  res.status(201).json({
    token,
    name: fresh[0].name,
    phone: fresh[0].phone,
    photo: fresh[0].photo || null,
    address: fresh[0].address || null,
  });
}));

/** Passageiro entra com WhatsApp + senha. */
app.post('/api/passenger/login', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const phone = String(b.phone || '').trim().replace(/\D/g, '');
  const password = String(b.password || '');
  const { rows } = await pool.query('SELECT * FROM passengers WHERE phone = $1', [phone]);
  if (!rows.length || !rows[0].password_hash) {
    return res.status(401).json({ error: 'WhatsApp ou senha errada.' });
  }
  if (!safeEqual(passengerHash(phone, password), rows[0].password_hash)) {
    return res.status(401).json({ error: 'WhatsApp ou senha errada.' });
  }
  const token = signToken({ role: 'passenger', phone, exp: Date.now() + 30 * 24 * 3600 * 1000 });
  res.json({
    token,
    name: rows[0].name,
    phone: rows[0].phone,
    photo: rows[0].photo || null,
    address: rows[0].address || null,
  });
}));

/** O próprio perfil (só com o login dele). */
app.get('/api/passenger/profile', requirePassenger, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM passengers WHERE phone = $1', [req.passenger.phone]);
  if (!rows.length) return res.status(404).json({ error: 'Cadastro não encontrado.' });
  res.json({
    name: rows[0].name,
    phone: rows[0].phone,
    photo: rows[0].photo || null,
    address: rows[0].address || null,
  });
}));

/** O passageiro edita o próprio cadastro (nome, foto, endereço).
 *  Foto e endereço: ausente mantém, null limpa, valor novo troca. */
app.put('/api/passenger/profile', requirePassenger, asyncHandler(async (req, res) => {
  const b = req.body || {};
  const name = typeof b.name === 'string' ? b.name.trim() : undefined;
  if (name !== undefined && !name) {
    return res.status(400).json({ error: 'Informe seu nome.' });
  }
  let photo;
  let photoSet = false;
  if (b.photo !== undefined) {
    photoSet = true;
    if (b.photo === null || b.photo === '') {
      photo = null;
    } else {
      try {
        photo = validatePhoto(b.photo);
      } catch (e) {
        if (e.message === 'foto_grande') {
          return res.status(400).json({ error: 'Foto muito grande. Tire outra foto.' });
        }
        return res.status(400).json({ error: 'Foto inválida. Envie uma foto JPG ou PNG.' });
      }
    }
  }
  let address;
  let addressSet = false;
  if (b.address !== undefined) {
    addressSet = true;
    address = typeof b.address === 'string' ? b.address.trim().slice(0, 200) || null : null;
  }
  const sets = [];
  const vals = [req.passenger.phone];
  if (name !== undefined) {
    vals.push(name);
    sets.push(`name = $${vals.length}`);
  }
  if (photoSet) {
    vals.push(photo);
    sets.push(`photo = $${vals.length}`);
  }
  if (addressSet) {
    vals.push(address);
    sets.push(`address = $${vals.length}`);
  }
  if (!sets.length) {
    return res.status(400).json({ error: 'Nada pra salvar.' });
  }
  sets.push('updated_at = NOW()');
  await pool.query(`UPDATE passengers SET ${sets.join(', ')} WHERE phone = $1`, vals);
  const { rows } = await pool.query('SELECT * FROM passengers WHERE phone = $1', [req.passenger.phone]);
  res.json({
    name: rows[0].name,
    phone: rows[0].phone,
    photo: rows[0].photo || null,
    address: rows[0].address || null,
  });
}));

app.get('/api/public/fare', asyncHandler(async (req, res) => {
  const s = await getSettings();
  res.json({ appName: s.appName, farePerKm: s.farePerKm, driverName: s.driverName, vehicle: s.vehicle });
}));

/** Pontos de referência da cidade (lista inicial + os do ADM).
 *  Público, sem login — é só a lista de lugares conhecidos. */
app.get('/api/public/points', asyncHandler(async (req, res) => {
  res.json(await getPoints());
}));

/** Estima distância e preço antes de pedir a corrida. */
app.post('/api/public/estimate', asyncHandler(async (req, res) => {
  const s = await getSettings();
  let origin, dest;
  try {
    origin = await resolvePoint(req.body && req.body.origin);
    dest = await resolvePoint(req.body && req.body.destination);
  } catch (e) {
    if (e.message === 'endereco_nao_encontrado') {
      return res.status(400).json({ error: 'Não achei esse endereço. Tente escrever com rua e bairro.' });
    }
    return res.status(400).json({ error: 'Informe origem e destino.' });
  }
  const km = haversineKm(origin, dest);
  const { price } = priceForKm(km, s.farePerKm);
  res.json({ origin, destination: dest, km: Math.round(km * 100) / 100, price, farePerKm: s.farePerKm });
}));

/** Passageiro pede a corrida. */
app.post('/api/rides', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  const phone = String(b.phone || '').trim().replace(/\D/g, '');
  const payment = b.payment === 'pix' ? 'pix' : 'dinheiro';
  if (!name || phone.length < 10) {
    return res.status(400).json({ error: 'Informe seu nome e um WhatsApp válido.' });
  }
  const s = await getSettings();
  let origin, dest;
  try {
    origin = await resolvePoint(b.origin);
    dest = await resolvePoint(b.destination);
  } catch (e) {
    if (e.message === 'endereco_nao_encontrado') {
      return res.status(400).json({ error: 'Não achei esse endereço. Tente escrever com rua e bairro.' });
    }
    return res.status(400).json({ error: 'Informe origem e destino.' });
  }
  let photo = null;
  try {
    photo = validatePhoto(b.photo);
  } catch (e) {
    if (e.message === 'foto_grande') {
      return res.status(400).json({ error: 'Foto muito grande. Tire outra foto.' });
    }
    return res.status(400).json({ error: 'Foto inválida. Envie uma foto JPG ou PNG.' });
  }
  const km = haversineKm(origin, dest);
  if (km < 0.05) return res.status(400).json({ error: 'Origem e destino são o mesmo lugar.' });
  const { price } = priceForKm(km, s.farePerKm);
  // Endereço do pré-cadastro: o que ele digitou como origem, ou o
  // endereço já salvo que o navegador mandou junto (quando usou GPS).
  const typedAddress = (b.origin && typeof b.origin.text === 'string') ? b.origin.text.trim() : '';
  const savedAddress = typeof b.address === 'string' ? b.address.trim().slice(0, 200) : '';
  const address = typedAddress || savedAddress || null;
  const { rows } = await pool.query(
    `INSERT INTO rides (ride_date, passenger_name, passenger_phone, passenger_photo, origin_label, origin_lat, origin_lng,
       dest_label, dest_lat, dest_lng, distance_km, price, fare_per_km, payment_method)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
    [nowInTZ().date, name, phone, photo, origin.label, origin.lat, origin.lng,
     dest.label, dest.lat, dest.lng, Math.round(km * 100) / 100, price, s.farePerKm, payment]
  );
  // Atualiza o pré-cadastro com os dados desta corrida. Se falhar, a
  // corrida continua valendo — o cadastro é só um atalho. Só o
  // passageiro logado com o próprio número atualiza um cadastro que
  // já tem senha; corrida de convidado não mexe em cadastro com senha.
  const pToken = passengerToken(req);
  const forceUpsert = !!(pToken && pToken.phone === phone);
  try {
    await upsertPassenger({ name, phone, photo, address }, { force: forceUpsert });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('pré-cadastro não salvo:', e.message);
  }
  res.status(201).json(ridePublic(rows[0]));
}));

/** Acompanhamento da corrida (passageiro). No fim da corrida, devolve
 *  também os dados do pagamento: Pix com QR Code e copia-e-cola, ou
 *  o valor em dinheiro. */
app.get('/api/rides/:id', asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM rides WHERE id = $1', [req.params.id]);
  if (!rows.length) return res.status(404).json({ error: 'Corrida não encontrada.' });
  const s = await getSettings();
  const pub = ridePublic(rows[0]);
  pub.driver = { name: s.driverName, vehicle: s.vehicle };
  if (rows[0].status === 'finished') {
    pub.payment = {
      method: rows[0].payment_method,
      amount: Number(rows[0].price),
      status: rows[0].payment_status,
    };
    if (rows[0].payment_method === 'pix' && s.pixKey) {
      const payload = pixPayload(s.pixKey, rows[0].price, s.driverName);
      pub.payment.pixKey = s.pixKey;
      pub.payment.pixPayload = payload;
      pub.payment.qr = await QRCode.toDataURL(payload);
    }
  }
  res.json(pub);
}));

/** Passageiro cancela enquanto ainda está aguardando. */
app.post('/api/rides/:id/cancel', asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM rides WHERE id = $1', [req.params.id]);
  if (!rows.length) return res.status(404).json({ error: 'Corrida não encontrada.' });
  if (rows[0].status !== 'requested') {
    return res.status(400).json({ error: 'Essa corrida já foi aceita, não dá mais pra cancelar por aqui.' });
  }
  await pool.query("UPDATE rides SET status = 'cancelled' WHERE id = $1", [req.params.id]);
  res.json({ ok: true });
}));

/* ------------------------------------------------------------------ */
/* Bate-papo da corrida (motorista ↔ passageiro)                       */
/*                                                                     */
/* Só abre depois que o motorista aceita a corrida e fecha quando     */
/* ela termina ou é cancelada. Quem pode falar/ler: o dono (token     */
/* de motorista/ADM) como 'driver'; o passageiro como 'passenger'     */
/* — com a própria conta (token com o telefone da corrida) ou, pra    */
/* quem pediu como convidado, com o WhatsApp usado no pedido (a       */
/* identidade do convidado). Um estranho, outra conta ou outro        */
/* número não lê nem manda nada nessa corrida. Mensagem de 1 a 500    */
/* letras; vazia ou longa demais é rejeitada.                          */
/* ------------------------------------------------------------------ */

/** Resolve quem está falando numa corrida: 'driver', 'passenger' ou null. */
function resolveChatActor(req, ride) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  const p = verifyToken(token);
  if (p && p.role === 'owner') return { sender: 'driver' };
  if (p && p.role === 'passenger' && p.phone) {
    return p.phone === ride.passenger_phone ? { sender: 'passenger' } : null;
  }
  const phone = String((req.body && req.body.phone) || req.query.phone || '').replace(/\D/g, '');
  if (phone && phone === ride.passenger_phone) return { sender: 'passenger' };
  return null;
}

function messageOut(m) {
  return { id: m.id, sender: m.sender, text: m.text, createdAt: m.created_at };
}

/** Ler as mensagens da corrida. */
app.get('/api/rides/:id/messages', asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM rides WHERE id = $1', [req.params.id]);
  if (!rows.length) return res.status(404).json({ error: 'Corrida não encontrada.' });
  if (!resolveChatActor(req, rows[0])) {
    return res.status(403).json({ error: 'Esse bate-papo não é seu.' });
  }
  if (!CHAT_STATUSES.includes(rows[0].status)) {
    return res.status(409).json({ error: 'O bate-papo só abre depois que o motorista aceita a corrida.' });
  }
  const msgs = await pool.query(
    'SELECT id, sender, text, created_at FROM ride_messages WHERE ride_id = $1 ORDER BY id',
    [req.params.id]
  );
  res.json(msgs.rows.map(messageOut));
}));

/** Enviar uma mensagem na corrida. */
app.post('/api/rides/:id/messages', asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM rides WHERE id = $1', [req.params.id]);
  if (!rows.length) return res.status(404).json({ error: 'Corrida não encontrada.' });
  const actor = resolveChatActor(req, rows[0]);
  if (!actor) {
    return res.status(403).json({ error: 'Esse bate-papo não é seu.' });
  }
  if (!CHAT_STATUSES.includes(rows[0].status)) {
    return res.status(409).json({ error: 'O bate-papo só abre depois que o motorista aceita a corrida.' });
  }
  const text = String((req.body && req.body.text) || '').trim();
  if (!text) return res.status(400).json({ error: 'Escreva uma mensagem.' });
  if (text.length > MAX_MSG_CHARS) {
    return res.status(400).json({ error: 'Mensagem muito longa (máximo 500 letras).' });
  }
  const ins = await pool.query(
    'INSERT INTO ride_messages (ride_id, sender, text) VALUES ($1, $2, $3) RETURNING id, sender, text, created_at',
    [req.params.id, actor.sender, text]
  );
  res.status(201).json(messageOut(ins.rows[0]));
}));

/* ------------------------------------------------------------------ */
/* Login do dono (motorista + ADM usam a mesma senha)                   */
/* ------------------------------------------------------------------ */

app.post('/api/admin/login', asyncHandler(async (req, res) => {
  const senha = String((req.body && req.body.password) || '');
  const hash = await getPasswordHash();
  if (!safeEqual(sha256(senha), hash)) return res.status(401).json({ error: 'Senha errada.' });
  const token = signToken({ role: 'owner', exp: Date.now() + 30 * 24 * 3600 * 1000 });
  res.json({ token });
}));

/* ------------------------------------------------------------------ */
/* Tela do motorista (só o dono)                                       */
/* ------------------------------------------------------------------ */

/** Status do motorista (Livre / Em outra corrida / Off). */
app.get('/api/driver/status', requireOwner, asyncHandler(async (req, res) => {
  const s = await getSettings();
  res.json({ status: s.driverStatus });
}));

/** Motorista muda o próprio status — só Livre ou Off.
 *  "Em outra corrida" é automático (aceitar/finalizar) e não é aceito aqui. */
app.post('/api/driver/status', requireOwner, asyncHandler(async (req, res) => {
  const status = String((req.body && req.body.status) || '').trim().toLowerCase();
  if (!['livre', 'off'].includes(status)) {
    return res.status(400).json({ error: 'Status inválido. Use Livre ou Off.' });
  }
  await setDriverStatus(status);
  res.json({ status });
}));

/** Corridas aguardando + corrida ativa dele. Corridas aguardando só
 *  aparecem quando ele está Livre — em outra corrida ou Off não recebem oferta. */
app.get('/api/driver/rides', requireOwner, asyncHandler(async (req, res) => {
  const s = await getSettings();
  const { rows } = await pool.query(
    "SELECT * FROM rides WHERE status IN ('requested','accepted','arrived','on_trip') ORDER BY created_at"
  );
  const list = s.driverStatus === 'livre'
    ? rows
    : rows.filter((r) => r.status !== 'requested');
  // Na oferta (aguardando), ele já vê NOME e FOTO do passageiro, pra
  // saber quem é antes de aceitar. O TELEFONE continua escondido até
  // aceitar — só aparece na corrida aceita, com o botão de ligar.
  res.json(list.map((r) => {
    const o = rideOut(r);
    if (o.status === 'requested') o.passenger.phone = null;
    return o;
  }));
}));

/** Aceitar a corrida. */
app.post('/api/driver/rides/:id/accept', requireOwner, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM rides WHERE id = $1', [req.params.id]);
  if (!rows.length) return res.status(404).json({ error: 'Corrida não encontrada.' });
  if (rows[0].status !== 'requested') {
    return res.status(409).json({ error: 'Essa corrida já não está aguardando.' });
  }
  const upd = await pool.query(
    "UPDATE rides SET status = 'accepted', accepted_at = NOW() WHERE id = $1 RETURNING *",
    [req.params.id]
  );
  // Aceitou: fica "Em outra corrida" sozinho.
  await setDriverStatus('em_corrida');
  res.json(rideOut(upd.rows[0]));
}));

/** Recusar: a corrida volta a ficar aguardando. */
app.post('/api/driver/rides/:id/refuse', requireOwner, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM rides WHERE id = $1', [req.params.id]);
  if (!rows.length) return res.status(404).json({ error: 'Corrida não encontrada.' });
  if (rows[0].status !== 'requested') {
    return res.status(409).json({ error: 'Essa corrida já não está aguardando.' });
  }
  // Volta a aguardar: o passageiro continua esperando e pode cancelar.
  res.json(rideOut(rows[0]));
}));

/** Cheguei no cliente. */
app.post('/api/driver/rides/:id/arrived', requireOwner, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM rides WHERE id = $1', [req.params.id]);
  if (!rows.length) return res.status(404).json({ error: 'Corrida não encontrada.' });
  if (rows[0].status !== 'accepted') {
    return res.status(409).json({ error: 'Só dá pra marcar chegada numa corrida aceita.' });
  }
  const upd = await pool.query(
    "UPDATE rides SET status = 'arrived', arrived_at = NOW() WHERE id = $1 RETURNING *",
    [req.params.id]
  );
  res.json(rideOut(upd.rows[0]));
}));

/** Cancelar por espera: depois de chegar no cliente, o passageiro
 *  tem no máximo 3 minutos pra aparecer. Passou disso, o motorista
 *  pode cancelar — a corrida vira 'cancelled' com o motivo 'espera'
 *  e ele volta pra Livre sozinho, pronto pra próxima. */
app.post('/api/driver/rides/:id/cancel-wait', requireOwner, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM rides WHERE id = $1', [req.params.id]);
  if (!rows.length) return res.status(404).json({ error: 'Corrida não encontrada.' });
  if (rows[0].status !== 'arrived') {
    return res.status(409).json({ error: 'Só dá pra cancelar por espera depois de chegar no cliente.' });
  }
  const arrivedAt = rows[0].arrived_at ? new Date(rows[0].arrived_at).getTime() : 0;
  if (!arrivedAt || Date.now() < arrivedAt + WAIT_MS) {
    return res.status(409).json({ error: 'Ainda não passaram os 3 minutos de espera.' });
  }
  const upd = await pool.query(
    "UPDATE rides SET status = 'cancelled', cancel_reason = 'espera' WHERE id = $1 RETURNING *",
    [req.params.id]
  );
  await setDriverStatus('livre');
  res.json(rideOut(upd.rows[0]));
}));

/** Iniciar a corrida (saiu com o passageiro). */
app.post('/api/driver/rides/:id/start', requireOwner, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM rides WHERE id = $1', [req.params.id]);
  if (!rows.length) return res.status(404).json({ error: 'Corrida não encontrada.' });
  if (rows[0].status !== 'arrived' && rows[0].status !== 'accepted') {
    return res.status(409).json({ error: 'Essa corrida não está pronta pra iniciar.' });
  }
  const upd = await pool.query(
    "UPDATE rides SET status = 'on_trip', started_at = NOW() WHERE id = $1 RETURNING *",
    [req.params.id]
  );
  res.json(rideOut(upd.rows[0]));
}));

/** Finalizar a corrida. O pagamento NÃO é confirmado aqui: ele fica
 *  pendente até o motorista confirmar que recebeu (botão
 *  "Pagamento recebido"), depois que o passageiro paga no fim. */
app.post('/api/driver/rides/:id/finish', requireOwner, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM rides WHERE id = $1', [req.params.id]);
  if (!rows.length) return res.status(404).json({ error: 'Corrida não encontrada.' });
  if (!['accepted', 'arrived', 'on_trip'].includes(rows[0].status)) {
    return res.status(409).json({ error: 'Essa corrida não pode ser finalizada.' });
  }
  const upd = await pool.query(
    "UPDATE rides SET status = 'finished', finished_at = NOW() WHERE id = $1 RETURNING *",
    [req.params.id]
  );
  // Finalizou: volta pra Livre sozinho, pronto pra próxima.
  await setDriverStatus('livre');
  res.json(rideOut(upd.rows[0]));
}));

/** Motorista confirma que recebeu o pagamento (só depois do fim da corrida). */
app.post('/api/driver/rides/:id/paid', requireOwner, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM rides WHERE id = $1', [req.params.id]);
  if (!rows.length) return res.status(404).json({ error: 'Corrida não encontrada.' });
  if (rows[0].status !== 'finished') {
    return res.status(409).json({ error: 'Só dá pra confirmar o pagamento depois que a corrida termina.' });
  }
  if (rows[0].payment_status === 'paid') return res.json(rideOut(rows[0]));
  const upd = await pool.query(
    "UPDATE rides SET payment_status = 'paid' WHERE id = $1 RETURNING *",
    [req.params.id]
  );
  res.json(rideOut(upd.rows[0]));
}));

/* ------------------------------------------------------------------ */
/* Painel do dono (ADM)                                                */
/* ------------------------------------------------------------------ */

app.get('/api/admin/settings', requireOwner, asyncHandler(async (req, res) => {
  res.json(await getSettings());
}));

app.put('/api/admin/settings', requireOwner, asyncHandler(async (req, res) => {
  const b = req.body || {};
  const fare = Number(b.farePerKm);
  if (b.farePerKm !== undefined && !(fare > 0 && fare < 100)) {
    return res.status(400).json({ error: 'Tarifa inválida.' });
  }
  const upserts = [];
  if (b.farePerKm !== undefined) upserts.push(['fare_per_km', String(fare)]);
  if (typeof b.appName === 'string' && b.appName.trim()) upserts.push(['app_name', b.appName.trim()]);
  if (typeof b.driverName === 'string') upserts.push(['driver_name', b.driverName.trim()]);
  if (typeof b.vehicle === 'string') upserts.push(['vehicle', b.vehicle.trim()]);
  if (typeof b.pixKey === 'string') upserts.push(['pix_key', b.pixKey.trim()]);
  for (const [k, v] of upserts) {
    await pool.query(
      'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2',
      [k, v]
    );
  }
  if (typeof b.newPassword === 'string' && b.newPassword.length >= 4) {
    await pool.query(
      "INSERT INTO settings (key, value) VALUES ('password_hash', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
      [sha256(b.newPassword)]
    );
  }
  res.json(await getSettings());
}));

app.get('/api/admin/rides', requireOwner, asyncHandler(async (req, res) => {
  const date = req.query.date || nowInTZ().date;
  const { rows } = await pool.query(
    'SELECT * FROM rides WHERE ride_date = $1 ORDER BY created_at DESC',
    [date]
  );
  res.json(rows.map(rideOut));
}));

/* Passageiros cadastrados — o dono vê quantos criaram conta e a
 * lista (foto, nome e telefone). Quem tem password_hash criou conta
 * com celular e senha; quem não tem é cadastro de convidado. */
app.get('/api/admin/passengers', requireOwner, asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    'SELECT phone, name, photo, address, password_hash, updated_at FROM passengers ORDER BY updated_at DESC'
  );
  const list = rows.map((r) => ({
    name: r.name,
    phone: r.phone,
    photo: r.photo || null,
    address: r.address || '',
    hasAccount: !!r.password_hash,
    updatedAt: r.updated_at,
  }));
  res.json({
    total: list.length,
    accounts: list.filter((p) => p.hasAccount).length,
    passengers: list,
  });
}));

/* ------------------------------------------------------------------ */
/* Pontos de referência — o dono cadastra e tira pontos no ADM         */
/*                                                                     */
/* A lista inicial (DEFAULT_POINTS) não é apagável — só os pontos     */
/* que ele mesmo cadastrou podem ser removidos. Os pontos dele        */
/* entram na lista do passageiro junto com a lista inicial.           */
/* ------------------------------------------------------------------ */

const POINT_AREAS = ['Pindorama', 'Coruripe'];
const POINT_TYPES = ['praça', 'saúde', 'igreja', 'farmácia', 'mercado', 'padaria', 'escola', 'praia', 'outro'];

app.get('/api/admin/points', requireOwner, asyncHandler(async (req, res) => {
  res.json(await getPoints());
}));

app.post('/api/admin/points', requireOwner, asyncHandler(async (req, res) => {
  const b = req.body || {};
  const name = typeof b.name === 'string' ? b.name.trim().slice(0, 100) : '';
  const address = typeof b.address === 'string' ? b.address.trim().slice(0, 200) : '';
  const area = POINT_AREAS.includes(b.area) ? b.area : 'Coruripe';
  const type = POINT_TYPES.includes(b.type) ? b.type : 'outro';
  if (!name || !address) {
    return res.status(400).json({ error: 'Informe o nome do lugar e o endereço.' });
  }
  const { rows } = await pool.query(
    'INSERT INTO reference_points (name, address, area, type) VALUES ($1, $2, $3, $4) RETURNING id, name, address, area, type',
    [name, address, area, type]
  );
  const r = rows[0];
  res.status(201).json({ id: `adm-${r.id}`, name: r.name, address: r.address, area: r.area, type: r.type, padrao: false });
}));

app.delete('/api/admin/points/:id', requireOwner, asyncHandler(async (req, res) => {
  const id = String(req.params.id || '');
  // Só os pontos do ADM podem ser removidos; os da lista inicial
  // (id "padrao-N") ficam sempre.
  if (!id.startsWith('adm-')) {
    return res.status(400).json({ error: 'Esse ponto é da lista inicial e não pode ser removido.' });
  }
  const num = Number(id.slice(4));
  if (!Number.isInteger(num)) return res.status(400).json({ error: 'Ponto inválido.' });
  const { rowCount } = await pool.query('DELETE FROM reference_points WHERE id = $1', [num]);
  if (!rowCount) return res.status(404).json({ error: 'Ponto não encontrado.' });
  res.json({ ok: true });
}));

app.get('/api/admin/reports', requireOwner, asyncHandler(async (req, res) => {
  const date = req.query.date || nowInTZ().date;
  const { rows } = await pool.query(
    "SELECT * FROM rides WHERE ride_date = $1 AND status = 'finished' ORDER BY created_at",
    [date]
  );
  const total = rows.reduce((s, r) => s + Number(r.price), 0);
  const toReceive = rows.filter((r) => r.payment_status === 'pending')
    .reduce((s, r) => s + Number(r.price), 0);
  const byPayment = {};
  for (const r of rows) byPayment[r.payment_method] = (byPayment[r.payment_method] || 0) + Number(r.price);
  res.json({
    date,
    total: Math.round(total * 100) / 100,
    amountToReceive: Math.round(toReceive * 100) / 100,
    rideCount: rows.length,
    byPayment,
    rides: rows.map(rideOut),
  });
}));

/* ------------------------------------------------------------------ */
/* Erros e boot                                                         */
/* ------------------------------------------------------------------ */

app.use((err, req, res, next) => {
  // eslint-disable-next-line no-console
  console.error(err);
  res.status(500).json({ error: 'Erro no servidor.' });
});

async function main() {
  await initDb();
  app.listen(PORT, () => {
    // eslint-disable-next-line no-console
    console.log(`Cumpadi Rides no ar na porta ${PORT}`);
  });
}

if (require.main === module) main();

/* O export padrão É o próprio app Express — e um app Express é uma
 * função. A Vercel exige que o arquivo de entrada do projeto exporte
 * uma função ou um servidor; exportar um objeto simples ({ app, ... })
 * fazia TODA requisição cair em 500 FUNCTION_INVOCATION_FAILED com
 * "Invalid export found in module". As outras coisas (pool, initDb,
 * haversineKm, priceForKm) vão penduradas no app como propriedades,
 * então os imports existentes — `const { app, initDb } = require(...)`
 * no teste e em api/index.js — continuam funcionando sem mudança. */
module.exports = app;
module.exports.app = app;
module.exports.pool = pool;
module.exports.initDb = initDb;
module.exports.haversineKm = haversineKm;
module.exports.priceForKm = priceForKm;
module.exports.DEFAULT_POINTS = DEFAULT_POINTS;

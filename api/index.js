'use strict';
/**
 * Entrada serverless da Vercel (plano Hobby, grátis).
 *
 * Reutiliza o mesmo app Express de cumpadi.js — sem duplicar rotas.
 * cumpadi.js só escuta a porta quando é executado direto
 * (`node cumpadi.js`, Railway/local); aqui ele é só importado.
 *
 * O export padrão de cumpadi.js É o app Express (uma função), então
 * mesmo que a Vercel carregue o arquivo da raiz como entrada, ele é
 * válido — ver o comentário no topo de cumpadi.js sobre o mecanismo
 * real (o gatilho era o campo "main" do package.json + o preset
 * Express, não o nome do arquivo). O package.json não tem mais "main"
 * e o preset no painel deve ser "Other", então a entrada normal aqui
 * é esta função api/index.js.
 *
 * Diferença para o Railway: no serverless não há boot com `main()` —
 * as tabelas são criadas na primeira requisição de cada "cold start"
 * (initDb é idempotente: CREATE TABLE IF NOT EXISTS + INSERT
 * ON CONFLICT DO NOTHING). O pool do Postgres é o mesmo de cumpadi.js;
 * o SSL para o Supabase já é tratado lá.
 */
const app = require('../cumpadi'); // o export padrão É o app Express
const { initDb } = app;

let ready = null;

module.exports = async (req, res) => {
  if (!ready) {
    ready = initDb().catch((err) => {
      // Falhou (ex.: banco fora): deixa tentar de novo na próxima requisição.
      ready = null;
      throw err;
    });
  }
  await ready;
  return app(req, res);
};

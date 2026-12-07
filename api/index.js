'use strict';
/**
 * Entrada serverless da Vercel (plano Hobby, grátis).
 *
 * Reutiliza o mesmo app Express de cumpadi.js — sem duplicar rotas.
 * cumpadi.js só escuta a porta quando é executado direto
 * (`node cumpadi.js`, Railway/local); aqui ele é só importado.
 * (O arquivo do app não se chama server.js de propósito: a Vercel
 * detecta sozinha um server.js na raiz que importa o Express e o usa
 * como entrada do projeto, ignorando api/ — ver o comentário no topo
 * de cumpadi.js.)
 *
 * Diferença para o Railway: no serverless não há boot com `main()` —
 * as tabelas são criadas na primeira requisição de cada "cold start"
 * (initDb é idempotente: CREATE TABLE IF NOT EXISTS + INSERT
 * ON CONFLICT DO NOTHING). O pool do Postgres é o mesmo de cumpadi.js;
 * o SSL para o Supabase já é tratado lá.
 */
const { app, initDb } = require('../cumpadi');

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

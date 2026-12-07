'use strict';
/**
 * Entrada serverless da Vercel (plano Hobby, grátis).
 *
 * Reutiliza o mesmo app Express de server.js — sem duplicar rotas.
 * server.js só escuta a porta quando é executado direto
 * (`node server.js`, Railway/local); aqui ele é só importado.
 *
 * Diferença para o Railway: no serverless não há boot com `main()` —
 * as tabelas são criadas na primeira requisição de cada "cold start"
 * (initDb é idempotente: CREATE TABLE IF NOT EXISTS + INSERT
 * ON CONFLICT DO NOTHING). O pool do Postgres é o mesmo de server.js;
 * o SSL para o Supabase já é tratado lá.
 */
const { app, initDb } = require('../server');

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

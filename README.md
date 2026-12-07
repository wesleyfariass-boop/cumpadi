# Cumpadi — app de corridas de passageiro

App de corridas tipo 99, exclusivo do dono. **Só ele dirige** — não há
cadastro de motorista nem oferta para vários. O pedido vai direto pra
tela dele; ele aceita ou recusa.

- **Passageiro** (`/`): pede a corrida com origem e destino (texto ou GPS),
  vê o preço antes de confirmar, acompanha as etapas e **só paga no fim**:
  Pix com QR Code e copia-e-cola, ou dinheiro.
- **Motorista** (`/motorista`): login com a senha do dono, fica online/offline,
  recebe a corrida com som em loop, aceita/recusa, rota no Google Maps,
  "Cheguei no cliente", "Iniciar corrida", "Finalizar corrida" e
  "Pagamento recebido".
- **ADM** (`/admin`): corridas do dia, relatório (total, corridas, por
  pagamento, a receber), tarifa R$/km, nome do app, veículo, chave Pix
  e troca de senha.

## Preço

**R$ 2,00 por km** (configurável no ADM). Distância por geocodificação
dos endereços no OpenStreetMap Nominatim (grátis, sem chave) + haversine.
Com GPS do celular não precisa geocodificar. Preço e total são calculados
no servidor, nunca no que o navegador manda.

## Pagamento

O passageiro escolhe Pix ou dinheiro ao pedir, mas **só paga no fim da
corrida**: na tela de acompanhamento aparece o valor final com o Pix do
dono (QR Code + copia-e-cola) ou o valor em dinheiro. O motorista confirma
com "Pagamento recebido". Nada é cobrado nem confirmado antes do fim.

## Senha inicial

`cumpadi123` — vale para a tela do motorista e para o ADM. Troque no ADM
em Configurações > Nova senha (ou defina `ADMIN_PASSWORD` antes do deploy).

## Como subir no Railway (pelo celular)

1. Crie um repositório no GitHub e suba todos os arquivos desta pasta
   (o `README`, `cumpadi.js`, `package.json`, `railway.json`, `Dockerfile`
   e a pasta `public/`).
2. No Railway, crie um projeto e adicione um Postgres.
3. Crie um serviço a partir do repositório GitHub e, em Variables,
   adicione a referência `DATABASE_URL` do Postgres
   (Add a Variable Reference → DATABASE_URL).
4. Opcional: defina `ADMIN_PASSWORD` e `ADMIN_TOKEN_SECRET` (valor aleatório).
5. Faça o deploy. O serviço precisa da variável `DATABASE_URL` para ligar.
6. Abra o link público: `/` é o passageiro, `/motorista` é a tela do
   motorista, `/admin` é o painel do dono.

> Atenção: se o serviço ficar preso num commit antigo, use a paleta de
> comandos do Railway e escolha **"Deploy latest commit"** — um "Redeploy"
> comum só reconstrói o commit antigo.

## Como subir na Vercel + Supabase (grátis, sem cartão)

Rota gratuita quando o Railway não deixa criar projeto novo:

1. **Supabase** (https://supabase.com, login com o Google): crie um
   projeto novo (plano Free) e, em Project Settings → Database, copie a
   **Connection string** (URI). Ela já vem com SSL — o app trata isso
   sozinho. Se preferir, dá pra usar também `PGSSLMODE=require`.
2. **GitHub**: suba todos os arquivos desta pasta (incluindo `api/` e
   `vercel.json`).
3. **Vercel** (https://vercel.com, login com o Google, plano Hobby):
   importe o repositório. Não precisa mudar nada de build — a Vercel
   detecta o Node e usa `api/index.js` como função serverless.
   Importante: em Settings → General → **Framework Preset**, deixe
   **"Other"** (não "Express") — com o preset Express a Vercel tenta
   usar o arquivo da raiz como entrada e a página inicial cai em 500.
4. Em Settings → Environment Variables do projeto na Vercel, adicione:
   - `DATABASE_URL` = a connection string do Supabase (a URI, com a
     senha do banco);
   - `ADMIN_PASSWORD` = a senha do motorista e do ADM (se não definir,
     vale `cumpadi123`);
   - `ADMIN_TOKEN_SECRET` = qualquer valor aleatório.
5. Faça o deploy (Redeploy se mudar variável depois). Abra o link
   público: `/` é o passageiro, `/motorista` é a tela do motorista,
   `/admin` é o painel do dono.

> No plano Hobby da Vercel a função pode "dormir" sem uso e demorar
> alguns segundos na primeira chamada depois de um tempo parado. O
> Railway continua funcionando do mesmo jeito de antes — nada mudou
> pra ele (`node cumpadi.js`, `railway.json` e `Dockerfile` intactos).
>
> Sobre o 500 que a página inicial dava na Vercel: a Vercel estava
> carregando o arquivo da raiz como entrada do projeto porque o
> package.json tinha o campo `"main"` e o projeto estava com o
> Framework Preset "Express" — e o arquivo exportava um objeto, não
> o app como função. A correção foi: tirar o `"main"` do package.json,
> exportar o próprio app Express como export padrão de `cumpadi.js`
> e, no painel da Vercel, mudar o Framework Preset para **"Other"**
> (Settings → General → Framework Preset). Renomear o arquivo não
> resolve — o gatilho é o `"main"`, não o nome.

## Rodar local

```bash
npm install
DATABASE_URL=postgres://... npm start
```

## Testes

```bash
npm test   # servidor real + Postgres em memória (pg-mem)
```

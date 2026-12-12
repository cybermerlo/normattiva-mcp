# Dockerfile per il server MCP Normattiva, esposto in HTTP.
#
# Dal 2026-10-26 il server parla Streamable HTTP da sé (`--http`, vedi
# avviaHttp in src/index.ts), SENZA sessioni e in un solo processo. Prima lo
# esponeva supergateway in modalità stateful, che avviava un processo
# `node build/index.js` per ogni sessione MCP: senza --sessionTimeout restavano
# vivi per sempre (584 processi orfani, 5,4 GiB di RAM ad agosto 2026), la cache
# dei dati era separata per processo, e i client si ritrovavano con sessioni
# scadute. Senza sessioni nessuno di questi problemi può tornare.
#
# Le fix agli header/endpoint delle API di Normattiva sono nel sorgente
# (src/index.ts): NON serve alcuna patch in fase di build.
#
# Node 22 LTS: la 20 è fuori supporto dal 30/04/2026.

# --- Build: dipendenze complete e compilazione TypeScript ---------------------
FROM node:22-alpine AS build

WORKDIR /app

# `npm ci` installa ESATTAMENTE il package-lock (build riproducibile), mentre
# `npm install` può risolvere versioni diverse.
COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
# Dopo la build restano solo le dipendenze di esercizio (via typescript & co.).
RUN npm run build && npm prune --omit=dev

# --- Immagine finale ------------------------------------------------------------
FROM node:22-alpine

WORKDIR /app

# I file restano di root, in sola lettura per il server. package.json serve a
# runtime: la versione dichiarata dal server si legge da lì.
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/build ./build

ENV PORT=8000
EXPOSE 8000

# Utente `node` dell'immagine ufficiale, non root. Il server non scrive su
# disco: la cache è in memoria e i log vanno su stderr.
USER node

# Endpoint MCP: http://<host>:8000/mcp/<MCP_URL_TOKEN>  —  salute: /healthz
# MCP_URL_TOKEN (almeno 32 caratteri) arriva da Coolify, solo runtime: senza,
# l'endpoint è /mcp e chiunque lo raggiunga lo usa.
CMD ["node", "build/index.js", "--http"]

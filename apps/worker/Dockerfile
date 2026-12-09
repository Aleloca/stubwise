# syntax=docker/dockerfile:1

# Build multi-stage del worker AI in un monorepo pnpm (stesso schema del
# server). Il runtime in più richiede:
#  - git CLI: il worker clona/aggiorna i mirror ed esegue worktree effimere.
#  - claude CLI (@anthropic-ai/claude-code): l'AgentRunner lo invoca per
#    triage e fix.
#  - graphify CLI (pacchetto Python graphifyy): costruisce il grafo delle
#    dipendenze del repo (job graph_build), installato in un venv dedicato.
#  - una HOME scrivibile per l'utente: il login OAuth/MAX di claude scrive
#    ~/.claude (montata come volume nel compose, vedi CLAUDE_CONFIG_DIR).

FROM node:22-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable
WORKDIR /repo

# Toolchain di build per gli addon nativi. node-pty (usato per leggere /usage
# via PTY) NON pubblica prebuild per Linux (solo darwin/win32): su node:22-slim
# il suo install script ricade su `node-gyp rebuild`, che richiede python3/make/
# g++. Senza, l'addon nativo non compila e l'usage abbonamento resta disattivo.
# Resta confinata allo stage `base`: il runtime copia solo /app con il .node già
# compilato, quindi questi pacchetti NON finiscono nell'immagine finale.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/shared/package.json packages/shared/package.json
# `@stubwise/docs-engine` ed `@stubwise/embeddings`: dal 28 nov 2026
# docs-engine importa `@stubwise/shared/app-links`, quindi ha una dipendenza
# di workspace che si risolve SOLO se pnpm vede il suo manifest in questo
# layer (sennò niente node_modules/@stubwise/shared nel package e il suo `tsc`
# fallisce con «Cannot find module '@stubwise/shared/app-links'»). La CI non
# lo vede: non costruisce le immagini.
COPY packages/docs-engine/package.json packages/docs-engine/package.json
COPY packages/embeddings/package.json packages/embeddings/package.json
COPY packages/git/package.json packages/git/package.json
# `@stubwise/google` è una dipendenza (non dev) del worker dalla fase 6, e ha
# dipendenze ESTERNE proprie (zod, drizzle-orm): senza il suo manifest in questo
# layer `pnpm install` non le installa e il `tsc` del package fallisce nel build
# qui sotto. Stessa trappola annotata in apps/server/Dockerfile e Dockerfile.caddy
# — e la ragione per cui `@stubwise/docs-engine` ed `@stubwise/embeddings`, pure
# dipendenze dirette del worker, non la fanno scattare è solo che non hanno deps
# esterne.
COPY packages/google/package.json packages/google/package.json
COPY packages/sdk/package.json packages/sdk/package.json
COPY packages/notifications/package.json packages/notifications/package.json
COPY packages/i18n/package.json packages/i18n/package.json

RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile

COPY tsconfig.base.json ./
COPY packages packages
COPY apps/worker apps/worker
RUN pnpm --filter @stubwise/worker... build

RUN pnpm --filter @stubwise/worker deploy --prod --legacy /app

# Su Linux node-pty usa forkpty direttamente e NON produce uno spawn-helper
# (è una via specifica di macOS), quindi su questa immagine il find non matcha
# nulla. Lo teniamo come safeguard difensivo a costo zero: se una futura versione
# emettesse build/Release/spawn-helper, unixTerminal.js lo invoca come eseguibile
# (native.dir + '/spawn-helper') e un file senza +x farebbe fallire lo spawn.
RUN find /app -path '*/node-pty/build/Release/spawn-helper' -exec chmod +x {} +

FROM node:22-slim AS runtime
ENV NODE_ENV=production
# corepack enable crea solo gli shim: il binario reale di pnpm/yarn viene
# scaricato al PRIMO uso a runtime e il notice di download finirebbe su stderr,
# che l'install nel worktree CATTURA (alimenta log e prompt di riparazione
# dell'agente). Lo silenziamo: niente prompt interattivo né rumore nei log.
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# Cache corepack CONDIVISA fra utenti: la cache e il default ("lastKnownGood")
# sono per-HOME, quindi un pre-pull fatto da root non sarebbe visibile a worker
# (HOME diverso) e il primo `pnpm` ricadrebbe sul default bundled scaricandolo a
# runtime. Con un COREPACK_HOME unico e world-readable il binario pre-scaricato
# in build e la versione di default sono condivisi anche con l'utente worker.
ENV COREPACK_HOME=/opt/corepack
WORKDIR /app

# git per i mirror; claude CLI installato globalmente. ca-certificates per le
# connessioni HTTPS (clone su provider git, API Anthropic). python3 + python3-venv
# per il CLI graphify (installato nel venv dallo step successivo): il venv ha
# bisogno di ensurepip, che su Debian sta nel pacchetto python3-venv separato.
# corepack enable crea gli shim pnpm/yarn sul PATH: la pipeline di fix
# auto-rileva il package manager dal lockfile del repo per installare le
# dipendenze nel worktree; npm è già presente, corepack fornisce pnpm/yarn.
# Eseguito da root (prima di USER worker) così gli shim, installati in una dir
# di sistema sul PATH, sono disponibili anche all'utente worker.
# corepack install -g pre-scarica in build i PM con versioni PINNATE (no @latest,
# per determinismo) E li imposta come default globale: pnpm@10.9.0 = stesso
# `packageManager` del package.json root, yarn@1.22.22 = yarn classic. Così il
# primo install è offline-safe e a latenza prevedibile, senza pagare il download
# nel percorso critico del job; il notice è comunque silenziato via
# COREPACK_ENABLE_DOWNLOAD_PROMPT. Il chmod rende la cache leggibile a worker.
# NB: un repo target con un proprio campo `packageManager` farà comunque
# scaricare quella versione a runtime (richiede egress) — il pre-pull copre il
# caso comune (repo senza pin o pinnati alla stessa versione del default).
# Versione del CLI claude FISSATA: senza, la versione installata dipendeva dalla
# cache di Docker (un rebuild riusava lo strato vecchio, uno senza cache
# prendeva l'ultima uscita, mai provata). Un cambio di comportamento del CLI può
# rompere i run in silenzio: il 2 ott 2026 la plan mode rifiutava `ask_user`.
# Per aggiornarla: cambia QUI la versione e rilancia gli scenari golden
# (`pnpm --filter @stubwise/worker golden`) con la stessa versione in locale.
ARG CLAUDE_CODE_VERSION=2.1.322
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates python3 python3-venv \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} \
  && npm cache clean --force \
  && corepack enable \
  && corepack install -g pnpm@10.9.0 yarn@1.22.22 \
  && chmod -R a+rX /opt/corepack

# Il CONTENUTO dei file del Drive (area 5, fetta 3): poppler (pdfinfo,
# pdftotext, pdftoppm), tesseract con l'italiano e l'inglese, libheif per gli
# HEIC (heif-convert; heif-enc serve solo al controllo nell'immagine). Il file
# è input NON fidato: li lancia `src/drive/extract/exec.ts` con execFile,
# argomenti fissi e `prlimit` (util-linux, già nell'immagine slim). Versioni
# FISSATE, come il CLI claude: aggiornarle è una modifica esplicita che rilancia
# il controllo nell'immagine,
#   docker run --rm --entrypoint node <immagine> dist/drive/extract/selfcheck.js
# e ne scrive i tempi nel deploy-log. Versioni di Debian 12 (bookworm), lette
# con `apt-cache policy` l'11 nov 2026; libheif riletta il 9 dic 2026, quando
# Debian ha tolto la deb12u1 per un aggiornamento di sicurezza e il build
# falliva (apt exit 100). Una versione fissata sparisce così: va riletta e
# aggiornata, non tolta.
ARG POPPLER_VERSION=22.12.0-2+deb12u3
ARG TESSERACT_VERSION=5.3.0-2
ARG TESSERACT_LANG_VERSION=1:4.1.0-2
ARG LIBHEIF_VERSION=1.15.1-1+deb12u3
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    poppler-utils=${POPPLER_VERSION} \
    tesseract-ocr=${TESSERACT_VERSION} \
    tesseract-ocr-ita=${TESSERACT_LANG_VERSION} \
    tesseract-ocr-eng=${TESSERACT_LANG_VERSION} \
    libheif-examples=${LIBHEIF_VERSION} \
  && rm -rf /var/lib/apt/lists/*

# CLI graphify in un venv DEDICATO (niente pip nel Python di sistema, che su
# Debian bookworm è "externally managed"), con versione PINNATA per build
# riproducibili. L'extra [sql] aggiunge il parser SQL: i file di migrazione .sql
# del repo target entrano nel grafo. Un solo symlink in /usr/local/bin espone
# `graphify` sul PATH (GRAPHIFY_BIN di default) SENZA anteporre il venv al PATH:
# così il `python3`/`node` di sistema e il claude CLI restano quelli attesi.
RUN python3 -m venv /opt/graphify \
  && /opt/graphify/bin/pip install --no-cache-dir "graphifyy[sql]==0.9.28" \
  && ln -s /opt/graphify/bin/graphify /usr/local/bin/graphify

# Utente non-root con HOME: claude vi scrive le credenziali del login.
RUN useradd --create-home --uid 10001 worker
COPY --from=base --chown=worker:worker /app /app

# Plugin base Stubwise (hook SessionStart col contratto della run + skill delle
# convenzioni di piano/report): dati puri (json, sh, markdown), non passano dal
# build TypeScript. Oggi `pnpm deploy --legacy` copia l'intera dir del package,
# quindi /app/plugins arriverebbe comunque dallo stadio base — ma solo finché il
# package.json non dichiara un campo `files`: questa COPY esplicita rende il
# path indipendente dalla semantica di packaging, e va DOPO il dist perché la
# COPY qui sopra lo sovrascriverebbe.
# COPY preserva i permessi: il bit +x di hooks/session-start.sh è committato in
# git, e senza quello il CLI non eseguirebbe l'hook.
# Il path deve restare quello che `src/plugins/base.ts` risolve relativamente al
# modulo: /app/dist/plugins/base.js -> /app/plugins/stubwise-base.
COPY --chown=worker:worker apps/worker/plugins /app/plugins

# Directory dei mirror git persistenti (montata come volume nel compose).
RUN mkdir -p /var/stubwise/mirrors && chown -R worker:worker /var/stubwise
ENV MIRRORS_DIR=/var/stubwise/mirrors

# Directory dei grafi graphify (volume `graphs` nel compose, che il server monta
# in sola lettura per servire report/html/json). Come per .claude qui sotto, va
# creata con ownership worker PRIMA di USER: un volume nominato vuoto eredita
# l'ownership della dir dell'immagine al primo mount, altrimenti Docker la crea
# root-owned e il worker (uid 10001) non può scriverci l'output di graphify.
RUN mkdir -p /graphs && chown worker:worker /graphs
ENV GRAPHS_DIR=/graphs

# Directory dei plugin Claude Code del registro d'istanza (volume `claude-plugins`
# nel compose). Stessa ragione di ownership dei due volumi qui sopra: va creata
# con owner worker PRIMA di USER, altrimenti al primo mount Docker la crea
# root-owned e il worker (uid 10001) non può materializzarci i plugin.
# NB: /plugins (volume, plugin di terze parti materializzati) è un'altra cosa da
# /app/plugins (il plugin BASE bundlato nell'immagine, vedi la COPY qui sopra):
# il server non monta né l'uno né l'altro.
RUN mkdir -p /plugins && chown worker:worker /plugins
ENV PLUGINS_DIR=/plugins

# Directory di config di claude (montata come volume claude-config nel compose).
# Va creata con ownership worker PRIMA che USER cambi: un volume nominato vuoto
# eredita l'ownership della dir dell'immagine al primo mount, altrimenti Docker
# la crea root-owned e claude (uid 10001) non può scrivervi la session-env
# (EACCES) — il che gli impedisce di eseguire la shell e quindi i test.
RUN mkdir -p /home/worker/.claude && chown -R worker:worker /home/worker/.claude

USER worker
ENV HOME=/home/worker
# CLAUDE_CONFIG_DIR persiste il login OAuth/MAX nel volume montato qui.
ENV CLAUDE_CONFIG_DIR=/home/worker/.claude

CMD ["node", "dist/index.js"]

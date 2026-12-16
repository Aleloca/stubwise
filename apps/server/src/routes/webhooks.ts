import { allowBlockedTransitions } from "@stubwise/db";
import { ticketUrl } from "../ingest/shared.js";
import { getProvider } from "@stubwise/git";
import { catalogs, t, type Language } from "@stubwise/i18n";
import {
  cancelOpenCorrections,
  markPrRowsClosed,
  releaseAdoptionsOnPrClose,
  reopenPrRows,
  prHasOpenCorrection,
  promotePendingForTicket,
  publishNotification,
} from "@stubwise/notifications";
import { and, count, desc, eq, exists, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Db } from "@stubwise/db";
import {
  activityRecountJobs,
  aiJobs,
  comments,
  graphJobs,
  instanceSettings,
  prReviewJobs,
  prReviews,
  projects,
  projectStatuses,
  recordTicketStatusChange,
  repoGraphs,
  releasePushes,
  repositories,
  ticketRepositories,
  tickets, ticketStatusSql, ticketRoleNotIn, roleUpdate } from "@stubwise/db";
import { STUBWISE_BRANCH_RE, prNumberFromUrl } from "@stubwise/shared";

/**
 * Il ticket aspetta ancora la PR chiusa da questo evento: sta in uno stato
 * della famiglia `active` e ha una PR aperta: il job `pr_opened`, la riga di
 * QUESTO repository ancora aperta, o quella che questo evento ha appena chiuso
 * (`prClosedNow`, da `markPrRowsClosed`, che gira prima). Non dipende dallo status: in un
 * progetto senza uno stato «in_review» la task con la PR aperta sta
 * nell'unico stato active e il suo status è `in_progress` (vale lo stato
 * raggiunto, revisione di R0, I1).
 */
async function awaitingPr(
  conn: Pick<Db, "select">,
  ticketId: string,
  repositoryId: string,
  prClosedNow: boolean,
): Promise<boolean> {
  const [row] = await conn
    .select({ id: tickets.id })
    .from(tickets)
    .innerJoin(projectStatuses, eq(projectStatuses.id, tickets.statusId))
    .where(
      and(
        eq(tickets.id, ticketId),
        eq(projectStatuses.family, "active"),
        or(
          sql`${prClosedNow}`,
          exists(
            conn
              .select({ one: sql`1` })
              .from(aiJobs)
              .where(and(eq(aiJobs.ticketId, tickets.id), eq(aiJobs.status, "pr_opened"))),
          ),
          exists(
            conn
              .select({ one: sql`1` })
              .from(ticketRepositories)
              .where(
                and(
                  eq(ticketRepositories.ticketId, tickets.id),
                  eq(ticketRepositories.repositoryId, repositoryId),
                  eq(ticketRepositories.prState, "open"),
                ),
              ),
          ),
        ),
      ),
    );
  return row !== undefined;
}
import { getContentLanguage } from "../settings.js";
import { recordRelease } from "../services/releases.js";
import { publishPrOpened } from "../services/pr-alerts.js";
import { apiError } from "../errors.js";
import {
  createDeliveryDedupe,
  createNegativePermissionCache,
  handleChangesRequested,
} from "../services/pr-correction-webhook.js";

/**
 * Tetto al corpo del webhook: 1 MiB. I payload di Bitbucket/GitHub per una PR
 * stanno largamente sotto; il limite protegge il parser da corpi smisurati
 * (DoS di memoria). Fastify risponde 413 quando lo supera.
 */
const MAX_WEBHOOK_BODY_BYTES = 1024 * 1024;

/**
 * Debounce dell'automazione PR Review: ogni opened/synchronize sposta
 * `not_before` di questo intervallo, così una raffica di push sulla PR produce
 * una sola review sulla head finale: la review serve "presto" dopo
 * l'apertura, e i push su una PR sono meno frequenti dei push su main.
 */
const PR_REVIEW_DEBOUNCE_MS = 90 * 1000;

/**
 * Debounce del recount dei report attività: ogni push su un repo di un progetto
 * con i report giornalieri attivi sposta `not_before` di questo intervallo, così
 * una raffica di push accorpa in un solo recount (il worker lo reclama quando i
 * push si fermano per almeno questo tempo). Più corto degli altri: il recount è
 * un'aggregazione leggera e conviene tenerlo reattivo.
 */
const ACTIVITY_RECOUNT_DEBOUNCE_MS = 60 * 1000;

/**
 * Debounce della build del knowledge graph: ogni push sul branch di default di
 * un repository con `graphEnabled` sposta il `not_before` del job `build`
 * queued, così una raffica di push produce una sola estrazione (il poller del
 * worker reclama i job solo quando `not_before` è passato). Stessa finestra del
 * recount: la build è incrementale e conviene tenerla reattiva.
 */
const GRAPH_BUILD_DEBOUNCE_MS = 60 * 1000;

/**
 * Accoda (in debounce) una build del grafo per il repository. Non usa un
 * `ON CONFLICT` sull'indice unico parziale `graph_jobs_active_unique` ma la
 * forma UPDATE-poi-INSERT, perché il target dell'upsert non è filtrabile per
 * stato: un job `running` matcherebbe il conflitto e il SET ne sposterebbe il
 * `not_before` mentre la build è in corso. Qui invece:
 *
 *  - esiste un job `queued` → UPDATE del solo `not_before` (+ `updated_at`, che
 *    lo schema non mantiene da solo): la finestra di debounce scorre in avanti;
 *  - esiste un job `running` → l'INSERT viola l'indice parziale e il
 *    `onConflictDoNothing` lo assorbe: nessun secondo job, la build in corso
 *    resta intatta. Sta lavorando su uno sha vecchio, ma il push successivo (o
 *    la generazione manuale) riaccoderà;
 *  - nessun job attivo → INSERT del job `queued`.
 *
 * `force` non viene mai chiesto dal webhook: servirebbe l'elenco dei file
 * CANCELLATI dal push, che il contratto `PushWebhookEvent` di @stubwise/git non
 * espone (i suoi `commits` hanno solo sha e messaggio) e che il payload
 * Bitbucket `repo:push` non contiene affatto — scoprirlo richiederebbe una
 * chiamata API in più al provider. L'UPDATE non tocca quindi il campo, così un
 * `force` acceso altrove (generazione manuale) non viene spento da un push.
 */
async function enqueueGraphBuildOnPush(db: Db, repositoryId: string): Promise<void> {
  const notBefore = new Date(Date.now() + GRAPH_BUILD_DEBOUNCE_MS);
  const updated = await db
    .update(graphJobs)
    .set({ notBefore, updatedAt: new Date() })
    .where(
      and(
        eq(graphJobs.repositoryId, repositoryId),
        eq(graphJobs.kind, "build"),
        eq(graphJobs.status, "queued"),
      ),
    )
    .returning({ id: graphJobs.id });
  if (updated.length > 0) return;

  await db
    .insert(graphJobs)
    .values({ repositoryId, kind: "build", notBefore })
    // Senza target: assorbe la violazione dell'indice parziale sia per un job
    // `running` sia per la corsa con un push concorrente che ha appena inserito.
    .onConflictDoNothing();
}

/**
 * Normalizza gli header Fastify (string | string[] | undefined) nella
 * Record<string,string> richiesta dal contratto di @stubwise/git: chiavi in
 * minuscolo (Fastify le fornisce già così) e, per gli header multi-valore, si
 * tiene il primo. Gli undefined vengono saltati.
 */
function normalizeHeaders(raw: FastifyRequest["headers"]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    out[key.toLowerCase()] = Array.isArray(value) ? (value[0] ?? "") : value;
  }
  return out;
}


/**
 * Route del webhook git per la chiusura automatica dei ticket al merge:
 * POST /webhooks/git/:projectSlug.
 *
 * Chiamante esterno (Bitbucket/GitHub), quindi NIENTE sessione: l'unica
 * autenticazione è la firma HMAC sul corpo grezzo. Lo slug sconosciuto e la
 * firma errata producono lo stesso 401, come per l'ingestion: niente
 * enumerazione degli slug.
 *
 * L'HMAC si calcola sul corpo grezzo, che Fastify normalmente scarta dopo il
 * JSON.parse. Questo scope registra un content-type parser per
 * application/json che cattura il Buffer grezzo su request.rawBody e poi fa il
 * parse; è scoped a questo plugin, /api e /ingest mantengono il parser di
 * default. La verifica della firma sta in preValidation (dopo il parse): un
 * corpo JSON malformato con la firma corretta risponde 400 (errore di parse
 * dal parser), tutto il resto che non passa la firma risponde 401.
 */
export async function webhookRoutes(instance: FastifyInstance): Promise<void> {
  // Parser JSON con cattura del raw body, limitato a questo scope.
  instance.addContentTypeParser(
    "application/json",
    { parseAs: "buffer", bodyLimit: MAX_WEBHOOK_BODY_BYTES },
    (request, body: Buffer, done) => {
      request.rawBody = body;
      try {
        // Corpo vuoto → null, coerente col comportamento di default di Fastify.
        const parsed: unknown = body.length === 0 ? null : JSON.parse(body.toString("utf8"));
        done(null, parsed);
      } catch {
        const error = new Error("Corpo del webhook non è JSON valido") as Error & {
          statusCode: number;
        };
        error.statusCode = 400;
        done(error, undefined);
      }
    },
  );

  // Riconsegne dello stesso evento "Request changes" (id di consegna del
  // provider): vedi createDeliveryDedupe. Una per istanza dell'app, così i
  // test con `buildApp` non si pestano.
  const changesRequestedDeliveries = createDeliveryDedupe(5 * 60_000);
  // Esiti negativi del permesso dell'autore (estranei): vedi
  // createNegativePermissionCache. Anche questa una per istanza dell'app.
  const changesRequestedPermissions = createNegativePermissionCache();

  instance.post<{ Params: { projectSlug: string } }>(
    "/git/:projectSlug",
    {
      config: { access: { kind: "public" }, mcp: { exclude: "inbound" } },
      // La verifica della firma sta dopo il parse del corpo (preValidation):
      // request.rawBody è già popolato dal parser. Una firma assente/errata, un
      // progetto sconosciuto o col segreto vuoto chiudono qui con 401.
      preValidation: async (request, reply) => {
        const { projectSlug } = request.params;
        const [repository] = await instance.db
          .select({
            id: repositories.id,
            provider: repositories.provider,
            webhookSecret: repositories.webhookSecret,
            projectId: repositories.projectId,
            projectArchivedAt: projects.archivedAt,
          })
          .from(repositories)
          .leftJoin(projects, eq(projects.id, repositories.projectId))
          .where(eq(repositories.slug, projectSlug));

        // Slug sconosciuto, segreto vuoto (legacy, non verificabile),
        // repository STACCATO o di un progetto ARCHIVIATO (F6: niente
        // progetto aperto, niente lavoro né scritture): 401, indistinguibile
        // da una firma errata.
        if (!repository || repository.webhookSecret === "" || repository.projectId === null || repository.projectArchivedAt !== null) {
          return apiError(reply, 401, "webhook_unauthorized", "Webhook unauthorized");
        }
        const provider = getProvider(repository.provider);
        const headers = normalizeHeaders(request.headers);
        const rawBody = request.rawBody ?? Buffer.alloc(0);
        if (!provider.verifyWebhook(headers, rawBody, repository.webhookSecret)) {
          return apiError(reply, 401, "webhook_unauthorized", "Webhook unauthorized");
        }

        request.webhookContext = { repositoryId: repository.id, provider: repository.provider };
      },
    },
    async (request, reply) => {
      const context = request.webhookContext!;
      const provider = getProvider(context.provider);
      const headers = normalizeHeaders(request.headers);

      // Ramo push (recount dei report e build del grafo), valutato PRIMA del
      // flusso PR. I due non si calpestano: parsePushEvent ritorna null per gli
      // eventi PR e parseWebhook null per i push, quindi al più uno dei due
      // rami è attivo. Il push NON accoda più lavoro Docs (16 ott 2026): i Docs
      // li aggiorna il giro notturno del worker (`apps/worker/src/nightly/`),
      // che legge i commit dal mirror e non ha bisogno del webhook.
      const push = provider.parsePushEvent(headers, request.body);
      if (push) {
        const [repository] = await instance.db
          .select({
            // Dal progetto unito, non dal repository: l'inner join esclude uno staccato (F6).
            projectId: projects.id,
            defaultBranch: repositories.defaultBranch,
            releaseBranch: repositories.releaseBranch,
            dailyReportEnabled: projects.dailyReportEnabled,
            graphEnabled: repositories.graphEnabled,
          })
          .from(repositories)
          .innerJoin(projects, eq(projects.id, repositories.projectId))
          .where(eq(repositories.id, context.repositoryId));

        // Recount dei report attività: indipendente dal branch e dal toggle
        // Docs. Qualunque push su un repo di un progetto con i report giornalieri
        // attivi accoda (in debounce) un recount, che il worker processerà.
        // L'upsert sulla PK (project_id) tiene un solo job pending per progetto:
        // push ravvicinati spostano solo la finestra di debounce in avanti.
        if (repository?.dailyReportEnabled === true) {
          const recountNotBefore = new Date(Date.now() + ACTIVITY_RECOUNT_DEBOUNCE_MS);
          await instance.db
            .insert(activityRecountJobs)
            .values({ projectId: repository.projectId, notBefore: recountNotBefore })
            .onConflictDoUpdate({
              target: activityRecountJobs.projectId,
              set: { notBefore: recountNotBefore },
            });
        }

        // Build del grafo: indipendente dal toggle Docs (ha il suo, per
        // repository) ma limitata al branch di default, perché il job estrae il
        // grafo dalla HEAD del default branch — un push su un branch di feature
        // rifarebbe la stessa build. Best-effort: l'accodamento non deve far
        // fallire la risposta al provider (un webhook in errore verrebbe
        // ri-consegnato e ripeterebbe anche il resto del ramo push).
        if (repository?.graphEnabled === true && push.branch === repository.defaultBranch) {
          try {
            await enqueueGraphBuildOnPush(instance.db, context.repositoryId);
          } catch (error) {
            instance.log.error({ err: error }, "accodamento della build del grafo fallito");
          }
        }

        // Rilasci unici (29 nov 2026): un push sul ramo di rilascio è un
        // rilascio. Qui si REGISTRA soltanto: il worker lo trasforma in
        // rilascio dopo la grazia (`apps/worker/src/releases/pushes.ts`), così
        // il webhook `merged` di una PR, che produce anche questo push, arriva
        // prima e il push si assorbe. Unico per (repository, after): una
        // riconsegna non duplica. Una cancellazione del ramo (after tutto
        // zeri) non è un rilascio. Best-effort come il grafo.
        if (
          repository &&
          push.branch === (repository.releaseBranch ?? repository.defaultBranch) &&
          !/^0+$/.test(push.afterSha)
        ) {
          const head = push.commits.at(-1);
          try {
            await instance.db
              .insert(releasePushes)
              .values({
                repositoryId: context.repositoryId,
                beforeSha: push.beforeSha,
                afterSha: push.afterSha,
                forced: push.forced === true,
                pusherGitName: push.pusherName ?? null,
                headSubject: head ? (head.message.split("\n")[0] ?? "").trim().slice(0, 300) || null : null,
                commitCount: push.commits.length,
              })
              .onConflictDoNothing();
          } catch (error) {
            instance.log.error({ err: error }, "registrazione del push di rilascio fallita");
          }
        }

        return reply.code(204).send();
      }

      // Ramo "Request changes" (ciclo di correzione post-PR, 30 set 2026):
      // Bitbucket `pullrequest:changes_request_created`, GitHub
      // `pull_request_review` con `changes_requested`. Mutuamente esclusivo
      // con gli altri parser (header diversi). La firma l'ha già verificata il
      // preValidation qui sopra. 204 in OGNI caso, anche quando l'evento è
      // scartato: un evento dell'account revisore ritentato dal provider
      // resterebbe scartato, e la ritrasmissione è solo rumore. Gli errori non
      // gestiti (DB) invece risalgono: un 500 fa ritentare, e l'accodamento è
      // transazionale.
      const changesRequested = provider.parseChangesRequestedEvent(headers, request.body);
      if (changesRequested) {
        // Una ritrasmissione (stesso id di consegna) non diventa una seconda
        // correzione. Senza id — un proxy che lo toglie — si elabora comunque.
        const deliveryId = headers["x-github-delivery"] ?? headers["x-request-uuid"];
        if (deliveryId && !changesRequestedDeliveries.claim(deliveryId)) {
          request.log.info({ deliveryId }, "Request changes: consegna già elaborata, scartata");
          return reply.code(204).send();
        }
        try {
          await handleChangesRequested(
            {
              db: instance.db,
              encryptionKey: instance.encryptionKey,
              log: request.log,
              repositoryId: context.repositoryId,
              provider: context.provider,
              permissionCache: changesRequestedPermissions,
            },
            changesRequested,
          );
        } catch (error) {
          if (deliveryId) changesRequestedDeliveries.release(deliveryId);
          throw error;
        }
        return reply.code(204).send();
      }

      // Ramo PR Review: apertura/aggiornamento di una PR. Mutuamente esclusivo
      // con gli altri tre (parsePushEvent copre solo i push,
      // parseChangesRequestedEvent solo i "Request changes", parseWebhook solo
      // le chiusure). Gate sul toggle d'istanza: spento = no-op.
      const prEvent = provider.parsePrEvent(headers, request.body);
      if (prEvent) {
        // Una PR chiusa senza merge e poi RIAPERTA (GitHub `reopened`, che
        // `parsePrEvent` segnala con `reopened: true`): la sua riga
        // `ticket_repositories` torna `open`, o resterebbe `closed_unmerged`
        // per sempre e il bottone delle correzioni risponderebbe `pr_not_open`
        // su una PR aperta. PRIMA del toggle della PR Review: lo stato della
        // riga non dipende da quella funzione. SOLO su una riapertura
        // esplicita: un `opened`/`created` ripetuto o tardivo (Bitbucket non ha
        // riaperture) non deve riaprire una riga chiusa. Il ticket non si tocca.
        if (prEvent.reopened === true) {
          await reopenPrRows(instance.db, { repositoryId: context.repositoryId, prNumber: prEvent.prNumber });
          await setSetupPrState(instance.db, context.repositoryId, prEvent.prNumber, "open");
        }
        // Area 8, F2 (S4): `pr.opened`, un fatto a sé (non dipende dalla PR
        // Review): una volta per PR, best-effort.
        if (prEvent.kind === "opened") {
          await publishPrOpened(instance.db, instance.publicUrl, {
            repositoryId: context.repositoryId,
            prNumber: prEvent.prNumber,
            prUrl: prEvent.prUrl,
            title: prEvent.title,
            sourceBranch: prEvent.sourceBranch,
            ...(prEvent.reopened === true ? { reopened: true } : {}),
          }).catch((err: unknown) => request.log.warn({ err, prNumber: prEvent.prNumber }, "avviso pr.opened non pubblicato"));
        }

        const [settings] = await instance.db
          .select({ enabled: instanceSettings.prReviewEnabled })
          .from(instanceSettings)
          .where(eq(instanceSettings.id, 1));
        if (settings?.enabled !== true) return reply.code(204).send();

        // Ciclo di correzione: con una correzione aperta sulla PR (`pending`
        // o `queued`) la review la accoda la CORREZIONE — dopo il suo push, o
        // sulla head attuale se fallisce senza pushare (C8) —, non il push che
        // stiamo ricevendo: accodarla qui farebbe rivedere una head che la
        // correzione sta per superare.
        if (
          await prHasOpenCorrection(instance.db, {
            repositoryId: context.repositoryId,
            prNumber: prEvent.prNumber,
          })
        ) {
          return reply.code(204).send();
        }

        // Upsert sul vincolo (repository, PR): un solo pending per PR, i push
        // ravvicinati aggiornano head/metadati e allungano il debounce.
        const notBefore = new Date(Date.now() + PR_REVIEW_DEBOUNCE_MS);
        await instance.db
          .insert(prReviewJobs)
          .values({
            repositoryId: context.repositoryId,
            prNumber: prEvent.prNumber,
            prUrl: prEvent.prUrl,
            prTitle: prEvent.title,
            prBody: prEvent.description,
            sourceBranch: prEvent.sourceBranch,
            targetBranch: prEvent.targetBranch,
            headSha: prEvent.headSha,
            // Il verdetto sul fork (0085): serve a spegnere in anticipo
            // «Fai correggere a Stubwise». Assente nell'evento = NULL.
            fromFork: prEvent.fromFork ?? null,
            notBefore,
          })
          .onConflictDoUpdate({
            target: [prReviewJobs.repositoryId, prReviewJobs.prNumber],
            set: {
              prUrl: prEvent.prUrl,
              prTitle: prEvent.title,
              prBody: prEvent.description,
              sourceBranch: prEvent.sourceBranch,
              targetBranch: prEvent.targetBranch,
              headSha: prEvent.headSha,
              // Un evento che non lo dice non cancella ciò che uno precedente sapeva.
              ...(prEvent.fromFork !== undefined ? { fromFork: prEvent.fromFork } : {}),
              notBefore,
              // $onUpdate di Drizzle non scatta su onConflictDoUpdate: aggiorniamo
              // updated_at a mano (utile come segnale di quando è arrivato l'ultimo push).
              updatedAt: new Date(),
            },
          });
        return reply.code(204).send();
      }

      const event = provider.parseWebhook(headers, request.body);
      // Non è un merge di PR che ci interessa: ignorato (204), niente da fare.
      if (!event) return reply.code(204).send();

      // Area 8, F1: un merge sul ramo di rilascio è un RILASCIO, anche fatto
      // fuori da Stubwise (S-3 = a). Idempotente col merge da Stubwise e con
      // le riconsegne (`recordRelease`); best-effort: non ferma la chiusura
      // del ticket qui sotto.
      if (event.kind === "merged" && event.targetBranch && event.mergeSha) {
        await recordRelease(instance.db, {
          repositoryId: context.repositoryId,
          targetBranch: event.targetBranch,
          prNumber: event.prNumber,
          prUrl: event.prUrl,
          title: event.title ?? event.branch,
          mergeSha: event.mergeSha,
          mergedAt: event.mergedAt && !Number.isNaN(Date.parse(event.mergedAt)) ? new Date(event.mergedAt) : new Date(),
          mergedBy: null,
          mergedGitName: event.mergedByLogin ?? null,
          viaStubwise: false,
          publicUrl: instance.publicUrl ?? null,
        }).catch((err: unknown) => request.log.warn({ err, prNumber: event.prNumber }, "registrazione del rilascio fallita"));
      }

      // Ticket delle correzioni ANNULLATE su questa PR (lo dice
      // `cancelOpenCorrections`): solo lì il job che bloccava le `pending` di
      // un'altra PR è appena sparito, quindi solo lì serve la promozione in
      // `finish`. Un ticket con sole correzioni storiche non c'entra.
      let correctionTicketIds: string[] = [];
      // Ticket la cui riga `ticket_repositories` di QUESTA PR è passata ora da
      // `open` allo stato vero (vedi sotto): `cancelOpenCorrections` ne prende
      // il lock, e per il ramo del merge sono un primo arrivo certo.
      let closedNowTicketIds = new Set<string>();
      // Ogni uscita del ramo di chiusura passa di qui: la promozione delle
      // `pending` di un'ALTRA PR dello stesso ticket gira DOPO tutte le
      // transazioni del webhook (chiusura del ticket del fix o di quello di
      // review), con `instance.db` e mai dentro una di esse — la promozione
      // apre la sua transazione e prende il lock advisory del ticket, lo
      // stesso di `startRun`: dentro una transazione che ha già scritto su
      // `ai_jobs` l'ordine sarebbe invertito (righe, poi lock: deadlock, vedi
      // il docblock di `enqueueCorrection`). Best-effort: un errore si logga e
      // la 204 resta; quello che resta indietro lo ripesca il tick del worker
      // (`promoteStalePendings`).
      const finish = async () => {
        for (const ticketId of correctionTicketIds) {
          await promotePendingForTicket(instance.db, ticketId).catch((err: unknown) => {
            request.log.warn({ err, ticketId }, "promozione delle correzioni in attesa fallita");
          });
        }
        return reply.code(204).send();
      };

      // Lato PR Review, per QUALUNQUE PR chiusa: il pending in coda non serve
      // più (la review di una PR chiusa è inutile), e l'eventuale ticket di
      // tipo `review` della PR si chiude da solo (done se mergiata, closed se
      // rifiutata). Vale anche per le PR stubwise (che però non hanno mai un
      // ticket review: le query sotto sono no-op in quel caso). Il numero PR
      // può mancare (provider anomalo): in quel caso si salta solo il cleanup,
      // la chiusura del ticket del fix sotto non ne dipende.
      if (event.prNumber != null) {
        await instance.db
          .delete(prReviewJobs)
          .where(
            and(
              eq(prReviewJobs.repositoryId, context.repositoryId),
              eq(prReviewJobs.prNumber, event.prNumber),
            ),
          );

        // Ciclo di correzione (design §11): una PR chiusa o mergiata non si
        // corregge più. Le correzioni in attesa (`pending`) e in coda
        // (`queued`) diventano `cancelled`, e i loro job ancora `queued`/`held`
        // → `skipped` (con una riga di log). Un job GIÀ in lavorazione
        // (`fixing` e oltre) non si tocca qui: il worker rilegge la correzione
        // prima del push, la trova `cancelled` e chiude il job `skipped` (C8).
        //
        // ORDINE, e non è un dettaglio: PRIMA lo stato della riga PR, POI
        // l'annullamento. `enqueueCorrection` rilegge `prState` sotto il lock
        // del ticket; `cancelOpenCorrections` prende lo stesso lock sui ticket
        // appena chiusi (`lockTicketIds`), anche se non vede ancora correzioni
        // aperte. Così un "Chiedi modifiche" che ha letto la PR aperta un
        // attimo prima o vede la chiusura (409 `pr_not_open`) o ha già
        // committato la sua riga quando l'annullamento la cerca: mai una
        // `queued` orfana su una PR chiusa. Entrambe aprono la LORO
        // transazione su `instance.db`, prima e fuori da quelle qui sotto.
        const pr = { repositoryId: context.repositoryId, prNumber: event.prNumber };
        // La PR di setup del grafo (rimandi, lotto 4): se è lei, il suo stato.
        await setSetupPrState(instance.db, context.repositoryId, event.prNumber, event.kind === "merged" ? "merged" : "closed_unmerged");
        closedNowTicketIds = await markPrRowsClosed(
          instance.db,
          pr,
          event.kind === "merged" ? "merged" : "closed_unmerged",
        );
        // PR ADOTTATA (6 ott 2026): la chiusura rilascia l'adozione, PRIMA di
        // annullare la coda — `enqueueCorrection` rilegge la correggibilità
        // sotto il lock del ticket, quindi un «Request changes» in volo non
        // lascia una correzione. Una PR riaperta richiede un'adozione nuova.
        // Il commento di sistema dice perché le correzioni si sono fermate.
        const releasedTicketIds = await releaseAdoptionsOnPrClose(instance.db, pr);
        if (releasedTicketIds.length > 0) {
          const lang = await getContentLanguage(instance.db);
          await instance.db.insert(comments).values(
            releasedTicketIds.map((ticketId) => ({
              ticketId,
              authorType: "system" as const,
              body: t(lang, "comment.prAdoptionReleasedOnClose", { url: event.prUrl }),
            })),
          );
        }
        correctionTicketIds = await cancelOpenCorrections(instance.db, pr, {
          lockTicketIds: [...closedNowTicketIds],
        });

        // Solo le righe CON ticket: quelle failed/running hanno ticketId null
        // e una re-review fallita più recente maschererebbe la review
        // completata che il ticket l'ha creato (stessa lookup di resolveTicket
        // nel worker).
        const [reviewRow] = await instance.db
          .select({ ticketId: prReviews.ticketId })
          .from(prReviews)
          .where(
            and(
              eq(prReviews.repositoryId, context.repositoryId),
              eq(prReviews.prNumber, event.prNumber),
              isNotNull(prReviews.ticketId),
            ),
          )
          .orderBy(desc(prReviews.createdAt))
          .limit(1);
        if (reviewRow?.ticketId) {
          const [reviewTicket] = await instance.db
            .select({ id: tickets.id, status: ticketStatusSql, type: tickets.type })
            .from(tickets)
            .where(eq(tickets.id, reviewRow.ticketId));
          // Si auto-chiude SOLO il ticket di tipo review ancora aperto: il
          // ticket di un fix stubwise ha già il suo flusso di chiusura sotto.
          // Il check di status qui è un fast-path (evita lookup lingua e
          // transazione sulle ri-consegne): il gate VERO è il predicato
          // dell'UPDATE sotto, atomico dentro la transazione.
          if (
            reviewTicket &&
            reviewTicket.type === "review" &&
            reviewTicket.status !== "done" &&
            reviewTicket.status !== "closed"
          ) {
            const lang = await getContentLanguage(instance.db);
            await instance.db.transaction(async (tx) => {
              const nextStatus = event.kind === "merged" ? "done" : "closed";
              // Lo stato PRECEDENTE si rilegge DENTRO la transazione: quello
              // letto fuori serviva solo al fast-path, e l'audit deve dire da
              // dove il ticket è partito davvero.
              const [before] = await tx
                .select({ status: ticketStatusSql })
                .from(tickets)
                .where(eq(tickets.id, reviewTicket.id));
              // Il predicato sullo status rende chiusura+commento atomici: due
              // consegne CONCORRENTI leggono entrambe lo status "aperto" fuori
              // transazione, ma solo quella il cui UPDATE tocca davvero la riga
              // (ticket non ancora done/closed) inserisce il commento di
              // sistema — mai duplicati.
              // Sviluppo prodotti, fetta 2 (D4): il merge o la chiusura della PR sono FATTI già avvenuti su GitHub: il
              // blocco vero non li ferma (lo stato non deve mentire).
              await allowBlockedTransitions(tx);
              const updated = await tx
                .update(tickets)
                .set(roleUpdate(nextStatus))
                .where(
                  and(
                    eq(tickets.id, reviewTicket.id),
                    ticketRoleNotIn(["done", "closed"]),
                  ),
                )
                .returning({ id: tickets.id, status: ticketStatusSql });
              if (updated.length > 0) {
                await tx.insert(comments).values({
                  ticketId: reviewTicket.id,
                  authorType: "system",
                  body: t(
                    lang,
                    event.kind === "merged" ? "comment.prMerged" : "comment.prClosed",
                    { url: event.prUrl },
                  ),
                });
                // Audit della transizione: nessun umano dietro (actorId null).
                // Sta dentro lo stesso `updated.length > 0` del commento, così
                // una ri-consegna che non tocca la riga non lascia un evento.
                if (before) {
                  await recordTicketStatusChange(tx, {
                    ticketId: reviewTicket.id,
                    from: before.status,
                    // Lo stato RAGGIUNTO: in un progetto con un solo stato chiuso
                    // «closed» diventa quello, e l'evento lo dice.
                    to: updated[0]!.status,
                    actorId: null,
                  });
                }
                // PR ADOTTATA (6 ott 2026): il ticket review ha i job delle sue
                // correzioni, e quello che ha pushato per ultimo è `pr_opened`.
                // Si allinea alla realtà come il ramo dei ticket del fix: solo
                // `pr_opened`, quindi idempotente e no-op per un ticket review
                // mai adottato (nessun job).
                await tx
                  .update(aiJobs)
                  .set({
                    status: event.kind === "merged" ? "pr_merged" : "pr_closed",
                    finishedAt: sql`coalesce(${aiJobs.finishedAt}, now())`,
                    lastActivityAt: sql`now()`,
                  })
                  .where(and(eq(aiJobs.ticketId, reviewTicket.id), eq(aiJobs.status, "pr_opened")));
              }
            });
          }
        }
      }

      const match = STUBWISE_BRANCH_RE.exec(event.branch);
      // Ramo non gestito da Stubwise: ignorato.
      if (!match) return finish();
      const ticketNumber = Number(match[1]);

      // Il ticket appartiene solo al PROGETTO (Fase 3, tickets.repositoryId
      // rimosso): il webhook (per-repo) risolve il ticket per (progetto del
      // repo del webhook, N). Poiché N è unico per progetto (Fase 3, Task 1),
      // (progetto, N) risolve al più UN ticket. La chiusura è AGGREGATA
      // (Task 5): il merge marca la riga ticket_repositories di QUESTO repo e
      // porta il ticket a `done` solo quando TUTTE le righe del ticket sono
      // `merged` (vedi sotto).
      const [ticket] = await instance.db
        .select({
          id: tickets.id,
          status: ticketStatusSql,
          number: tickets.number,
          title: tickets.title,
          // Ancora della notifica job.pr_closed (vedi in fondo al ramo).
          projectId: tickets.projectId,
        })
        .from(tickets)
        .innerJoin(repositories, eq(repositories.projectId, tickets.projectId))
        .where(and(eq(repositories.id, context.repositoryId), eq(tickets.number, ticketNumber)));

      // Lingua dei contenuti d'istanza, risolta UNA VOLTA prima della
      // transazione (una sola select, non allunga la tx): i body dei commenti
      // di sistema parlano la lingua configurata, fallback 'en'.
      const lang = await getContentLanguage(instance.db);

      if (event.kind === "merged") {
        // Nessun ticket per quel numero, o già chiuso/concluso: nulla da fare,
        // idempotente. Non si crea un secondo commento di sistema.
        if (!ticket || ticket.status === "done" || ticket.status === "closed") {
          return finish();
        }

        // Chiusura AGGREGATA multi-repo. Regole:
        //  1. Marca la riga ticket_repositories di QUESTO repo come `merged`.
        //     Se la riga manca (caso limite: PR mergiata ma riga assente — es.
        //     legacy single-repo dove il worker non l'ha popolata, o disallineo
        //     DB), la si CREA `merged`: la PR mergiata è la fonte di verità, e
        //     creare la riga è più sicuro che ignorare il merge (che lascerebbe
        //     il ticket bloccato). L'upsert sull'unique (ticketId, repositoryId)
        //     rende l'operazione idempotente: una ri-consegna non duplica.
        //  2. Il ticket va a `done` SOLO SE, dopo l'upsert, TUTTE le sue righe
        //     sono `merged`. Una riga `open` (repo con PR ancora da mergiare) o
        //     `closed_unmerged` (repo la cui PR è stata rifiutata e attende un
        //     nuovo fix) tiene il ticket in `in_review`. Le righe
        //     `closed_unmerged` impediscono il `done` finché quel repo non viene
        //     ri-fixato e la nuova PR mergiata (che rimette la riga a `merged`).
        //     Fonte di verità = l'insieme attuale delle righe: un re-run che
        //     restringe i repo toccati rimpiazza le righe (upsert per repo), non
        //     lascia righe stale di repo non più modificati.
        // Numero della PR mergiata: dall'evento, con ripiego sull'URL.
        const mergedPrNumber = event.prNumber ?? prNumberFromUrl(event.prUrl);
        await instance.db.transaction(async (tx) => {
          // ORDINE DEI LOCK, lo stesso del ramo `closed_unmerged` qui sotto:
          // PRIMA la riga del ticket, POI quella di `ticket_repositories`. Con
          // l'ordine invertito in uno dei due rami, la chiusura tardiva di una
          // PR vecchia e il merge di quella nuova si bloccherebbero a vicenda.
          // Due consegne CONCORRENTI dello stesso merge si mettono in fila qui,
          // e la seconda vede il commento che la prima ha committato (sotto).
          const [locked] = await tx
            .select({ status: ticketStatusSql })
            .from(tickets)
            .where(eq(tickets.id, ticket.id))
            .for("update");
          // Lo stato letto FUORI dalla transazione serviva al fast-path: quello
          // vero si rilegge qui, sotto il lock. Una consegna concorrente che ha
          // già chiuso il ticket non lascia un secondo evento di stato.
          if (!locked || locked.status === "done" || locked.status === "closed") return;
          // «Primo arrivo» = il commento di sistema del merge di QUESTA PR non
          // c'è ancora. NON `pr_state`: `markPrRowsClosed` (sopra) ha già
          // COMMITTATO `merged` prima di questa transazione, quindi se questa
          // (o `cancelOpenCorrections`) lancia, il webhook risponde 500 e alla
          // riconsegna la riga è già `merged` — col criterio sullo stato il
          // ramo usciva, e il ticket restava `in_review` per sempre col job
          // `pr_opened` e nessun commento. Il commento invece nasce nella STESSA
          // transazione del `done`: o ci sono tutti e due, o nessuno.
          // Il gate aggregato, il `done` e `pr_merged` sotto girano COMUNQUE:
          // sono idempotenti (il ticket già `done` esce poco sopra, riletto
          // SOTTO il lock; il job si tocca solo da `pr_opened`/`pr_closed`).
          // Il commento si cerca in TUTTE le lingue del catalogo: se la lingua
          // d'istanza è cambiata fra la prima consegna e la riconsegna, quello
          // già scritto è nell'altra.
          const mergedBody = t(lang, "comment.prMerged", { url: event.prUrl });
          const mergedBodies = [
            ...new Set(
              (Object.keys(catalogs) as Language[]).map((l) => t(l, "comment.prMerged", { url: event.prUrl })),
            ),
          ];
          const [existingComment] = await tx
            .select({ id: comments.id })
            .from(comments)
            .where(
              and(
                eq(comments.ticketId, ticket.id),
                eq(comments.authorType, "system"),
                inArray(comments.body, mergedBodies),
              ),
            )
            .limit(1);
          // Il criterio di prima resta, e si AGGIUNGE il commento: una riga che
          // non era `merged` (assente, `open`, `closed_unmerged` — o passata a
          // `merged` ORA da `markPrRowsClosed`, `closedNowTicketIds`) è un
          // primo arrivo certo anche se un commento con lo stesso testo
          // esistesse già (due repository con lo stesso URL di PR).
          const [existingRow] = await tx
            .select({
              prState: ticketRepositories.prState,
              prNumber: ticketRepositories.prNumber,
              prUrl: ticketRepositories.prUrl,
            })
            .from(ticketRepositories)
            .where(
              and(
                eq(ticketRepositories.ticketId, ticket.id),
                eq(ticketRepositories.repositoryId, context.repositoryId),
              ),
            )
            .for("update");
          // Il merge di una PR VECCHIA di questo ticket su questo repository
          // (la #42 riaperta e mergiata mentre il ticket è sulla #50): la riga
          // appartiene alla PR nuova. Non si sovrascrive `prUrl` e il ticket
          // non va a `done` — la #50 è ancora aperta. Stesso filtro del ramo
          // `closed_unmerged`; con un numero ignoto, il comportamento di prima.
          const rowPrNumber = existingRow ? rowPrNumberOf(existingRow) : null;
          if (rowPrNumber !== null && mergedPrNumber !== null && rowPrNumber !== mergedPrNumber) {
            request.log.warn(
              { ticketId: ticket.id, repositoryId: context.repositoryId, rowPrNumber, mergedPrNumber },
              "merge di una PR diversa da quella della riga: riga e ticket non toccati",
            );
            return;
          }
          const alreadyMerged =
            existingRow?.prState === "merged" &&
            !closedNowTicketIds.has(ticket.id) &&
            existingComment !== undefined;

          await tx
            .insert(ticketRepositories)
            .values({
              ticketId: ticket.id,
              repositoryId: context.repositoryId,
              branch: event.branch,
              prUrl: event.prUrl,
              prState: "merged",
            })
            .onConflictDoUpdate({
              target: [ticketRepositories.ticketId, ticketRepositories.repositoryId],
              set: { prState: "merged", prUrl: event.prUrl },
            });

          // Commento di sistema: una PR di questo repo è stata mergiata. Una
          // riconsegna salta SOLO questo.
          if (!alreadyMerged) {
            await tx.insert(comments).values({
              ticketId: ticket.id,
              authorType: "system",
              body: mergedBody,
            });
          }

          // Gate aggregato: esiste ancora una riga NON `merged`? Se sì, il
          // ticket resta in review; se no (tutte merged), va a `done`.
          const [pending] = await tx
            .select({ value: count() })
            .from(ticketRepositories)
            .where(
              and(
                eq(ticketRepositories.ticketId, ticket.id),
                ne(ticketRepositories.prState, "merged"),
              ),
            );
          const allMerged = (pending?.value ?? 0) === 0;
          if (!allMerged) return;

          const [beforeDone] = await tx
            .select({ status: ticketStatusSql })
            .from(tickets)
            .where(eq(tickets.id, ticket.id));
          // Sviluppo prodotti, fetta 2 (D4): tutte le PR mergiate è un FATTO già avvenuto: il blocco vero non lo ferma.
          await allowBlockedTransitions(tx);
          const [reached] = await tx
            .update(tickets)
            .set(roleUpdate("done"))
            .where(eq(tickets.id, ticket.id))
            .returning({ status: ticketStatusSql });
          // Audit della chiusura: è l'evento DATATO su cui si appoggia la
          // timeline di progetto per "ticket chiuso" — `updated_at` direbbe
          // solo quando la riga è cambiata l'ultima volta. actorId null: la
          // decisione è del merge, non di una persona.
          if (beforeDone) {
            await recordTicketStatusChange(tx, {
              ticketId: ticket.id,
              from: beforeDone.status,
              to: reached?.status ?? "done",
              actorId: null,
            });
          }
          // Allinea il job AI alla realtà: la PR aperta dalla pipeline è stata
          // mergiata. Si tocca SOLO il job in stato `pr_opened` (al più uno per
          // ticket), così una ri-consegna del webhook trova zero righe da
          // aggiornare (idempotenza) e gli altri stati restano intatti. Il job
          // passa a `pr_merged` quando il TICKET va a `done` (semantica job
          // coerente col ticket: un solo job per ticket, non per repo).
          const merged = await tx
            .update(aiJobs)
            .set({
              status: "pr_merged",
              finishedAt: sql`coalesce(${aiJobs.finishedAt}, now())`,
              lastActivityAt: sql`now()`,
            })
            .where(and(eq(aiJobs.ticketId, ticket.id), eq(aiJobs.status, "pr_opened")))
            .returning({ id: aiJobs.id });
          // Chiusa → riaperta → mergiata: la chiusura ha portato il job a
          // `pr_closed`, e la riapertura non lo riporta indietro. Senza un job
          // `pr_opened`, passa a `pr_merged` il job PIÙ RECENTE del ticket se è
          // `pr_closed` — solo quello: i `pr_closed` di tentativi precedenti
          // restano la storia che sono.
          if (merged.length === 0) {
            const [latest] = await tx
              .select({ id: aiJobs.id, status: aiJobs.status })
              .from(aiJobs)
              .where(eq(aiJobs.ticketId, ticket.id))
              .orderBy(desc(aiJobs.createdAt))
              .limit(1);
            if (latest?.status === "pr_closed") {
              await tx
                .update(aiJobs)
                .set({ status: "pr_merged", lastActivityAt: sql`now()` })
                .where(and(eq(aiJobs.id, latest.id), eq(aiJobs.status, "pr_closed")));
            }
          }
        });

        return finish();
      }

      // event.kind === "closed_unmerged": riapertura del ticket per QUESTO repo.
      // Agiamo SOLO se il ticket aspetta ancora la PR (stato active e PR
      // aperta, `awaitingPr`: non lo status, che senza uno stato «in_review»
      // dice `in_progress`). Altrimenti → 204 idempotente: una ri-consegna, o
      // un ticket già ripreso/concluso a mano, non deve produrre effetti.
      if (!ticket || !(await awaitingPr(instance.db, ticket.id, context.repositoryId, closedNowTicketIds.has(ticket.id)))) return finish();

      // Job AI riallineato dalla transazione qui sotto: è l'ancora `jobId` della
      // notifica (nessuna riga = nessun job `pr_opened`, l'evento resta legato
      // a ticket e progetto).
      let closedJobId: string | undefined;
      // Numero della PR chiusa: dall'evento, con ripiego sull'URL.
      const closedPrNumber = event.prNumber ?? prNumberFromUrl(event.prUrl);
      // La chiusura riguarda una PR VECCHIA di questo ticket su questo repo
      // (la #42 chiusa in ritardo mentre il ticket è in review sulla #50): la
      // riga e il ticket appartengono alla PR nuova, e non si toccano.
      let stalePr = false;
      // Due consegne CONCORRENTI della stessa chiusura: la seconda, sotto il
      // lock, trova il ticket che non aspetta più la PR ed esce senza scrivere.
      let notInReview = false;
      await instance.db.transaction(async (tx) => {
        // ORDINE DEI LOCK, lo stesso del ramo del merge: PRIMA la riga del
        // ticket, POI quella di `ticket_repositories` (vedi lì il perché). Lo
        // stato si RILEGGE sotto il lock: quello letto fuori era il fast-path,
        // e due consegne concorrenti lo trovano entrambe in attesa — prima
        // producevano due `comment.prClosed`, due eventi e due notifiche.
        const [locked] = await tx
          .select({ status: ticketStatusSql })
          .from(tickets)
          .where(eq(tickets.id, ticket.id))
          .for("update");
        if (!locked || !(await awaitingPr(tx, ticket.id, context.repositoryId, closedNowTicketIds.has(ticket.id)))) {
          notInReview = true;
          return;
        }
        const [row] = await tx
          .select({ id: ticketRepositories.id, prNumber: ticketRepositories.prNumber, prUrl: ticketRepositories.prUrl })
          .from(ticketRepositories)
          .where(
            and(
              eq(ticketRepositories.ticketId, ticket.id),
              eq(ticketRepositories.repositoryId, context.repositoryId),
            ),
          )
          .for("update");
        // Stesso filtro di `markPrRowsClosed`: il numero dalla colonna, per le
        // righe storiche dall'URL. Se uno dei due numeri è ignoto si resta al
        // comportamento di prima (scope ticket+repository).
        const rowPrNumber = row ? rowPrNumberOf(row) : null;
        if (row && rowPrNumber !== null && closedPrNumber !== null && rowPrNumber !== closedPrNumber) {
          stalePr = true;
          return;
        }
        // Marca la riga ticket_repositories di QUESTO repo come
        // `closed_unmerged`, senza toccare le righe/PR degli altri repo (lo
        // scope ticketId+repositoryId isola l'update). La riga tornerà `merged`
        // solo quando quel repo verrà ri-fixato e la nuova PR mergiata; finché
        // resta `closed_unmerged` il gate aggregato del merge non porterà mai il
        // ticket a `done`. Update mirato (non upsert): se la riga manca — PR
        // rifiutata senza che il fix ne abbia mai aperta una tracciata — non c'è
        // uno stato per-repo da mantenere, ma il ticket rientra comunque in
        // lavorazione (transizione sotto), coerente col comportamento pre-Fase 3.
        await tx
          .update(ticketRepositories)
          .set({ prState: "closed_unmerged", prUrl: event.prUrl })
          .where(
            and(
              eq(ticketRepositories.ticketId, ticket.id),
              eq(ticketRepositories.repositoryId, context.repositoryId),
              // La riga letta (e filtrata sul numero) sopra, sotto lock.
              ...(row ? [eq(ticketRepositories.id, row.id)] : []),
            ),
          );
        const [reached] = await tx
          .update(tickets)
          .set(roleUpdate("triaged"))
          .where(eq(tickets.id, ticket.id))
          .returning({ status: ticketStatusSql });
        // Audit della riapertura. Qui lo stato precedente è certo: è quello
        // riletto sotto il lock poche righe sopra.
        await recordTicketStatusChange(tx, {
          ticketId: ticket.id,
          from: locked.status,
          to: reached?.status ?? "triaged",
          actorId: null,
        });
        await tx.insert(comments).values({
          ticketId: ticket.id,
          authorType: "system",
          body: t(lang, "comment.prClosed", { url: event.prUrl }),
        });
        // Allinea il job AI: la PR aperta dalla pipeline è stata chiusa senza
        // merge. Si tocca SOLO il job `pr_opened` (idempotenza: una ri-consegna
        // non trova righe), gli altri stati restano intatti.
        const closed = await tx
          .update(aiJobs)
          .set({
            status: "pr_closed",
            finishedAt: sql`coalesce(${aiJobs.finishedAt}, now())`,
            lastActivityAt: sql`now()`,
          })
          .where(and(eq(aiJobs.ticketId, ticket.id), eq(aiJobs.status, "pr_opened")))
          .returning({ id: aiJobs.id });
        closedJobId = closed[0]?.id;
      });
      if (stalePr || notInReview) return finish();

      // Notifica best-effort job.pr_closed DOPO il commit (riflette realtà
      // committata). Il gating del toggle `notifyPrClosed` decide solo la
      // consegna al webhook d'istanza ed è centralizzato dentro
      // publishNotification: qui non si decide nulla. publishNotification non
      // lancia mai, ma il nome del progetto è in una query a parte: la
      // racchiudiamo comunque in try/catch per non far fallire la 204.
      try {
        const [repository] = await instance.db
          .select({ name: repositories.name })
          .from(repositories)
          .where(eq(repositories.id, context.repositoryId));
        await publishNotification(
          instance.db,
          {
            kind: "job.pr_closed",
            ticketNumber: ticket.number,
            ticketTitle: ticket.title,
            projectName: repository?.name ?? "",
            prUrl: event.prUrl,
            ticketUrl: await ticketUrl(instance.db, instance.publicUrl, ticket.id),
          },
          {
            projectId: ticket.projectId,
            ticketId: ticket.id,
            ...(closedJobId !== undefined ? { jobId: closedJobId } : {}),
          },
        );
      } catch {
        // Best-effort: una notifica mancata non deve disfare la riapertura.
      }

      return finish();
    },
  );
}

/**
 * Il numero della PR di una riga `ticket_repositories`: dalla colonna, per le
 * righe storiche dall'URL (la regola di `markPrRowsClosed`). `null` se ignoto.
 */
function rowPrNumberOf(row: { prNumber: number | null; prUrl: string | null }): number | null {
  return row.prNumber ?? (row.prUrl === null ? null : prNumberFromUrl(row.prUrl));
}

declare module "fastify" {
  interface FastifyRequest {
    /** Corpo grezzo del webhook, catturato dal content-type parser per l'HMAC. */
    rawBody?: Buffer;
    /** Repository e provider autenticati dalla verifica della firma del webhook. */
    webhookContext?: { repositoryId: string; provider: "bitbucket" | "github" };
  }
}

/**
 * Lo stato della PR di setup del grafo (rimandi, lotto 4, 0222): se la PR
 * dell'evento è quella salvata su `repo_graphs` (stesso numero, letto
 * dall'URL), se ne scrive lo stato. Nessuna riga o un'altra PR: niente.
 */
async function setSetupPrState(db: Db, repositoryId: string, prNumber: number, state: "open" | "merged" | "closed_unmerged"): Promise<void> {
  const [graph] = await db.select({ url: repoGraphs.setupPrUrl }).from(repoGraphs).where(eq(repoGraphs.repositoryId, repositoryId));
  if (!graph?.url || prNumberFromUrl(graph.url) !== prNumber) return;
  await db.update(repoGraphs).set({ setupPrState: state, updatedAt: new Date() }).where(eq(repoGraphs.repositoryId, repositoryId));
}

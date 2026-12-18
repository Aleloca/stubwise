import { goRoutes } from "./routes/go.js";
import fastifyCookie from "@fastify/cookie";
import { uploadsOff } from "./services/storage-uploads-gate.js";
import fastifyMultipart from "@fastify/multipart";
import fastifyRateLimit from "@fastify/rate-limit";
import type { ImageFetchResult } from "./mail-images/fetch.js";
import fastifySwagger from "@fastify/swagger";
import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
  type RouteOptions,
} from "fastify";
import {
  jsonSchemaTransformObject,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import { createRequire } from "node:module";
import type { Db } from "@stubwise/db";
import { instanceSettings } from "@stubwise/db";
import { createEmbeddingClient, type EmbeddingClient } from "@stubwise/embeddings";
import type { FetchImpl as GoogleFetchImpl } from "@stubwise/google";
import { GOOGLE_OAUTH_CALLBACK_PATH } from "@stubwise/shared";
import { aiJobRoutes, ticketUsageRoutes } from "./routes/ai-jobs.js";
import { aiProviderRoutes } from "./routes/ai-providers.js";
import { aiUsageCostsRoutes } from "./routes/usage-costs.js";
import { aiUsageSnapshotsRoutes } from "./routes/usage-snapshots.js";
import {
  MAX_ATTACHMENT_BYTES,
  attachmentRoutes,
  ticketAttachmentRoutes,
} from "./routes/attachments.js";
import { accessPreHandler, recordDesktopReauthUseOnResponse } from "./auth/access.js";
import { recordChatToolPrivateRead, recordChatToolReadProjects, recordChatToolUntrustedRead } from "./services/claude-public.js";
import { recordChatToolCitations } from "./services/claude-citations.js";
import { authRoutes } from "./routes/auth.js";
import { commentRoutes } from "./routes/comments.js";
import { createAnthropicChatLlm, type ChatLlm } from "./routes/chat-llm.js";
import { createGraphMcpClient, type GraphMcpClient } from "./graph-chat/client.js";
import type { GraphChatRuntime } from "./graph-chat/context.js";
import { docsChatRoutes } from "./routes/docs-chat.js";
import { docsRoutes } from "./routes/docs.js";
import { gitAccountRoutes } from "./routes/git-accounts.js";
import { gitIdentityRoutes } from "./routes/git-identity-routes.js";
import { googleWorkspaceRoutes } from "./routes/google-workspaces.js";
import { googleServiceAccountRoutes } from "./routes/google-service-account.js";
import { driveMilestoneRoutes } from "./routes/drive-milestones.js";
import { meGoogleRoutes } from "./routes/me-google.js";
import { meCalendarRoutes } from "./routes/me-calendar.js";
import { meMeetingsRoutes } from "./routes/me-meetings.js";
import { meSessionsRoutes } from "./routes/me-sessions.js";
import { avatarRoutes } from "./routes/avatars.js";
import { meEmailChangeRoutes } from "./routes/me-email-change.js";
import { accessRoutes } from "./routes/access.js";
import { mcpRoutes } from "./routes/mcp.js";
import { createRouteCollector } from "./mcp/catalog.js";
import { outsideRequest, registerViaClientStore, withViaClientTransactions } from "./mcp/via-client.js";
import { registerOAuthScopeStore } from "./auth/oauth-scope-store.js";
import { adminViewRoutes } from "./routes/admin-views.js";
import { changeLogRoutes } from "./routes/change-log.js";
import { outgoingWebhookRoutes } from "./routes/outgoing-webhooks.js";
import { instanceStatusRoutes } from "./routes/instance-status.js";
import { projectArchiveRoutes } from "./routes/project-archive.js";
import { projectClientRoutes } from "./routes/project-clients.js";
import { projectBulkRoutes } from "./routes/project-bulk.js";
import { projectTaskTypeRoutes } from "./routes/project-task-types.js";
import { customFieldRoutes } from "./routes/custom-fields.js";
import { customFieldValueRoutes } from "./routes/custom-field-values.js";
import { apiKeyRoutes } from "./routes/api-keys.js";
import { apiKeyWebhookRoutes } from "./routes/api-key-webhooks.js";
import { oauthAppRoutes, oauthAuthorizeRedirectRoutes, oauthGrantRoutes, oauthRoutes } from "./routes/oauth.js";
import { apiInternal, markMcpClientRoutes } from "./api/public-surface.js";
import { defaultPublicHttpsDeps, type PublicHttpsDeps } from "@stubwise/notifications";
import { deprecationHeaders } from "./api/deprecation.js";
import { publicSwaggerTransform } from "./api/public-openapi.js";
import { detachedRepositoryRoutes } from "./routes/detached-repositories.js";
import { projectQueueRoutes } from "./routes/project-queue.js";
import { projectSecretRoutes } from "./routes/project-secrets.js";
import { smtpTransport, type MailTransport } from "./mail/transport.js";
import { meWaitingCustomersRoutes } from "./routes/me-waiting-customers.js";
import { meMailDraftsRoutes, meMailOutgoingRoutes, meMailRecipientsRoutes } from "./routes/me-mail-drafts.js";
import { meMailProposalsRoutes } from "./routes/me-mail-proposals.js";
import { realMailComposeClient, type MailComposeClient } from "./services/mail-drafts.js";
import type { CalendarWriteClient } from "./services/calendar-writes.js";
import { meMailRoutes, type MailOriginalClient } from "./routes/me-mail.js";
import { activityRoutes } from "./routes/activity-routes.js";
import { backlogRoutes } from "./routes/backlog.js";
import { inboundRoutes } from "./routes/inbound.js";
import { inboxRoutes } from "./routes/inbox.js";
import { mePrefsRoutes } from "./routes/me-prefs.js";
import { meClaudeRoutes } from "./routes/me-claude.js";
import { vaultRoutes } from "./routes/vault.js";
import { credentialRoutes } from "./routes/credentials.js";
import { meSecurityRoutes } from "./routes/me-security.js";
import { ingestRoutes } from "./routes/ingest.js";
import { widgetRoutes } from "./routes/widget.js";
import { monitorRoutes } from "./routes/monitor.js";
import { milestoneRoutes } from "./routes/milestones.js";
import { milestoneFieldValueRoutes } from "./routes/milestone-field-values.js";
import { departmentRoutes } from "./routes/departments.js";
import { workspaceRoutes } from "./routes/workspaces.js";
import { peopleRoutes } from "./routes/people.js";
import { projectStatusRoutes } from "./routes/project-statuses.js";
import { taskRoutes } from "./routes/tasks.js";
import { dayArrangementRoutes } from "./routes/day-arrangements.js";
import { filterRoutes } from "./routes/filters.js";
import { homeRoutes } from "./routes/home.js";
import { alertSubscriptionRoutes } from "./routes/alert-subscriptions.js";
import { supportRoutes } from "./routes/support.js";
import { requestRoutes } from "./routes/requests.js";
import { overviewRoutes } from "./routes/overview.js";
import { projectRequestRoutes } from "./routes/project-requests.js";
import { decisionRoutes } from "./routes/decisions.js";
import { closureRoutes } from "./routes/closures.js";
import { projectDocsRoutes } from "./routes/project-docs.js";
import { projectEnvFileRoutes } from "./routes/project-env-files.js";
import { projectEnvironmentRoutes } from "./routes/project-environments.js";
import { releaseRoutes } from "./routes/release.js";
import { agentSessionRoutes } from "./routes/agent-sessions.js";
import { chatRoutes } from "./routes/chat.js";
import { driveRoutes } from "./routes/drive.js";
import { driveFolderRoutes } from "./routes/drive-folders.js";
import { automationRoutes } from "./routes/automations.js";
import { driveGoogleRoutes } from "./routes/drive-google.js";
import type { DriveGoogleClient } from "./drive/google.js";
import { purgeDeletedDriveObjects } from "./drive/service.js";
import { runStorageHygiene } from "./storage/hygiene.js";
import { purgeStorageOrphans } from "./storage/orphans.js";
import { purgeUnusedProductImages } from "./services/product-images-purge.js";
import { NOOP_CHAT_BUS, type ChatBus } from "./chat/bus.js";
import { ProductLiveHub } from "./services/product-live.js";
import { claudeConversationRoutes } from "./routes/claude-conversations.js";
import { claudeActionRoutes } from "./routes/claude-actions.js";
import { claudeHelpRoutes } from "./routes/claude-help.js";
import { productDocsRoutes } from "./routes/product-docs.js";
import { correctionRoutes } from "./routes/corrections.js";
import { briefRoutes } from "./routes/briefs.js";
import { projectRoutes } from "./routes/projects.js";
import { projectMemberRoutes } from "./routes/project-members.js";
import { roleRoutes } from "./routes/roles.js";
import { repositoryRoutes } from "./routes/repositories.js";
import { repoGraphRoutes } from "./routes/repo-graph.js";
import { patRoutes } from "./routes/pat.js";
import { pluginRoutes } from "./routes/plugins.js";
import { projectPluginRoutes } from "./routes/project-plugins.js";
import { serverRoutes } from "./routes/servers.js";
import { serverCheckRoutes } from "./routes/servers-checks.js";
import { searchRoutes } from "./routes/search.js";
import { serverAnalysisRoutes } from "./routes/server-analyses.js";
import { serverSshRoutes } from "./routes/server-ssh.js";
import { serverFixRoutes } from "./routes/server-fixes.js";
import { settingsRoutes } from "./routes/settings.js";
import { storageUploadsRoutes } from "./routes/storage-uploads.js";
import { modelSettingsRoutes } from "./routes/model-settings.js";
import type { RateLimitConfig } from "./routes/shared.js";
import { ticketRoutes } from "./routes/tickets.js";
import { userRoutes } from "./routes/users.js";
import { webhookRoutes } from "./routes/webhooks.js";
import { automationHookRoutes, automationSourceRoutes } from "./routes/automation-sources.js";
import { widgetAdminRoutes } from "./routes/widget-admin.js";
import { NOOP_BUS, type AgentSessionBus } from "./agent-session-bus.js";
import { getActiveStorage, type ObjectStorage, type StorageFactory } from "./storage/index.js";
import { pruneChatUploads } from "./chat/attachments.js";
import { backfillManualPageEmbeddings } from "./services/doc-embed.js";
import { fallbackErrorCode } from "./api/error-codes.js";
import { createStrictSerializerCompiler } from "./api/strict-serializer.js";

// Versione letta dal package.json (accanto a src/ e a dist/, quindi il
// percorso relativo vale sia in sviluppo che dopo la build).
const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

declare module "fastify" {
  interface FastifyInstance {
    db: Db;
    /** Bus delle notifiche delle sessioni degli agenti (BuildAppOptions.sessionBus). */
    agentSessionBus: AgentSessionBus;
    /** Bus delle NOTIFY della Chat (area 4), per gli stream dei canali (BuildAppOptions.chatBus). */
    chatBus: ChatBus;
    /** Area 11, F4: il canale dal vivo delle pagine di prodotto (presenza in memoria, prese, revisioni). */
    productLive: ProductLiveHub;
    /** Chiave AES-256 (32 byte) per cifrare le credenziali git dei progetti. */
    encryptionKey: Buffer;
    /**
     * URL pubblico dell'istanza (PUBLIC_URL), senza slash finale. Serve a
     * comporre l'URL assoluto del webhook (`${publicUrl}/webhooks/git/:slug`)
     * da registrare sul provider git.
     */
    publicUrl: string;
    /**
     * Le richieste verso l'esterno dei webhook (anti-SSRF, fetta 3 di «API
     * pubbliche»): DNS e connessione. Di norma quelli di Node; i test le iniettano.
     */
    publicHttps: PublicHttpsDeps;
    /** Lotto 10: la cassaforte dal desktop è accesa (`VAULT_DESKTOP`, BuildAppOptions.vaultDesktop). */
    vaultDesktop: boolean;
    /**
     * Risolve l'ObjectStorage attivo a runtime dalle instance settings, o
     * `null` se lo storage non è configurato/valido. Iniettabile nei test via
     * BuildAppOptions.storageFactory (fake in-memory).
     */
    storage(): Promise<ObjectStorage | null>;
    /** Il client delle bozze di Gmail (area 6, F3): reale, o il doppio dei test (`mailComposeClient`). */
    mailComposeClient: MailComposeClient;
    /** Area 9, F1: il trasporto email d'istanza (solo il cambio dell'email). */
    mailTransport: MailTransport;
    /**
     * Client di embedding (OpenAI-compatibile) per la ricerca semantica e la
     * chat RAG sui Docs. Iniettabile nei test via BuildAppOptions.embeddingClient
     * (fake deterministico, senza rete); altrimenti costruito dalla config.
     */
    embeddingClient: EmbeddingClient;
    /**
     * Retrieval strutturale dal knowledge graph (fase 2b): client MCP verso
     * graphify — `null` quando la feature è spenta — e i tetti del contesto.
     * Costruito UNA volta per processo e letto SOLO dalle superfici di chat
     * INTERNE (Docs per-repo, Docs di progetto, refinement del backlog).
     *
     * PERIMETRO: la chat del widget è pubblica e NON deve mai vedere il grafo
     * (percorsi di file e codice sorgente); il suo percorso di retrieval
     * (routes/widget-chat.ts) non tocca questo decorator.
     */
    graphChat: GraphChatRuntime;
  }
}

/**
 * LOG DELLA RICHIESTA E CALLBACK OAUTH GOOGLE (fase 6, Task 5a).
 *
 * `logger: true` (index.ts, prod) usa il serializer `req` di default di
 * Fastify/pino, che logga `request.url` per intero — query string inclusa.
 * `GET /api/me/google/callback?code=…&state=…` finirebbe quindi nei log di
 * prod con un codice di autorizzazione ancora spendibile per ~10' se lo
 * scambio con Google fallisce dopo che la riga "incoming request" è già
 * stata scritta (la riga parte PRIMA dell'handler: vedi `route.js` di
 * Fastify, `childLogger.info({ req: request }, 'incoming request')`).
 *
 * La difesa è un serializer `req` custom, non un `disableRequestLogging` per
 * rotta: Fastify lo supporta a runtime ma non lo tipizza su
 * `RouteShorthandOptions` (verificato sui `.d.ts` della versione installata),
 * quindi passarlo alla rotta del callback significherebbe uscire dai tipi.
 * Un serializer, invece, è già tipizzato su `FastifyLoggerOptions` e tocca
 * SOLO l'URL — il resto della richiesta resta loggato per debug — e SOLO
 * questo path esatto: sulle altre rotte la query resta intera.
 */
export function redactGoogleOauthCallbackUrl(url: string): string {
  const queryIndex = url.indexOf("?");
  if (queryIndex === -1) return url;
  const path = url.slice(0, queryIndex);
  if (path !== GOOGLE_OAUTH_CALLBACK_PATH) return url;

  const params = new URLSearchParams(url.slice(queryIndex + 1));
  const hadCode = params.has("code");
  const hadState = params.has("state");
  if (!hadCode && !hadState) return url;
  params.delete("code");
  params.delete("state");

  const redactedKeys = [hadCode ? "code" : null, hadState ? "state" : null]
    .filter((key): key is string => key !== null)
    .join(",");
  const rest = params.toString();
  return `${path}?${rest ? `${rest}&` : ""}redacted=${redactedKeys}`;
}

/**
 * Rotte che portano un segreto NEL PATH (21 ott 2026): il token del link di
 * reset della password (che vale l'account per 24 ore), quello di un invito
 * (revoca) e (area 7, F4) il segreto del webhook in arrivo delle automazioni,
 * che chiunque lo legga può usare per scrivere eventi. Il segmento dopo il
 * prefisso diventa `[redacted]`; il resto dell'URL, query compresa, resta
 * com'è.
 */
// Area 9, F1 (review): anche il link del cambio dell'email (`GET
// /api/auth/email-change/:token`); il letterale `confirm` si oscura con lui ed
// è innocuo (lì il token sta nel corpo).
const PATH_TOKEN_PREFIXES = ["/api/auth/password-reset/", "/api/auth/invites/", "/api/auth/email-change/", "/webhooks/in/"];

/**
 * L'URL come finisce nel log della richiesta: token nel path oscurati e
 * callback OAuth Google redatto ({@link redactGoogleOauthCallbackUrl}).
 */
export function redactRequestUrl(url: string): string {
  for (const prefix of PATH_TOKEN_PREFIXES) {
    if (url.startsWith(prefix)) {
      const rest = url.slice(prefix.length);
      const end = rest.search(/[/?#]/);
      if (end === 0 || rest.length === 0) return url;
      return `${prefix}[redacted]${end === -1 ? "" : rest.slice(end)}`;
    }
  }
  return redactGoogleOauthCallbackUrl(url);
}

/**
 * Applica {@link redactRequestUrl} al `logger` passato a
 * `buildApp`, senza toccare nient'altro della configurazione (livello,
 * stream, eventuali serializer già presenti su `res`/`err`). `false`/`undefined`
 * restano tali e basta: senza logging non c'è niente da redigere.
 */
function withRedactedRequestLog(
  logger: FastifyServerOptions["logger"],
): FastifyServerOptions["logger"] {
  if (!logger) return logger;
  const base = logger === true ? {} : logger;
  return {
    ...base,
    serializers: {
      ...base.serializers,
      req(req) {
        return {
          method: req.method,
          url: redactRequestUrl(req.url),
          host: req.host,
          remoteAddress: req.ip,
          remotePort: req.socket?.remotePort,
        };
      },
    },
  };
}

export interface BuildAppOptions {
  logger?: FastifyServerOptions["logger"];
  /**
   * API pubbliche, fetta 2: una risposta che uno schema Zod filtrerebbe (un
   * campo non dichiarato) diventa un errore invece di perdere il campo in
   * silenzio. Default: `STUBWISE_STRICT_RESPONSES=1`. Solo test e verifiche,
   * mai in produzione.
   */
  strictResponses?: boolean;
  db?: Db;
  /** Firma il cookie di sessione. Necessario perché login/sessioni funzionino. */
  sessionSecret?: string;
  /**
   * Chiave di cifratura delle credenziali: 32 byte codificati in base64
   * (stesso formato di ENCRYPTION_KEY, vedi config.ts). Necessaria per le
   * route dei progetti.
   */
  encryptionKey?: string;
  /**
   * URL pubblico dell'istanza (PUBLIC_URL). Serve a comporre l'URL assoluto
   * del webhook da registrare sul provider git. Necessario per la route di
   * configurazione automatica del webhook.
   */
  publicUrl?: string;
  /** Solo test: DNS e connessione finti per i webhook in uscita (`postPublicHttps`). */
  publicHttps?: PublicHttpsDeps;
  /**
   * Limite di rate per POST /ingest/:slug, contato per chiave di ingestion.
   * Override pensato per i test; default 300 richieste al minuto.
   */
  ingestRateLimit?: RateLimitConfig;
  /**
   * Limite di rate per login e register, contato per IP: argon2 è
   * deliberatamente costoso e senza limite sarebbe un vettore di DoS.
   * Override pensato per i test; default 10 richieste al minuto.
   */
  authRateLimit?: RateLimitConfig;
  /**
   * Il bucket per IP dell'endpoint dei token OAuth (fetta 6): suo, non quello
   * del login, perché il backend di un'app rinnova i token di molte persone
   * dallo stesso IP. Default 120 richieste al minuto.
   */
  oauthTokenRateLimit?: RateLimitConfig;
  /**
   * `fetch` usato per parlare con Google (token endpoint, userinfo, revoca) nel
   * flusso OAuth delle caselle. Default: il fetch globale. Override pensato per
   * i test, che non devono toccare la rete di Google.
   */
  googleFetch?: GoogleFetchImpl;
  /**
   * Client Google usato da `GET /api/me/mail/:source/:id/original` per
   * rileggere un messaggio (fase 7b, Task 7). Default: le funzioni vere di
   * `@stubwise/google`. Override pensato per i test — un finto con firma
   * identica, non un `fetch`: niente risposte HTTP di Gmail da fabbricare a
   * mano.
   */
  mailGoogleClient?: MailOriginalClient;
  /** Solo test: il fetch del proxy delle immagini della posta (in produzione `mail-images/fetch.ts`). */
  mailImageFetcher?: (url: string) => Promise<ImageFetchResult>;
  /** Area 6, F3: il client Gmail delle bozze, iniettabile nei test. */
  mailComposeClient?: MailComposeClient;
  /**
   * Area 9, F1 (E-1 = a): il trasporto email d'istanza per il cambio
   * dell'email di login. Iniettabile nei test; altrimenti da `smtpUrl` e
   * `mailFrom`, e senza è «non configurato».
   */
  mailTransport?: MailTransport;
  smtpUrl?: string;
  mailFrom?: string;
  /** Area 6, F4: il client delle scritture di Calendar, iniettabile nei test. */
  calendarWriteClient?: CalendarWriteClient;
  /** Area 6, F5b: il client di Drive (picker, cartelle), iniettabile nei test. */
  driveGoogleClient?: DriveGoogleClient;
  /**
   * Lotto 10: la cassaforte dal desktop è accesa (`VAULT_DESKTOP`). Default
   * false: l'associazione e le rotte aperte al Mac rispondono 404.
   */
  vaultDesktop?: boolean;
  /**
   * Fidarsi degli header X-Forwarded-* del reverse proxy (Caddy nel deploy
   * Docker). Va abilitato dietro un proxy affinché `secure: "auto"` sul cookie
   * di sessione veda l'HTTPS terminato dal proxy (X-Forwarded-Proto) e imposti
   * il flag Secure. Default false: in test e in sviluppo diretto non c'è proxy.
   */
  trustProxy?: boolean;
  /**
   * Fabbrica dello storage attivo. Default {@link getActiveStorage}, che legge
   * le instance settings e costruisce il client S3. Override pensato per i
   * test: inietta un fake in-memory senza toccare la rete.
   */
  storageFactory?: StorageFactory;
  /**
   * Client di embedding per la ricerca semantica / chat RAG sui Docs. Default:
   * client reale {@link createEmbeddingClient} costruito da embeddingBaseUrl /
   * embeddingModel / embeddingApiKey. Override pensato per i test: inietta un
   * fake deterministico (createFakeEmbeddingClient) senza toccare la rete.
   */
  embeddingClient?: EmbeddingClient;
  /** Base URL OpenAI-compatibile per l'embedding (default {@link createEmbeddingClient}). */
  embeddingBaseUrl?: string;
  /** Modello di embedding (es. bge-m3). */
  embeddingModel?: string;
  /** API key opzionale per l'endpoint di embedding. */
  embeddingApiKey?: string;
  /**
   * LLM della chat RAG sui Docs. Default: implementazione reale
   * {@link createAnthropicChatLlm} che legge il primo provider AI `api_key`
   * abilitato (decifrato con encryptionKey) e stremma via SDK Anthropic.
   * Override pensato per i test: inietta un fake che emette delta canned senza
   * toccare la rete né richiedere credenziali.
   */
  chatLlm?: ChatLlm;
  /**
   * Tetto GIORNALIERO (UTC) di messaggi utente della chat widget, per progetto:
   * il widget è pubblico (chiave nel sorgente ospite) e ogni messaggio consuma
   * token LLM, quindi si limita l'abuso. Default 200. Override pensato per i test
   * (cap basso) e per la config di deploy.
   */
  widgetDailyMessageCap?: number;
  /**
   * Tetto GIORNALIERO (UTC) di ticket (segnalazioni) creati dal widget, per
   * progetto: come il cap dei messaggi, la superficie è pubblica e ogni ticket
   * crea una riga permanente, quindi si limita l'abuso. Default 50. Override
   * pensato per i test (cap basso) e per la config di deploy.
   */
  widgetDailyTicketCap?: number;
  /**
   * Limite di rate della superficie pubblica /monitor (ingest + config), contato
   * per chiave del server. Server-to-server con batch periodici: cap alto.
   * Override pensato per i test; default 600 richieste al minuto.
   */
  monitorRateLimit?: RateLimitConfig;
  /**
   * Radice del volume condiviso dei grafi graphify (GRAPHS_DIR), montato
   * read-only: da qui le route del grafo servono report/html/json scritti dal
   * worker. Default "/graphs" (stesso default del worker). Nei test si passa una
   * directory temporanea.
   */
  graphsDir?: string;
  /**
   * URL del server MCP graphify (GRAPHIFY_MCP_URL) da cui le chat interne
   * recuperano il sottografo del codice. Assente = feature SPENTA: nessun
   * client viene costruito e le chat restano quelle di prima della fase 2b.
   */
  graphifyMcpUrl?: string;
  /**
   * Client MCP già costruito. Ha la precedenza su {@link graphifyMcpUrl};
   * pensato per i test (fake che non tocca la rete né richiede il container).
   */
  graphMcpClient?: GraphMcpClient;
  /** Budget di token del sottografo per domanda (default 1200, come la config). */
  graphChatTokenBudget?: number;
  /** Tetto dei caratteri di codice allegati a una risposta (default 6000). */
  graphChatSnippetMaxChars?: number;
  /** Massimo numero di nodi del sottografo da cui estrarre snippet (default 6). */
  graphChatSnippetNodes?: number;
  /**
   * Radice dei mirror git bare montata read-only sul server (MIRRORS_DIR), da
   * cui si leggono gli estratti di codice. Default "/var/stubwise/mirrors"
   * (stesso default del worker: devono puntare allo stesso volume).
   */
  mirrorsDir?: string;
  /**
   * Fan-out delle NOTIFY del worker agli stream SSE delle sessioni degli
   * agenti (`agent-session-bus.ts`). Senza, il bus è inerte e gli stream
   * restano serviti dal solo poll.
   */
  sessionBus?: AgentSessionBus;
  /** Il bus della Chat (`chat/bus.ts`); senza, gli stream dei canali vivono del solo poll. */
  chatBus?: ChatBus;
  /** Area 11, F4: i tempi del canale dal vivo (solo i test li accorciano). */
  productLive?: { permsTtlMs?: number; presenceTtlMs?: number };
  /**
   * Osservatore di OGNI rotta registrata, collegato come primo hook `onRoute`
   * (prima di qualunque rotta, anche quelle sul root). Serve al test che
   * verifica che ogni rotta dichiari `config.access` (`route-access.test.ts`).
   */
  onRoute?: (route: RouteOptions) => void;
}

/**
 * Crea l'istanza Fastify con plugin e route registrati.
 * Non legge process.env: la configurazione arriva dalle opzioni,
 * così i test possono usare `app.inject` senza variabili d'ambiente.
 */
export function buildApp(opts: BuildAppOptions = {}): FastifyInstance {
  const app = Fastify({
    logger: withRedactedRequestLog(opts.logger ?? false),
    trustProxy: opts.trustProxy ?? false,
  });

  // API pubbliche, fetta 1: le rotte proprie dell'MCP sono interne (`mcp_client`).
  app.addHook("onRoute", markMcpClientRoutes);
  if (opts.onRoute) app.addHook("onRoute", opts.onRoute);
  // Il registro per il catalogo dell'MCP (`GET /api/mcp/catalog`): le rotte
  // si raccolgono tutte, la config si legge alla prima richiesta.
  const mcpRouteCollector = createRouteCollector();
  app.addHook("onRoute", mcpRouteCollector.hook);
  // Lo store di «via Claude Code», aperto per ogni richiesta (`mcp/via-client.ts`).
  registerViaClientStore(app);
  // Lo store dello scope OAuth (fetta 6, `auth/oauth-scope-store.ts`), aperto con `run`.
  registerOAuthScopeStore(app);

  // Accesso dichiarato per rotta (`config.access`), applicato da UN hook
  // globale: le rotte che non lo dichiarano ancora non sono toccate e usano i
  // loro preHandler (transizione). Vedi `auth/access.ts`.
  app.addHook("preHandler", accessPreHandler);
  // La riga `reauth_desktop` con l'azione, solo a risposta riuscita (access.ts):
  // `onSend`, atteso prima che la risposta parta.
  app.addHook("onSend", async (request, reply, payload) => {
    await recordDesktopReauthUseOnResponse(request, reply);
    // I progetti letti dal token del turno della chat (fetta 5, D2).
    await recordChatToolReadProjects(request, reply, payload);
    // Lotto 9, voce 1: ciò che Claude ha letto, per le citazioni del turno. Fail-open.
    await recordChatToolCitations(request, reply, payload);
    // Il contenuto NON fidato letto dal token del turno (area 5, fetta 3): fail-closed.
    await recordChatToolUntrustedRead(request, reply, payload);
    // Il contenuto PERSONALE (area 10, F1, review I2): da lì non si pubblica. Fail-closed.
    await recordChatToolPrivateRead(request, reply);
    return payload;
  });

  // Validazione e serializzazione via Zod su tutta l'app: gli schemi delle
  // route sono oggetti Zod e (Task 9) diventeranno la fonte dell'OpenAPI.
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(
    (opts.strictResponses ?? process.env.STUBWISE_STRICT_RESPONSES === "1")
      ? createStrictSerializerCompiler()
      : serializerCompiler,
  );

  // Gli errori "previsti" (validazione Fastify/Zod, statusCode < 500) passano
  // intatti: il loro messaggio è pensato per il client. Tutto il resto viene
  // loggato per intero ma risposto con un 500 generico, così i dettagli del
  // driver o interni non finiscono mai nel corpo della risposta.
  // API pubbliche, fetta 2, Task 1: ogni errore è `{ code, message }`. Un
  // errore < 500 senza codice prende quello del suo stato; il 500 dice
  // `internal_error` e mai il messaggio interno. La validazione resta
  // `FST_ERR_VALIDATION`: l'app lo legge per nome.
  app.setErrorHandler((error: FastifyError, request, reply) => {
    const statusCode = error.statusCode ?? 500;
    if (error.code === "FST_ERR_VALIDATION" || statusCode < 500) {
      if (!error.code) (error as { code?: string }).code = fallbackErrorCode(statusCode);
      return reply.code(statusCode).send(error);
    }
    request.log.error(error);
    return reply.code(500).send({ code: "internal_error", message: "Internal error" });
  });
  // Una rotta che non esiste: lo stesso formato degli altri errori.
  app.setNotFoundHandler((request, reply) =>
    reply.code(404).send({
      code: "route_not_found",
      message: `Route ${request.method} ${request.url.split("?")[0]} not found`,
    }),
  );

  // L'augmentation del modulo tipizza `db` come sempre presente, ma la
  // decorazione è condizionale: il getter rende l'errore esplicito se una
  // route tocca il db quando l'app è stata costruita senza (es. unit test).
  // D4 della parità MCP: le transazioni di una richiesta «via Claude Code» lo dicono alle colonne `via_client`.
  const db = opts.db ? withViaClientTransactions(opts.db) : undefined;
  app.decorate("agentSessionBus", opts.sessionBus ?? NOOP_BUS);
  app.decorate("chatBus", opts.chatBus ?? NOOP_CHAT_BUS);
  // Area 11, F4: il canale dal vivo, nato al primo uso (serve il db) e fermato alla chiusura.
  let productLive: ProductLiveHub | undefined;
  app.decorate("productLive", {
    getter(this: FastifyInstance): ProductLiveHub {
      // Fuori dalla richiesta che lo crea: il suo `setInterval` non deve portarne il segno («via Claude Code»).
      productLive ??= outsideRequest(() => new ProductLiveHub(this.db, Date.now, this.log, opts.productLive ?? {}));
      return productLive;
    },
  });
  app.addHook("onClose", async () => {
    productLive?.stop();
  });
  app.decorate("db", {
    getter(): Db {
      if (!db) {
        throw new Error("buildApp chiamata senza db");
      }
      return db;
    },
  });

  // Decodifica subito (fail fast su una chiave malformata), getter come per
  // db: l'app si costruisce anche senza chiave, esplode solo chi la usa.
  const encryptionKey = opts.encryptionKey ? Buffer.from(opts.encryptionKey, "base64") : undefined;
  if (encryptionKey && encryptionKey.length !== 32) {
    throw new Error("encryptionKey deve essere 32 byte codificati in base64");
  }
  app.decorate("encryptionKey", {
    getter(): Buffer {
      if (!encryptionKey) {
        throw new Error("buildApp chiamata senza encryptionKey");
      }
      return encryptionKey;
    },
  });

  // URL pubblico, normalizzato senza slash finale. Getter come gli altri:
  // esplode solo chi compone l'URL del webhook senza averlo configurato.
  const publicUrl = opts.publicUrl?.replace(/\/+$/, "");
  app.decorate("vaultDesktop", opts.vaultDesktop ?? false);
  app.decorate("publicHttps", opts.publicHttps ?? defaultPublicHttpsDeps);
  app.decorate("publicUrl", {
    getter(): string {
      if (!publicUrl) {
        throw new Error("buildApp chiamata senza publicUrl");
      }
      return publicUrl;
    },
  });

  // Storage attivo risolto a runtime. La factory (reale o fake nei test) riceve
  // db ed encryptionKey già risolti dai getter, così le route non li ripassano.
  const storageFactory = opts.storageFactory ?? getActiveStorage;
  app.decorate("storage", async function storage(this: FastifyInstance) {
    const active = await storageFactory(this.db, this.encryptionKey);
    if (!active) return null;
    // Lotto 6, voce 2: con l'interruttore degli allegati spento le scritture
    // rifiutano (409 `attachments_off`); leggere ed eliminare restano.
    const [row] = await this.db.select({ on: instanceSettings.attachmentsSwitch }).from(instanceSettings).limit(1);
    return row && !row.on ? uploadsOff(active) : active;
  });

  // Client di embedding per la ricerca semantica / chat RAG sui Docs. Nei test
  // si inietta un fake deterministico; in produzione si costruisce dalla config
  // (default Ollama in-rete). Costruito una volta e decorato sull'app: le route
  // Docs lo leggono da `app.embeddingClient`.
  const embeddingClient =
    opts.embeddingClient ??
    createEmbeddingClient({
      baseUrl: opts.embeddingBaseUrl ?? "http://ollama:11434/v1",
      model: opts.embeddingModel ?? "bge-m3",
      ...(opts.embeddingApiKey !== undefined ? { apiKey: opts.embeddingApiKey } : {}),
    });
  app.decorate("embeddingClient", embeddingClient);

  // LLM della chat RAG sui Docs. Nei test si inietta un fake (delta canned); in
  // produzione si costruisce l'implementazione reale via SDK Anthropic, che a
  // runtime legge il primo provider AI `api_key` abilitato (decifrato con
  // encryptionKey) — gli account/oauth non sono supportati dall'SDK HTTP. La
  // costruzione è lazy via getter: db/encryptionKey sono risolti dai loro getter
  // solo al primo uso, coerente con storage/embedding (l'app si costruisce anche
  // senza, esplode solo chi tocca la chat senza averli configurati).
  let realChatLlm: ChatLlm | undefined;
  const getRealChatLlm = (): ChatLlm => {
    realChatLlm ??= outsideRequest(() =>
      createAnthropicChatLlm({
        db: app.db,
        encryptionKey: app.encryptionKey,
        logger: app.log,
      }),
    );
    return realChatLlm;
  };
  const chatLlm: ChatLlm = opts.chatLlm ?? {
    stream(input) {
      return getRealChatLlm().stream(input);
    },
    // Pre-flight inoltrato all'impl reale (controllo provider api_key), così la
    // route può rispondere 503 PRIMA dell'hijack dello stream se non servibile.
    isAvailable() {
      return getRealChatLlm().isAvailable!();
    },
  };
  app.decorate("chatLlm", chatLlm);
  app.decorate("mailComposeClient", opts.mailComposeClient ?? realMailComposeClient);
  app.decorate("mailTransport", opts.mailTransport ?? smtpTransport(opts.smtpUrl, opts.mailFrom));

  // Retrieval dal knowledge graph nelle chat INTERNE (fase 2b). Il client MCP
  // nasce UNA volta per processo (la connessione dentro al client è pigra e
  // cached) e SOLO se la feature è accesa: senza URL resta `null` e ogni
  // retrieveGraphContext ritorna null senza toccare il db — è il rollback
  // switch documentato in config.ts (`GRAPHIFY_MCP_URL=` vuota). Nei test si
  // inietta direttamente un fake.
  const graphMcpClient: GraphMcpClient | null =
    opts.graphMcpClient ??
    (opts.graphifyMcpUrl
      ? createGraphMcpClient({ url: opts.graphifyMcpUrl, logger: app.log })
      : null);
  app.decorate("graphChat", {
    client: graphMcpClient,
    config: {
      graphChatTokenBudget: opts.graphChatTokenBudget ?? 1200,
      graphChatSnippetMaxChars: opts.graphChatSnippetMaxChars ?? 6000,
      graphChatSnippetNodes: opts.graphChatSnippetNodes ?? 6,
      mirrorsDir: opts.mirrorsDir ?? "/var/stubwise/mirrors",
    },
  });
  // Chiude la connessione MCP cached allo spegnimento (anche in test, dove ogni
  // file chiude la sua app): senza, il processo resterebbe appeso al transport.
  app.addHook("onClose", async () => {
    await graphMcpClient?.close();
  });

  // Gli allegati della Chat in sospeso da più di 24 ore ([DECIDE] 3 della
  // fetta 4): li pota il SERVER, una volta l'ora. Lo storage lo SCRIVE e lo
  // PULISCE solo il server; il worker dall'area 5, fetta 3 lo LEGGE soltanto
  // (gli oggetti del Drive, per estrarne il contenuto) e non pota niente.
  // Anche ogni caricamento pota. Fail-open: uno storage giù aspetta il giro dopo.
  const chatPrune = setInterval(() => {
    void (async () => {
      try {
        const storage = await app.storage();
        // Ogni passo nel suo try (review della fetta 2): la Chat che fallisce non salta il Drive.
        await runStorageHygiene(
          [
            { name: "chat", run: () => pruneChatUploads(app.db, storage, (m) => app.log.warn(m)) },
            // Le lapidi del Drive (area 5, fetta 2).
            { name: "drive", run: () => purgeDeletedDriveObjects(app.db, storage, (m) => app.log.warn(m)) },
            // Gli oggetti rimasti senza riga che lo storage non aveva tolto (0144).
            { name: "orphans", run: () => purgeStorageOrphans(app.db, storage, (m) => app.log.warn(m)) },
            // Area 11, F1 (review I2): le immagini delle pagine di prodotto non più usate.
            { name: "product-images", run: () => purgeUnusedProductImages(app.db, storage, (m) => app.log.warn(m)) },
          ],
          (error, name) => app.log.warn({ err: error }, `pulizia oraria dello storage non riuscita: ${name}`),
        );
      } catch (error) {
        app.log.warn({ err: error }, "pulizia oraria dello storage: storage non disponibile");
      }
    })();
  }, 60 * 60 * 1000);
  chatPrune.unref();
  app.addHook("onClose", async () => {
    clearInterval(chatPrune);
  });

  // Gli embedding delle pagine manuali scritte prima della 0142 (review della
  // fetta 1 dell'area 5): una volta l'ora, e all'avvio da `index.ts` (non qui,
  // o girerebbe in ogni test). Idempotente e fail-open.
  const manualEmbedBackfill = setInterval(() => {
    void backfillManualPageEmbeddings(app.db, app.embeddingClient, app.log).catch((error: unknown) =>
      app.log.warn({ err: error }, "backfill degli embedding delle pagine manuali non riuscito"),
    );
  }, 60 * 60 * 1000);
  manualEmbedBackfill.unref();
  app.addHook("onClose", async () => {
    clearInterval(manualEmbedBackfill);
  });

  // Senza secret il plugin si registra comunque (parsing dei cookie), ma
  // firmare il cookie di sessione fallisce: stesso spirito del getter su db.
  void app.register(fastifyCookie, { secret: opts.sessionSecret });

  // Upload allegati: un solo file per richiesta, max 10 MB. Oltre il limite,
  // @fastify/multipart lancia (FST_REQ_FILE_TOO_LARGE) leggendo il file.
  void app.register(fastifyMultipart, {
    limits: { fileSize: MAX_ATTACHMENT_BYTES, files: 1 },
  });

  // Rate limiting opt-in (`global: false`): nessuna route è limitata di
  // default, lo diventano solo quelle che dichiarano `config.rateLimit`
  // (ingestion per chiave, register per IP) o che montano a mano un handler
  // di `app.rateLimit()` — così fa `authRoutes` per tenere UN SOLO tetto di
  // tentativi su login e mobile-login, che sono due porte sulle stesse
  // credenziali (il perché è nel commento accanto a `credentialsRateLimit`).
  // Store in-memory: per un deployment self-hosted a singola istanza è
  // sufficiente.
  void app.register(fastifyRateLimit, { global: false });

  // Spec OpenAPI derivata dagli schemi Zod delle route. Va registrato PRIMA
  // delle route, altrimenti @fastify/swagger non le vede. jsonSchemaTransform
  // converte gli schemi Zod in JSON Schema dentro il documento.
  // Le route registrate con path "/" sotto un prefisso esistono anche nella
  // variante con slash finale (prefixTrailingSlash "both") e Fastify riusa lo
  // stesso oggetto routeOptions mutandone la url: nella spec arriverebbe
  // "/api/tickets/". Normalizziamo togliendo lo slash finale, che è la forma
  // canonica usata da client e test.
  void app.register(fastifySwagger, {
    openapi: {
      openapi: "3.1.0",
      info: { title: "Stubwise API", version },
    },
    // Fetta 2 di «API pubbliche»: marca le operazioni pubbliche (tag e
    // `x-stubwise-public`, che `buildPublicOpenApi` usa per tagliare la spec) e
    // le rotte deprecate (`config.deprecation`).
    transform: (input) => publicSwaggerTransform(input),
    // Gli schemi Zod con un `id` (uno ricorsivo, `DataField`) vanno in
    // `components.schemas`: senza, il loro `$ref` non si risolve.
    transformObject: jsonSchemaTransformObject,
  });
  // Gli header `Deprecation`/`Sunset` sulle rotte deprecate (o con un campo deprecato).
  app.addHook("onSend", deprecationHeaders);

  void app.register(authRoutes, {
    prefix: "/api/auth",
    rateLimit: opts.authRateLimit ?? { max: 10, timeWindow: "1 minute" },
  });
  // Account git riutilizzabili (credenziali slegate dal progetto): lettura per
  // ogni utente (scelta in fase di creazione progetto), scrittura solo admin.
  void app.register(gitAccountRoutes, { prefix: "/api/git-accounts" });
  // Progetti (gruppi): CRUD del raggruppamento product-level (ticket/milestone)
  // con le impostazioni di prodotto (provider AI, auto-update docs).
  void app.register(projectRoutes, { prefix: "/api/projects" });
  // Brief settimanali per ID (Fase 5). Rotta di PRIMO LIVELLO e non annidata
  // sotto il progetto: il brief ha un link proprio, che la notifica, il
  // separatore della roadmap e il tool MCP indirizzano per id.
  void app.register(briefRoutes, { prefix: "/api/briefs" });
  // CRUD dei widget di assistenza e viewer conversazioni, per progetto (API
  // interna della SPA, distinta dalla superficie pubblica /widget). Sotto
  // /api/projects/:projectId.
  void app.register(widgetAdminRoutes, { prefix: "/api/projects" });
  // Repository: il singolo repo git (ex "progetto") con setup git, branch,
  // webhook, ingestion, docs. Appartiene sempre a un progetto.
  // Area 9, F6: i repository senza progetto, PRIMA di `/:slug`.
  void app.register(detachedRepositoryRoutes, { prefix: "/api/repositories" });
  void app.register(repositoryRoutes, { prefix: "/api/repositories" });
  // File d'ambiente, materializzati nel worktree del repo: sono repository-level
  // (il parametro :id dell'URL è il repositoryId).
  void app.register(projectEnvFileRoutes, { prefix: "/api/repositories" });
  // Ambienti di progetto (fase 8): anagrafica test|staging|production, la
  // dimensione su cui i file d'ambiente ora si organizzano. Project-level,
  // sotto /api/projects/:projectId.
  void app.register(projectEnvironmentRoutes, { prefix: "/api/projects" });
  // Coda di rilascio (fase 8): lista + azione di merge, governate da
  // `release.merge` ("una pagina sola, per il maintainer", design §4).
  void app.register(releaseRoutes, { prefix: "/api" });
  void app.register(agentSessionRoutes, { prefix: "/api/agent-sessions" });
  // Area 4, Chat fra persone (fetta 1).
  void app.register(apiInternal("conversation", chatRoutes), { prefix: "/api/chat" });
  // Area 6, F5b: Google Drive nel Drive dei progetti (le parti letterali prima di `/drive/files/:id`).
  void app.register(driveGoogleRoutes, { prefix: "/api", ...(opts.driveGoogleClient ? { client: opts.driveGoogleClient } : {}) });
  // Sviluppo prodotti, fetta 5: la madre, il modello e le cartelle dei traguardi (service account).
  void app.register(driveMilestoneRoutes, { prefix: "/api", ...(opts.googleFetch ? { fetchImpl: opts.googleFetch } : {}) });
  void app.register(driveRoutes, { prefix: "/api" });
  void app.register(driveFolderRoutes, { prefix: "/api" });
  // Area 7: le Automations di progetto.
  void app.register(automationRoutes, { prefix: "/api" });
  // Area 7, F4: le sorgenti (il webhook in arrivo) e la tabella cliente → progetto.
  void app.register(automationSourceRoutes, { prefix: "/api" });
  // Chat con Claude, fetta 1: le conversazioni libere (private dell'autore).
  void app.register(apiInternal("conversation", claudeConversationRoutes), { prefix: "/api/claude/conversations" });
  void app.register(apiInternal("conversation", claudeActionRoutes), { prefix: "/api/claude" });
  // Area 10, F7: le capacità di Claude e i suggerimenti delle pagine.
  void app.register(apiInternal("conversation", claudeHelpRoutes), { prefix: "/api/claude" });
  // Area 11, F1: lo spazio Product (la documentazione di prodotto).
  void app.register(productDocsRoutes, { prefix: "/api" });
  // Correzioni post-PR (ciclo review → correzione, 30 set 2026): il bottone
  // "Chiedi modifiche" del ticket. `corrections.request`, vedi la rotta.
  void app.register(correctionRoutes, { prefix: "/api" });
  // Knowledge graph del repository (graphify): stato/azioni + contenuti letti dal
  // volume condiviso `graphs` (montato read-only sul server). Stesso prefisso dei
  // repository, `:id` = repositoryId.
  void app.register(repoGraphRoutes, {
    prefix: "/api/repositories",
    graphsDir: opts.graphsDir ?? "/graphs",
  });
  // Monitoraggio server: CRUD interno dei server monitorati (chiave agente
  // one-shot, associazione N:M ai progetti, soglie alert). API della SPA,
  // distinta dalla superficie pubblica /monitor usata dall'agente.
  void app.register(serverRoutes, { prefix: "/api/servers" });
  // Check di servizio e metriche time-series di un server: secondo plugin sullo
  // stesso prefix (i DSN dei check DB restano cifrati, mai in risposta).
  void app.register(serverCheckRoutes, { prefix: "/api/servers" });
  // Area 8, F4b, S5: l'analisi a mano di un server.
  void app.register(serverAnalysisRoutes, { prefix: "/api/servers" });
  // Area 8, F4b, S7: l'accesso SSH di sola lettura.
  void app.register(serverSshRoutes, { prefix: "/api/servers" });
  void app.register(ticketRoutes, { prefix: "/api/tickets" });
  // Documentazione (non-chat): trigger/stato generazione, hub spazi, albero,
  // pagina, CRUD pagine manuali. Path interni completi (es.
  // /projects/:projectId/docs/generate, /docs/spaces) sotto /api.
  void app.register(docsRoutes, { prefix: "/api" });
  // Chat RAG in streaming sui Docs (M6.5): plugin separato perché bypassa lo
  // schema di risposta Zod (stream SSE grezzo su reply.raw). Path interno
  // completo `/projects/:projectId/docs/chat` sotto /api.
  void app.register(docsChatRoutes, { prefix: "/api" });
  // Documentazione a livello di PROGETTO (Fase 2 multi-repo): hub spazi aggregato,
  // ricerca cross-repo, chat RAG cross-repo su sessione project-level. Path interni
  // completi (es. /projects/:projectId/docs/spaces, .../docs/chat) sotto /api.
  // Stesso prefisso /api delle altre route docs: i path portano già /projects.
  void app.register(projectDocsRoutes, { prefix: "/api" });
  // Milestone di progetto: pianificazione e avanzamento, per ogni utente.
  void app.register(milestoneRoutes, { prefix: "/api/milestones" });
  // Sviluppo prodotti, fetta 1d: i valori dei campi e la storia dei traguardi.
  void app.register(milestoneFieldValueRoutes, { prefix: "/api/milestones" });
  // Integrazione area 2, fetta 1: reparti, persone, stati e soglie del progetto.
  void app.register(departmentRoutes, { prefix: "/api/departments" });
  void app.register(workspaceRoutes, { prefix: "/api/workspaces" });
  void app.register(peopleRoutes, { prefix: "/api/people" });
  void app.register(projectStatusRoutes, { prefix: "/api/projects" });
  void app.register(taskRoutes, { prefix: "/api/tasks" });
  // I valori dei campi personalizzati di una task (Sviluppo prodotti, fetta 1c).
  void app.register(customFieldValueRoutes, { prefix: "/api/tasks" });
  // Area 8, F4b, S6: la correzione di una task di server.
  void app.register(serverFixRoutes, { prefix: "/api/tasks" });
  // Fetta 2: le sistemazioni per giorno (`/api/me/day-arrangements`, `/api/tasks/:id/day`).
  void app.register(dayArrangementRoutes, { prefix: "/api" });
  void app.register(filterRoutes, { prefix: "/api" });
  void app.register(homeRoutes, { prefix: "/api" });
  // Area 8, F2: le iscrizioni agli avvisi del catalogo.
  void app.register(alertSubscriptionRoutes, { prefix: "/api" });
  // Area 8, F3: Support, le conversazioni coi clienti.
  void app.register(supportRoutes, { prefix: "/api" });
  void app.register(requestRoutes, { prefix: "/api" });
  void app.register(overviewRoutes, { prefix: "/api" });
  void app.register(projectRequestRoutes, { prefix: "/api" });
  void app.register(decisionRoutes, { prefix: "/api/decisions" });
  // Chiusure automatiche: le card «Sembra fatta», «Chiuse da sole» e «Riapri».
  void app.register(closureRoutes, { prefix: "/api/closures" });
  // Ricerca globale (spotlight Cmd/K): full-text federata cross-entità e
  // cronologia unificata dei risultati cliccati. Path: /api/search[/history].
  void app.register(searchRoutes, { prefix: "/api/search" });
  // I commenti vivono sotto il singolo ticket: il prefisso porta il
  // parametro :ticketId, disponibile nelle route come request.params.
  void app.register(commentRoutes, { prefix: "/api/tickets/:ticketId/comments" });
  // Stesso schema dei commenti: la timeline dei job AI vive sotto il ticket.
  void app.register(aiJobRoutes, { prefix: "/api/tickets/:ticketId/jobs" });
  // Riepilogo consumi AI del ticket (token + costo per modello).
  void app.register(ticketUsageRoutes, { prefix: "/api/tickets/:ticketId/usage" });
  // Allegati di un ticket: upload e lista vivono sotto il singolo ticket.
  void app.register(ticketAttachmentRoutes, { prefix: "/api/tickets/:ticketId/attachments" });
  // Download e delete per id di allegato, non vincolati al path del ticket.
  void app.register(attachmentRoutes, { prefix: "/api/attachments" });
  void app.register(userRoutes, { prefix: "/api/users" });
  // Catalogo dei ruoli (permessi di progetto, 22 ott 2026): `roles.manage`,
  // l'elenco anche a chi deve scegliere un ruolo.
  void app.register(roleRoutes, { prefix: "/api/roles" });
  // Membri di un progetto: terzo plugin sotto /api/projects (come
  // widgetAdminRoutes), `:projectId` = id del progetto.
  void app.register(projectMemberRoutes, { prefix: "/api/projects" });
  // Personal Access Token per-utente (auth m2m, es. Claude Code / MCP): CRUD dei
  // propri token, con token in chiaro mostrato una sola volta alla creazione.
  void app.register(apiInternal("credentials", patRoutes), { prefix: "/api/pats" });
  // Impostazioni di automazione AI (regole per tipo): solo admin.
  void app.register(settingsRoutes, { prefix: "/api/settings" });
  // Registro, r.1121: se un caricamento passerebbe adesso, per chiunque sia autenticato.
  void app.register(storageUploadsRoutes, { prefix: "/api/storage" });
  // Modello Anthropic per tipo di lavoro AI (solo admin): plugin a sé sotto /api/settings.
  void app.register(modelSettingsRoutes, { prefix: "/api/settings/models" });
  // Registro dei Google Workspace (fase 6): app OAuth interne con client secret
  // cifrato write-only e domini ammessi. Solo admin. Prefix sotto /api/settings
  // ma plugin a sé: `settingsRoutes` è il singleton d'istanza, questo è un CRUD
  // di N righe.
  void app.register(googleWorkspaceRoutes, { prefix: "/api/settings/google-workspaces" });
  // Sviluppo prodotti, fetta 5 (D5): il service account Google dell'istanza.
  void app.register(googleServiceAccountRoutes, { prefix: "/api/settings/google-service-account", ...(opts.googleFetch ? { fetchImpl: opts.googleFetch } : {}) });
  // Provider AI (credenziali del worker, secret cifrata write-only): solo admin.
  void app.register(aiProviderRoutes, { prefix: "/api/ai-providers" });
  // Registro plugin d'istanza (fase 3): metadati e job: i file stanno sul volume
  // del worker, che il server non monta. Solo admin.
  void app.register(pluginRoutes, { prefix: "/api/plugins" });
  // Abilitazioni dei plugin su un progetto: secondo plugin sotto /api/projects
  // (come widgetAdminRoutes), `:projectId` = id del progetto. Solo admin.
  void app.register(projectPluginRoutes, { prefix: "/api/projects" });
  // Dashboard consumi AI (costi/token aggregati): solo admin.
  void app.register(aiUsageCostsRoutes, { prefix: "/api/ai-usage" });
  // Usage residuo abbonamento: ultimo snapshot per credenziale account. Solo admin.
  void app.register(aiUsageSnapshotsRoutes, { prefix: "/api/ai-usage" });
  // Superficie pubblica per gli SDK: fuori da /api, CORS aperto solo qui
  // (registrato dentro il plugin), autenticazione via X-Stubwise-Key.
  void app.register(ingestRoutes, {
    prefix: "/ingest",
    rateLimit: opts.ingestRateLimit ?? { max: 300, timeWindow: "1 minute" },
  });
  // Superficie pubblica del widget di assistenza embeddato nei siti dei clienti:
  // fuori da /api, CORS aperto solo qui (registrato dentro il plugin),
  // autenticazione via X-Stubwise-Key (ingestionKey del progetto). Riusa il
  // rate-limit dell'ingestion (stessa natura pubblica per-chiave).
  void app.register(widgetRoutes, {
    prefix: "/widget",
    rateLimit: opts.ingestRateLimit ?? { max: 300, timeWindow: "1 minute" },
    dailyMessageCap: opts.widgetDailyMessageCap ?? 200,
    dailyTicketCap: opts.widgetDailyTicketCap ?? 50,
  });
  // Superficie pubblica del monitoraggio server: fuori da /api, niente CORS
  // (server-to-server, nessun browser), autenticazione via X-Stubwise-Server-Key
  // (sha256 → key_hash). L'agente installato sull'host fa ingest e scarica la
  // config. Cap di rate alto: batch periodici da molti server.
  void app.register(monitorRoutes, {
    prefix: "/monitor",
    rateLimit: opts.monitorRateLimit ?? { max: 600, timeWindow: "1 minute" },
  });
  // Webhook generico per chiamanti esterni: POST /api/inbound/:slug/ticket.
  // Stessa autenticazione/CORS/rate-limit dell'ingestion SDK, ma crea un
  // singolo ticket con source "webhook" e attribuzione opzionale per email.
  void app.register(inboundRoutes, {
    prefix: "/api/inbound",
    rateLimit: opts.ingestRateLimit ?? { max: 300, timeWindow: "1 minute" },
  });
  // Webhook git dei provider (chiusura ticket al merge): fuori da /api, niente
  // sessione, autenticazione via firma HMAC. Il parser raw-body è registrato
  // dentro lo scope del plugin, quindi non tocca il parsing JSON di /api né di
  // /ingest.
  void app.register(webhookRoutes, { prefix: "/webhooks" });
  // Area 7, F4: il webhook in arrivo delle automazioni (POST /webhooks/in/:secret), pubblico,
  // col suo parser (il corpo com'è) in uno scope a sé.
  void app.register(automationHookRoutes, { prefix: "/webhooks" });

  // Linking identità git/Bitbucket → membro,
  // per attribuire i commit alle persone nel daily activity report.
  void app.register(gitIdentityRoutes, { prefix: "/api" });

  // Lettura dei report di attività (daily standup) per data: viste per-progetto
  // e per-dev. Visibile ai membri del progetto, non solo agli admin.
  void app.register(activityRoutes, { prefix: "/api/activity" });

  // Backlog di discovery: lista/dettaglio, modifica metadati e accept/dismiss
  // dei suggerimenti (permessi `backlog.*`), creazione manuale che accoda
  // un job intake come i ticket deviati.
  void app.register(backlogRoutes, { prefix: "/api/backlog" });

  // Inbox delle notifiche dell'utente autenticato: lista, campanella, azioni.
  // Adattatore sottile su services/inbox.ts, che resta l'unico arbitro delle
  // regole (le stesse decisioni arrivano anche dai bottoni Slack).
  void app.register(apiInternal("notifications", inboxRoutes), { prefix: "/api/inbox" });

  // Preferenze PERSONALI: progetti seguiti e canali di notifica. Sotto /api/me
  // perché il soggetto è sempre chi chiama, non un utente amministrato.
  void app.register(apiInternal("person", mePrefsRoutes), { prefix: "/api/me" });
  void app.register(apiInternal("person", meClaudeRoutes), { prefix: "/api/me" });
  // Sicurezza del PROPRIO account: riconferma recente e configurazione
  // dell'app (secondo fattore). Prefisso a sé come le altre `/api/me/*`.
  void app.register(apiInternal("person", meSecurityRoutes), { prefix: "/api/me/security" });
  // Area 9, F1 (D-9): le mie sessioni, del browser e dei token di desktop e telefono.
  void app.register(apiInternal("person", meSessionsRoutes), { prefix: "/api/me" });
  // Area 9, F1 (D-13): la foto del profilo (`/api/me/avatar`, `/api/users/:id/avatar`).
  void app.register(avatarRoutes, { prefix: "/api" });
  // Area 9, F1 (D-13): il cambio della propria email di login.
  void app.register(apiInternal("person", meEmailChangeRoutes), { prefix: "/api/me" });
  // Area 9, F1 (D-11): «Chi può farlo?» e «Cosa può fare?».
  void app.register(accessRoutes, { prefix: "/api/access" });
  void app.register(mcpRoutes, { prefix: "/api/mcp", collector: mcpRouteCollector });
  // Area 9, F1 (R7, R8): le letture calcolate dell'amministrazione.
  void app.register(adminViewRoutes, { prefix: "/api/admin" });
  // Area 9, F2: il registro delle modifiche.
  void app.register(changeLogRoutes, { prefix: "/api" });
  // Area 9, F4: lo Stato dell'istanza.
  void app.register(instanceStatusRoutes, { prefix: "/api/instance" });
  void app.register(projectQueueRoutes, { prefix: "/api/projects" });
  // Area 9, F6: archivia e riapri.
  void app.register(projectArchiveRoutes, { prefix: "/api/projects" });
  // I clienti di progetto (4 dic 2026): solo rotte `/:projectId/clients…`.
  void app.register(projectClientRoutes, { prefix: "/api/projects" });
  // Sviluppo prodotti, fetta 7: la lettura in blocco per l'app esterna.
  void app.register(projectBulkRoutes, { prefix: "/api/projects" });
  void app.register(projectTaskTypeRoutes, { prefix: "/api/projects" });
  void app.register(customFieldRoutes, { prefix: "/api/projects" });
  // API pubbliche, fetta 1 (7 dic 2026): le chiavi API e le chiavi di un progetto.
  void app.register(apiInternal("credentials", apiKeyRoutes), { prefix: "/api" });
  // Fetta 3 di «API pubbliche»: i webhook delle chiavi (gestione delle chiavi: interna).
  void app.register(apiInternal("credentials", apiKeyWebhookRoutes), { prefix: "/api" });
  // «Accedi con Stubwise» (sviluppo prodotti, fetta 6): il flusso OAuth (consenso,
  // token, revoca), le app dell'amministrazione e le app collegate della persona.
  void app.register(oauthRoutes, { prefix: "/api/oauth", rateLimit: opts.oauthTokenRateLimit ?? { max: 120, timeWindow: "1 minute" } });
  void app.register(apiInternal("credentials", oauthAppRoutes), { prefix: "/api" });
  void app.register(apiInternal("person", oauthGrantRoutes), { prefix: "/api" });
  void app.register(oauthAuthorizeRedirectRoutes);
  // Area 9, F5: le rigenerazioni.
  void app.register(projectSecretRoutes, { prefix: "/api" });
  // Area 9, F3: i webhook in uscita.
  void app.register(outgoingWebhookRoutes, { prefix: "/api/settings/webhooks" });
  // Cassaforte delle credenziali: attivazione, chiavi delle persone, kit di recupero.
  // Review della #195: la cassaforte è interna, una chiave API non la tocca (`vault`).
  void app.register(apiInternal("vault", vaultRoutes), { prefix: "/api/vault" });
  // Credenziali della cassaforte: `/api/projects/:projectId/credentials...`,
  // `/api/credentials/:id...` e «le mie» in `/api/vault/credentials`.
  void app.register(apiInternal("vault", credentialRoutes), { prefix: "/api" });
  // Caselle Google PERSONALI e flusso OAuth. Prefisso a sé (`/api/me/google`)
  // e non dentro mePrefsRoutes perché una sola delle sue rotte — il callback —
  // è pubblica e ha un rate limit, e mescolarla con le preferenze significherebbe
  // dover ricordare quale rotta di quel file è autenticata e quale no.
  //
  // Il tetto del callback è lo STESSO PRESET del login (non lo stesso bucket:
  // sono due superfici diverse, e il commento su `credentialsRateLimit` in
  // routes/auth.ts spiega perché un bucket condiviso si monta a mano e non con
  // `config.rateLimit`). Il callback non prova credenziali, ma è l'unica porta
  // di `/api/me` che uno sconosciuto può bussare.
  void app.register(apiInternal("mail_calendar", meGoogleRoutes), {
    prefix: "/api/me/google",
    rateLimit: opts.authRateLimit ?? { max: 10, timeWindow: "1 minute" },
    ...(opts.googleFetch ? { fetchImpl: opts.googleFetch } : {}),
  });
  // Pagina Posta (Task 12): messaggi ed eventi TRATTATI dal poller Google,
  // per utente — sempre filtrati per `userId` via il JOIN su google_accounts
  // (vedi il docblock del modulo). Prefisso a sé come meGoogleRoutes, per
  // la stessa ragione di leggibilità (un file, un pezzo di superficie).
  // Area 6, F2: le proposte condivise, PRIMA di `meMailRoutes` (la parte
  // letterale `/proposals` sullo stesso prefisso di `/:source/:id`).
  void app.register(apiInternal("mail_calendar", meMailProposalsRoutes), { prefix: "/api/me/mail/proposals" });
  // Area 6, F3: le bozze, anch'esse prima di `meMailRoutes`.
  void app.register(apiInternal("mail_calendar", meMailDraftsRoutes), { prefix: "/api/me/mail/drafts", ...(opts.mailComposeClient ? { client: opts.mailComposeClient } : {}) });
  void app.register(apiInternal("mail_calendar", meMailOutgoingRoutes), { prefix: "/api/me/mail/outgoing", ...(opts.mailComposeClient ? { client: opts.mailComposeClient } : {}) });
  void app.register(apiInternal("mail_calendar", meMailRecipientsRoutes), { prefix: "/api/me/mail/recipients" });
  void app.register(apiInternal("mail_calendar", meMailRoutes), {
    prefix: "/api/me/mail",
    ...(opts.mailGoogleClient ? { googleClient: opts.mailGoogleClient } : {}),
    ...(opts.mailImageFetcher ? { imageFetcher: opts.mailImageFetcher } : {}),
  });
  void app.register(apiInternal("mail_calendar", meMeetingsRoutes), { prefix: "/api/me/meetings" });
  // Area 8, «Clienti in attesa»: i thread delle MIE caselle in cui un cliente aspetta.
  void app.register(apiInternal("person", meWaitingCustomersRoutes), { prefix: "/api/me" });
  void app.register(apiInternal("mail_calendar", meCalendarRoutes), { prefix: "/api/me/calendar", ...(opts.calendarWriteClient ? { client: opts.calendarWriteClient } : {}) });

  app.get("/health", { config: { access: { kind: "public" }, mcp: { exclude: "infra" } } }, async () => ({ status: "ok" }));
  // Ritiro del web vecchio: i rimandi dei link già spediti verso la nuova app (`routes/go.ts`).
  void app.register(goRoutes, { prefix: "/go" });

  // Documento JSON puro, niente Swagger UI: il sito di documentazione
  // (Task 28) renderà questa spec. Non serve un db per servirla.
  // Nota: questa route e /health non compaiono nella spec — le route sul
  // root vengono registrate (e quindi viste dall'hook onRoute) prima che
  // @fastify/swagger sia caricato. Va bene così: sono endpoint
  // infrastrutturali, non parte dell'API documentata.
  app.get("/api/openapi.json", { config: { access: { kind: "public" }, mcp: { exclude: "infra" } } }, async () => app.swagger());

  return app;
}

import {
  createAiProviderEndpoints,
  createAiUsageEndpoints,
  createGitAccountEndpoints,
  createGoogleAppEndpoints,
  createGoogleServiceAccountEndpoints,
  createInstanceSettingsEndpoints,
  createInstanceStatusEndpoints,
  createUsageEndpoints,
  createPluginEndpoints,
} from "./endpoints/instance.js";
import { createSettingsEndpoints, createWebhookEndpoints } from "./endpoints/settings.js";
import { createChangeLogEndpoints } from "./endpoints/change-log.js";
import { createAdminEndpoints } from "./endpoints/admin.js";
import { createAccessEndpoints } from "./endpoints/access.js";
import { createServerOpsEndpoints } from "./endpoints/server-ops.js";
import { readerSchema } from "@stubwise/shared";
import type { Reader } from "@stubwise/shared";
import type { ZodType } from "zod";
import { ApiError, errorFromResponse } from "./errors.js";
import { createAgentSessionsEndpoints } from "./endpoints/agent-sessions.js";
import { createActivityEndpoints } from "./endpoints/activity.js";
import { createAuthEndpoints } from "./endpoints/auth.js";
import { createBacklogEndpoints } from "./endpoints/backlog.js";
import { createBacklogRefineEndpoints } from "./endpoints/backlog-refine.js";
import { createCalendarEndpoints } from "./endpoints/calendar.js";
import { createDocsEndpoints } from "./endpoints/docs.js";
import { createGraphEndpoints } from "./endpoints/graph.js";
import { createInboxEndpoints } from "./endpoints/inbox.js";
import { createMailEndpoints } from "./endpoints/mail.js";
import { createFiltersEndpoints } from "./endpoints/filters.js";
import { createHomeEndpoints } from "./endpoints/home.js";
import { createRequestsEndpoints } from "./endpoints/requests.js";
import { createProjectClientsEndpoints } from "./endpoints/project-clients.js";
import { createProjectTaskTypesEndpoints } from "./endpoints/project-task-types.js";
import { createCustomFieldsEndpoints } from "./endpoints/custom-fields.js";
import { createApiKeysEndpoints } from "./endpoints/api-keys.js";
import { createOAuthAppsEndpoints, createOAuthAuthorizeEndpoints, createOAuthGrantsEndpoints } from "./endpoints/oauth.js";
import { createApiKeyWebhooksEndpoints } from "./endpoints/api-key-webhooks.js";
import { createMeEndpoints } from "./endpoints/me.js";
import { createChatEndpoints } from "./endpoints/chat.js";
import { createDriveEndpoints } from "./endpoints/drive.js";
import { createEnvironmentEndpoints, createReleaseEndpoints } from "./endpoints/releases.js";
import { createAlertEndpoints } from "./endpoints/alerts.js";
import { createSupportEndpoints } from "./endpoints/support.js";
import { createWidgetEndpoints } from "./endpoints/widgets.js";
import { createAutomationEndpoints, createAutomationSourceEndpoints, createClientLinkEndpoints } from "./endpoints/automations.js";
import { createGoogleEndpoints } from "./endpoints/google.js";
import { createClaudeEndpoints } from "./endpoints/claude.js";
import { createMilestonesEndpoints } from "./endpoints/milestones.js";
import { createPatsEndpoints } from "./endpoints/pats.js";
import { createCredentialsEndpoints, createVaultEndpoints } from "./endpoints/vault.js";
import { createProjectsEndpoints } from "./endpoints/projects.js";
import { createRepositoriesEndpoints } from "./endpoints/repositories.js";
import { createSearchEndpoints } from "./endpoints/search.js";
import { createServersEndpoints } from "./endpoints/servers.js";
import { createTicketsEndpoints } from "./endpoints/tickets.js";
import { createUsersEndpoints } from "./endpoints/users.js";
import { createClosuresEndpoints } from "./endpoints/closures.js";
import { createDecisionsEndpoints } from "./endpoints/decisions.js";
import { createProductDocsEndpoints } from "./endpoints/product-docs.js";
import { createDepartmentsEndpoints } from "./endpoints/departments.js";
import { createWorkspacesEndpoints } from "./endpoints/workspaces.js";
import { createPeopleEndpoints } from "./endpoints/people.js";
import { createProjectStatusesEndpoints } from "./endpoints/projectStatuses.js";
import { createTasksEndpoints } from "./endpoints/tasks.js";

/**
 * L'init di `fetch` DERIVATO dal `fetch` dell'ambiente, invece di nominare
 * `RequestInit`: quel nome esiste nella `lib.dom` del browser e nei tipi di
 * Node, ma non è garantito ovunque questo pacchetto venga compilato — React
 * Native su tutte. Derivandolo, il tipo è sempre quello del `fetch` che il
 * client userà davvero.
 */
type FetchInit = NonNullable<Parameters<typeof globalThis.fetch>[1]>;

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * Firma del trasporto: un solo punto in cui passano metodo, path, corpo e — se
 * c'è — lo schema di risposta. Gli endpoint la ricevono e non conoscono altro
 * del client (né `fetch`, né la baseUrl, né come si ottiene il token).
 *
 * Le DUE corsie sono nella firma, non in una convenzione:
 *
 * - **con schema** → la risposta è validata, e con la variante "da lettore"
 *   dello schema ({@link readerSchema}): il tipo che esce è `Reader<T>`, in cui
 *   ogni enum ammette anche il segnaposto `UNKNOWN`. È la corsia degli endpoint
 *   tipizzati, cioè quella dell'app mobile — che gira su telefoni aggiornati
 *   settimane dopo il server e non deve crollare davanti a un valore nuovo.
 *   Passa da qui CHIUNQUE dia uno schema: non c'è un endpoint che possa
 *   dimenticarsene.
 *
 * - **senza schema** → il JSON grezzo con un cast, esattamente ciò che la SPA
 *   fa da sempre. È la corsia che `apps/web` usa per le ~40 rotte non mappate,
 *   e il tipo NON viene allargato: adottare il client non cambia una virgola di
 *   ciò che vede un utente del web.
 *
 * Validare è fail-fast a costo zero, non una scommessa: dove il server dichiara
 * lo stesso schema come risposta della rotta, il `serializerCompiler` di
 * `fastify-type-provider-zod` ci fa passare ogni payload prima di spedirlo e
 * lancia se non combacia — la forma sul filo È quella dello schema.
 *
 * ⚠️ QUANDO RIVEDERE QUESTA SCELTA. La corsia senza schema della SPA è una
 * misura di transizione, non un principio: va rivista quando (a) esisterà un
 * test che percorre rotte VERE con la SPA — oggi i suoi test usano mock, quindi
 * accendere la validazione sul web trasformerebbe divergenze latenti in
 * eccezioni in faccia a un utente senza che nulla le abbia scoperte prima —
 * oppure (b) una risposta letta dal mobile cambierà in modo NON additivo.
 *
 * E "non additivo" include più di quanto sembri: **gli enum chiusi sono un
 * cambio non additivo**, ed è la ragione per cui gli schemi dei client passano
 * da {@link readerSchema}. Restano non additivi, e NON coperti da quella
 * soluzione, il campo rimosso e il campo rinominato: nessuna apertura di enum
 * li salva, e su un client che non controlliamo rompono il parse dell'intera
 * risposta. Verso l'app mobile, quindi, **solo cambi additivi**.
 */
export interface ApiRequest {
  <T>(method: HttpMethod, path: string, body: unknown, schema: ZodType<T>): Promise<Reader<T>>;
  <T>(method: HttpMethod, path: string, body?: unknown): Promise<T>;
}

export interface StubwiseClientOptions {
  /**
   * Radice dell'istanza, SENZA il prefisso `/api` (che è nei path degli
   * endpoint). Stringa vuota per un client same-origin come la SPA; un'origine
   * completa (`https://stubwise.example`) per l'app mobile.
   */
  baseUrl: string;
  /**
   * Valore dell'header `authorization`, o `null` per non mandarlo. È una
   * funzione (anche asincrona) e non una stringa perché il token dell'app
   * mobile vive nel keychain e può cambiare fra due richieste; la SPA, che si
   * autentica col cookie di sessione, ritorna `null`.
   */
  getAuthHeader: () => string | null | undefined | Promise<string | null | undefined>;
  /** Iniettabile per i test e per gli ambienti senza `fetch` globale. */
  fetch?: typeof globalThis.fetch;
  /**
   * Passato a `fetch` solo se definito: la SPA usa `"include"` per il cookie
   * httpOnly, l'app mobile non ha cookie e non deve mandare l'opzione affatto.
   */
  credentials?: "omit" | "same-origin" | "include";
}

/**
 * Costruisce TUTTI i gruppi di endpoint attorno a un trasporto.
 *
 * Estratto da `createStubwiseClient` per una ragione sola: è l'unico posto in
 * cui i gruppi sono elencati, quindi il test che sorveglia gli schemi di
 * risposta (`reader.test.ts`) può percorrerli tutti passando un `request`
 * tracciato. Aggiungere un gruppo qui lo fa entrare nei controlli da sé —
 * mentre un elenco duplicato nel test si sarebbe scordato il gruppo nuovo
 * proprio il giorno in cui serviva.
 */
export function createEndpoints(request: ApiRequest) {
  return {
    auth: createAuthEndpoints(request),
    inbox: createInboxEndpoints(request),
    me: createMeEndpoints(request),
    // Chat con Claude, fetta 1: le conversazioni libere.
    claude: createClaudeEndpoints(request),
    pats: createPatsEndpoints(request),
    // 25 nov 2026: la cassaforte del desktop, solo letture e campi in chiaro.
    vault: createVaultEndpoints(request),
    credentials: createCredentialsEndpoints(request),
    projects: createProjectsEndpoints(request),
    repositories: createRepositoriesEndpoints(request),
    servers: createServersEndpoints(request),
    tickets: createTicketsEndpoints(request),
    backlog: createBacklogEndpoints(request),
    backlogRefine: createBacklogRefineEndpoints(request),
    docs: createDocsEndpoints(request),
    // Il grafo del codice di un repository (area 5, fetta 1 del desktop).
    graph: createGraphEndpoints(request),
    search: createSearchEndpoints(request),
    activity: createActivityEndpoints(request),
    mail: createMailEndpoints(request),
    calendar: createCalendarEndpoints(request),
    users: createUsersEndpoints(request),
    agentSessions: createAgentSessionsEndpoints(request),
    // Integrazione area 2 (fetta 1): l'app nuova.
    tasks: createTasksEndpoints(request),
    decisions: createDecisionsEndpoints(request),
    // Chiusure automatiche (30 nov 2026): «Sembra fatta», «Chiuse da sole», Riapri.
    closures: createClosuresEndpoints(request),
    // Area 11, F1: la documentazione di prodotto.
    productDocs: createProductDocsEndpoints(request),
    departments: createDepartmentsEndpoints(request),
    workspaces: createWorkspacesEndpoints(request),
    people: createPeopleEndpoints(request),
    projectStatuses: createProjectStatusesEndpoints(request),
    // Fetta 3: filtri salvati.
    filters: createFiltersEndpoints(request),
    home: createHomeEndpoints(request),
    requests: createRequestsEndpoints(request),
    // I clienti di un progetto (4 dic 2026).
    projectClients: createProjectClientsEndpoints(request),
    // I tipi di task di un progetto (Sviluppo prodotti, fetta 1a, 14 dic 2026).
    projectTaskTypes: createProjectTaskTypesEndpoints(request),
    // I campi personalizzati di un progetto (Sviluppo prodotti, fetta 1b, 14 dic 2026).
    customFields: createCustomFieldsEndpoints(request),
    apiKeys: createApiKeysEndpoints(request),
    apiKeyWebhooks: createApiKeyWebhooksEndpoints(request),
    // «Accedi con Stubwise» (sviluppo prodotti, fetta 6): app esterne, app collegate, consenso.
    oauthApps: createOAuthAppsEndpoints(request),
    oauthGrants: createOAuthGrantsEndpoints(request),
    oauthAuthorize: createOAuthAuthorizeEndpoints(request),
    // Fetta 4: i traguardi (scritture; l'elenco è projects.milestones).
    milestones: createMilestonesEndpoints(request),
    // Area 4: la Chat fra persone.
    chat: createChatEndpoints(request),
    // Area 5: il Drive dei progetti.
    drive: createDriveEndpoints(request),
    automations: createAutomationEndpoints(request),
    // Area 7, F4: le sorgenti (il webhook in arrivo) e la tabella cliente → progetto.
    automationSources: createAutomationSourceEndpoints(request),
    clientLinks: createClientLinkEndpoints(request),
    google: createGoogleEndpoints(request),
    // Area 8, F1: i rilasci, le PR aperte, la Home «Rilasci», gli ambienti per repository.
    releases: createReleaseEndpoints(request),
    environments: createEnvironmentEndpoints(request),
    // Area 8, F2: le iscrizioni agli avvisi.
    alerts: createAlertEndpoints(request),
    // Area 8, F3: Support, le conversazioni coi clienti.
    support: createSupportEndpoints(request),
    widgets: createWidgetEndpoints(request),
    // Area 8, F4b: analisi, correzione, registro e SSH di sola lettura dei server.
    serverOps: createServerOpsEndpoints(request),
    // Area 9, F1: «Chi può farlo?» e «Cosa può fare?».
    access: createAccessEndpoints(request),
    // Area 9, F1 (R7): le letture calcolate dell'amministrazione.
    admin: createAdminEndpoints(request),
    // Area 9, F2: il registro delle modifiche.
    changeLog: createChangeLogEndpoints(request),
    // Area 9, F3: i webhook in uscita e i modelli per operazione.
    webhooks: createWebhookEndpoints(request),
    settings: createSettingsEndpoints(request),
    // Area 9, F3, Task 8b: le pagine d'istanza della 9b.
    aiProviders: createAiProviderEndpoints(request),
    gitAccounts: createGitAccountEndpoints(request),
    plugins: createPluginEndpoints(request),
    googleApps: createGoogleAppEndpoints(request),
    // Sviluppo prodotti, fetta 5: il service account Google dell'istanza.
    googleServiceAccount: createGoogleServiceAccountEndpoints(request),
    instanceSettings: createInstanceSettingsEndpoints(request),
    aiUsage: createAiUsageEndpoints(request),
    // Area 9, F4: lo Stato dell'istanza.
    instance: createInstanceStatusEndpoints(request),
    // Area 9, F4: AI → Usage.
    usage: createUsageEndpoints(request),
  };
}

export interface StubwiseClient extends ReturnType<typeof createEndpoints> {
  /** Trasporto grezzo, per le rotte che questo pacchetto non mappa. */
  request: ApiRequest;
}

/**
 * Client HTTP dell'API di Stubwise, condiviso da SPA e app mobile.
 *
 * Framework-free di proposito: nessun React, nessun store, nessuna cache. Chi
 * lo usa ci mette sopra il proprio livello (TanStack Query sul web, lo stesso
 * sull'app) — qui vivono solo path, verbi, header, errori e forme di risposta,
 * che sono le quattro cose che altrimenti verrebbero riscritte due volte.
 */
export function createStubwiseClient(options: StubwiseClientOptions): StubwiseClient {
  const { getAuthHeader, credentials } = options;
  // Il `fetch` globale si risolve a OGNI chiamata, non alla costruzione del
  // client: catturarlo qui congelerebbe il riferimento vivo al momento in cui il
  // modulo viene importato, e chi lo sostituisce dopo (i test della SPA con
  // `vi.stubGlobal`, un polyfill caricato tardi) parlerebbe nel vuoto — con le
  // richieste che partono davvero verso la rete.
  const fetchImpl: typeof globalThis.fetch =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  // Lo slash finale della baseUrl lo toglie il client, non il chiamante: i path
  // degli endpoint iniziano tutti con "/" e "https://host//api/…" è un 404.
  const baseUrl = options.baseUrl.replace(/\/+$/, "");

  const send = async (
    method: HttpMethod,
    path: string,
    body?: unknown,
    schema?: ZodType<unknown>,
  ): Promise<unknown> => {
    const headers: Record<string, string> = {};
    let authHeader: string | null | undefined;
    try {
      authHeader = await getAuthHeader();
    } catch (error) {
      // Sull'app mobile il token viene dal keychain, che può non essere
      // disponibile (dispositivo bloccato, portachiavi in errore). Era l'unico
      // punto del trasporto da cui usciva un errore NON normalizzato: status 0
      // come gli errori di rete, perché anche qui la richiesta non è partita.
      throw new ApiError(0, "Unable to read the stored credentials", "auth_unavailable", {
        cause: error,
      });
    }
    if (authHeader) headers.authorization = authHeader;

    const init: FetchInit = { method, headers };
    if (credentials !== undefined) init.credentials = credentials;
    if (typeof FormData !== "undefined" && body instanceof FormData) {
      // Un multipart (gli allegati) passa così com'è: il content-type col
      // boundary lo mette fetch.
      init.body = body;
    } else if (
      (typeof Blob !== "undefined" && body instanceof Blob) ||
      body instanceof ArrayBuffer ||
      body instanceof Uint8Array
    ) {
      // Un corpo BINARIO (la foto del profilo, area 9): grezzo, come
      // `octet-stream` — il server deduce il tipo dai byte, non dall'header.
      headers["content-type"] = "application/octet-stream";
      init.body = body as BodyInit;
    } else if (body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }

    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, init);
    } catch (error) {
      // fetch rifiuta con TypeError sugli errori di rete (server giù, DNS,
      // CORS): normalizzato in ApiError così i chiamanti hanno un solo tipo di
      // errore da gestire. Tutto il resto (es. AbortError) riemerge as-is.
      if (error instanceof TypeError) {
        // `network_error` è un code stabile (non c'è un body server da cui
        // leggerlo): le UI lo localizzano. Il message inglese è il fallback.
        throw new ApiError(0, "Unable to reach the server", "network_error", { cause: error });
      }
      throw error;
    }

    if (!response.ok) throw await errorFromResponse(response);

    if (response.status === 204) return undefined;
    // Una risposta di testo (il resoconto del grafo, `text/markdown`): il testo,
    // non un JSON da leggere.
    if (!schema && /^text\//i.test(response.headers.get("content-type") ?? "")) return await response.text();
    const data: unknown = await response.json();
    if (!schema) return data;
    try {
      // Non `schema.parse`: la variante DA LETTORE dello schema, memoizzata.
      // È qui e non nei singoli endpoint di proposito — così non esiste un
      // endpoint che possa dimenticarsene, oggi o al task 20.
      return readerSchema(schema).parse(data);
    } catch (error) {
      // Una forma inattesa resta un BUG (vedi il commento su `ApiRequest`), ma
      // non deve uscire come `ZodError` nuda: i chiamanti hanno un solo tipo di
      // errore da gestire, e il messaggio di Zod ("Invalid input: expected
      // number, received string") non è una frase da mostrare a un utente. Lo
      // status è quello vero della risposta — 200, non 0: il server HA
      // risposto. Il dettaglio resta in `cause` (la ZodError) e in `details`
      // (il body grezzo) per chi fa diagnosi.
      throw new ApiError(response.status, "Unexpected response shape", "invalid_response", {
        cause: error,
        details: data,
      });
    }
  };

  // L'unico cast del trasporto: `send` ha una firma sola, `ApiRequest` due
  // (con e senza schema). TypeScript non riconcilia da sé un'implementazione
  // singola con un tipo sovraccarico; il comportamento delle due corsie è
  // fissato dai test.
  const request = send as ApiRequest;

  return { request, ...createEndpoints(request) };
}

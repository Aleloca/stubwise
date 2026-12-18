import { randomBytes } from "node:crypto";
import { and, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Db } from "@stubwise/db";
import {
  apiKeys,
  oauthAppProjects,
  oauthApps,
  oauthGrants,
  oauthTokens,
  setOAuthScope,
  verifyWebhookRenderToken,
  CHAT_TOOL_TOKEN_PREFIX,
  claudeChatToolTokens,
  claudeConversations,
  hashChatToolToken,
  personalAccessTokens,
  roles,
  sessions,
  users,
} from "@stubwise/db";
import {
  effectiveInstancePermissions,
  type InstancePermission,
  type Language,
} from "@stubwise/shared";
import { apiError } from "../errors.js";
import { isCrossOriginWrite } from "./same-origin.js";
import { API_KEY_PREFIX, hashServerKey, OAUTH_ACCESS_PREFIX, PAT_PREFIX } from "../routes/shared.js";

export const SESSION_COOKIE = "stubwise_session";

/**
 * Opzioni condivise del cookie di sessione: set e clear devono combaciare, e
 * il cookie si riscrive in più di un posto (login, promozione dopo il secondo
 * fattore). Firmato e con `maxAge` lo aggiunge chi lo scrive.
 */
export const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: "lax",
  path: "/",
  secure: "auto",
} as const;

/**
 * Finestra di debounce dell'update di `lastUsedAt`: si riscrive la colonna solo
 * se è null o più vecchia di questo intervallo. Evita la contesa sulla riga (e
 * l'amplificazione del WAL) quando un client MCP fa fan-out parallelo di
 * richieste con lo stesso PAT.
 */
const LAST_USED_DEBOUNCE_MS = 5 * 60 * 1000;

/** Durata della sessione: 30 giorni. */
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Durata di una sessione PARZIALE (password giusta, secondo fattore da fare o
 * da configurare): 10 minuti. Scaduta, si ricomincia dalla password.
 */
export const PARTIAL_SESSION_TTL_MS = 10 * 60 * 1000;

/**
 * Stadio del login di una sessione (`sessions.stage`, 0100).
 *
 * - `second_factor`: password giusta, manca il codice (o la passkey).
 * - `enrollment`: password giusta, ma l'utente non ha ancora un secondo
 *   fattore e deve configurarlo prima di entrare.
 * - `full`: login completo. È il default della colonna, quindi anche ogni
 *   sessione aperta prima del rilascio.
 *
 * Una sessione parziale raggiunge SOLO le rotte `{ kind: "second_factor" }`:
 * ogni altra risponde 401 `second_factor_required` (vedi {@link requireAuth}).
 */
export type SessionStage = "second_factor" | "enrollment" | "full";

/** Utente autenticato attaccato alla request dai preHandler. Mai il passwordHash. */
export interface SessionUser {
  id: string;
  email: string;
  /**
   * DERIVATO dal ruolo d'istanza (`admin` = `instance.full_admin`). Resta solo
   * per i lettori non ancora passati ai permessi: chi decide un accesso nuovo
   * legga {@link instancePermissions}.
   */
  role: "admin" | "member";
  /**
   * Permessi d'istanza EFFETTIVI dell'utente (con `instance.full_admin` li ha
   * tutti), risolti dal server dal suo ruolo d'istanza nella stessa lookup
   * della sessione o del PAT. Un PAT li eredita dall'utente.
   */
  instancePermissions: ReadonlySet<InstancePermission>;
  language: Language;
  /**
   * L'avatar: null qui. Era quello di Slack (tolto con R3); la foto caricata
   * la aggiungono le risposte che la mostrano (`avatarUrlsFor`).
   */
  avatarUrl: string | null;
  /** Nome visualizzato (0107); null = la parte locale dell'email. Assente nei doppi dei test. */
  displayName?: string | null;
  /**
   * Id del PAT con cui QUESTA richiesta si è autenticata, assente quando ci si
   * è autenticati col cookie di sessione.
   *
   * Non è un attributo dell'utente ma della credenziale usata, ed è l'unica
   * cosa in `SessionUser` che lo sia: sta qui perché la registrazione di un
   * device (`PUT /api/me/devices`) deve poter scrivere `device_tokens.pat_id`,
   * che è ciò su cui la revoca del PAT ritrova i device di quel telefono. Un
   * device registrato dal web non ha un PAT dietro e lascia la colonna null —
   * `undefined` qui, non `null`, perché "non c'è un PAT" e "c'è un PAT nullo"
   * non sono due stati distinti.
   *
   * Deliberatamente FUORI da {@link toSessionUser}: quella proiezione parte da
   * una riga di `users`, dove un id di PAT non esiste. Lo aggiunge il solo
   * {@link findPatUser}, che è l'unico posto in cui la credenziale è nota.
   */
  patId?: string;
  /**
   * La chiave API della richiesta (fetta 1 di «API pubbliche»): presente SOLO
   * con `Authorization: Bearer stw_key_…` ({@link findApiKeyUser}). L'utente è
   * quello di servizio della chiave. Come `patId`, un attributo della
   * credenziale, fuori da {@link toSessionUser}. Nessuna `sessionId`: la
   * riconferma non è mai soddisfatta.
   */
  apiKeyId?: string;
  /** Il tetto della chiave della richiesta (`api_keys.rate_limit_per_minute`); solo con `apiKeyId`. */
  apiKeyRateLimitPerMinute?: number;
  /**
   * La richiesta arriva col token di RESA dei webhook (`stw_whr_…`, fetta 3 di
   * «API pubbliche»): è la chiave `apiKeyId`, ma solo sulle rotte di resa e
   * fuori dal suo tetto (`accessPreHandler`).
   */
  webhookRender?: true;
  /**
   * «Accedi con Stubwise» (fetta 6): la richiesta arriva col token d'accesso
   * di un'app esterna (`stw_oat_…`, {@link findOAuthUser}). L'utente è la
   * PERSONA, senza permessi d'istanza; i progetti li restringe lo scope
   * (`@stubwise/db`, `oauth-scope.ts`), e `assertOAuthScope` (access.ts) si
   * rifiuta di andare avanti se quello scope non è nel contesto. Nessuna
   * `sessionId` né `patId`: la riconferma non è mai soddisfatta.
   */
  oauthAppId?: string;
  /** Il token d'accesso della richiesta (`oauth_tokens.id`); solo con `oauthAppId`. */
  oauthTokenId?: string;
  /** `progetti dell'app ∩ progetti consentiti`, calcolato all'autenticazione; solo con `oauthAppId`. */
  oauthProjectIds?: readonly string[];
  /** Il tetto dell'app della richiesta (`oauth_apps.rate_limit_per_minute`); solo con `oauthAppId`. */
  oauthRateLimitPerMinute?: number;
  /** Il tipo del PAT della richiesta (`personal_access_tokens.kind`); assente senza PAT. */
  patKind?: "manual" | "mobile" | "desktop";
  /**
   * Riconferma dal desktop (decisione del maintainer, 10 nov 2026): l'ultimo
   * secondo fattore fatto CON questo PAT (`POST /api/auth/desktop-reauth`).
   * Presente SOLO per un PAT `desktop`: `applyReauth` lo accetta per 10 minuti,
   * come `secondFactorAt` di una sessione. Un PAT `mobile` o `manual` non lo
   * porta mai, e quindi non soddisfa mai una riconferma.
   */
  patSecondFactorAt?: Date | null;
  /**
   * La conversazione libera del cui turno è il token (chat con Claude, fetta
   * 1): presente SOLO per una richiesta col token del turno
   * (`findChatToolUser`). Con lui l'accesso è ristretto all'allowlist chiusa di
   * `chat-tool-routes.ts` (GET di lettura) e la riconferma non è mai
   * soddisfatta (nessuna `sessionId`).
   */
  chatToolSessionId?: string;
  /**
   * Id della sessione con cui QUESTA richiesta si è autenticata (cookie),
   * assente per i PAT. Come `patId`, è un attributo della credenziale: serve
   * a chi deve aggiornare la sessione corrente (promozione dopo il secondo
   * fattore, riconferma, challenge WebAuthn).
   */
  sessionId?: string;
  /** Stadio della sessione (vedi {@link SessionStage}); assente per i PAT. */
  sessionStage?: SessionStage;
  /**
   * Ultimo secondo fattore fatto in questa sessione; `null` = sessione di prima
   * del rilascio (o parziale). Assente per i PAT, che non soddisfano MAI una
   * riconferma.
   */
  secondFactorAt?: Date | null;
  /** I6: l'ultimo sblocco della cassaforte in questa sessione (vale solo per `config.reauth: "vault"`). */
  vaultUnlockedAt?: Date | null;
}

declare module "fastify" {
  interface FastifyRequest {
    /** Popolato dall'hook di accesso (`requireAuth`); assente sulle route pubbliche. */
    user?: SessionUser;
  }
}

/**
 * Le colonne di `users` che bastano a costruire un {@link SessionUser}.
 * Espresso come `Pick` della riga, non come forma a mano: se una colonna
 * cambia nome, e' qui che il typecheck si ferma.
 */
export type SessionUserColumns = Pick<
  typeof users.$inferSelect,
  "id" | "email" | "role" | "language" | "displayName"
> & {
  /** `roles.permissions` del ruolo d'istanza (`users.instance_role_id`). */
  instanceRolePermissions: string[];
};

/**
 * Le colonne di {@link SessionUserColumns} come selezione Drizzle, da usare
 * con un `innerJoin(roles, eq(roles.id, users.instanceRoleId))`: i permessi
 * d'istanza arrivano nella stessa query che risolve l'utente.
 */
export const sessionUserSelection = {
  id: users.id,
  email: users.email,
  role: users.role,
  language: users.language,
  displayName: users.displayName,
  instanceRolePermissions: roles.permissions,
} as const;

/**
 * Proiezione riga-utente -> {@link SessionUser}, in un punto solo (sessione e
 * PAT): un campo mappato dalla colonna sbagliata il compilatore non lo vede.
 */
export function toSessionUser(row: SessionUserColumns): SessionUser {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    instancePermissions: effectiveInstancePermissions(row.instanceRolePermissions),
    language: row.language,
    avatarUrl: null,
    displayName: row.displayName,
  };
}

/**
 * Crea una sessione opaca: l'id è entropia pura (32 byte, base64url), non
 * contiene claim. Il client lo riceve in un cookie firmato; il server lo
 * risolve in utente con una lookup su `sessions`.
 *
 * Lo stadio è OBBLIGATORIO, senza default: ogni porta che apre una sessione
 * dice da sé se è completa o parziale, e una porta nuova non nasce completa
 * per dimenticanza. Durata: {@link SESSION_TTL_MS} salvo `ttlMs` (una
 * sessione parziale passa {@link PARTIAL_SESSION_TTL_MS}).
 */
export async function createSession(
  db: Db,
  userId: string,
  opts: { stage: SessionStage; secondFactorAt?: Date | null; ttlMs?: number },
): Promise<{ id: string }> {
  const id = randomBytes(32).toString("base64url");
  await db.insert(sessions).values({
    id,
    userId,
    stage: opts.stage,
    secondFactorAt: opts.secondFactorAt ?? null,
    expiresAt: new Date(Date.now() + (opts.ttlMs ?? SESSION_TTL_MS)),
  });
  return { id };
}

export async function deleteSession(db: Db, sessionId: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, sessionId));
}

/**
 * Risolve un id di sessione nell'utente. Le sessioni scadute vengono
 * eliminate pigramente qui: niente cron di pulizia, la riga sparisce al
 * primo uso dopo la scadenza.
 */
export async function findSessionUser(db: Db, sessionId: string): Promise<SessionUser | null> {
  const [row] = await db
    .select({
      sessionId: sessions.id,
      expiresAt: sessions.expiresAt,
      stage: sessions.stage,
      secondFactorAt: sessions.secondFactorAt,
      vaultUnlockedAt: sessions.vaultUnlockedAt,
      ...sessionUserSelection,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .innerJoin(roles, eq(roles.id, users.instanceRoleId))
    // L'utente di sistema «Claude» non ha sessioni valide, per costruzione (fetta 3e).
    // Area 9, F1: una persona disattivata non entra (anche se una sessione sopravvivesse a una corsa).
    // Né l'utente di servizio di una chiave API (0259): entra solo con la sua chiave.
    .where(and(eq(sessions.id, sessionId), eq(users.isAgent, false), eq(users.isApiKey, false), isNull(users.deactivatedAt)));

  if (!row) return null;
  if (row.expiresAt.getTime() <= Date.now()) {
    await deleteSession(db, sessionId);
    return null;
  }
  // Come `patId` in findPatUser: gli attributi della credenziale si
  // aggiungono qui, fuori dalla proiezione condivisa.
  return {
    ...toSessionUser(row),
    sessionId: row.sessionId,
    sessionStage: row.stage,
    secondFactorAt: row.secondFactorAt,
    vaultUnlockedAt: row.vaultUnlockedAt,
  };
}

/**
 * Estrae e verifica il cookie di sessione, restituendo l'id se la firma è
 * valida. Cookie assente o manomesso → null.
 */
export function sessionIdFromRequest(request: FastifyRequest): string | null {
  const raw = request.cookies[SESSION_COOKIE];
  if (!raw) return null;
  const unsigned = request.unsignCookie(raw);
  if (!unsigned.valid || !unsigned.value) return null;
  return unsigned.value;
}

/**
 * Risolve un utente da `Authorization: Bearer stw_pat_...` (Personal Access
 * Token, autenticazione machine-to-machine per il server MCP). Ritorna null se
 * l'header è assente, non è un Bearer, non ha il prefisso PAT, non corrisponde
 * ad alcun token o è scaduto. La verifica è una lookup sull'hash sha256 del
 * token nella colonna unique `token_hash` (stesso schema delle server key in
 * monitor.ts: nessun confronto in tempo variabile a riposo). Aggiorna
 * `lastUsedAt` best-effort e con debounce (solo se null o più vecchio di
 * {@link LAST_USED_DEBOUNCE_MS}; un errore di update non fa fallire l'auth).
 *
 * Il SessionUser prodotto ha gli STESSI PERMESSI di quello di findSessionUser
 * — il PAT eredita l'utente — ma non è identico: porta in più `patId`, l'unico
 * campo che dipende dalla credenziale e non dall'utente. Vedi
 * {@link SessionUser.patId}.
 */
export async function findPatUser(
  db: Db,
  authorization: string | undefined,
): Promise<SessionUser | null> {
  if (!authorization) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  const token = match?.[1];
  if (!token || !token.startsWith(PAT_PREFIX)) return null;
  const tokenHash = hashServerKey(token);
  const [row] = await db
    .select({
      patId: personalAccessTokens.id,
      patKind: personalAccessTokens.kind,
      patSecondFactorAt: personalAccessTokens.secondFactorAt,
      expiresAt: personalAccessTokens.expiresAt,
      ...sessionUserSelection,
    })
    .from(personalAccessTokens)
    .innerJoin(users, eq(personalAccessTokens.userId, users.id))
    .innerJoin(roles, eq(roles.id, users.instanceRoleId))
    // Né PAT: l'utente di sistema «Claude» non agisce mai via API (fetta 3e).
    // Né l'utente di servizio di una chiave API: un PAT non gli si conia, ma la difesa sta qui.
    .where(and(eq(personalAccessTokens.tokenHash, tokenHash), eq(users.isAgent, false), eq(users.isApiKey, false), isNull(users.deactivatedAt)));
  if (!row) return null;
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return null;
  await db
    .update(personalAccessTokens)
    .set({ lastUsedAt: new Date() })
    .where(
      and(
        eq(personalAccessTokens.id, row.patId),
        or(
          isNull(personalAccessTokens.lastUsedAt),
          lt(personalAccessTokens.lastUsedAt, new Date(Date.now() - LAST_USED_DEBOUNCE_MS)),
        ),
      ),
    )
    .catch(() => undefined);
  // `patId` in più rispetto alla proiezione condivisa: qui, e solo qui, si sa
  // con QUALE credenziale è arrivata la richiesta.
  return {
    ...toSessionUser(row),
    patId: row.patId,
    patKind: row.patKind,
    ...(row.patKind === "desktop" ? { patSecondFactorAt: row.patSecondFactorAt } : {}),
  };
}

/**
 * Risolve l'autore da `Authorization: Bearer stw_chat_...`, il token di UN
 * turno di una conversazione libera con Claude (chat, fetta 1). Vale solo se:
 * non revocato, non scaduto, la sua conversazione esiste, è DELL'utente del
 * token e non è archiviata. Il token lo emette il worker, non una rotta: non è
 * una porta che dà un token (`docs/invariants/second-factor.md`). L'utente
 * prodotto porta `chatToolSessionId`, che `accessPreHandler` usa per
 * restringerlo all'allowlist; nessuna `sessionId`, quindi mai la riconferma.
 */
export async function findChatToolUser(
  db: Db,
  authorization: string | undefined,
): Promise<SessionUser | null> {
  if (!authorization) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  const token = match?.[1];
  if (!token || !token.startsWith(CHAT_TOOL_TOKEN_PREFIX)) return null;
  const [row] = await db
    .select({ chatToolSessionId: claudeChatToolTokens.sessionId, ...sessionUserSelection })
    .from(claudeChatToolTokens)
    .innerJoin(users, eq(claudeChatToolTokens.userId, users.id))
    .innerJoin(roles, eq(roles.id, users.instanceRoleId))
    .innerJoin(
      claudeConversations,
      and(
        eq(claudeConversations.sessionId, claudeChatToolTokens.sessionId),
        eq(claudeConversations.ownerId, claudeChatToolTokens.userId),
        isNull(claudeConversations.archivedAt),
      ),
    )
    .where(
      and(
        eq(claudeChatToolTokens.tokenHash, hashChatToolToken(token)),
        isNull(claudeChatToolTokens.revokedAt),
        gt(claudeChatToolTokens.expiresAt, sql`now()`),
        eq(users.isAgent, false),
        eq(users.isApiKey, false),
        isNull(users.deactivatedAt),
      ),
    );
  if (!row) return null;
  return { ...toSessionUser(row), chatToolSessionId: row.chatToolSessionId };
}

/**
 * Il `SessionUser` di una chiave API, per id (fetta 3 di «API pubbliche»: la
 * usano la chiave e il token di resa dei webhook). Vale solo una chiave non
 * revocata, non scaduta, il cui utente di servizio è attivo. Il ruolo
 * d'istanza è quello dell'utente di servizio (`api_key_base` per «nessuno»).
 * Revoca e scadenza valgono dalla richiesta dopo: niente cache.
 */
export async function apiKeySessionUser(db: Db, keyId: string): Promise<SessionUser | null> {
  const [row] = await db
    .select({
      apiKeyId: apiKeys.id,
      rateLimitPerMinute: apiKeys.rateLimitPerMinute,
      keyExpiresAt: apiKeys.expiresAt,
      ...sessionUserSelection,
    })
    .from(apiKeys)
    .innerJoin(users, eq(apiKeys.serviceUserId, users.id))
    .innerJoin(roles, eq(roles.id, users.instanceRoleId))
    .where(and(eq(apiKeys.id, keyId), isNull(apiKeys.revokedAt), eq(users.isApiKey, true), isNull(users.deactivatedAt)));
  if (!row) return null;
  if (row.keyExpiresAt && row.keyExpiresAt.getTime() <= Date.now()) return null;
  // Difesa in profondità (review della #194): una chiave non è MAI full admin,
  // anche se il suo ruolo d'istanza lo diventasse per un'altra strada.
  const instanceRolePermissions = row.instanceRolePermissions.filter((p) => p !== "instance.full_admin");
  return { ...toSessionUser({ ...row, instanceRolePermissions }), apiKeyId: row.apiKeyId, apiKeyRateLimitPerMinute: row.rateLimitPerMinute };
}

/**
 * Risolve l'utente di servizio da `Authorization: Bearer stw_key_…` (fetta 1
 * di «API pubbliche»): il segreto per hash, poi {@link apiKeySessionUser}.
 * `last_used_at` col debounce dei PAT.
 */
export async function findApiKeyUser(db: Db, authorization: string | undefined): Promise<SessionUser | null> {
  if (!authorization) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  const token = match?.[1];
  if (!token || !token.startsWith(API_KEY_PREFIX)) return null;
  const [key] = await db.select({ id: apiKeys.id }).from(apiKeys).where(eq(apiKeys.tokenHash, hashServerKey(token)));
  if (!key) return null;
  const user = await apiKeySessionUser(db, key.id);
  if (!user) return null;
  await db
    .update(apiKeys)
    .set({ lastUsedAt: new Date() })
    .where(
      and(
        eq(apiKeys.id, key.id),
        or(isNull(apiKeys.lastUsedAt), lt(apiKeys.lastUsedAt, new Date(Date.now() - LAST_USED_DEBOUNCE_MS))),
      ),
    )
    .catch(() => undefined);
  return user;
}

/**
 * «Accedi con Stubwise» (fetta 6): risolve la PERSONA da `Authorization:
 * Bearer stw_oat_…`, il token d'accesso di un'app esterna. Vale solo un token
 * d'accesso (mai un refresh) non revocato e non scaduto, di un consenso non
 * revocato, di un'app non disattivata, di una persona attiva (mai Claude né
 * l'utente di una chiave). Nessuna cache: revoca, disattivazione e progetti
 * tolti all'app valgono dalla richiesta dopo.
 *
 * - I permessi d'istanza sono VUOTI (decisione del 17 dic 2026): niente
 *   `instance.full_admin`, quindi nessuna scorciatoia «tutti i progetti»; il
 *   full admin resta membro implicito, ma solo dentro lo scope (gli helper).
 * - Lo scope (`progetti dell'app ∩ consentiti`) si calcola qui e lo scrive nel
 *   contesto {@link requireAuth}.
 */
export async function findOAuthUser(db: Db, authorization: string | undefined): Promise<SessionUser | null> {
  if (!authorization) return null;
  const token = /^Bearer\s+(.+)$/i.exec(authorization)?.[1];
  if (!token || !token.startsWith(OAUTH_ACCESS_PREFIX)) return null;
  const [row] = await db
    .select({
      tokenId: oauthTokens.id,
      tokenExpiresAt: oauthTokens.expiresAt,
      lastUsedAt: oauthTokens.lastUsedAt,
      appId: oauthApps.id,
      rateLimitPerMinute: oauthApps.rateLimitPerMinute,
      consentedProjectIds: oauthGrants.projectIds,
      ...sessionUserSelection,
    })
    .from(oauthTokens)
    .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
    .innerJoin(oauthApps, eq(oauthApps.id, oauthGrants.appId))
    .innerJoin(users, eq(users.id, oauthGrants.userId))
    .innerJoin(roles, eq(roles.id, users.instanceRoleId))
    .where(
      and(
        eq(oauthTokens.tokenHash, hashServerKey(token)),
        eq(oauthTokens.kind, "access"),
        isNull(oauthTokens.revokedAt),
        gt(oauthTokens.expiresAt, sql`now()`),
        isNull(oauthGrants.revokedAt),
        isNull(oauthApps.disabledAt),
        eq(users.isAgent, false),
        eq(users.isApiKey, false),
        isNull(users.deactivatedAt),
      ),
    );
  if (!row) return null;
  // Lo scope: i progetti dell'app di ADESSO (togliere un progetto vale subito)
  // che la persona ha consentito (aggiungerne uno chiede un nuovo consenso).
  const consented = row.consentedProjectIds;
  const allowed =
    consented.length === 0
      ? []
      : await db
          .select({ projectId: oauthAppProjects.projectId })
          .from(oauthAppProjects)
          .where(and(eq(oauthAppProjects.appId, row.appId), inArray(oauthAppProjects.projectId, consented)));
  if (!row.lastUsedAt || row.lastUsedAt.getTime() < Date.now() - LAST_USED_DEBOUNCE_MS) {
    await db.update(oauthTokens).set({ lastUsedAt: new Date() }).where(eq(oauthTokens.id, row.tokenId)).catch(() => undefined);
  }
  return {
    // Nessun permesso d'istanza, e `role` (derivato da `users.role`, letto
    // ancora da chi non è passato ai permessi) è `member`: un `role === "admin"`
    // non deve aprire nulla al token di un admin.
    ...toSessionUser({ ...row, instanceRolePermissions: [] }),
    role: "member",
    oauthAppId: row.appId,
    oauthTokenId: row.tokenId,
    oauthProjectIds: allowed.map((r) => r.projectId).sort(),
    oauthRateLimitPerMinute: row.rateLimitPerMinute,
  };
}

/**
 * Il token di RESA dei webhook delle chiavi (`stw_whr_…`, fetta 3 di «API
 * pubbliche»): lo emette il worker per chiedere la rotta GET che dà `data` di
 * un evento COME LA CHIAVE. Verificato il token (HMAC da `ENCRYPTION_KEY`,
 * 60 s), è l'utente della chiave con `webhookRender`: superficie pubblica e
 * permessi identici a una chiamata della chiave; `accessPreHandler` lo
 * restringe alle rotte di resa. Non è una porta che dà un token: lo emette il
 * worker, come quello della chat. Nessuna `sessionId`: mai la riconferma.
 */
export async function findWebhookRenderUser(db: Db, authorization: string | undefined, encryptionKey: Buffer | undefined): Promise<SessionUser | null> {
  if (!authorization || !encryptionKey) return null;
  const token = /^Bearer\s+(.+)$/i.exec(authorization)?.[1];
  if (!token) return null;
  const verified = verifyWebhookRenderToken(encryptionKey, token);
  if (!verified) return null;
  const user = await apiKeySessionUser(db, verified.apiKeyId);
  return user ? { ...user, webhookRender: true } : null;
}

/**
 * Richiede una sessione valida e attacca `request.user`. La chiama SOLO l'hook
 * globale di accesso (`accessPreHandler` in `access.ts`) per le rotte che non
 * dichiarano `public`: una rotta non la mette più nel proprio `preHandler`,
 * dichiara `config.access`. Accetta sia il cookie di sessione (browser) sia un
 * Bearer Personal Access Token (m2m): il PAT è provato per primo.
 *
 * Una sessione PARZIALE (stadio diverso da `full`) è rifiutata con 401
 * `second_factor_required`, a meno di `allowPartial`: lo passa il solo hook,
 * e solo per le rotte `second_factor`. Il default chiuso è il punto: una
 * rotta nuova, qualunque `kind` dichiari, non apre mai a metà login.
 */
export async function requireAuth(
  request: FastifyRequest,
  reply: FastifyReply,
  opts: { allowPartial?: boolean } = {},
): Promise<void> {
  // Il token di resa dei webhook delle chiavi (fetta 3): mai ricadere sul cookie.
  if (request.headers.authorization?.match(/^Bearer\s+stw_whr_/i)) {
    let key: Buffer | undefined;
    try {
      key = request.server.encryptionKey;
    } catch {
      key = undefined;
    }
    const renderUser = await findWebhookRenderUser(request.server.db, request.headers.authorization, key);
    if (!renderUser) {
      await apiError(reply, 401, "unauthorized", "Authentication required");
      return;
    }
    request.user = renderUser;
    return;
  }
  // «Accedi con Stubwise» (fetta 6): ogni Bearer `stw_o…` (accesso, refresh,
  // segreto, codice) non ricade MAI sul cookie; vale solo un accesso valido, e
  // lo scope va nel contesto della richiesta o la richiesta si ferma.
  if (request.headers.authorization?.match(/^Bearer\s+stw_o/i)) {
    const oauthUser = await findOAuthUser(request.server.db, request.headers.authorization);
    if (!oauthUser) {
      await apiError(reply, 401, "unauthorized", "Authentication required");
      return;
    }
    if (!setOAuthScope({ actorId: oauthUser.id, appId: oauthUser.oauthAppId!, projectIds: oauthUser.oauthProjectIds! })) {
      await apiError(reply, 500, "oauth_scope_missing", "Internal error");
      return;
    }
    request.user = oauthUser;
    return;
  }
  const patUser = await findPatUser(request.server.db, request.headers.authorization);
  if (patUser) {
    request.user = patUser;
    return;
  }
  // La chiave API: come il token della chat, un Bearer col suo prefisso non
  // ricade MAI sul cookie (una chiave sbagliata, revocata o scaduta è 401).
  if (request.headers.authorization?.match(/^Bearer\s+stw_key_/i)) {
    const keyUser = await findApiKeyUser(request.server.db, request.headers.authorization);
    if (!keyUser) {
      await apiError(reply, 401, "unauthorized", "Authentication required");
      return;
    }
    request.user = keyUser;
    return;
  }
  // Il token del turno della chat: un Bearer col suo prefisso non ricade MAI sul
  // cookie (un token caduto è 401, non la sessione del browser che lo porta).
  if (request.headers.authorization?.match(/^Bearer\s+stw_chat_/i)) {
    const chatUser = await findChatToolUser(request.server.db, request.headers.authorization);
    if (!chatUser) {
      await apiError(reply, 401, "unauthorized", "Authentication required");
      return;
    }
    request.user = chatUser;
    return;
  }
  const sessionId = sessionIdFromRequest(request);
  const user = sessionId ? await findSessionUser(request.server.db, sessionId) : null;
  if (!user) {
    await apiError(reply, 401, "unauthorized", "Authentication required");
    return;
  }
  // M5 (indurimento): una scrittura autenticata col cookie solo dalla stessa
  // origine (`same-origin.ts`), anche da una sessione parziale. Il PAT e il
  // token della chat sono già usciti qui sopra: non portano cookie.
  if (isCrossOriginWrite(request)) {
    await apiError(reply, 403, "cross_origin_request", "Cross-origin write rejected");
    return;
  }
  if (user.sessionStage !== "full" && !opts.allowPartial) {
    await apiError(reply, 401, "second_factor_required", "Second factor required");
    return;
  }
  if (user.sessionStage === "full") await touchSession(request.server.db, user.sessionId!, request.headers["user-agent"]);
  request.user = user;
}

/**
 * Area 9, F1 (D-9): l'ultimo uso e lo user agent di una sessione, per «le mie
 * sessioni». Una UPDATE sola che scrive SOLO se l'ultimo uso è vecchio di più
 * di 5 minuti: mai una scrittura per richiesta.
 */
async function touchSession(db: Db, sessionId: string, userAgent: string | undefined): Promise<void> {
  await db
    .update(sessions)
    .set({ lastSeenAt: sql`now()`, userAgent: sql`coalesce(${userAgent?.slice(0, 300) ?? null}, ${sessions.userAgent})` })
    .where(and(eq(sessions.id, sessionId), or(isNull(sessions.lastSeenAt), lt(sessions.lastSeenAt, sql`now() - interval '5 minutes'`))));
}

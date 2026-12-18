import { forgetSecret, storeProvidedSecret } from "../admin/secrets";
import { visiblePeopleFor } from "../access/whoCan";
import { recordChange } from "../changelog/index";
import { changedFields } from "../changelog/settingValues";
import type { GoogleWorkspace } from "../me/types";
import type { Mailbox } from "../model";
import { gate, newId, now, state } from "../store";
import { forbidden, writer } from "../writer";
import { canI, nameOf, reauthRefusal, refuse } from "./common";
import type { InstanceRefusal, InstanceResult } from "./types";

import { GOOGLE_SETUP } from "./constants";
export { GOOGLE_SETUP } from "./constants";

// Le app Google d'istanza (area 9b, Task 4): ognuna copre uno o più domini
// email, e chi ha un indirizzo di quei domini collega la sua casella in
// Preferenze → Account (`me/google.ts` legge la STESSA riga,
// `state.googleWorkspaces`). Si leggono e si scrivono con
// `integrations.manage`. Il client secret va nel caveau: qui restano l'id e
// le ultime 4 cifre (RF 1). Aggiungere, sostituire il secret ed eliminare
// chiedono la riconferma (+R); modificare no.
//
// Un dominio appartiene a una sola app. Un'app con caselle collegate non si
// elimina: il rifiuto nomina le persone che chi guarda vede e conta le
// altre (R-G5).

const MANAGE = "integrations.manage";
/** Un nome di dominio: etichette di lettere, cifre e trattini, separate da punti, con un TLD. */
const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export interface GoogleAppView {
  id: string;
  name: string;
  domains: string[];
  clientId: string;
  last4: string;
  createdAt: string;
  /** Le caselle collegate con un indirizzo dei suoi domini. */
  mailboxCount: number;
  /**
   * Di chi sono, per nome, le caselle delle persone che chi guarda vede; le
   * altre solo contate in `hiddenMailboxCount` (R-G5), come nel rifiuto
   * `in_use`. Il dialogo «Delete…» di un'app in uso le dice senza tentare
   * l'eliminazione (Task 11).
   */
  mailboxPeople: string[];
  hiddenMailboxCount: number;
}

const appOf = (id: string) => state.googleWorkspaces.find((w) => w.id === id);
const objectOf = (w: GoogleWorkspace) => ({ type: "google_app", id: w.id, label: w.name });
const domainOf = (email: string) => email.split("@")[1]?.toLowerCase() ?? "";
const mailboxesOf = (w: GoogleWorkspace) =>
  state.mailboxes.filter((b) => w.domains.includes(domainOf(b.email)));

/** Campo per campo: `secretId` non esce. */
function viewOf(me: string, w: GoogleWorkspace): GoogleAppView {
  const people = visiblePeopleFor(me);
  const boxes = mailboxesOf(w);
  const seen = boxes.filter((b) => people.has(b.personId));
  return {
    id: w.id,
    name: w.name,
    domains: [...w.domains],
    clientId: w.clientId,
    last4: w.last4,
    createdAt: w.createdAt,
    mailboxCount: boxes.length,
    mailboxPeople: seen.map((b) => nameOf(b.personId)!),
    hiddenMailboxCount: boxes.length - seen.length,
  };
}

function managed(me: string, id: string): { app: GoogleWorkspace } | { refusal: InstanceRefusal } {
  if (!canI(me, MANAGE)) return { refusal: refuse.forbidden() };
  const app = appOf(id);
  return app ? { app } : { refusal: refuse.notFound() };
}

/**
 * I domini, puliti (minuscoli, senza doppioni, nell'ordine dato) o il
 * motivo del rifiuto: `domains` se non ce n'è nessuno, `domain` per uno
 * malformato, `domain_taken` per uno di un'altra app. `name` è il dominio in
 * causa: la frase sotto il campo lo nomina (shape «“acme” isn't a domain»).
 */
function cleanDomains(
  input: string[],
  exceptId: string | null,
): string[] | { reason: string; name?: string } {
  const domains = [...new Set(input.map((d) => d.trim().toLowerCase()).filter(Boolean))];
  if (domains.length === 0) return { reason: "domains" };
  const malformed = domains.find((d) => !DOMAIN_RE.test(d));
  if (malformed !== undefined) return { reason: "domain", name: malformed };
  const taken = domains.find((d) =>
    state.googleWorkspaces.some((w) => w.id !== exceptId && w.domains.includes(d)),
  );
  return taken !== undefined ? { reason: "domain_taken", name: taken } : domains;
}

/** Il rifiuto di un dominio, col dominio in causa quando c'è. */
const domainRefusal = (bad: { reason: string; name?: string }): InstanceRefusal =>
  bad.name === undefined
    ? refuse.invalid(bad.reason)
    : { ok: false, error: "invalid", reason: bad.reason, name: bad.name };

/**
 * `in_use` se ci sono caselle: le persone che chi guarda vede per nome, le
 * altre contate (R-G5); `null` se non ce n'è nessuna.
 */
function inUseRefusal(me: string, boxes: Mailbox[]): InstanceRefusal | null {
  if (boxes.length === 0) return null;
  const people = visiblePeopleFor(me);
  const seen = boxes.filter((b) => people.has(b.personId));
  return refuse.inUse(
    seen.map((b) => ({ label: nameOf(b.personId)!, projectCode: null })),
    boxes.length - seen.length,
  );
}

const nameTaken = (name: string, exceptId: string | null) =>
  state.googleWorkspaces.some(
    (w) => w.id !== exceptId && w.name.toLowerCase() === name.toLowerCase(),
  );

/**
 * L'indirizzo di ritorno OAuth da dare a Google (F3): nel prototipo la
 * costante di sempre; nella build app quello del server (`redirectUri`).
 */
export async function getGoogleRedirectUri(): Promise<string> {
  await gate("instance.getGoogleRedirectUri");
  return GOOGLE_SETUP.redirectUri;
}

/** Le app, con quante caselle sono collegate. */
export async function listGoogleApps(): Promise<GoogleAppView[]> {
  const me = await gate("instance.listGoogleApps");
  if (!canI(me, MANAGE)) throw forbidden();
  return state.googleWorkspaces.map((w) => viewOf(me, w));
}

/** Aggiunge un'app (+R): compare subito fra quelle da collegare in Preferenze. */
export async function createGoogleApp(input: {
  name: string;
  domains: string[];
  clientId: string;
  clientSecret: string;
}): Promise<InstanceResult<{ appId: string }>> {
  const me = await writer("instance.createGoogleApp");
  if (!canI(me, MANAGE)) return refuse.forbidden();
  const name = input.name.trim();
  if (!name) return refuse.invalid("name");
  const domains = cleanDomains(input.domains, null);
  if (!Array.isArray(domains)) return domainRefusal(domains);
  const clientId = input.clientId.trim();
  if (!clientId) return refuse.invalid("client_id");
  const clientSecret = input.clientSecret.trim();
  if (!clientSecret) return refuse.invalid("client_secret");
  if (nameTaken(name, null)) return refuse.conflict();
  const blocked = reauthRefusal(me, "instance.createGoogleApp");
  if (blocked) return blocked;

  const id = newId("gw");
  const secret = storeProvidedSecret("google_client_secret", id, clientSecret);
  const app: GoogleWorkspace = {
    id,
    name,
    domains,
    clientId,
    secretId: secret.id,
    last4: secret.last4,
    createdAt: now(),
  };
  state.googleWorkspaces.push(app);
  recordChange({
    kind: "google_app.created",
    actorId: me,
    projectId: null,
    object: objectOf(app),
  });
  return { ok: true, appId: id };
}

/**
 * Nome, domini e client ID, senza riconferma; la voce ha i soli campi
 * cambiati. Togliere un dominio che ha caselle collegate → `in_use`, come
 * `deleteGoogleApp`, prima di scrivere: le caselle resterebbero senza app.
 */
export async function updateGoogleApp(
  id: string,
  input: { name?: string; domains?: string[]; clientId?: string },
): Promise<InstanceResult> {
  return updateGoogleAppAs(await writer("instance.updateGoogleApp"), id, input);
}

/** La forma sincrona di `updateGoogleApp` per chi ha già passato il cancello (il catalogo di Claude, area 10a). */
export function updateGoogleAppAs(
  me: string,
  id: string,
  input: { name?: string; domains?: string[]; clientId?: string },
): InstanceResult {
  const found = managed(me, id);
  if ("refusal" in found) return found.refusal;
  const { app } = found;
  const name = input.name === undefined ? app.name : input.name.trim();
  if (!name) return refuse.invalid("name");
  let domains = app.domains;
  if (input.domains !== undefined) {
    const cleaned = cleanDomains(input.domains, id);
    if (!Array.isArray(cleaned)) return domainRefusal(cleaned);
    domains = cleaned;
    // Togliere un dominio con caselle le lascerebbe senza app: come eliminarla.
    const removed = app.domains.filter((d) => !cleaned.includes(d));
    const inUse = inUseRefusal(
      me,
      state.mailboxes.filter((b) => removed.includes(domainOf(b.email))),
    );
    if (inUse) return inUse;
  }
  const clientId = input.clientId === undefined ? app.clientId : input.clientId.trim();
  if (!clientId) return refuse.invalid("client_id");
  if (nameTaken(name, id)) return refuse.conflict();

  const diff = changedFields(
    { name: app.name, domains: app.domains, clientId: app.clientId },
    { name, domains, clientId },
  );
  if (!diff) return { ok: true };
  app.name = name;
  app.domains = domains;
  app.clientId = clientId;
  recordChange({
    kind: "google_app.updated",
    actorId: me,
    projectId: null,
    object: objectOf(app),
    ...diff,
  });
  return { ok: true };
}

/** Sostituisce il client secret (+R): il vecchio esce dal caveau. */
export async function replaceGoogleSecret(id: string, secret: string): Promise<InstanceResult> {
  const me = await writer("instance.replaceGoogleSecret");
  const found = managed(me, id);
  if ("refusal" in found) return found.refusal;
  const value = secret.trim();
  if (!value) return refuse.invalid("client_secret");
  const blocked = reauthRefusal(me, "instance.replaceGoogleSecret");
  if (blocked) return blocked;

  const { app } = found;
  forgetSecret(app.secretId);
  const stored = storeProvidedSecret("google_client_secret", app.id, value);
  app.secretId = stored.id;
  app.last4 = stored.last4;
  recordChange({
    kind: "google_app.secret_replaced",
    actorId: me,
    projectId: null,
    object: objectOf(app),
  });
  return { ok: true };
}

/**
 * Elimina un'app (+R). Con caselle collegate → `in_use`: le persone che chi
 * guarda vede per nome, le altre contate; ognuno scollega la propria in
 * Preferenze → Account.
 */
export async function deleteGoogleApp(id: string): Promise<InstanceResult> {
  const me = await writer("instance.deleteGoogleApp");
  const found = managed(me, id);
  if ("refusal" in found) return found.refusal;
  const { app } = found;
  const inUse = inUseRefusal(me, mailboxesOf(app));
  if (inUse) return inUse;
  const blocked = reauthRefusal(me, "instance.deleteGoogleApp");
  if (blocked) return blocked;

  forgetSecret(app.secretId);
  state.googleWorkspaces = state.googleWorkspaces.filter((w) => w.id !== id);
  recordChange({
    kind: "google_app.deleted",
    actorId: me,
    projectId: null,
    object: objectOf(app),
  });
  return { ok: true };
}

// --- Sviluppo prodotti, fetta 5: il service account Google dell'istanza -----------

/**
 * Il service account Google dell'istanza come lo legge chi gestisce le
 * integrazioni: se c'è, l'email, quando e da chi. La chiave non esce MAI (D5),
 * nemmeno in parte. `configuredBy.label`: il nome nel prototipo, l'email del
 * server nella build app.
 */
export interface GoogleServiceAccountView {
  configured: boolean;
  email: string | null;
  configuredAt: string | null;
  configuredBy: { id: string; label: string } | null;
}

const SA_OBJECT_ID = "instance";
const saObject = (email: string) => ({ type: "google_service_account", id: SA_OBJECT_ID, label: email });

function serviceAccountView(): GoogleServiceAccountView {
  const sa = state.serviceAccount;
  if (!sa) return { configured: false, email: null, configuredAt: null, configuredBy: null };
  const label = sa.configuredById ? nameOf(sa.configuredById) : null;
  return {
    configured: true,
    email: sa.email,
    configuredAt: sa.configuredAt,
    configuredBy: sa.configuredById && label ? { id: sa.configuredById, label } : null,
  };
}

/**
 * L'email di una chiave JSON di un service account, o null se non lo è (come
 * `parseServiceAccountKey` del server: tipo `service_account`, email, chiave
 * privata PEM). Il prototipo non chiede il token a Google: una chiave ben
 * fatta passa (il server rifiuta con `token_failed` quella che Google non accetta).
 */
function serviceAccountEmailOf(key: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(key);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const k = parsed as Record<string, unknown>;
  if (k.type !== "service_account") return null;
  if (typeof k.client_email !== "string" || !k.client_email.includes("@")) return null;
  if (typeof k.private_key !== "string" || !k.private_key.includes("-----BEGIN PRIVATE KEY-----")) return null;
  return k.client_email;
}

/** Il service account (`integrations.manage`): mai la chiave. */
export async function getGoogleServiceAccount(): Promise<GoogleServiceAccountView> {
  const me = await gate("instance.getGoogleServiceAccount");
  if (!canI(me, MANAGE)) throw forbidden();
  return serviceAccountView();
}

/**
 * Imposta (o sostituisce) la chiave (+R). Una chiave che non è di un service
 * account è `invalid` col motivo `invalid_key`, prima della riconferma.
 */
export async function setGoogleServiceAccount(key: string): Promise<InstanceResult<{ serviceAccount: GoogleServiceAccountView }>> {
  const me = await writer("instance.setGoogleServiceAccount");
  if (!canI(me, MANAGE)) return refuse.forbidden();
  const email = serviceAccountEmailOf(key.trim());
  if (!email) return refuse.invalid("invalid_key");
  const blocked = reauthRefusal(me, "instance.setGoogleServiceAccount");
  if (blocked) return blocked;
  state.serviceAccount = { email, configuredAt: now(), configuredById: me };
  recordChange({ kind: "google_service_account.configured", actorId: me, projectId: null, object: saObject(email) });
  return { ok: true, serviceAccount: serviceAccountView() };
}

/**
 * Toglie la chiave (+R). Le cartelle già create restano su Google e collegate
 * al progetto; senza service account non si creano cartelle nuove (D9).
 * Toglierla quando non c'è non scrive niente.
 */
export async function removeGoogleServiceAccount(): Promise<InstanceResult> {
  const me = await writer("instance.removeGoogleServiceAccount");
  if (!canI(me, MANAGE)) return refuse.forbidden();
  const blocked = reauthRefusal(me, "instance.removeGoogleServiceAccount");
  if (blocked) return blocked;
  const old = state.serviceAccount;
  if (!old) return { ok: true };
  state.serviceAccount = null;
  recordChange({ kind: "google_service_account.removed", actorId: me, projectId: null, object: saObject(old.email) });
  return { ok: true };
}

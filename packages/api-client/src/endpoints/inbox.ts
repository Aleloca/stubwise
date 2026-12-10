import type { z } from "zod";
import {
  alertMuteResultSchema,
  inboxActionResultSchema,
  inboxPageSchema,
  type notificationKindSchema,
  snoozeResultSchema,
  unreadCountSchema,
  inboxReadAllResultSchema,
} from "@stubwise/shared";
import type {
  AlertMuteResult,
  Reader,
  InboxActionResult,
  InboxAnswerBodyFields,
  InboxDecisionAction,
  InboxPage,
  InboxStatus,
  SnoozeResult,
  SnoozeTarget,
  UnreadCount,
  InboxReadAllResult,
} from "@stubwise/shared";
import type { ApiRequest } from "../client.js";
import { seg, toQuery } from "../query.js";

/** Filtri di `GET /api/inbox`. Senza `status` il server torna l'inbox APERTA. */
export interface InboxFilters {
  status?: InboxStatus;
  projectId?: string;
  /** Un tipo solo (`project.pulse`: le proposte del pulse), filtrato dal server. */
  kind?: z.infer<typeof notificationKindSchema>;
}

/**
 * Corpo di un'azione decisionale: le istruzioni del rifiuto OPPURE la risposta a
 * una domanda dell'agente ({@link AnswerBody}: esattamente uno fra opzione e
 * testo). La rotta è una sola per quattro azioni, e ognuna guarda solo i campi
 * che la riguardano.
 */
/**
 * `projectId` accompagna `optionIndex` SOLO quando l'opzione confermata è
 * «Sposta su un altro progetto» (`reassign_project`, 17 set 2026). Su ogni
 * altra azione il server lo RIFIUTA con `invalid_answer` — non lo ignora — e
 * il motivo per cui questo caso non incrina l'invariante «solo l'indice
 * viaggia» sta nel docblock di `inboxGoogleActionSchema` (`@stubwise/shared`).
 *
 * `optionIndices` (26 set 2026) sostituisce `optionIndex` quando più azioni di
 * una proposta di posta si confermano insieme: mai insieme a `optionIndex` né a
 * `projectId`, e solo sugli indici che la card offre come caselle
 * (`multiSelectIndices`) — altrimenti `invalid_answer`.
 */
export type InboxAnswerBody = InboxAnswerBodyFields & { projectId?: string };

export type InboxActionBody = { instructions?: string } | InboxAnswerBody;

/**
 * Inbox personale: la superficie principale dell'app mobile.
 *
 * Le rotte sono di due famiglie e non vanno confuse: `read`/`snooze`/`handled`
 * sono igiene PERSONALE (toccano solo la riga di chi chiama), mentre
 * `actions/:action` è una DECISIONE, che chiude in blocco le copie della stessa
 * notifica anche degli altri destinatari — per questo torna
 * `changedNotificationIds`.
 */
export function createInboxEndpoints(request: ApiRequest) {
  /**
   * Azione DECISIONALE (approva/rifiuta il piano, rilancia, rispondi).
   *
   * Errori attesi (tutti `ApiError`): 409 `already_handled` — qualcun altro ha
   * deciso prima, con `handledBy` nel body (vedi `handledByFromError`); 409
   * `job_in_flight`, `plan_not_pending`, `question_not_pending`,
   * `proposal_stale`; 403 `forbidden`; 400 `invalid_action`/`invalid_answer`.
   */
  function act(
    id: string,
    action: InboxDecisionAction,
    body?: InboxActionBody,
  ): Promise<Reader<InboxActionResult>> {
    return request("POST", `/api/inbox/${seg(id)}/actions/${action}`, body, inboxActionResultSchema);
  }

  return {
    /**
     * Area 8, F2 (S6): «Non avvisarmi più di questo» — spegne il tipo della
     * card (e la sua riga) nel suo progetto. Risponde con la riga di prima
     * (l'«Annulla»: `client.alerts.set` con quei valori) e quella nuova.
     * 403 `alert_mandatory` (card arrivata da obbligatorio), 422
     * `not_a_catalog_alert`, 404 una card non tua.
     */
    muteType(id: string): Promise<Reader<AlertMuteResult>> {
      return request("POST", `/api/inbox/${seg(id)}/mute-type`, undefined, alertMuteResultSchema);
    },
    list(filters: InboxFilters = {}, cursor?: string, limit?: number): Promise<Reader<InboxPage>> {
      const query = toQuery({
        status: filters.status,
        projectId: filters.projectId,
        kind: filters.kind,
        cursor,
        limit,
      });
      return request("GET", `/api/inbox${query}`, undefined, inboxPageSchema);
    },

    /** Contatore della campanella: lettura pura, interrogata in polling. */
    unreadCount(): Promise<Reader<UnreadCount>> {
      return request("GET", "/api/inbox/unread-count", undefined, unreadCountSchema);
    },

    /** Segna la notifica come letta. Idempotente (204 anche se lo era già). */
    read(id: string): Promise<void> {
      return request("POST", `/api/inbox/${seg(id)}/read`);
    },

    /**
     * «Segna tutte come lette»: `read_at` su ogni notifica non letta, con i
     * filtri facoltativi della lista (progetto, tipo). Non tocca lo stato.
     */
    readAll(filters: Pick<InboxFilters, "projectId" | "kind"> = {}): Promise<Reader<InboxReadAllResult>> {
      const query = toQuery({ projectId: filters.projectId, kind: filters.kind });
      return request("POST", `/api/inbox/read-all${query}`, undefined, inboxReadAllResultSchema);
    },

    /** Rinvia la notifica fino a una durata o a un istante ISO (entro 30 giorni); la scadenza torna indietro per dirlo senza ricaricare. */
    snooze(id: string, until: SnoozeTarget): Promise<Reader<SnoozeResult>> {
      return request("POST", `/api/inbox/${seg(id)}/snooze`, { until }, snoozeResultSchema);
    },

    /** Archivia la notifica: chiude solo la propria riga, mai quelle altrui. */
    handled(id: string): Promise<void> {
      return request("POST", `/api/inbox/${seg(id)}/handled`);
    },

    /**
     * Area 9, F1: igiene personale, 204. `restore` da handled a open,
     * `moveToNew` da snoozed a open, `unread` rimette `read_at` a null.
     * Errori: 404 `not_found` (non è tua), 409 `invalid_state`.
     */
    restore(id: string): Promise<void> {
      return request("POST", `/api/inbox/${seg(id)}/restore`);
    },
    moveToNew(id: string): Promise<void> {
      return request("POST", `/api/inbox/${seg(id)}/move-to-new`);
    },
    unread(id: string): Promise<void> {
      return request("POST", `/api/inbox/${seg(id)}/unread`);
    },

    act,

    /**
     * Risposta a una domanda dell'agente DALL'INBOX. È l'azione più usata
     * dell'app e merita un nome suo, ma DELEGA ad `act`: il path della rotta
     * azione è costruito in un posto solo.
     */
    answer(id: string, answer: InboxAnswerBody): Promise<Reader<InboxActionResult>> {
      return act(id, "answer", answer);
    },
  };
}

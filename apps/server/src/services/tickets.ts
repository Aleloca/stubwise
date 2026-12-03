/**
 * La modifica di un ticket con audit sta in `@stubwise/notifications`
 * (`ticket-patch.ts`, 3 dic 2026): la usa anche il worker, per le azioni di
 * una proposta della posta chiusa da sola. Qui la si ri-esporta, così nessun
 * import del server cambia.
 */
export {
  assigneeState,
  descriptionUpdate,
  diffTicketEvents,
  patchTicket,
  userExists,
  type PatchTicketError,
  type PatchTicketInput,
  type PatchTicketResult,
  type PendingEvent,
  type TicketPatch,
} from "@stubwise/notifications";

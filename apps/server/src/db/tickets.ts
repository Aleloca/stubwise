/**
 * La creazione di un ticket sta in `@stubwise/notifications` (`createTicket`:
 * la riga e l'avviso `task.assigned` nella stessa transazione, 1 dic 2026; la
 * usa anche l'esecutore delle automazioni nel worker): qui la si ri-esporta,
 * così nessun import del server cambia. `actorId` è obbligatorio.
 */
export { createTicket, type CreateTicketInput } from "@stubwise/notifications";
export { ProjectNotFoundError, type Ticket } from "@stubwise/db";

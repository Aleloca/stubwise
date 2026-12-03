/**
 * L'accodamento dell'intake del backlog sta in `@stubwise/notifications`
 * (`backlog-intake.ts`, 3 dic 2026: lo usa l'esecutore condiviso delle azioni
 * di una proposta della posta). Qui lo si ri-esporta, così nessun import del
 * server cambia.
 */
export { enqueueBacklogIntake, type EnqueueBacklogIntakeInput, type EnqueueBacklogIntakeResult } from "@stubwise/notifications";

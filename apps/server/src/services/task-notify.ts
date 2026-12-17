/**
 * L'attività di una task seguita e gli avvisi personali stanno in
 * `@stubwise/notifications` (`task-patch.ts`, fetta 4.2 dello sviluppo
 * prodotti, D7): li usa anche il worker. Qui si ri-esportano, così nessun
 * import del server cambia.
 */
export { excerpt, notifyTaskActivity, notifyTaskPeople } from "@stubwise/notifications";

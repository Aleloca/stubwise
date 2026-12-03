/**
 * «Già fatta»: l'unica implementazione del «nasce già chiuso» sta in
 * `@stubwise/notifications` (`already-done.ts`, 3 dic 2026), perché la usa
 * anche il worker (una proposta della posta chiusa da sola esegue le sue
 * azioni come «Già fatta»). Qui la si ri-esporta, così nessun import del
 * server cambia.
 */
export {
  createMilestoneAlreadyDone,
  createRequestAlreadyDone,
  createTaskAlreadyDone,
  isAlreadyDoneOutcome,
  isAutoClosedOutcome,
  recordAlreadyDoneDecision,
  type AlreadyDoneResult,
} from "@stubwise/notifications";

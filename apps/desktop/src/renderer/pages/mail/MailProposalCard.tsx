import { Link } from "@tanstack/react-router";
import { useEffect, useId, useMemo, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  useAlreadyDoneMailProposal,
  useChooseMailProject,
  useConfirmMailProposal,
  useDecideMailProposalNow,
  useHandMailProposal,
  useIgnoreMailProposal,
  usePeople,
  useProjects,
  useReassignMailProposal,
  useSessionPersonId,
  useTasks,
} from "../../data/queries";
import { featureIntegrated } from "../../data/integration";
import type {
  MailProposalSeemsDone,
  MailProposalView,
  Person,
  Project,
  ProposedAction,
} from "../../data/types";
import { can, useViewer } from "../../data/viewing";
import { useReauth } from "../../layout/useReauth";
import { hasModKey } from "../../platform/platform";
import { useToast } from "../../tasks-ui/Toast";
import { ItemClosureNote } from "../../tasks-ui/ItemClosureNote";
import { useMissingWords, useRefusalWords, type UiRefusal } from "../admin/parts";
import { CheckBox, MenuGroup, itemClass } from "../../tasks-ui/Menu";
import {
  cardClass,
  primaryButton,
  quietButton,
  secondaryButton,
  useFocusWhenResolved,
} from "../claude/conversation/parts";
import { MenuButton } from "../tasks/controls";
import { ChooseProject } from "./ChooseProject";
import { EditRow } from "./EditRow";
import { dayLabel } from "./format";
import { MoreGlyph, PersonPlusGlyph } from "./glyphs";
import { Codes, Outcome } from "./Outcome";
import { OutsiderPrompt } from "./OutsiderPrompt";
import { ProposalDates, ProposalSources } from "./ProposalSources";
import {
  ABILITY,
  EDITABLE,
  assigneeOf,
  effectiveArgs,
  isLiveProposal,
  isOutsideAssignee,
  phraseOf,
  type Args,
  type Ctx,
  type Edits,
} from "./proposalText";
import { mailContributors, mailProposalEdits } from "./mailFeatures";

// Una proposta nata da un'email (shape mail.md §4): la stessa scheda nella
// Posta (sotto il messaggio d'origine) e in «Da decidere». Parla la lingua
// della `ProposalCardView` di Claude — contorno `rule-strong`, righe
// catalogo, l'esito al posto dei bottoni — con le differenze della posta: è
// CONDIVISA (chi decide per primo chiude per tutti, gli altri vedono chi),
// si MODIFICA sul posto (A13), ha «Passa al progetto» per chi non può
// confermare (A14) e il passo per l'incaricato fuori dal progetto (A15).
// I permessi e la condivisione li dice il livello dati (`canConfirm`,
// `canHand`, `outsiders`, `decidedBy`, `sharedWith`): la scheda non li
// deduce. L'unica eccezione è un incaricato CAMBIATO nella modifica sul
// posto: il livello dati non lo conosce finché non si conferma, quindi lì la
// scheda guarda i membri del progetto (e la conferma lo ricontrolla comunque).

/** Le decisioni che «Da decidere» tiene nella finestra dell'«Undo». */
export type MailDecisionKind = "confirm" | "alreadyDone" | "ignore" | "hand";

export function MailProposalCard({
  view,
  excerptOpen = false,
  fromEmailTo,
  onDecide,
  collapsed = false,
}: {
  view: MailProposalView;
  /** L'estratto aperto di default: in «Da decidere» e per chi non ha l'email. */
  excerptOpen?: boolean;
  /** Proposta passata vista da chi non ha l'email: a chi era l'email (chi l'ha passata). */
  fromEmailTo?: string | null;
  /**
   * In «Da decidere»: conferma, «Ignora» e «Passa» non partono qui ma passano
   * a chi ospita la scheda, che le tiene nella finestra dell'«Undo» (shape
   * home.md §8 [A 2]). `send` fa partire la chiamata in modo sincrono.
   */
  onDecide?: (kind: MailDecisionKind, send: () => Promise<unknown>) => void;
  /**
   * Densità di blocco («Da decidere», shape home.md §8): la prima azione per
   * intero, le altre dietro «+N more», che espande sul posto.
   */
  collapsed?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const me = useSessionPersonId();
  const { viewer } = useViewer();
  const p = view.proposal;
  const projects = useProjects().data;
  const peopleList = usePeople().data;
  const needsTasks = p.actions.some((a) => a.fn === "updateTask" || a.fn === "addComment");
  const taskList = useTasks(undefined, { enabled: needsTasks }).data;
  const confirm = useConfirmMailProposal();
  const alreadyDone = useAlreadyDoneMailProposal();
  const ignore = useIgnoreMailProposal();
  const hand = useHandMailProposal();
  const choose = useChooseMailProject();
  const reassign = useReassignMailProposal();
  const decideNow = useDecideMailProposalNow();
  const reauth = useReauth();
  const toast = useToast();
  const refusalWords = useRefusalWords();
  const missingWords = useMissingWords();
  const listWords = (names: string[]) =>
    new Intl.ListFormat(i18n.language, { type: "conjunction" }).format(names);

  const project = projects?.find((x) => x.id === p.projectId);
  const code = project?.code ?? "";
  // R.1414, scelta di 46: chi sta nell'email è conosciuto per questa proposta
  // anche se l'elenco delle persone (solo chi si conosce) non lo ha; i nomi li
  // porta la proposta (`outsiders`, `sharedWith`).
  const people = useMemo(() => {
    const map = new Map((peopleList ?? []).map((x) => [x.id, x]));
    for (const o of [...view.outsiders, ...view.sharedWith])
      if (o.name && !map.has(o.personId))
        map.set(o.personId, { id: o.personId, name: o.name } as Person);
    return map;
  }, [peopleList, view.outsiders, view.sharedWith]);
  const tasks = useMemo(() => new Map((taskList ?? []).map((x) => [x.id, x])), [taskList]);
  const ctx: Ctx = { t, language: i18n.language, code, people, tasks };

  // Chiusura per azione (0263): le azioni chiuse DA SOLE non sono righe da scegliere;
  // stanno in una riga compatta sotto, e i bottoni agiscono sul resto.
  const closed = useMemo(() => new Set((p.autoDone ?? []).map((d) => d.index)), [p.autoDone]);
  const openIdx = p.actions.flatMap((_, i) => (closed.has(i) ? [] : [i]));
  const [selected, setSelected] = useState<boolean[]>(() => p.actions.map(() => true));
  const [edits, setEdits] = useState<Edits>({});
  const [editing, setEditing] = useState<{ index: number; focus?: "assignee" } | null>(null);
  const [showRead, setShowRead] = useState(excerptOpen);
  const [allActions, setAllActions] = useState(!collapsed);
  const hiddenActions = allActions ? 0 : Math.max(0, openIdx.length - 1);
  const [asking, setAsking] = useState<{ personId: string; name: string }[] | null>(null);
  const [raced, setRaced] = useState<{ hadEdits: boolean } | null>(null);
  const [added, setAdded] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const headingId = useId();

  const status = p.status;
  const choosing = p.actions.some((a) => a.fn === "chooseProject");
  // «Sembra fatta» solo su una proposta da decidere (aperta o passata).
  const seemsDone =
    p.seemsDoneBy && (status === "open" || status === "handed") ? p.seemsDoneBy : null;
  const autoDone = p.autoDone ?? [];
  const autoDoneCodes = autoDone.flatMap((d) => (d.result?.code ? [d.result.code] : []));
  // Le azioni con un «Sembra fatta» la cui riga è nascosta dalla card raccolta (solo la prima aperta si vede).
  const hiddenSeems =
    seemsDone && !allActions && !choosing
      ? seemsDone.actionIndices.filter(
          (i) => !closed.has(i) && i !== openIdx[0] && i < p.actions.length,
        ).length
      : 0;
  const decidable = (status === "open" || status === "handed") && view.canConfirm;
  const handable = status === "open" && !view.canConfirm && view.canHand;
  // Aspetta me = posso decidere, passarla o sceglierne il progetto.
  const live = isLiveProposal(view);
  const resolvedRef = useFocusWhenResolved<HTMLElement>(!live);
  const busy =
    confirm.isPending ||
    alreadyDone.isPending ||
    ignore.isPending ||
    hand.isPending ||
    choose.isPending ||
    reassign.isPending;
  const many = openIdx.length > 1;
  const indexes = selected.flatMap((on, i) => (on && !closed.has(i) ? [i] : []));
  const waitsOnMe = live;
  // Che cosa serve per decidere, da tutte le azioni: «create tasks and comment on tasks».
  // Solo le azioni aperte: una chiusa da sola non chiede più niente a chi decide (0263).
  const abilities = [
    ...new Set(
      p.actions.flatMap((a, i) => (!closed.has(i) && ABILITY[a.fn] ? [ABILITY[a.fn]!] : [])),
    ),
  ].map((key) => t(`mail.proposal.ability.${key}`));
  const ability =
    abilities.length <= 1
      ? (abilities[0] ?? t("mail.proposal.ability.createTasks"))
      : `${abilities.slice(0, -1).join(", ")} ${t("mail.outsider.and")} ${abilities.at(-1)}`;
  const members = useMemo(() => new Set(project?.memberIds ?? []), [project]);
  const outsiderIds = new Set(view.outsiders.map((o) => o.personId));
  /**
   * Fuori dal progetto: per l'incaricato del modello lo dice il livello dati
   * (`outsiders`); solo per uno scelto nella modifica sul posto si guardano
   * i membri del progetto.
   */
  const isOutside = (index: number, personId: string) => {
    const action = p.actions[index]!;
    return isOutsideAssignee(personId, assigneeOf(action.fn, action.args), outsiderIds, members);
  };

  // Chi la sta decidendo altrove non deve trovarla aperta qui: un esito nuovo
  // chiude modifica e passo «fuori dal progetto».
  useEffect(() => {
    if (!live) {
      setEditing(null);
      setAsking(null);
    }
  }, [live]);

  const fail = (e: unknown) => {
    const err = e as Error & { byId?: string | null };
    if (err.message === "already_handled") {
      setRaced({ hadEdits: Object.keys(edits).length > 0 });
      setEdits({});
      setAsking(null);
      setEditing(null);
      return;
    }
    // Una proposta di cui il server non accetta i campi cambiati (le proposte di prima,
    // `editable` falso); su una modificabile `invalid_edits` è un campo non valido.
    if (err.message === "invalid: edits" && view.editable === false)
      return setError(t("mail.proposal.errorEdits"));
    setError(
      t(err.message === "forbidden" ? "mail.proposal.errorForbidden" : "mail.proposal.error"),
    );
  };

  /** Gli incaricati fuori dal progetto fra le azioni scelte, con le modifiche. */
  const outsidersNow = () => {
    const ids = new Set<string>();
    for (const i of indexes) {
      const a = p.actions[i]!;
      const who = assigneeOf(a.fn, effectiveArgs(a, edits[i]));
      if (typeof who === "string" && isOutside(i, who)) ids.add(who);
    }
    return [...ids].map((personId) => ({
      personId,
      name: people.get(personId)?.name ?? t("mail.someone"),
    }));
  };

  const editsFor = (extra: Edits = {}) => {
    const out: Edits = {};
    for (const i of indexes) {
      const merged = { ...(edits[i] ?? {}), ...(extra[i] ?? {}) };
      if (Object.keys(merged).length > 0) out[i] = merged;
    }
    return out;
  };

  const run = (opts: { extra?: Edits; add?: string[] } = {}) => {
    setError(null);
    // Tutte le aperte = nessun indice: il livello dati agisce sul resto.
    const all = indexes.length === openIdx.length;
    const payload = editsFor(opts.extra);
    const input = {
      ...(all ? {} : { actionIndexes: indexes }),
      ...(Object.keys(payload).length ? { edits: payload } : {}),
      ...(opts.add?.length ? { addOutsiders: opts.add } : {}),
    };
    const adding = opts.add ?? [];
    // Aggiungere qualcuno al progetto è un ingresso come in Members: chiede la
    // riconferma e passa dalla stessa regola, quindi parte subito (niente
    // finestra dell'«Undo» di «Da decidere») e un rifiuto si dice qui.
    if (onDecide && adding.length === 0) {
      setAsking(null);
      onDecide("confirm", () => decideNow.confirm(p.id, input));
      return;
    }
    const names = adding.map((id) => people.get(id)?.name ?? t("mail.someone"));
    void reauth(() => confirm.mutateAsync({ id: p.id, ...input }), {
      action: t("mail.outsider.reauthAction", { names: listWords(names), code }),
    }).then((outcome) => {
      if ("ok" in outcome) {
        const refusal = outcome as UiRefusal;
        if (refusal.error === "reauth_cancelled")
          return void toast.show(t("admin.refusal.reauthCancelled"));
        setError(
          refusal.error === "escalation"
            ? t("mail.outsider.escalation", {
                names: listWords(names),
                code,
                missing: missingWords(refusal.missing),
              })
            : refusalWords(refusal, { name: listWords(names) }),
        );
        return;
      }
      setAsking(null);
      if (adding.length) setAdded(names);
    }, fail);
  };

  const doConfirm = () => {
    if (busy || indexes.length === 0) return;
    const out = outsidersNow();
    if (out.length > 0) {
      setEditing(null);
      setAsking(out);
      return;
    }
    run();
  };
  const leaveUnassigned = () => {
    const extra: Edits = {};
    const ids = new Set(asking?.map((o) => o.personId));
    for (const i of indexes) {
      const a = p.actions[i]!;
      const who = assigneeOf(a.fn, effectiveArgs(a, edits[i]));
      if (typeof who !== "string" || !ids.has(who)) continue;
      extra[i] =
        a.fn === "updateTask"
          ? { patch: { ...((edits[i]?.patch as Args) ?? {}), assigneeId: null } }
          : { assigneeId: null };
    }
    run({ extra });
  };
  const chooseSomeoneElse = () => {
    const ids = new Set(asking?.map((o) => o.personId));
    const index = indexes.find((i) => {
      const a = p.actions[i]!;
      const who = assigneeOf(a.fn, effectiveArgs(a, edits[i]));
      return typeof who === "string" && ids.has(who);
    });
    setAsking(null);
    if (index !== undefined) {
      // La riga da cambiare può essere fra quelle raccolte dietro «+N more».
      setAllActions(true);
      setEditing({ index, focus: "assignee" });
    }
  };
  /**
   * «Già fatta» (1 dic 2026): le azioni scelte, coi campi cambiati, eseguite
   * come la conferma ma create già chiuse. Un incaricato fuori dal progetto
   * non si aggiunge da qui (il server: `invalid_assignee`): lo si dice prima.
   */
  const doAlreadyDone = () => {
    if (busy || indexes.length === 0) return;
    setError(null);
    if (outsidersNow().length > 0) {
      setEditing(null);
      setError(t("mail.proposal.alreadyDoneOutsider", { code }));
      return;
    }
    const all = indexes.length === p.actions.length;
    const payload = editsFor();
    const input = {
      ...(all ? {} : { actionIndexes: indexes }),
      ...(Object.keys(payload).length ? { edits: payload } : {}),
    };
    if (onDecide) {
      setAsking(null);
      onDecide("alreadyDone", () => decideNow.alreadyDone(p.id, input));
      return;
    }
    alreadyDone.mutateAsync({ id: p.id, ...input }).catch(fail);
  };
  const doIgnore = () => {
    setError(null);
    if (onDecide) onDecide("ignore", () => decideNow.ignore(p.id));
    else ignore.mutateAsync(p.id).catch(fail);
  };
  const doHand = () => {
    setError(null);
    if (onDecide) onDecide("hand", () => decideNow.hand(p.id));
    else hand.mutateAsync(p.id).catch(fail);
  };

  function onKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (e.key === "Enter" && hasModKey(e)) {
      e.preventDefault();
      if (decidable) doConfirm();
      else if (handable) doHand();
      return;
    }
    // E apre «Edit» sulla riga col fuoco (mai in un campo).
    if (e.key.toLowerCase() === "e" && !e.metaKey && !e.ctrlKey && !e.altKey && decidable) {
      const target = e.target as HTMLElement;
      if (target.closest("input:not([type=checkbox]), textarea, select")) return;
      const row = target.closest<HTMLElement>("[data-action-row]");
      if (!row) return;
      const index = Number(row.dataset.actionRow);
      if (mailProposalEdits() && view.editable !== false && EDITABLE.has(p.actions[index]!.fn)) {
        e.preventDefault();
        setEditing({ index });
      }
    }
  }

  // I progetti che vedo (l'elenco è già quello), come il server di `reassign`:
  // un full admin vede anche quelli di cui non è membro (4 dic 2026).
  const reassignTargets = (projects ?? []).filter((x) => x.id !== p.projectId);
  // Una «Quale progetto?» non si sposta: si sceglie il progetto.
  const canMove = !choosing && view.canReassign && reassignTargets.length > 0;

  // --- l'esito ----------------------------------------------------------------
  if (!live) {
    return (
      <section
        ref={resolvedRef}
        tabIndex={-1}
        aria-labelledby={headingId}
        data-mail-proposal={p.id}
        data-status={status}
        className="event-enter flex min-w-0 flex-col gap-1.5 rounded-lg border border-rule px-4 py-3 outline-none"
      >
        <h3 id={headingId} className="sr-only">
          {t("mail.proposal.outcomeTitle", { code })}
        </h3>
        {raced && (
          <p className="text-sm text-ink">
            {t(
              `mail.outcome.raced_${status === "ignored" ? "ignored" : status === "handed" ? "handed" : p.closedByMessage ? "closedByMessage" : p.alreadyDone ? "alreadyDone" : "confirmed"}`,
              {
                // R.1414: chi guarda non lo conosce (nome vuoto) → «Someone».
                name: view.decidedBy?.name || t("mail.someone"),
              },
            )}
            {raced.hadEdits && (
              <span className="text-ink-muted"> {t("mail.outcome.editsDropped")}</span>
            )}
          </p>
        )}
        <Outcome view={view} code={code} ability={ability} me={me} added={added} />
        {/* Chiusure automatiche: risolta da una mail del thread, con «Riapri» per i destinatari. */}
        {view.closure && (
          <ItemClosureNote closure={view.closure} code={code} kind="email_proposal" inset={false} />
        )}
        {/* Date e fonti (10 dic 2026): anche sulla card decisa. */}
        <ProposalDates proposal={p} />
        <ProposalSources proposal={p} code={code} />
      </section>
    );
  }

  // --- la scheda da decidere ----------------------------------------------------
  const handedHeader = status === "handed" && p.handedById;
  return (
    <section
      ref={resolvedRef}
      aria-labelledby={headingId}
      data-mail-proposal={p.id}
      data-status={status}
      onKeyDown={onKeyDown}
      className={`${cardClass} gap-3 p-4`}
    >
      <header className="flex min-w-0 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-2">
          {waitsOnMe && <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-ink" />}
          <h3 id={headingId} className="min-w-0 flex-1 text-sm font-semibold text-ink">
            {handedHeader && fromEmailTo
              ? t("mail.proposal.handedHeader", {
                  code,
                  name: people.get(p.handedById!)?.name ?? t("mail.someone"),
                })
              : choosing
                ? t("mail.proposal.choose")
                : t("mail.proposal.proposes", { count: p.actions.length })}
            {!choosing && project && (
              <span className="font-normal text-ink-muted">
                {" "}
                {t("mail.proposal.for")}{" "}
                <span className="num font-semibold tracking-[0.02em] text-ink">{project.code}</span>{" "}
                {project.name}
              </span>
            )}
            <span className="sr-only"> · {t("mail.proposal.waitingOnYou")}</span>
          </h3>
          {(p.excerpt !== "" || canMove) && (
            <MenuButton
              menuLabel={t("mail.proposal.menu")}
              ariaLabel={t("mail.proposal.menu")}
              align="right"
              // Fuori dai contenitori con overflow (la Home, la Posta): 5 dic 2026.
              portal
              className="grid size-7 shrink-0 place-items-center rounded-md text-ink-muted transition-colors duration-[var(--duration-fast)] ease-out hover:bg-ink/6 hover:text-ink aria-expanded:bg-ink/10 compact:size-11"
              label={<MoreGlyph />}
            >
              {(close) => (
                <>
                  {p.excerpt !== "" && (
                    <MenuGroup>
                      <button
                        type="button"
                        role="menuitem"
                        tabIndex={-1}
                        className={itemClass}
                        onClick={() => {
                          setShowRead((v) => !v);
                          close();
                        }}
                      >
                        {showRead ? t("mail.proposal.hideRead") : t("mail.proposal.showRead")}
                      </button>
                    </MenuGroup>
                  )}
                  {canMove && (
                    <MenuGroup label={t("mail.proposal.move")}>
                      {reassignTargets.map((x: Project) => (
                        <button
                          key={x.id}
                          type="button"
                          role="menuitem"
                          tabIndex={-1}
                          className={itemClass}
                          onClick={() => {
                            close();
                            setError(null);
                            reassign.mutateAsync({ id: p.id, projectId: x.id }).catch(fail);
                          }}
                        >
                          <span className="num w-9 shrink-0 text-xs font-semibold">{x.code}</span>
                          <span className="min-w-0 truncate">{x.name}</span>
                        </button>
                      ))}
                    </MenuGroup>
                  )}
                </>
              )}
            </MenuButton>
          )}
        </div>
        {/* «Quale progetto?» non ha azioni che descrivano la mail: lo dice il riassunto (10 dic 2026). */}
        {choosing && p.summary && (
          <p
            data-proposal-summary
            className="text-sm whitespace-pre-line text-ink-muted [overflow-wrap:anywhere]"
          >
            {p.summary}
          </p>
        )}
        <ProposalDates proposal={p} />
        {handedHeader && fromEmailTo && (
          <p className="text-xs text-ink-muted">
            {p.source === "transcript"
              ? t("mail.proposal.fromMeeting")
              : t("mail.proposal.fromEmailTo", { name: fromEmailTo })}
          </p>
        )}
        {handedHeader && !fromEmailTo && (
          <p className="text-xs text-ink-muted">
            {t("mail.outcome.handedBy", {
              name: people.get(p.handedById!)?.name ?? t("mail.someone"),
            })}
          </p>
        )}
        {view.sharedWith.length > 0 && (
          <p className="text-xs text-ink-muted">
            {t("mail.proposal.alsoFor", { names: view.sharedWith.map((x) => x.name).join(", ") })}
          </p>
        )}
        {/* Proposte superate, parte C: un rilascio sembra averla risolta. Solo
            un'indicazione: decidono i bottoni di sempre. */}
        {/* Sulla proposta intera; per alcune azioni lo dice la loro riga (0263). */}
        {seemsDone && seemsDone.actionIndices.length === 0 && (
          <SeemsDone seems={seemsDone} code={code} />
        )}
        {/* Su alcune azioni lo dice la loro riga; da card raccolta quelle righe possono essere nascoste: un segnale qui. */}
        {seemsDone && hiddenSeems > 0 && (
          <p data-seems-done-hidden className="text-xs text-ink-muted">
            {t(
              seemsDone.kind === "mail"
                ? "mail.proposal.seemsDoneMailHidden"
                : "mail.proposal.seemsDoneHidden",
              { count: hiddenSeems },
            )}
          </p>
        )}
      </header>

      {choosing ? (
        <ChooseProject
          view={view}
          chosen={chosen}
          busy={busy}
          onChoose={(projectId) => {
            setChosen(projectId);
            setError(null);
            choose.mutateAsync({ id: p.id, projectId }).catch((e) => {
              setChosen(null);
              // Un server di prima accetta solo i candidati (4 dic 2026): lo si dice qui.
              // Su un candidato `invalid_target` vuol dire altro (permessi persi): l'errore di sempre.
              const candidates =
                (p.actions.find((a) => a.fn === "chooseProject")?.args.projectIds as
                  | string[]
                  | undefined) ?? [];
              if ((e as Error).message === "invalid: target" && !candidates.includes(projectId))
                return setError(t("mail.proposal.errorOtherProject"));
              if ((e as Error).message === "already_in_project")
                return setError(t("mail.proposal.errorAlreadyInProject"));
              fail(e);
            });
          }}
          onNone={doIgnore}
        />
      ) : (
        <ul className="flex min-w-0 flex-col">
          {p.actions.map((action, i) => {
            // Chiusa da sola (0263): sta nella riga compatta sotto, non fra le scelte.
            if (closed.has(i)) return null;
            // Raccolta: la prima azione aperta per intero, le altre dietro «+N more».
            if (!allActions && i !== openIdx[0]) return null;
            const args = effectiveArgs(action, edits[i]);
            const who = assigneeOf(action.fn, args);
            const rowEditing = editing?.index === i;
            return (
              <li
                key={i}
                data-action-row={i}
                className="flex min-h-10 min-w-0 flex-col justify-center gap-2 py-1"
              >
                <div className="flex min-w-0 items-start gap-2.5 text-md text-ink">
                  {decidable && many ? (
                    <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
                      <input
                        type="checkbox"
                        className="peer sr-only"
                        checked={selected[i]}
                        onChange={() => setSelected((s) => s.map((on, j) => (j === i ? !on : on)))}
                      />
                      <span className="mt-[3px] rounded-[3px] outline-offset-2 peer-focus-visible:outline-2 peer-focus-visible:outline-focus">
                        <CheckBox checked={!!selected[i]} />
                      </span>
                      <Phrase
                        action={action}
                        args={args}
                        who={who}
                        ctx={ctx}
                        isOutside={(who) => isOutside(i, who)}
                        edited={!!edits[i]}
                      />
                    </label>
                  ) : (
                    <span
                      tabIndex={decidable ? 0 : undefined}
                      className="min-w-0 flex-1 rounded-sm outline-offset-2"
                    >
                      <Phrase
                        action={action}
                        args={args}
                        who={who}
                        ctx={ctx}
                        isOutside={(who) => isOutside(i, who)}
                        edited={!!edits[i]}
                      />
                    </span>
                  )}
                  {decidable &&
                    mailProposalEdits() &&
                    view.editable !== false &&
                    EDITABLE.has(action.fn) &&
                    !rowEditing && (
                      <button
                        type="button"
                        className={`${quietButton} h-7`}
                        disabled={busy}
                        aria-label={t("mail.proposal.editRow", { n: i + 1 })}
                        title={t("mail.proposal.editShortcut")}
                        onClick={() => {
                          setAsking(null);
                          setEditing({ index: i });
                        }}
                      >
                        {t("mail.proposal.edit")}
                      </button>
                    )}
                </div>
                {seemsDone && seemsDone.actionIndices.includes(i) && (
                  <SeemsDone seems={seemsDone} code={code} />
                )}
                {rowEditing && (
                  <EditRow
                    action={action}
                    args={args}
                    code={code}
                    members={members}
                    people={peopleList ?? []}
                    tasks={taskList ?? []}
                    projectId={p.projectId}
                    focus={editing.focus}
                    onDone={(edit) => {
                      setEdits((all) => ({ ...all, [i]: edit }));
                      setEditing(null);
                    }}
                    onReset={() => {
                      setEdits((all) => {
                        const next = { ...all };
                        delete next[i];
                        return next;
                      });
                      setEditing(null);
                    }}
                    onCancel={() => setEditing(null)}
                  />
                )}
              </li>
            );
          })}
          {hiddenActions > 0 && (
            <li className="flex min-h-8 items-center">
              <button
                type="button"
                aria-expanded={false}
                className="rounded-sm text-sm font-medium text-ink-muted underline decoration-ink/30 underline-offset-2 hover:text-ink"
                onClick={() => setAllActions(true)}
              >
                {t("mail.proposal.moreActions", { count: hiddenActions })}
              </button>
            </li>
          )}
        </ul>
      )}

      {!choosing && autoDone.length > 0 && (
        <p data-auto-done className="text-xs text-ink-muted">
          {autoDoneCodes.length > 0 ? (
            <>
              {t("mail.proposal.autoDone")}
              <Codes codes={autoDoneCodes} />
            </>
          ) : (
            t("mail.proposal.autoDoneCount", { count: autoDone.length })
          )}
        </p>
      )}

      {/* Le fonti: la mail d'origine, quelle che l'hanno cambiata, i rilasci (10 dic 2026). */}
      {/* Anche sulla «Quale progetto?»: in Home è l'unico modo di sapere di quale mail si tratta. */}
      <ProposalSources proposal={p} code={code} />

      {p.excerpt !== "" && (
        <div className="flex flex-col gap-2">
          <button
            type="button"
            aria-expanded={showRead}
            onClick={() => setShowRead((v) => !v)}
            className="self-start rounded-sm text-xs font-medium text-ink-muted underline decoration-ink/30 underline-offset-2 hover:text-ink compact:min-h-11"
          >
            {showRead ? t("mail.proposal.hideRead") : t("mail.proposal.showRead")}
          </button>
          {showRead && (
            <blockquote className="max-h-[200px] overflow-y-auto border-l border-rule-strong pl-3 text-sm whitespace-pre-line text-ink-muted">
              {p.excerpt}
            </blockquote>
          )}
        </div>
      )}

      {handable && (
        <p className="text-sm text-ink-muted">
          {t("mail.proposal.cantConfirm", { ability, code })}
        </p>
      )}

      {asking && (
        <OutsiderPrompt
          outsiders={asking}
          code={code}
          canAdd={mailContributors() && can(viewer, "project.members.manage", p.projectId)}
          busy={busy}
          onAdd={() => run({ add: asking.map((o) => o.personId) })}
          onChoose={chooseSomeoneElse}
          onLeave={leaveUnassigned}
        />
      )}

      {!choosing && !asking && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button type="button" className={secondaryButton} disabled={busy} onClick={doIgnore}>
            {t("mail.proposal.ignore")}
          </button>
          {/* «Già fatta»: la capacità la dice il livello dati (`canAlreadyDone`), mai dedotta. */}
          {decidable && view.canAlreadyDone === true && (
            <button
              type="button"
              className={secondaryButton}
              disabled={busy || indexes.length === 0}
              onClick={doAlreadyDone}
              title={t("mail.proposal.alreadyDoneHint")}
              data-already-done
            >
              {indexes.length === openIdx.length || !many
                ? t("mail.proposal.alreadyDone")
                : t("mail.proposal.alreadyDoneSome", { n: indexes.length, count: openIdx.length })}
            </button>
          )}
          {decidable ? (
            <button
              type="button"
              className={primaryButton}
              disabled={busy || indexes.length === 0}
              onClick={doConfirm}
              aria-keyshortcuts="Meta+Enter"
            >
              {indexes.length === openIdx.length || !many
                ? t("mail.proposal.confirm")
                : t("mail.proposal.confirmSome", { n: indexes.length, count: openIdx.length })}
            </button>
          ) : (
            <button
              type="button"
              className={primaryButton}
              disabled={busy}
              onClick={doHand}
              aria-keyshortcuts="Meta+Enter"
            >
              {t("mail.proposal.hand")}
            </button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-critical">
          {error}
        </p>
      )}
    </section>
  );
}

/** La frase di una riga, con l'incaricato e il segno «not in MKX» (A12) e «Edited». */
function Phrase({
  action,
  args,
  who,
  ctx,
  isOutside,
  edited,
}: {
  action: ProposedAction;
  args: Args;
  who: string | null | undefined;
  ctx: Ctx;
  isOutside: (personId: string) => boolean;
  edited: boolean;
}) {
  const { t } = ctx;
  const showWho = action.fn === "createTask" || (action.fn === "updateTask" && who !== undefined);
  return (
    <span className="min-w-0 [overflow-wrap:anywhere]">
      {phraseOf(action, args, ctx)}
      {showWho && (
        <>
          {" · "}
          {who ? (
            <>
              {ctx.people.get(who)?.name ?? t("mail.someone")}
              {isOutside(who) && (
                <span className="ml-1.5 inline-flex items-center gap-1 align-baseline text-xs text-ink-muted">
                  <PersonPlusGlyph />
                  {t("mail.proposal.notIn", { code: ctx.code })}
                </span>
              )}
            </>
          ) : (
            <span className="text-ink-muted">{t("mail.proposal.unassigned")}</span>
          )}
        </>
      )}
      {action.fn === "createTask" && typeof args.dueDate === "string" && args.dueDate && (
        <>
          {" · "}
          {t("mail.due.futureLong", { date: dayLabel(args.dueDate, ctx.language) })}
        </>
      )}
      {edited && <span className="ml-1.5 text-xs text-ink-muted">{t("mail.proposal.edited")}</span>}
    </span>
  );
}

/**
 * «Sembra fatta»: da un RILASCIO (col link al rilascio) o da una MAIL incerta,
 * anche di un'altra conversazione (0263: l'oggetto, mai il corpo). Solo
 * un'indicazione: decidono i bottoni di sempre.
 */
function SeemsDone({ seems, code }: { seems: MailProposalSeemsDone; code: string | undefined }) {
  const { t } = useTranslation();
  if (seems.kind === "mail") {
    return (
      <p
        data-seems-done={seems.emailMessageId ?? ""}
        data-seems-done-kind="mail"
        className="text-xs text-ink-muted"
      >
        {t("mail.proposal.seemsDoneMail")}
        {/* L'oggetto solo a chi è fra gli indirizzi della mail: agli altri il server non lo manda. */}
        {seems.subject && <span className="font-semibold text-ink"> {seems.subject}</span>}
      </p>
    );
  }
  return (
    <p
      data-seems-done={seems.releaseId ?? ""}
      data-seems-done-kind="release"
      className="text-xs text-ink-muted"
    >
      {t("mail.proposal.seemsDone")}{" "}
      {code && seems.code && featureIntegrated("releases") ? (
        <Link
          to="/p/$code/releases/$release"
          params={{ code, release: seems.code }}
          className="num font-semibold text-ink underline decoration-ink/30 underline-offset-2 hover:decoration-ink"
        >
          {seems.code}
        </Link>
      ) : (
        <span className="num font-semibold text-ink">{seems.code}</span>
      )}
    </p>
  );
}

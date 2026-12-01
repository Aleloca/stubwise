import { memberAddedMandatoryOf } from "../admin/members";
import { splitByVisibility, wouldNotify } from "../alerts/visibility";
import { assignedRecipientOf, bornDone, nextTaskNumber, planRecipientsOf } from "../api-mutations";
import { automationsStartingOn, taskHappening } from "../automations/sources";
import { docsAccess } from "../docs/reads";
import type { NewTaskInput, ProposedAction, Task, TaskPatch } from "../model";
import { followerMandatory } from "../productDocs/follows";
import { productPageById } from "../productDocs/reads";
import { familyOf, state, visibleProjectIds } from "../store";
import { CLAUDE_CATALOG, declaredClassOf, isCatalogFn, reauthOf } from "./catalog";
import type { ActionClass, ClassReason } from "./types";

// La classe calcolata di un'azione di Claude (area 10a, Task 4). Un'azione è
// A solo se NON avvisa altre persone e NON fa partire un'automazione: i soli
// due criteri della regola della conferma (maintainer). Si calcola sui dati
// di adesso, con le stesse regole delle scritture — i destinatari delle
// notifiche dirette da `api-mutations.ts`, gli avvisi del catalogo da
// `wouldNotify`, le automazioni da `automationsStartingOn` — così la scheda
// dice ciò che succede davvero. Una classe sale, mai scende sotto quella
// dichiarata (`declaredClassOf`). La pagina e il motore di intenti la
// leggono, non la deducono.

// I tipi stanno nella foglia (`types.ts`): li leggono anche `model.ts` (la
// proposta porta `cls`/`reasons`) e il motore di intenti (`ctx.classify`).
export type { ActionClass, ClassReason } from "./types";

type Action = Pick<ProposedAction, "fn" | "args">;

const RANK = { A: 0, B: 1, C: 2 } as const;
const higher = (a: ActionClass["cls"], b: ActionClass["cls"]) => (RANK[a] >= RANK[b] ? a : b);

/**
 * I motivi in ordine di scheda (notifies, automation, irreversible, reauth),
 * con una riga sola per «Notifies» e una per progetto delle automazioni.
 */
function normalize(reasons: readonly ClassReason[]): ClassReason[] {
  const people = new Set<string>();
  let more = false;
  // I progetti delle persone non nominate: con uno solo la scheda lo dice.
  const moreIn = new Set<string | undefined>();
  // Una riga per progetto ed evento («…when a task is created / closed»).
  const automations = new Map<string, Extract<ClassReason, { kind: "automation" }>>();
  let irreversible = false;
  let startsWork = false;
  let reauth = false;
  for (const r of reasons) {
    if (r.kind === "notifies") {
      for (const id of r.personIds) people.add(id);
      more ||= r.more;
      if (r.more) moreIn.add(r.projectId);
    } else if (r.kind === "automation") {
      const key = `${r.projectId}|${r.event ?? ""}`;
      if (!automations.has(key)) automations.set(key, r);
    } else if (r.kind === "irreversible") irreversible = true;
    else if (r.kind === "startsWork") startsWork = true;
    else reauth = true;
  }
  const [only] = moreIn.size === 1 ? [...moreIn] : [];
  return [
    ...(people.size > 0 || more
      ? [
          {
            kind: "notifies" as const,
            personIds: [...people].sort(),
            more,
            ...(only ? { projectId: only } : {}),
          },
        ]
      : []),
    ...automations.values(),
    ...(irreversible ? [{ kind: "irreversible" as const }] : []),
    ...(startsWork ? [{ kind: "startsWork" as const }] : []),
    ...(reauth ? [{ kind: "reauth" as const }] : []),
  ];
}

/** Chi riceverebbe le notifiche dirette, diviso per visibilità come `wouldNotify`. */
const notifiesOf = (me: string, personIds: (string | null)[], projectId: string): ClassReason => ({
  kind: "notifies",
  ...splitByVisibility(
    me,
    personIds.filter((id): id is string => id !== null),
  ),
  projectId,
});

/** Un'automazione attiva partirebbe per l'evento della task? */
function automationOf(
  event: "task_created" | "task_closed",
  task: Pick<Task, "code" | "title" | "projectId" | "assigneeId" | "statusId">,
): ClassReason[] {
  return automationsStartingOn(taskHappening(event, task)).length > 0
    ? [{ kind: "automation", projectId: task.projectId, event }]
    : [];
}

/** La task dell'azione, se chi chiede la vede: di una che non vede non si dice niente (R-G5). */
function visibleTask(me: string, id: unknown): Task | null {
  const task = typeof id === "string" ? state.tasksById.get(id) : undefined;
  return task && visibleProjectIds(me).has(task.projectId) ? task : null;
}

/** I motivi che vengono dai dati di adesso: solo avvisi e automazioni. */
function dataReasons(me: string, action: Action): ClassReason[] {
  const { args } = action;
  switch (action.fn) {
    case "createTask": {
      const input = args as Partial<NewTaskInput>;
      const projectId = input.projectId;
      const project = projectId ? state.projectsById.get(projectId) : undefined;
      if (!project || !visibleProjectIds(me).has(project.id)) return [];
      const assigneeId = input.assigneeId ?? null;
      // Lo stato in cui nascerebbe: quello dato, o il primo «da fare» (`checkNewTask`).
      const statusId =
        input.statusId ??
        state.statuses
          .filter((s) => s.projectId === project.id && s.family === "todo")
          .sort((a, b) => a.order - b.order)[0]?.id ??
        "";
      // Nata in uno stato «closed», nasce fatta (0256): né «Nuova task» né
      // `task_created`, come `createTaskAs`; resta solo `task.assigned`.
      const assigned = notifiesOf(me, [assignedRecipientOf(me, assigneeId)], project.id);
      if (bornDone({ statusId })) return [assigned];
      return [
        // La notifica diretta `task.assigned` (decisione del maintainer, 2 nov 2026).
        assigned,
        {
          kind: "notifies",
          ...wouldNotify(me, { kind: "task.created", projectId: project.id }),
          projectId: project.id,
        },
        ...automationOf("task_created", {
          code: `${project.code}-${nextTaskNumber(project.id)}`,
          title: String(input.title ?? "").trim(),
          projectId: project.id,
          assigneeId,
          statusId,
        }),
      ];
    }
    case "updateTask": {
      const task = visibleTask(me, args.id);
      if (!task) return [];
      const patch = (args.patch ?? {}) as TaskPatch;
      const reasons: ClassReason[] = [];
      if (patch.assigneeId !== undefined && patch.assigneeId !== task.assigneeId)
        reasons.push(notifiesOf(me, [assignedRecipientOf(me, patch.assigneeId)], task.projectId));
      const next = patch.statusId ? state.statusById.get(patch.statusId) : undefined;
      if (next?.family === "closed" && familyOf(task) !== "closed") {
        reasons.push(
          ...automationOf("task_closed", {
            ...task,
            ...(patch.title !== undefined ? { title: patch.title } : {}),
            ...(patch.assigneeId !== undefined ? { assigneeId: patch.assigneeId } : {}),
            statusId: next.id,
          }),
        );
      }
      // Di chi è la task non alza la classe: contano solo avvisi e
      // automazioni (ruling (T4), decisione del maintainer).
      return reasons;
    }
    case "planTask": {
      const task = visibleTask(me, args.id);
      const plan = args.plan as { assigneeId: string | null; week: string | null } | undefined;
      if (!task || !plan) return [];
      // Le persone che `planTaskAs` avviserebbe, meno chi chiede (P9).
      const { assigned, planningChanged } = planRecipientsOf(me, task, plan);
      return [notifiesOf(me, [assigned, ...planningChanged], task.projectId)];
    }
    case "addMember": {
      // `member.added` alla persona aggiunta (maintainer, 2 nov 2026, D4) e,
      // per iscrizione, a chi gestisce i membri (D-11 = b, 19 nov 2026): la
      // regola del catalogo, come la scrittura. Di un progetto che chi chiede
      // non vede non si dice niente (R-G5).
      const projectId = args.projectId as string | undefined;
      if (!projectId || !visibleProjectIds(me).has(projectId)) return [];
      const personId = typeof args.personId === "string" ? args.personId : null;
      return [
        {
          kind: "notifies",
          ...wouldNotify(me, {
            kind: "member.added",
            projectId,
            mandatory: personId ? memberAddedMandatoryOf(me, personId) : [],
          }),
        },
      ];
    }
    case "updateProductPage": {
      // 11b (decisione 3): l'aggiornamento chiesto nel riquadro avvisa chi
      // segue la pagina, sempre, e chi ha la riga accesa (area 11, N-1 = a:
      // `product_doc.updated` nel catalogo). Di una pagina che chi
      // chiede non legge non si dice niente (R-G5). La voce è dichiarata B:
      // senza altri destinatari la ragione sparisce, la classe no (P39).
      const page = typeof args.pageId === "string" ? productPageById(args.pageId) : undefined;
      if (!page || docsAccess(me, page.projectId) !== "read") return [];
      return [
        {
          kind: "notifies",
          ...wouldNotify(me, {
            kind: "product_doc.updated",
            projectId: page.projectId,
            mandatory: followerMandatory(page.id),
          }),
        },
      ];
    }
    default:
      return [];
  }
}

/** La classe di un'azione adesso, a nome di `me`, coi motivi da dire nella scheda. */
export function classOf(me: string, action: Action): ActionClass {
  // Fuori dal catalogo non si esegue dal riquadro: mai A.
  if (!isCatalogFn(action.fn)) return { cls: "B", reasons: [] };
  const fn = action.fn;
  // La classe segue la rotta (F7): una parziale è C solo con gli argomenti che la chiedono.
  const reauth = reauthOf(fn, action.args);
  const declared = reauth ? "C" : declaredClassOf(fn);
  const reasons = normalize([
    ...dataReasons(me, action),
    ...(CLAUDE_CATALOG[fn].undoable ? [] : [{ kind: "irreversible" as const }]),
    ...(CLAUDE_CATALOG[fn].startsWork ? [{ kind: "startsWork" as const }] : []),
    ...(reauth ? [{ kind: "reauth" as const }] : []),
  ]);
  return { cls: higher(declared, reasons.length > 0 ? "B" : "A"), reasons };
}

/** La classe di un gruppo: la più alta, coi motivi di tutte. */
export function classOfGroup(me: string, actions: Action[]): ActionClass {
  const each = actions.map((a) => classOf(me, a));
  return {
    cls: each.reduce<ActionClass["cls"]>((cls, c) => higher(cls, c.cls), "A"),
    reasons: normalize(each.flatMap((c) => c.reasons)),
  };
}

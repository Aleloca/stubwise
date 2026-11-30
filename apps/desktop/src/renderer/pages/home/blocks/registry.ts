import type { ComponentType } from "react";
import { useAutomations } from "../../../data/queries";
import type { HomeBlockKind, HomeBlockRef, Viewer } from "../../../data/types";
import { featureIntegrated } from "../../../data/integration";
import { can } from "../../../data/viewing";
import { MyWeekBlock } from "../../week/MyWeekBlock";
import { AutomationsBlock } from "./AutomationsBlock";
import { AutoClosedBlock } from "./AutoClosedBlock";
import { ClaudeForMeBlock } from "./ClaudeForMeBlock";
import { DecideBlock } from "./DecideBlock";
import { FilterBlock } from "./FilterBlock";
import { ImportantMailBlock } from "./ImportantMailBlock";
import { MilestonesBlock } from "./MilestonesBlock";
import { MyTasksBlock } from "./MyTasksBlock";
import { NewRequestsBlock } from "./NewRequestsBlock";
import { ReleasesBlock } from "./ReleasesBlock";
import { StalledBlock } from "./StalledBlock";
import { UpcomingEventsBlock } from "./UpcomingEventsBlock";
import { WaitingCustomersBlock } from "./WaitingCustomersBlock";

export interface BlockDef {
  /** Il titolo del blocco (per `filter`, quello del catalogo: il blocco usa il nome del filtro). */
  titleKey: string;
  component: ComponentType<{ block: HomeBlockRef }>;
  /**
   * Se chi guarda può averlo: un blocco che richiede un permesso non è nel
   * catalogo di chi non ce l'ha. `ctx` porta ciò che dipende dai dati (vedi
   * `useBlockContext`).
   */
  available(viewer: Viewer, ctx?: BlockContext): boolean;
  /**
   * Solo nella MIA Home (review M7): un blocco che legge ciò che è di chi
   * guarda (la sua posta) non ha senso nella Home di un reparto.
   */
  personalOnly?: boolean;
  /** L'area del blocco, se non è dell'area 2: finché non è integrata il blocco è nascosto (`isHiddenBlock`). */
  area?: string;
}

/** Ciò che serve sapere dai dati per decidere se un blocco c'è; `undefined` = ancora in lettura. */
export interface BlockContext {
  /** Chi guarda vede almeno un'automazione (blocco «Automations», [A 25]). */
  seesAutomations?: boolean;
}

/** Il contesto dei blocchi per chi guarda. */
export function useBlockContext(): BlockContext {
  const automations = useAutomations().data;
  return { seesAutomations: automations ? automations.length > 0 : undefined };
}

const always = () => true;

/**
 * Un blocco di un'area (`featureIntegrated(area)`): nella build app, finché
 * l'area non è integrata, non è nel catalogo, non si mostra in nessuna Home e
 * quindi non legge niente (integrazione area 2, fetta 3). Nel prototipo vale
 * solo `available`.
 */
function ofArea(
  area: string,
  available: BlockDef["available"],
): Pick<BlockDef, "available" | "area"> {
  return { area, available: (viewer, ctx) => featureIntegrated(area) && available(viewer, ctx) };
}

/**
 * Un blocco che questa build non mostra perché la sua area non è integrata:
 * l'editor non lo elenca, ma salvando lo rimette al suo posto
 * (`withHiddenBlocks`), così personalizzare dall'app non lo cancella.
 */
export function isHiddenBlock(block: HomeBlockRef): boolean {
  const def = BLOCKS[block.kind] as BlockDef | undefined;
  return !def || (def.area !== undefined && !featureIntegrated(def.area));
}

/**
 * Il catalogo dei blocchi della Home (spec §2), nell'ordine in cui il
 * catalogo li propone. I blocchi delle aree successive (canali, posta,
 * rilasci…) entrano qui con la loro area.
 */
export const BLOCKS: Record<HomeBlockKind, BlockDef> = {
  decide: { titleKey: "home.blocks.decide", component: DecideBlock, available: always },
  myWeek: { titleKey: "home.blocks.myWeek", component: MyWeekBlock, available: always },
  // Posta e Calendario (area 6): per tutti, senza permessi; senza account
  // Google il blocco c'è e lo dice.
  upcomingEvents: {
    titleKey: "home.blocks.upcomingEvents",
    component: UpcomingEventsBlock,
    ...ofArea("calendar", always),
  },
  importantMail: {
    titleKey: "home.blocks.importantMail",
    component: ImportantMailBlock,
    // L'importanza è della F2 dell'area 6: la Posta in lettura (F1) non la dà.
    ...ofArea("mail-importance", always),
  },
  myTasks: { titleKey: "home.blocks.myTasks", component: MyTasksBlock, available: always },
  claudeForMe: {
    titleKey: "home.blocks.claudeForMe",
    component: ClaudeForMeBlock,
    available: always,
  },
  stalledInMyProjects: {
    titleKey: "home.blocks.stalledInMyProjects",
    component: StalledBlock,
    available: always,
  },
  newRequests: {
    titleKey: "home.blocks.newRequests",
    component: NewRequestsBlock,
    // Le richieste si trasformano in task: senza `tickets.create` in almeno un progetto non servono.
    available: (viewer) => can(viewer, "tickets.create"),
  },
  upcomingMilestones: {
    titleKey: "home.blocks.upcomingMilestones",
    component: MilestonesBlock,
    available: always,
  },
  // Le automazioni (area 7): nel catalogo di chi ne vede almeno una, mai
  // nelle Home di default [A 25]. Finché non si sa, un blocco già scelto resta.
  automations: {
    titleKey: "home.blocks.automations",
    component: AutomationsBlock,
    ...ofArea("automations", (_viewer, ctx) => ctx?.seesAutomations !== false),
  },
  // Rilasci (area 8a, shape releases.md [R 22]): nel catalogo di chi può
  // rilasciare in almeno un progetto; nella Home non personalizzata di quelle
  // persone ci entra da sé (`resolveHome`, `extras`).
  releases: {
    titleKey: "home.blocks.releases",
    component: ReleasesBlock,
    ...ofArea("releases", (viewer) => can(viewer, "release.merge")),
  },
  // Clienti in attesa (area 8, piano di 72, [A 17]): dalla posta delle MIE
  // caselle (W-3 = a, W-4 = b), non più Support; nel catalogo di tutti, mai
  // nelle Home di default. Nell'app finché la rotta non è cablata, spento.
  waitingCustomers: {
    titleKey: "home.blocks.waitingCustomers",
    component: WaitingCustomersBlock,
    ...ofArea("mail-waiting", always),
    personalOnly: true,
  },
  // Chiusure automatiche (30 nov 2026, design §5): le voci chiuse da sole negli
  // ultimi 7 giorni, con «Riapri». Nel catalogo di tutti; l'avviso arriva anche
  // come notifica `closure.applied`.
  autoClosed: { titleKey: "home.blocks.autoClosed", component: AutoClosedBlock, available: always },
  filter: { titleKey: "home.blocks.filter", component: FilterBlock, available: always },
};

/** I tipi del catalogo «Add block» (i filtri si scelgono a parte, uno per uno). */
export const CATALOG_KINDS = (Object.keys(BLOCKS) as HomeBlockKind[]).filter((k) => k !== "filter");

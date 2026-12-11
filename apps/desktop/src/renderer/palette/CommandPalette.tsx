import { useCompact } from "../layout/compact";
import { isIntegrated } from "../data/integration";
import { useRouter, useRouterState } from "@tanstack/react-router";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import {
  useAutomationSearch,
  useReleaseSearch,
  useServer,
  useServerSearch,
  useSupportSearch,
  useChatChannels,
  useChatSearch,
  useDocSearch,
  useDocSpaces,
  useRecentResults,
  useRecentResultWrites,
  useProductSearch,
  useProductSpace,
  useDriveSearch,
  useMailSearch,
  usePeople,
  useProjects,
  useReachChatMessage,
  useSavedFilters,
  useSearch,
  useVaultEntry,
  useVaultStatus,
} from "../data/queries";
import { rowLabel } from "../pages/chat/ChatPage";
import { Highlighted } from "../pages/chat/ChatSearch";
import { fold, MIN_QUERY, plainText, searchWords } from "../pages/chat/search";
import { formatDate } from "../notifications/time";
import { useToast } from "../tasks-ui/Toast";
import type { RecentResultType, RememberResultInput } from "../data/searchHistoryModel";
import type { SearchResult } from "../data/types";
import { VIEW_AS_PERSONAS } from "@backend/viewer";
import { useViewer } from "../data/viewing";
import { DeptLegend, DeptStrip, useDepartmentName } from "../layout/DeptStrip";
import { SearchIcon } from "../layout/icons";
import { useRestoreFocus } from "../layout/useRestoreFocus";
import { fileStateLine } from "../pages/drive/DriveSearch";
import { useOpenDriveFile } from "../pages/drive/openFile";
import { ExternalGlyph, GoogleDriveGlyph } from "../pages/drive/glyphs";
import { openLinkFolder } from "../pages/drive/LinkFolderDialog";
import { openNewAutomation } from "../pages/automations/NewAutomationHost";
import { openGoogleOutsideFile } from "../pages/drive/WhichProjectDialog";
import { PALETTE_EVENT, type PaletteEventDetail } from "../layout/useShortcuts";
import { openClaudePanel } from "../layout/claudePanel/panelEvents";
import { runVaultCommand } from "../pages/vault/VaultCommandHost";
import { shortcutLabel } from "../platform/platform";
import { useTheme } from "../theme/ThemeProvider";
import { canSeeAdminSection } from "../data/adminSections";
import { ACTIONS, askPersonaChange, type AccessAction } from "../data/queries";
import {
  matchCommands,
  matchWhoCanActions,
  whoCanRest,
  type Command,
  type CommandContext,
} from "./commands";
import { useDebounced } from "../lib/useDebounced";

/** Quanti risultati per gruppo: la palette si scorre a colpo d'occhio, non si sfoglia. */
export const GROUP_LIMIT = 5;
/** Attesa dopo l'ultimo tasto prima di cercare. */
export const SEARCH_DEBOUNCE_MS = 120;
/** I gruppi di oggetti che, trovati, partono selezionati prima dei comandi (R-H4). */
const PRESELECT_GROUPS = [
  "whoCan",
  "projects",
  "tasks",
  "requests",
  "pages",
  "productPages",
  "people",
] as const;

type Step = "root" | "viewAs" | "filters" | "channels";
type GroupId =
  | "recent"
  | "whoCan"
  | "projects"
  | "tasks"
  | "requests"
  | "pages"
  | "productPages"
  | "files"
  | "mail"
  | "people"
  | "workspaces"
  | "automations"
  | "releases"
  | "support"
  | "servers"
  | "actions"
  | "viewAs"
  | "filters"
  | "channels"
  | "messages"
  | "more";

interface Item {
  key: string;
  /** Un risultato aperto di recente (gruppo «Recent», a query vuota): si può togliere. */
  recent?: { type: RecentResultType; entityId: string; title: string };
  /** Aprire questa riga la ricorda fra i recenti (shape `search-history.md`). */
  remember?: RememberResultInput;
  code?: string;
  label: string;
  /** Reparto, solo per le task: la striscia a sinistra della riga. */
  departmentId?: string;
  /** Testo secondario, in tono minore accanto all'etichetta. */
  detail?: string;
  shortcut?: string;
  current?: boolean;
  /** Riga di ricerca (progetto, task, persona): può essere di una query vecchia. */
  fromSearch?: boolean;
  /** «Ask Claude: “…”»: c'è per ogni testo, quindi non conta come risultato trovato. */
  fallback?: boolean;
  /** Un messaggio della Chat: chi, dove e quando sopra, il testo con le parole trovate sotto. */
  message?: { meta: string; text: string; words: string[] };
  /**
   * Un'email (gruppo «Mail»): la stessa riga di un messaggio della Chat —
   * mittente e data sopra, oggetto e frammento con le parole trovate sotto.
   */
  mail?: boolean;
  /** Una pagina dei Docs: codice · titolo · progetto sopra, il passaggio trovato sotto. */
  page?: {
    code: string;
    title: string;
    /** Con l'ambito il percorso nello spazio; senza, il codice del progetto. */
    path: string | null;
    project: string | null;
    passage: string;
    words: string[];
  };
  /**
   * Un file del Drive: codice · nome · progetto (↗ se Google) sopra, il
   * passaggio trovato (o il riassunto) sotto. Senza codice: un file del
   * proprio Google Drive non ancora in un progetto.
   */
  file?: {
    code: string | null;
    name: string;
    project: string | null;
    google: boolean;
    line: string;
    words: string[];
  };
  select(): void;
  /** ⌥Enter: il dettaglio senza aprire (un file del Drive: non conta). */
  details?: () => void;
}

interface Group {
  id: GroupId;
  items: Item[];
}

const KIND_GROUP: Record<SearchResult["kind"], GroupId> = {
  project: "projects",
  task: "tasks",
  request: "requests",
  person: "people",
  workspace: "workspaces",
};

const EnterIcon = () => (
  <svg
    viewBox="0 0 16 16"
    width={14}
    height={14}
    fill="none"
    stroke="currentColor"
    strokeWidth={1.4}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
    className="shrink-0"
  >
    <path d="M12.5 3.5v4.5a1.5 1.5 0 0 1-1.5 1.5H3.5" />
    <path d="m6 7-2.5 2.5L6 12" />
  </svg>
);

function Kbd({ children }: { children: string }) {
  return (
    <kbd className="num min-w-6 rounded border border-rule-strong px-2 text-center font-sans text-xs text-ink-muted">
      {children}
    </kbd>
  );
}

/**
 * La palette ⌘K: cerca progetti, task e persone, salta a una route, esegue
 * un'azione. Si apre con l'evento `stubwise:palette` (bottone del binario e
 * scorciatoia, già in `useShortcuts`): qui nessun secondo listener del tasto.
 * È un dialog modale con combobox + listbox (`aria-activedescendant`): il
 * fuoco resta sempre nel campo, e alla chiusura torna dov'era.
 */
export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const remember = useRestoreFocus(open);

  useEffect(() => {
    function onPalette(e: Event) {
      // `detail.mode === "open"` (menu dell'app) apre sempre; senza, alterna.
      const explicitOpen =
        (e as CustomEvent<PaletteEventDetail | undefined>).detail?.mode === "open";
      setOpen((wasOpen) => {
        if (!wasOpen) remember();
        return explicitOpen ? true : !wasOpen;
      });
    }
    window.addEventListener(PALETTE_EVENT, onPalette);
    return () => window.removeEventListener(PALETTE_EVENT, onPalette);
  }, [remember]);

  const close = useCallback(() => {
    setOpen(false);
  }, []);

  if (!open) return null;
  return createPortal(<PaletteDialog onClose={close} />, document.body);
}

function PaletteDialog({ onClose }: { onClose: () => void }) {
  const compact = useCompact();
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { viewer, setPersona } = useViewer();
  // Anche per caricare i reparti subito, prima dei risultati con le strisce.
  const departmentName = useDepartmentName();
  const { setPreference } = useTheme();
  const [step, setStep] = useState<Step>("root");
  const [query, setQuery] = useState("");
  // `null`: nessuno si è ancora mosso (vale la riga preferita, vedi sotto).
  const [active, setActive] = useState<number | null>(null);
  const debounced = useDebounced(query, SEARCH_DEBOUNCE_MS);
  const searching = step === "root" && debounced.trim().length > 0;
  const search = useSearch(step === "root" ? debounced : "");
  // I messaggi della Chat (da 2 caratteri): la stessa ricerca della pagina dei risultati.
  const chatQuery = step === "root" ? debounced.trim() : "";
  const chatSearching = chatQuery.length >= MIN_QUERY;
  const chatSearch = useChatSearch(chatQuery);
  // La posta (da 2 caratteri): solo i messaggi che chi guarda vede (`searchMail`).
  const mailSearch = useMailSearch(chatQuery, chatSearching);
  // Le automazioni e le esecuzioni che vedo (da 2 caratteri, R-G5 nel livello dati).
  const automationSearch = useAutomationSearch(chatQuery, chatSearching);
  // I rilasci che vedo, per codice («AUD-V3») o titolo (area 8a, R-G5 nel livello dati).
  const releaseSearch = useReleaseSearch(chatQuery, chatSearching);
  // Le conversazioni di Support che vedo, per codice («ACQ-S2») o cliente (area 8a, R-G5).
  const supportSearch = useSupportSearch(chatQuery, chatSearching);
  // I server che vedo, per codice («SRV-1»), nome o hostname (area 8b, R-G5; gli orfani col monitor, R-L7).
  const serverSearch = useServerSearch(chatQuery, chatSearching);
  const reachMessage = useReachChatMessage();
  const toast = useToast();
  const savedFilters = useSavedFilters();
  // I canali si leggono per «Go to channel…» e, da 2 caratteri, per il gruppo «Channels».
  const channels = useChatChannels(
    { scope: "all" },
    { enabled: step === "channels" || chatSearching },
  );
  const projectList = useProjects().data;
  const people = usePeople().data;
  const input = useRef<HTMLInputElement>(null);
  const baseId = useId();
  const listboxId = `${baseId}-listbox`;
  const optionId = (key: string) => `${baseId}-opt-${key}`;

  useEffect(() => {
    input.current?.focus();
  }, []);

  const projectCode = /^\/p\/([^/]+)/.exec(pathname)?.[1]?.toUpperCase();

  // Dentro uno spazio dei Docs (`/p/<CODE>/docs/<repo>/…`) la ricerca parte
  // con l'ambito «In <repo> docs»: solo le pagine di quello spazio. Tab
  // allarga a «Everywhere» (le pagine stanno con gli altri oggetti) e torna.
  const docsRepo = /^\/p\/[^/]+\/docs\/([^/]+)/.exec(pathname)?.[1];
  // Il server aperto (`/p/ACQ/servers/SRV-1`): «Link SSH access to SRV-1».
  const serverCode = /^\/p\/[^/]+\/servers\/(SRV-\d+)/i.exec(pathname)?.[1]?.toUpperCase();
  // Il suo accesso SSH: «Link SSH access» solo se non è già verificato.
  const serverAccessState = useServer(serverCode).data?.access.state;
  // La cassaforte (lotto 10): i suoi comandi dipendono dallo stato della barra.
  const vaultStatus = useVaultStatus().data;
  const vaultEntry = useVaultEntry().data;
  const docsRepoName = docsRepo ? decodeURIComponent(docsRepo) : null;
  const scopeProject = projectList?.find((p) => p.code === projectCode);
  const scopeSpaces = useDocSpaces(scopeProject?.id ?? "", {
    enabled: !!docsRepoName && !!scopeProject,
  });
  // Lo spazio c'è solo se chi guarda lo legge: un repository che non esiste,
  // Docs senza `docs.view` o spazi ancora in lettura → ricerca senza ambito.
  const scopeSpace = scopeSpaces.data?.find((s) => s.name === docsRepoName) ?? null;
  const scopeRepo = scopeSpace?.name ?? null;
  // Dentro lo spazio Prodotto (`/p/<CODE>/docs/product…`, area 11a) l'ambito
  // è «In Product»: solo le pagine di prodotto. C'è solo se chi guarda legge
  // lo spazio (`getProductSpace` dà `null` o `forbidden` altrimenti).
  const inProduct = docsRepoName === "product" && !!scopeProject;
  const productSpace = useProductSpace(scopeProject?.id ?? "", { enabled: inProduct });
  const scopeProduct = inProduct && !!productSpace.data;
  const hasScope = !!scopeRepo || scopeProduct;
  const [widened, setWidened] = useState(false);
  const scoped = step === "root" && !!scopeSpace && !widened;
  const productScoped = step === "root" && scopeProduct && !widened;
  // Con l'ambito si cerca da un carattere; senza, le pagine arrivano da due (come i messaggi).
  const trimmed = step === "root" ? debounced.trim() : "";
  const pagesQuery = !productScoped && (scoped || trimmed.length >= MIN_QUERY) ? trimmed : "";
  const pageSearch = useDocSearch(
    pagesQuery,
    scoped && scopeSpace ? scopeSpace.repositoryId : null,
  );
  // I risultati aperti di recente (shape `search-history.md`): a query vuota,
  // in testa; nello spazio Docs, quelli di quello spazio; mai nel Prodotto.
  const showRecent = step === "root" && query.trim() === "" && !productScoped;
  const recents = useRecentResults(scoped && scopeSpace ? scopeSpace.repositoryId : null, showRecent);
  const recentWrites = useRecentResultWrites();
  const forgetRecent = (r: { type: RecentResultType; entityId: string }) =>
    recentWrites.forget.mutate(r, { onError: () => toast.error(t("palette.recent.removeFailed")) });
  const clearRecent = () =>
    recentWrites.clear.mutate(undefined, { onError: () => toast.error(t("palette.recent.removeFailed")) });
  // Le pagine di prodotto: con l'ambito del Prodotto da un carattere, senza
  // ambito da due accanto alle altre pagine; mai dentro lo spazio di un repository.
  const productQuery = productScoped || (!scoped && trimmed.length >= MIN_QUERY) ? trimmed : "";
  const productSearch = useProductSearch(
    productQuery,
    productScoped && scopeProject ? scopeProject.id : null,
  );
  // I file del Drive (da 2 caratteri, mai con l'ambito di uno spazio Docs):
  // la stessa ricerca del campo del Drive. Mostrarli non conta un'apertura.
  const filesQuery = !scoped && !productScoped && trimmed.length >= MIN_QUERY ? trimmed : "";
  const fileSearch = useDriveSearch(filesQuery, undefined, !!filesQuery);
  const openDriveFile = useOpenDriveFile();

  const groups = useMemo<Group[]>(() => {
    if (step === "viewAs") {
      const needle = query.trim().toLowerCase();
      const items = VIEW_AS_PERSONAS.filter((p) =>
        `${p.name} ${t(p.descriptionKey)}`.toLowerCase().includes(needle),
      ).map((p): Item => {
        return {
          key: `persona-${p.personId}`,
          label: p.name,
          detail: t(p.descriptionKey),
          current: p.personId === viewer.personId,
          select: () => {
            // Prima si chiude la palette: un editor con modifiche non salvate
            // può chiedere con un dialogo (product-editor.md §3.12).
            onClose();
            askPersonaChange(() => setPersona(p.personId));
          },
        };
      });
      return [{ id: "viewAs", items }];
    }

    if (step === "filters") {
      const needle = query.trim().toLowerCase();
      const items = (savedFilters.data ?? [])
        .filter((f) => f.name.toLowerCase().includes(needle))
        .map(
          (f): Item => ({
            key: `filter-${f.id}`,
            label: f.name,
            select: () => {
              router.history.push(`/filters/${f.id}`);
              onClose();
            },
          }),
        );
      return [{ id: "filters", items }];
    }

    if (step === "channels") {
      const needle = query.trim().toLowerCase();
      // I canali in cui si è (non archiviati) e i messaggi diretti, come nella colonna.
      const items = (channels.data ?? [])
        .filter((c) => c.isMember && !c.archived)
        .map((c) => ({ c, name: rowLabel(c, viewer.personId, projectList, people) }))
        .filter(({ name }) => name.label.toLowerCase().includes(needle))
        .sort(
          (a, b) =>
            Number(a.c.kind === "dm") - Number(b.c.kind === "dm") ||
            a.name.label.localeCompare(b.name.label),
        )
        .slice(0, 50)
        .map(
          ({ c, name }): Item => ({
            key: `channel-${c.id}`,
            ...(c.kind === "project" && name.code ? { code: name.code } : {}),
            label: c.kind === "project" ? c.name : name.label,
            ...(c.mentions > 0 ? { detail: t("chat.column.mentions", { count: c.mentions }) } : {}),
            select: () => {
              router.history.push(`/chat/${c.id}`);
              onClose();
            },
          }),
        );
      return [{ id: "channels", items }];
    }

    const ctx: CommandContext = {
      navigate: (path) => router.history.push(path),
      setTheme: setPreference,
      setPersona,
      projectCode,
      serverCode,
      pathname,
      openViewAs: () => {
        setStep("viewAs");
        setQuery("");
        setActive(null);
      },
      openFilters: () => {
        setStep("filters");
        setQuery("");
        setActive(null);
      },
      openChannels: () => {
        setStep("channels");
        setQuery("");
        setActive(null);
      },
      openLinkFolder,
      openNewAutomation,
      openClaudePanel,
      vaultCommand: runVaultCommand,
    };
    // Il testo arriva al comando solo quando l'etichetta lo cita: «ask
    // claude» scritto per trovare il comando non è la domanda.
    const run = (cmd: Command, quoted?: string) => () => {
      cmd.run(quoted === undefined ? ctx : { ...ctx, query: quoted });
      if (!cmd.keepsOpen) onClose();
    };

    const byGroup: Record<GroupId, Item[]> = {
      recent: [],
      whoCan: [],
      projects: [],
      tasks: [],
      requests: [],
      pages: [],
      productPages: [],
      files: [],
      mail: [],
      people: [],
      workspaces: [],
      automations: [],
      releases: [],
      support: [],
      servers: [],
      actions: [],
      viewAs: [],
      filters: [],
      channels: [],
      messages: [],
      more: [],
    };
    // «Who can …» / «Chi può …» (area 9a, shape admin-audit.md): le azioni del
    // catalogo che corrispondono al resto, nel progetto corrente se c'è;
    // Invio apre «Who can?» con la domanda scritta. Senza progetto, «…in a
    // project» apre la pagina col menu dei progetti aperto.
    const whoCan = whoCanRest(query);
    if (
      whoCan !== null &&
      canSeeAdminSection(viewer, "who-can") &&
      isIntegrated({ kind: "admin", name: "who-can" })
    ) {
      const what = (a: AccessAction) => t(`permissions.${a.permission}.label`);
      byGroup.whoCan = matchWhoCanActions(whoCan, ACTIONS, (a) => [t(a.labelKey), what(a)]).map(
        (a): Item => {
          const inProject = a.scope === "project";
          const label = !inProject
            ? t("palette.commands.whoCanInstance", { what: what(a) })
            : projectCode
              ? t("palette.commands.whoCanIn", { what: what(a), code: projectCode })
              : t("palette.commands.whoCanAnywhere", { what: what(a) });
          return {
            key: `who-can-${a.id}`,
            label,
            select: () => {
              const project = inProject && projectCode ? `&project=${projectCode}` : "";
              router.history.push(`/admin/who-can?view=who&action=${a.id}${project}`);
              onClose();
            },
          };
        },
      );
    }
    // Le pagine dei Docs: codice · titolo (· progetto, senza ambito) e il passaggio.
    if (pagesQuery) {
      const words = searchWords(pagesQuery);
      byGroup.pages = (pageSearch.data ?? []).slice(0, GROUP_LIMIT).map(
        (hit): Item => ({
          key: `page-${hit.page.id}`,
          code: hit.page.code,
          label: `${hit.page.code} ${hit.page.title}`,
          page: {
            code: hit.page.code,
            title: hit.page.title,
            path: scoped && hit.page.path ? hit.page.path : null,
            project: scoped ? null : hit.projectCode,
            passage: hit.passage,
            words,
          },
          fromSearch: true,
          remember: {
            type: "doc",
            entityId: `${hit.page.repositoryId}:${hit.page.slug}`,
            code: hit.page.code,
            title: hit.page.title,
            route: `#/p/${hit.projectCode}/docs/${hit.repositoryName}/${hit.page.slug}`,
            repositoryId: hit.page.repositoryId,
          },
          select: () => {
            router.history.push(
              `/p/${hit.projectCode}/docs/${hit.repositoryName}/${hit.page.slug}`,
            );
            onClose();
          },
        }),
      );
    }
    if (showRecent)
      byGroup.recent = (recents.data ?? []).slice(0, GROUP_LIMIT).map(
        (r): Item => ({
          key: `recent-${r.type}-${r.entityId}`,
          code: r.code ?? undefined,
          label: r.title,
          recent: { type: r.type, entityId: r.entityId, title: r.title },
          // Riaprirla la riporta in cima.
          remember: { type: r.type, entityId: r.entityId, code: r.code, title: r.title, route: r.route, repositoryId: r.repositoryId },
          select: () => {
            router.history.push(r.route.replace(/^#/, ""));
            onClose();
          },
        }),
      );
    if (scoped)
      return (["recent", "pages"] as const)
        .map((id) => ({ id, items: byGroup[id] }))
        .filter((g) => g.items.length > 0);
    // Le pagine di prodotto: codice · titolo (· «ACQ · Product», senza ambito) e il passaggio.
    if (productQuery) {
      const words = searchWords(productQuery);
      byGroup.productPages = (productSearch.data ?? []).slice(0, GROUP_LIMIT).map(
        (hit): Item => ({
          key: `product-${hit.page.id}`,
          code: hit.page.code,
          label: `${hit.page.code} ${hit.page.title}`,
          page: {
            code: hit.page.code,
            title: hit.page.title,
            path: null,
            project: productScoped
              ? null
              : t("docs.space.productDetail", { code: hit.projectCode }),
            passage: hit.passage,
            words,
          },
          fromSearch: true,
          select: () => {
            router.history.push(`/p/${hit.projectCode}/docs/product/${hit.page.code}`);
            onClose();
          },
        }),
      );
    }
    if (productScoped) {
      return byGroup.productPages.length > 0
        ? [{ id: "productPages", items: byGroup.productPages }]
        : [];
    }
    // I file del Drive: al più 5 righe, quelli fuori dai progetti per ultimi.
    if (filesQuery) {
      const words = searchWords(filesQuery);
      const found = fileSearch.data ?? { files: [], outside: [] };
      const outsideRows = Math.min(
        found.outside.length,
        found.files.length >= GROUP_LIMIT - 1 ? 1 : GROUP_LIMIT - found.files.length,
      );
      const fileRows = found.files
        .slice(0, GROUP_LIMIT - outsideRows)
        .map(({ file, passage }): Item => {
          const detailsPath = `/p/${file.projectCode}/drive?file=${file.code}`;
          return {
            key: `file-${file.id}`,
            code: file.code,
            label: `${file.code} ${file.name}`,
            file: {
              code: file.code,
              name: file.name,
              project: file.projectCode,
              google: file.source === "google",
              line:
                fileStateLine(file, t) ??
                passage ??
                file.summary?.replace(/\s+/g, " ").trim() ??
                "",
              words,
            },
            fromSearch: true,
            // Enter apre il file (e conta): su Google, l'anteprima, o il dettaglio
            // se non ne ha. Si decide sul file riletto, non sulla riga della
            // ricerca: sparito o diventato non disponibile nel frattempo, l'avviso.
            select: () => {
              onClose();
              openDriveFile(file.id);
            },
            details: () => {
              onClose();
              router.history.push(detailsPath);
            },
          };
        });
      const outsideItems = found.outside.slice(0, outsideRows).map(
        (o): Item => ({
          key: `file-outside-${o.googleFileId}`,
          label: `${o.name}, ${t("palette.notInProject")}`,
          file: {
            code: null,
            name: o.name,
            project: null,
            google: true,
            line: o.passage ?? o.summary,
            words,
          },
          fromSearch: true,
          select: () => {
            onClose();
            openGoogleOutsideFile({ googleFileId: o.googleFileId, name: o.name, url: o.url });
          },
        }),
      );
      byGroup.files = [...fileRows, ...outsideItems];
      byGroup.more.push({
        key: "files-all",
        label: t("palette.searchAllFiles", { query: filesQuery }),
        fallback: true,
        select: () => {
          router.history.push(`/drive?q=${encodeURIComponent(filesQuery)}`);
          onClose();
        },
      });
    }
    // La posta (shape mail.md §6): al più 5 email che chi guarda vede, dalla
    // più recente; una riga apre la conversazione. «Search all mail for “…”»
    // va in More con le altre righe che citano il testo.
    if (chatSearching) {
      const words = searchWords(chatQuery);
      byGroup.mail = (mailSearch.data ?? []).slice(0, GROUP_LIMIT).map((hit): Item => {
        const meta = t("palette.mailMeta", {
          name: hit.from.name || hit.from.email,
          date: formatDate(hit.at, i18n.language),
        });
        const text = hit.snippet ? `${hit.subject} — ${hit.snippet}` : hit.subject;
        return {
          key: `mail-${hit.id}`,
          label: `${meta}: ${hit.subject}`,
          message: { meta, text, words },
          mail: true,
          fromSearch: true,
          select: () => {
            router.history.push(`/mail/${hit.threadId}`);
            onClose();
          },
        };
      });
      byGroup.more.push({
        key: "mail-all",
        label: t("palette.searchAllMail", { query: chatQuery }),
        fallback: true,
        select: () => {
          router.history.push(`/mail?q=${encodeURIComponent(chatQuery)}`);
          onClose();
        },
      });
    }
    if (searching) {
      for (const r of search.data ?? []) {
        const list = byGroup[KIND_GROUP[r.kind]];
        if (list.length >= GROUP_LIMIT) continue;
        list.push({
          key: `${r.kind}-${r.id}`,
          code: r.code,
          label: r.label,
          departmentId: r.departmentId,
          ...(r.detail
            ? {
                detail:
                  r.kind === "workspace"
                    ? t("palette.workspaceProjects", { count: Number(r.detail) })
                    : r.detail,
              }
            : {}),
          fromSearch: true,
          // Task e progetti si ricordano (i tipi del server); richieste e persone no.
          ...(r.kind === "task" || r.kind === "project"
            ? {
                remember: {
                  type: r.kind === "task" ? ("ticket" as const) : ("project" as const),
                  entityId: r.id,
                  code: r.code ?? null,
                  title: r.label,
                  route: r.route,
                  repositoryId: null,
                },
              }
            : {}),
          select: () => {
            router.history.push(r.route.replace(/^#/, ""));
            onClose();
          },
        });
      }
    }
    // Le automazioni (shape automations.md §6): codice · nome · stato in parola;
    // le esecuzioni per codice («AUD-A1 #12») o titolo.
    if (chatSearching) {
      byGroup.automations = (automationSearch.data ?? []).slice(0, GROUP_LIMIT).map(
        (r): Item => ({
          key: `automation-${r.kind}-${r.id}`,
          code: r.code,
          label: r.label,
          detail:
            r.kind === "automation"
              ? t(`automations.status.${r.status}`)
              : t(`automations.runStatus.full.${r.status}`),
          fromSearch: true,
          select: () => {
            router.history.push(r.route.replace(/^#/, ""));
            onClose();
          },
        }),
      );
    }
    // I rilasci (shape releases.md §6): codice · titolo della PR · stato in parola.
    // Rilasci unici: anche le note dello storico (titolo · «Release note» · data), verso lo Storico.
    if (chatSearching) {
      byGroup.releases = (releaseSearch.data ?? []).slice(0, GROUP_LIMIT).map(
        (r): Item => ({
          key: `release-${r.id}`,
          ...(r.kind === "release"
            ? { code: r.code, detail: t(`releases.status.${r.status}`) }
            : {
                detail: t("releases.history.searchDetail", {
                  date: formatDate(r.writtenAt, i18n.language),
                }),
              }),
          label: r.label,
          fromSearch: true,
          select: () => {
            router.history.push(r.route.replace(/^#/, ""));
            onClose();
          },
        }),
      );
    }
    // Le conversazioni coi clienti (shape support.md §6): codice · cliente · stato in parole.
    if (chatSearching) {
      byGroup.support = (supportSearch.data ?? []).slice(0, GROUP_LIMIT).map(
        (r): Item => ({
          key: `support-${r.id}`,
          code: r.code,
          label: r.label,
          detail: t(`support.state.${r.state}`),
          fromSearch: true,
          select: () => {
            router.history.push(r.route.replace(/^#/, ""));
            onClose();
          },
        }),
      );
    }
    // I server (shape servers.md §3): codice · nome · progetto da cui si apre.
    if (chatSearching) {
      byGroup.servers = (serverSearch.data ?? []).slice(0, GROUP_LIMIT).map(
        (s): Item => ({
          key: `server-${s.code}`,
          code: s.code,
          label: s.name,
          detail: s.projectCode ?? undefined,
          fromSearch: true,
          select: () => {
            // Senza ambiente visibile (revisione del lotto 5, M-7): la pagina d'istanza.
            router.history.push(
              s.projectCode ? `/p/${s.projectCode}/servers/${s.code}` : `/admin/servers/${s.code}`,
            );
            onClose();
          },
        }),
      );
    }
    // Dopo gli oggetti, la Chat: i canali leggibili il cui nome corrisponde,
    // poi i messaggi (al più 5) e «Search all messages for “…”».
    if (chatSearching) {
      const needle = fold(chatQuery);
      byGroup.channels = (channels.data ?? [])
        .filter((c) => c.canRead && c.kind !== "dm")
        .map((c) => ({ c, name: rowLabel(c, viewer.personId, projectList, people) }))
        .filter(({ name }) => fold(name.label).includes(needle))
        .sort(
          (a, b) =>
            Number(a.c.archived) - Number(b.c.archived) || a.name.label.localeCompare(b.name.label),
        )
        .slice(0, GROUP_LIMIT)
        .map(
          ({ c, name }): Item => ({
            key: `chat-channel-${c.id}`,
            ...(name.code ? { code: name.code } : {}),
            label: c.kind === "project" ? c.name : name.name,
            detail: c.archived ? t("chat.search.archived") : t("palette.goToChannel"),
            fromSearch: true,
            select: () => {
              router.history.push(`/chat/${c.id}`);
              onClose();
            },
          }),
        );
      const words = searchWords(chatQuery);
      const rows = channels.data;
      byGroup.messages = (chatSearch.data ?? []).slice(0, GROUP_LIMIT).map((hit): Item => {
        const m = hit.message;
        const row = rows?.find((r) => r.id === hit.channelId);
        const channel = row ? rowLabel(row, viewer.personId, projectList, people).label : "";
        const author = m.authorId
          ? (people?.find((p) => p.id === m.authorId)?.name ?? "")
          : t("chat.views.system");
        const meta = t("palette.messageMeta", {
          name: author,
          channel,
          date: formatDate(m.createdAt, i18n.language),
        });
        const text = plainText(m.text);
        return {
          key: `message-${m.id}`,
          label: `${meta}: ${text}`,
          message: { meta, text, words },
          fromSearch: true,
          select: () => {
            onClose();
            void reachMessage(m.id).then((found) => {
              if (!found) return toast.error(t("chat.search.unavailable"));
              const at = found.message;
              router.history.push(
                at.threadOf
                  ? `/chat/${found.channelId}?thread=${at.threadOf}&message=${at.id}`
                  : `/chat/${found.channelId}?message=${at.id}`,
              );
            });
          },
        };
      });
      byGroup.more.push({
        key: "messages-all",
        label: t("palette.searchAllMessages", { query: chatQuery }),
        fallback: true,
        select: () => {
          router.history.push(`/chat?view=search&q=${encodeURIComponent(chatQuery)}`);
          onClose();
        },
      });
    }
    // Un comando che cita il testo («Ask Claude: “…”») va in fondo quando
    // il testo non è il suo nome: prima ciò che il testo ha davvero trovato.
    const needle = fold(query.trim());
    // Le etichette possono nominare il progetto in cui si è («Link a Google folder to AUD»).
    const labelOf = (cmd: Command) => t(cmd.labelKey, { code: projectCode, server: serverCode });
    const matched = matchCommands(query, viewer, labelOf, {
      projectId: scopeProject?.id,
      projectCode,
      serverCode,
      serverAccessState,
      vault:
        vaultStatus && vaultEntry && vaultStatus.state !== "inactive"
          ? { state: vaultStatus.state, touchId: vaultStatus.touchId, show: vaultEntry.show }
          : undefined,
    });
    const quoting = (cmd: Command) =>
      !!needle && !!cmd.queryLabelKey && !fold(labelOf(cmd)).includes(needle);
    // Le azioni il cui nome corrisponde vengono dopo oggetti, file e Chat
    // (shape drive-search.md A5), ma senza oggetti trovati il primo comando
    // parte selezionato (R-H4: Enter su «new task» esegue il comando); le
    // righe che citano il testo («Search all messages for “…”», «Ask Claude:
    // “…”») ci sono per ogni testo e vanno in fondo, in More.
    const toItem = (cmd: Command): Item => ({
      key: `cmd-${cmd.id}`,
      fallback: quoting(cmd),
      label: quoting(cmd) ? t(cmd.queryLabelKey!, { query: query.trim() }) : labelOf(cmd),
      shortcut: cmd.shortcut && shortcutLabel(cmd.shortcut),
      select: run(cmd, quoting(cmd) ? query.trim() : undefined),
    });
    byGroup.actions = matched
      .filter((cmd) => !quoting(cmd))
      .slice(0, needle ? GROUP_LIMIT : undefined)
      .map(toItem);
    byGroup.more.push(...matched.filter(quoting).map(toItem));
    return (
      [
        "recent",
        "whoCan",
        "projects",
        "tasks",
        "requests",
        "pages",
        "productPages",
        "files",
        "mail",
        "people",
        "workspaces",
        "automations",
        "releases",
        "support",
        "servers",
        "channels",
        "messages",
        "actions",
        "more",
      ] as const
    )
      .map((id) => ({ id, items: byGroup[id] }))
      .filter((g) => g.items.length > 0);
  }, [
    step,
    query,
    showRecent,
    recents.data,
    searching,
    search.data,
    chatQuery,
    chatSearching,
    chatSearch.data,
    mailSearch.data,
    automationSearch.data,
    releaseSearch.data,
    supportSearch.data,
    serverSearch.data,
    reachMessage,
    toast,
    i18n.language,
    viewer,
    setPersona,
    setPreference,
    router,
    projectCode,
    pathname,
    serverAccessState,
    vaultStatus,
    vaultEntry,
    savedFilters.data,
    channels.data,
    projectList,
    people,
    onClose,
    t,
    pagesQuery,
    pageSearch.data,
    scoped,
    scopeProject,
    productQuery,
    productSearch.data,
    productScoped,
    filesQuery,
    fileSearch.data,
    openDriveFile,
  ]);

  // Finché la query digitata non è quella cercata, o i dati sono quelli della
  // ricerca precedente, le righe di ricerca sono vecchie: si vedono (niente
  // sfarfallio) ma non si scelgono. Le azioni sono sempre valide.
  const stale =
    step === "root" &&
    (searching || scoped || productScoped) &&
    (query !== debounced ||
      search.isPlaceholderData ||
      chatSearch.isPlaceholderData ||
      mailSearch.isPlaceholderData ||
      automationSearch.isPlaceholderData ||
      releaseSearch.isPlaceholderData ||
      supportSearch.isPlaceholderData ||
      serverSearch.isPlaceholderData ||
      (!!pagesQuery && pageSearch.isPlaceholderData) ||
      (!!productQuery && productSearch.isPlaceholderData) ||
      (!!filesQuery && fileSearch.isPlaceholderData));

  const items = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  // Finché nessuno si muove (R-H4): l'ordine visivo resta quello di A5, ma
  // parte selezionata (1) la prima riga del primo gruppo di oggetti trovati
  // (progetti, task, richieste, pagine, persone; non quelli di una query
  // vecchia, che non si scelgono), altrimenti (2) il primo comando il cui
  // nome corrisponde (le azioni sono già solo quelle), altrimenti (3) la
  // prima riga. «More» è sempre in fondo: un «Search all…» parte selezionato
  // solo se non c'è altro.
  const preferred = useMemo(() => {
    if (step !== "root") return 0;
    const objects = stale
      ? undefined
      : groups.find((g) => (PRESELECT_GROUPS as readonly string[]).includes(g.id));
    const first = objects?.items[0] ?? groups.find((g) => g.id === "actions")?.items[0];
    return first ? items.indexOf(first) : 0;
  }, [groups, items, step, stale]);
  const activeIndex = items.length === 0 ? -1 : Math.min(active ?? preferred, items.length - 1);
  const activeItem = activeIndex >= 0 ? items[activeIndex] : undefined;

  // Il risultato selezionato resta visibile quando la lista scorre.
  const activeOptionId = activeItem ? optionId(activeItem.key) : undefined;
  useEffect(() => {
    if (!activeOptionId) return;
    document.getElementById(activeOptionId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeOptionId]);

  const chatSettled =
    !chatSearching ||
    (chatSearch.isSuccess && !chatSearch.isPlaceholderData && !chatSearch.isFetching);
  const pagesSettled =
    !pagesQuery ||
    (pageSearch.isSuccess && !pageSearch.isPlaceholderData && !pageSearch.isFetching);
  const productSettled =
    !productQuery ||
    (productSearch.isSuccess && !productSearch.isPlaceholderData && !productSearch.isFetching);
  const filesSettled =
    !filesQuery ||
    (fileSearch.isSuccess && !fileSearch.isPlaceholderData && !fileSearch.isFetching);
  const settled = scoped
    ? query === debounced && pagesSettled
    : productScoped
      ? query === debounced && productSettled
      : query === debounced &&
        search.isSuccess &&
        !search.isPlaceholderData &&
        !search.isFetching &&
        chatSettled &&
        pagesSettled &&
        productSettled &&
        filesSettled;
  const showEmpty =
    step === "root" &&
    (scoped ? !!pagesQuery : productScoped ? !!productQuery : searching) &&
    settled &&
    items.every((item) => item.fallback);
  const showEmptySecond = step !== "root" && items.length === 0;

  const choose = (item: Item | undefined, details = false) => {
    if (!item || (stale && item.fromSearch)) return;
    // Fail-open e silenzioso: l'apertura avviene comunque.
    if (item.remember) recentWrites.remember.mutate(item.remember);
    if (details && item.details) item.details();
    else item.select();
  };

  function back() {
    setStep("root");
    setQuery("");
    setActive(null);
  }

  function onKeyDown(e: ReactKeyboardEvent) {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        if (items.length) setActive((activeIndex + 1) % items.length);
        break;
      case "ArrowUp":
        e.preventDefault();
        if (items.length) setActive((activeIndex - 1 + items.length) % items.length);
        break;
      case "Home":
        if (!query) {
          e.preventDefault();
          setActive(null);
        }
        break;
      case "End":
        if (!query) {
          e.preventDefault();
          setActive(items.length - 1);
        }
        break;
      case "Enter":
        e.preventDefault();
        choose(activeItem, e.altKey);
        break;
      case "Escape":
        e.preventDefault();
        e.stopPropagation();
        if (step !== "root") back();
        else onClose();
        break;
      case "Backspace":
        // ⌘⌫ su un recente selezionato lo toglie (shape `search-history.md` §3).
        if (e.metaKey && activeItem?.recent) {
          e.preventDefault();
          forgetRecent(activeItem.recent);
          break;
        }
        if (step !== "root" && query === "") {
          e.preventDefault();
          back();
        }
        break;
      case "Tab":
        // Il solo elemento a fuoco è il campo: il fuoco non esce dal dialog.
        // Dentro uno spazio dei Docs (o il Prodotto), Tab alterna l'ambito (spazio ↔ ovunque).
        e.preventDefault();
        if (step === "root" && hasScope) {
          setWidened((w) => !w);
          setActive(null);
        }
        break;
    }
  }

  // z-50, non z-40: la colonna dei commenti di una pagina di prodotto, sotto i
  // 1200 px, è sovrapposta a z-[45] e a z-40 copriva il bordo destro della
  // palette (scatto a11a-extra-palette-narrow).
  return (
    <div
      className="palette-backdrop fixed inset-0 z-50 bg-[var(--scrim)]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("palette.label")}
        onKeyDown={onKeyDown}
        // Nel formato compatto è un foglio a tutto schermo, con «Chiudi» in
        // testa (sul telefono non c'è Esc).
        data-sheet={compact ? "fullscreen" : undefined}
        className={
          compact
            ? "fixed inset-0 flex flex-col overflow-hidden bg-surface pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] text-ink"
            : "palette-enter mx-auto mt-[12vh] flex max-h-[min(560px,76vh)] w-[640px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-xl border border-rule-strong bg-surface text-ink shadow-[0_24px_48px_-16px_oklch(0_0_0/0.45)]"
        }
      >
        <div className="flex h-13 shrink-0 items-center gap-3 border-b border-rule px-4">
          <span className="text-ink-muted">
            <SearchIcon />
          </span>
          {step !== "root" && (
            <span className="shrink-0 rounded-md border border-rule-strong px-2 py-0.5 text-xs font-semibold text-ink">
              {t(`palette.groups.${step}`)}
            </span>
          )}
          {step === "root" && hasScope && (
            <span
              aria-live="polite"
              className="max-w-[200px] shrink-0 truncate rounded-md border border-rule-strong px-2 py-0.5 text-xs font-semibold text-ink"
            >
              {scoped
                ? t("palette.scope.space", { repo: scopeRepo })
                : productScoped
                  ? t("palette.scope.product")
                  : t("palette.scope.everywhere")}
            </span>
          )}
          <input
            ref={input}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={activeOptionId}
            aria-label={t("palette.label")}
            placeholder={
              step === "viewAs"
                ? t("palette.viewAsPlaceholder")
                : step === "filters"
                  ? t("palette.filterPlaceholder")
                  : step === "channels"
                    ? t("palette.channelPlaceholder")
                    : scoped
                      ? t("palette.scope.placeholder", { repo: scopeRepo })
                      : productScoped
                        ? t("palette.scope.placeholderProduct")
                        : t("palette.placeholder")
            }
            spellCheck={false}
            autoComplete="off"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(null);
            }}
            className="h-full min-w-0 flex-1 bg-transparent text-lg text-ink outline-none placeholder:text-ink-faint focus-visible:outline-none"
          />
          {compact && (
            <button
              type="button"
              onClick={onClose}
              className="-mr-2 flex min-h-11 shrink-0 items-center px-2 text-sm font-medium text-ink-muted outline-none focus-visible:ring-2 focus-visible:ring-focus"
            >
              {t("compact.close")}
            </button>
          )}
        </div>

        <div
          id={listboxId}
          role="listbox"
          aria-label={t("palette.label")}
          aria-busy={stale}
          className="min-h-0 flex-1 overflow-y-auto py-1.5 [scrollbar-gutter:stable] empty:hidden"
        >
          {groups.map((group) => {
            const headingId = `${baseId}-group-${group.id}`;
            return (
              <div key={group.id} role="group" aria-labelledby={headingId} className="pb-1">
                <div className="flex items-baseline justify-between pr-4">
                  <div id={headingId} className="heading-group px-4 pt-2.5 pb-1.5">
                    {t(`palette.groups.${group.id}`)}
                  </div>
                  {group.id === "recent" && (
                    <button
                      type="button"
                      tabIndex={-1}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={clearRecent}
                      className="text-xs text-ink-muted hover:text-ink"
                    >
                      {t("palette.recent.clear")}
                    </button>
                  )}
                </div>
                {group.items.map((item) => {
                  const selected = item === activeItem;
                  const dimmed = stale && item.fromSearch;
                  if (item.page) {
                    // Una pagina dei Docs: 52px, codice · titolo · progetto sopra, il passaggio sotto.
                    const page = item.page;
                    return (
                      <div
                        key={item.key}
                        id={optionId(item.key)}
                        role="option"
                        aria-selected={selected}
                        aria-label={`${page.code} ${page.title}`}
                        data-palette-page
                        onMouseMove={() => {
                          if (!selected) setActive(items.indexOf(item));
                        }}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => choose(item)}
                        className={`relative mx-1.5 flex h-13 cursor-pointer items-center gap-3 rounded-md px-2.5 text-ink transition-opacity duration-[var(--duration-fast)] aria-selected:bg-ink/8 ${
                          dimmed ? "opacity-50" : ""
                        }`}
                      >
                        <span className="num w-16 shrink-0 self-start pt-[9px] text-sm font-semibold text-ink-muted">
                          {page.code}
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="flex min-w-0 items-baseline gap-2">
                            <span className={`truncate text-md ${selected ? "font-medium" : ""}`}>
                              {page.title}
                            </span>
                            {page.path && (
                              <span
                                data-palette-path
                                className="min-w-0 shrink truncate text-xs text-ink-faint"
                              >
                                {page.path}
                              </span>
                            )}
                            {page.project && (
                              <span className="num shrink-0 text-xs text-ink-muted">
                                {page.project}
                              </span>
                            )}
                          </span>
                          <span className="truncate text-xs text-ink-muted">
                            <Highlighted text={page.passage} words={page.words} />
                          </span>
                        </span>
                        <span
                          className={`shrink-0 text-ink-muted ${selected ? "visible" : "invisible"}`}
                        >
                          <EnterIcon />
                        </span>
                      </div>
                    );
                  }
                  if (item.file) {
                    // Un file del Drive: 52px, codice · nome · progetto sopra, il passaggio sotto.
                    const file = item.file;
                    return (
                      <div
                        key={item.key}
                        id={optionId(item.key)}
                        role="option"
                        aria-selected={selected}
                        aria-label={item.label}
                        data-palette-file
                        onMouseMove={() => {
                          if (!selected) setActive(items.indexOf(item));
                        }}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => choose(item, e.altKey)}
                        className={`relative mx-1.5 flex h-13 cursor-pointer items-center gap-3 rounded-md px-2.5 text-ink transition-opacity duration-[var(--duration-fast)] aria-selected:bg-ink/8 ${
                          dimmed ? "opacity-50" : ""
                        }`}
                      >
                        <span
                          className={`num w-16 shrink-0 ${file.line ? "self-start pt-[9px]" : ""} ${
                            file.code
                              ? "text-sm font-semibold text-ink-muted"
                              : "text-xs leading-4 text-ink-faint"
                          }`}
                        >
                          {file.code ?? t("palette.notInProject")}
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="flex min-w-0 items-baseline gap-2">
                            <span className={`truncate text-md ${selected ? "font-medium" : ""}`}>
                              <Highlighted text={file.name} words={file.words} />
                            </span>
                            {file.google && (
                              <span className="flex shrink-0 items-center gap-0.5 self-center text-ink-muted">
                                <GoogleDriveGlyph size={12} />
                                <ExternalGlyph size={10} />
                              </span>
                            )}
                            {file.project && (
                              <span className="num shrink-0 text-xs text-ink-muted">
                                {file.project}
                              </span>
                            )}
                          </span>
                          {/* Senza seconda riga (un file senza riassunto né passaggio)
                              il codice e il nome stanno sulla stessa linea, al centro. */}
                          {file.line && (
                            <span className="truncate text-xs text-ink-muted">
                              <Highlighted text={file.line} words={file.words} />
                            </span>
                          )}
                        </span>
                        <span
                          className={`shrink-0 text-ink-muted ${selected ? "visible" : "invisible"}`}
                        >
                          <EnterIcon />
                        </span>
                      </div>
                    );
                  }
                  if (item.message) {
                    // Un messaggio (o un'email): 52px, chi/dove/quando sopra, il testo con le parole trovate sotto.
                    return (
                      <div
                        key={item.key}
                        id={optionId(item.key)}
                        role="option"
                        aria-selected={selected}
                        aria-label={item.label}
                        data-palette-message={item.mail ? undefined : true}
                        data-palette-mail={item.mail || undefined}
                        onMouseMove={() => {
                          if (!selected) setActive(items.indexOf(item));
                        }}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => choose(item)}
                        className={`relative mx-1.5 flex h-13 cursor-pointer items-center gap-3 rounded-md px-2.5 text-ink transition-opacity duration-[var(--duration-fast)] aria-selected:bg-ink/8 ${
                          dimmed ? "opacity-50" : ""
                        }`}
                      >
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-xs text-ink-muted">
                            {item.message.meta}
                          </span>
                          <span className="truncate text-md">
                            <Highlighted text={item.message.text} words={item.message.words} />
                          </span>
                        </span>
                        <span
                          className={`shrink-0 text-ink-muted ${selected ? "visible" : "invisible"}`}
                        >
                          <EnterIcon />
                        </span>
                      </div>
                    );
                  }
                  return (
                    <div
                      key={item.key}
                      id={optionId(item.key)}
                      role="option"
                      aria-selected={selected}
                      onMouseMove={() => {
                        if (!selected) setActive(items.indexOf(item));
                      }}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => choose(item)}
                      title={
                        departmentName(item.departmentId)
                          ? t("common.department", { name: departmentName(item.departmentId) })
                          : undefined
                      }
                      className={`relative mx-1.5 flex h-9 cursor-pointer items-center gap-3 rounded-md px-2.5 text-md text-ink transition-opacity duration-[var(--duration-fast)] aria-selected:bg-ink/8 ${
                        dimmed ? "opacity-50" : ""
                      }`}
                    >
                      {group.id !== "actions" &&
                        group.id !== "whoCan" &&
                        group.id !== "messages" &&
                        group.id !== "more" &&
                        group.id !== "viewAs" &&
                        group.id !== "filters" &&
                        (group.id !== "channels" || item.code) && (
                          <span
                            className={`num shrink-0 text-sm font-semibold whitespace-nowrap text-ink-muted ${group.id === "automations" ? "w-24" : "w-16"}`}
                          >
                            {item.code}
                          </span>
                        )}
                      <span className="min-w-0 flex-1 truncate">
                        <span className={selected ? "font-medium" : undefined}>{item.label}</span>
                        {item.detail && (
                          <span className="ml-2 text-sm text-ink-muted">{item.detail}</span>
                        )}
                      </span>
                      {item.current && (
                        <span className="shrink-0 text-xs text-ink-muted">
                          {t("palette.current")}
                        </span>
                      )}
                      {item.shortcut && (
                        <kbd className="num shrink-0 font-sans text-xs text-ink-muted">
                          {item.shortcut}
                        </kbd>
                      )}
                      {item.recent && (
                        <button
                          type="button"
                          tabIndex={-1}
                          aria-label={t("palette.recent.remove", { title: item.recent.title })}
                          title={t("palette.recent.remove", { title: item.recent.title })}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={(e) => {
                            e.stopPropagation();
                            forgetRecent(item.recent!);
                          }}
                          className={`shrink-0 rounded px-1 text-ink-muted hover:text-ink ${selected ? "visible" : "invisible"}`}
                        >
                          ✕
                        </button>
                      )}
                      <span
                        className={`shrink-0 text-ink-muted ${selected ? "visible" : "invisible"}`}
                      >
                        <EnterIcon />
                      </span>
                      {group.id === "tasks" && <DeptStrip departmentId={item.departmentId} />}
                    </div>
                  );
                })}
                {group.id === "recent" && (
                  <p className="px-4 pt-1 pb-1.5 text-xs text-ink-faint">{t("palette.recent.privacy")}</p>
                )}
              </div>
            );
          })}
        </div>

        <div role="status" aria-live="polite">
          {showEmpty && (
            <div className="px-6 pt-6 pb-8 text-center">
              <p className="text-md text-ink">
                {t("palette.noResults", { query: debounced.trim() })}
              </p>
              <p className="mt-1 text-sm text-ink-muted">
                {t("palette.noResultsHint", {
                  example: projectCode ? `${projectCode}-1` : "AUD-1",
                })}
              </p>
            </div>
          )}
          {showEmptySecond && (
            <p className="px-6 pt-6 pb-8 text-center text-md text-ink">
              {t("palette.noResults", { query: query.trim() })}
            </p>
          )}
        </div>

        <div className="flex shrink-0 flex-col gap-2 border-t border-rule px-4 py-2">
          {/* Legenda dei reparti delle task mostrate: una riga, sopra i suggerimenti. */}
          <DeptLegend departmentIds={items.map((i) => i.departmentId)} />
          <div className="flex items-center gap-4 text-xs text-ink-muted">
            <span className="flex items-center gap-1.5">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd>
              {t("palette.hints.move")}
            </span>
            <span className="flex items-center gap-1.5">
              <Kbd>↵</Kbd>
              {t("palette.hints.open")}
            </span>
            {activeItem?.details && (
              <span className="flex items-center gap-1.5">
                <Kbd>⌥↵</Kbd>
                {t("palette.hints.details")}
              </span>
            )}
            {activeItem?.recent && (
              <span className="flex items-center gap-1.5">
                <Kbd>⌘⌫</Kbd>
                {t("palette.hints.remove")}
              </span>
            )}
            <span className="flex items-center gap-1.5">
              <Kbd>Esc</Kbd>
              {step !== "root" ? t("palette.hints.back") : t("palette.hints.close")}
            </span>
            {step === "root" && hasScope && (
              <span className="ml-auto min-w-0 truncate">
                {scoped || productScoped
                  ? t("palette.scope.widen")
                  : scopeRepo
                    ? t("palette.scope.narrow", { repo: scopeRepo })
                    : t("palette.scope.narrowProduct")}
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

import { useNavigate, useSearch } from "@tanstack/react-router";
import { DRIVE_FOLDER_FILES_MAX } from "@stubwise/shared";
import { isHiddenId } from "../../data/access/hiddenId";
import { isAppBuild } from "../../data/build";
import { openOnGoogle } from "../mail/mailFeatures";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import {
  useCreateDriveFolder,
  useDeleteDriveFolder,
  useDriveFileStillThere,
  useDriveFiles,
  useDriveFolderContents,
  useMoveDriveFile,
  useUpdateDriveFolder,
  useDriveSearch,
  useFolderLinks,
  usePeople,
  useProject,
  useProjects,
  useSetDriveHidden,
  useStorageAllowsUploads,
  useSyncFolder,
  useUnlinkFolder,
} from "../../data/queries";
import { UploadsOffLine } from "../../components/InstanceBlock";
import { useCompact } from "../../layout/compact";
import type {
  DriveFileRow,
  DriveFilters,
  DriveFolderView,
  DriveSearchScope,
  DriveSort,
  FolderLinkView,
  Project,
} from "../../data/types";
import { onBeforePersonaChange } from "../../data/session";
import { MIN_QUERY } from "../chat/search";
import { can, useViewer } from "../../data/viewing";
import { hasModKey } from "../../platform/platform";
import { Dialog } from "../../tasks-ui/Dialog";
import { Chip } from "../../tasks-ui/FilterBar";
import { MenuGroup, RadioItem, itemClass } from "../../tasks-ui/Menu";
import { PageEmpty, PageError } from "../../tasks-ui/PageStates";
import { useToast } from "../../tasks-ui/Toast";
import { MoreIcon, ghostButton } from "../task/parts";
import {
  Chevron,
  MenuButton,
  dangerSolidButton,
  primaryButton,
  quietButton,
  secondaryButton,
} from "../tasks/controls";
import { AddFromGoogleDialog } from "./AddFromGoogleDialog";
import { DriveBreadcrumbs } from "./DriveBreadcrumbs";
import { DriveFolderDialog } from "./DriveFolderDialog";
import { DriveFolderRow, type FolderActions } from "./DriveFolderRow";
import { MoveToFolderDialog } from "./MoveToFolderDialog";
import { ExpiredLinkBanners } from "./DriveBanners";
import { DriveList, DriveSkeleton } from "./DriveList";
import { DriveSearchField, DriveSearchResults, type SearchActions } from "./DriveSearch";
import type { RowActions } from "./DriveRow";
import {
  DRIVE_SORTS,
  DRIVE_SOURCES,
  DRIVE_TYPES,
  driveFiltersFrom,
  hasDriveFilter,
  previewKind,
  sortDriveRows,
  type DriveSearch,
} from "./driveFilters";
import { featureIntegrated } from "../../data/integration";
import { useDriveOpeners } from "./FilePreview";
import { useOpenDriveFile } from "./openFile";
import { GoogleDriveGlyph, HiddenGlyph, UploadGlyph } from "./glyphs";
import {
  LinkFolderDialog,
  closeLinkFolder,
  driveMountedFor,
  openLinkFolder,
  useLinkFolderFor,
} from "./LinkFolderDialog";
import { DropZone, UploadAnnouncer, UploadingGroup, useFilePicker, useUploads } from "./UploadZone";

/** Una cartella su Google Drive, con l'id codificato (review F5b, 8). */
const folderUrl = (googleFolderId: string) =>
  `https://drive.google.com/drive/folders/${encodeURIComponent(googleFolderId)}`;

// Il Drive (shape drive.md): la sezione di un progetto (`#/p/AUD/drive`) o la
// destinazione con i file di tutti i progetti che vedo (`#/drive`). Testata
// (h1 col conteggio, «Upload»), barra (ordinamento e filtri, tutti
// nell'indirizzo), elenco. Il dettaglio (`?file=`) e l'anteprima intera
// stanno sopra, montati dall'`AppLayout`. Google (Task 7, shape
// drive-google.md): «Add from Google Drive» (`drive.upload`) accanto a
// «Upload», «Link a Google folder» nel «⋯» della testata (`drive.manage`),
// il «⋯» di ogni cartella (apri, sincronizza, copia, scollega), la fascia
// del collegamento scaduto (solo chi gestisce) e il filtro «Hidden» (solo
// chi gestisce: per gli altri `?hidden=1` non vale). I dialoghi vivono qui:
// la pagina è legata alla persona, e un cambio di persona li chiude. La
// ricerca (Task 8, shape drive-search.md): il campo «Search files» (⌘F)
// scrive `?q=`; da 2 caratteri i risultati prendono il posto dell'elenco,
// coi filtri attivi, e svuotarlo riporta l'elenco dov'era. Cercare toglie
// la vista «Hidden» (i nascosti non si cercano), e viceversa.

type PageSearch = DriveSearch & { file?: string; q?: string };

/**
 * Un cambio di persona col Drive aperto svuota la ricerca (shape §5): la
 * pagina della persona nuova (rimontata) ignora la query di prima finché
 * l'indirizzo non l'ha tolta, e non la cerca mai.
 */
let personaChangedWithQuery = false;

/** Quanto resta segnata come «appena arrivata» una riga caricata. */
const ARRIVE_MS = 600;

export function DrivePage({ projectCode }: { projectCode?: string }) {
  const { t } = useTranslation();
  const { viewer } = useViewer();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as PageSearch;
  const global = !projectCode;
  const projectQuery = useProject(projectCode ?? "");
  const project = projectCode ? (projectQuery.data ?? undefined) : undefined;
  const projects = useProjects().data;
  const people = usePeople().data;

  const codeToId = useCallback(
    // Un progetto che non vedo (o che non esiste) non filtra «tutto»: non trova niente.
    (code: string) => projects?.find((p) => p.code === code)?.id ?? `none:${code}`,
    [projects],
  );
  // Chi gestisce il Drive (qui, o in almeno un progetto nella destinazione) ha il filtro «Hidden».
  const canManage = project
    ? can(viewer, "drive.manage", project.id)
    : (projects ?? []).some((p) => can(viewer, "drive.manage", p.id));
  const filters: DriveFilters = driveFiltersFrom(search, { projectId: project?.id, codeToId });
  const [ignoredQ, setIgnoredQ] = useState(() => {
    const changed = personaChangedWithQuery;
    personaChangedWithQuery = false;
    return changed ? search.q : undefined;
  });
  useEffect(() => {
    if (ignoredQ !== undefined && search.q !== ignoredQ) setIgnoredQ(undefined);
  }, [ignoredQ, search.q]);
  const ownQ = ignoredQ !== undefined && search.q === ignoredQ ? undefined : search.q;
  const query = ownQ?.trim() ?? "";
  const searching = query.length >= MIN_QUERY;
  if (!canManage || searching) delete filters.hidden;
  const hiddenView = filters.hidden === true;
  const base: DriveFilters = project
    ? { projectId: project.id, sort: filters.sort }
    : { sort: filters.sort };
  const enabled = global ? !!projects : !!project;
  // Si rilegge l'elenco che si guarda, non le query di contorno; col dettaglio aperto si rilegge il dettaglio.
  const folders = useFolderLinks(project?.id ?? "").data ?? [];
  const syncing = folders.some((l) => l.syncing);
  // Solo la query più stretta della vista si rilegge (docblock di
  // `useDriveFiles`): nella vista a cartelle il contenuto della cartella,
  // altrimenti l'elenco; col dettaglio aperto, il dettaglio.
  const folderView = !!project && !searching && !hasDriveFilter(search);
  const filesQuery = useDriveFiles(filters, { enabled, poll: !search.file && !folderView, syncing });
  const allQuery = useDriveFiles(base, { enabled });
  // Google (area 6, F5b): cartelle, riferimenti, nascosti.
  const google = featureIntegrated("google");
  const hiddenQuery = useDriveFiles(
    { ...base, hidden: true },
    { enabled: enabled && canManage && google },
  );
  const rows = enabled ? filesQuery.data : undefined;
  const { projectId: fProject, type: fType, source: fSource, addedById: fAdded } = filters;
  const scope = useMemo<DriveSearchScope>(
    () => ({
      ...(fProject ? { projectId: fProject } : {}),
      ...(fType ? { type: fType } : {}),
      ...(fSource ? { source: fSource } : {}),
      ...(fAdded ? { addedById: fAdded } : {}),
    }),
    [fProject, fType, fSource, fAdded],
  );
  const driveSearch = useDriveSearch(query, scope, enabled && searching);
  const searchInput = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // Svuotando la ricerca l'elenco torna dov'era.
  const listScroll = useRef(0);
  const wasSearching = useRef(searching);
  useLayoutEffect(() => {
    if (searching === wasSearching.current) return;
    if (bodyRef.current) bodyRef.current.scrollTop = searching ? 0 : listScroll.current;
    wasSearching.current = searching;
  }, [searching]);
  const canAddGoogle = google && !!project && can(viewer, "drive.upload", project.id);
  // Le cartelle native (4 dic 2026; decisione del maintainer del 4 dic): nel
  // Drive di un progetto, senza filtri né ricerca, si naviga per cartelle
  // (`?dir=`). Alla radice: le cartelle in testa, poi i gruppi Google di oggi,
  // poi i caricati sciolti della radice. Dentro una cartella: le sue
  // sottocartelle e i suoi caricati. Con un filtro o la ricerca la vista resta
  // piatta sul progetto, col percorso sulla riga.
  const folderMode = folderView;
  const dir = folderMode ? (search.dir ?? null) : null;
  const contents = useDriveFolderContents(project?.id ?? "", dir, {
    enabled: folderMode,
    poll: !search.file,
  });
  const canMakeFolder = !!project && can(viewer, "drive.upload", project.id);

  const peopleNames = useMemo(() => new Map((people ?? []).map((p) => [p.id, p.name])), [people]);
  const projectNames = useMemo(
    () => new Map((projects ?? []).map((p) => [p.id, p.name])),
    [projects],
  );
  // Dove si può caricare (solo `drive.upload`); il progetto filtrato, se c'è, per primo.
  const uploadTargets = useMemo(() => {
    const list = (projects ?? []).filter((p) => can(viewer, "drive.upload", p.id));
    const first = global ? search.prj : undefined;
    return first
      ? [...list.filter((p) => p.code === first), ...list.filter((p) => p.code !== first)]
      : list;
  }, [projects, viewer, global, search.prj]);
  const canUpload = project ? can(viewer, "drive.upload", project.id) : uploadTargets.length > 0;
  // Area 9b: con l'archiviazione che non accetta file «Upload» è spento con la
  // frase (anche se la lettura fallisce: mai acceso «per sicurezza»). Mentre
  // si legge resta com'era; un caricamento rifiutato lo direbbe comunque.
  const storage = useStorageAllowsUploads();
  const uploadsAllowed = storage.data !== false && !storage.isError;
  const uploadsOff = canUpload && !uploadsAllowed;

  function setSearch(patch: Partial<PageSearch>, replace = false) {
    void navigate({
      to: ".",
      search: (prev: Record<string, unknown>) => ({ ...prev, ...patch }),
      replace,
    } as never);
  }
  const setQuery = (q: string) => {
    const on = q.trim().length >= MIN_QUERY;
    if (!searching && on) listScroll.current = bodyRef.current?.scrollTop ?? 0;
    setSearch({ q: q.trim() ? q : undefined, ...(on ? { hidden: undefined } : {}) }, true);
  };
  const setSearchRef = useRef(setSearch);
  setSearchRef.current = setSearch;
  const hasQ = !!search.q;
  useEffect(() => {
    if (!hasQ) return;
    return onBeforePersonaChange(() => {
      personaChangedWithQuery = true;
      setSearchRef.current({ q: undefined }, true);
    });
  }, [hasQ]);
  const clearFilters = () =>
    setSearch(
      { type: undefined, source: undefined, addedBy: undefined, prj: undefined, hidden: undefined },
      true,
    );

  // Le righe appena caricate prendono il loro posto (200 ms), poi tornano normali.
  const [arrived, setArrived] = useState<ReadonlySet<string>>(new Set());
  const arriveTimers = useRef<number[]>([]);
  useEffect(() => () => arriveTimers.current.forEach((id) => window.clearTimeout(id)), []);
  const uploads = useUploads((row) => {
    setArrived((s) => new Set(s).add(row.id));
    arriveTimers.current.push(
      window.setTimeout(
        () =>
          setArrived((s) => {
            const n = new Set(s);
            n.delete(row.id);
            return n;
          }),
        ARRIVE_MS,
      ),
    );
  });

  // Dove va un caricamento: il progetto della sezione; nella destinazione lo
  // si chiede SEMPRE (A5) — dal menu di «Upload» o, trascinando, dal dialogo.
  const target = useRef<string | undefined>(undefined);
  // Nella sezione si carica nella cartella aperta (4 dic 2026).
  const uploadFolder = project && folderMode ? dir : null;
  const picker = useFilePicker((files) => {
    const pid = project?.id ?? target.current;
    if (pid) uploads.start(files, pid, project ? uploadFolder : null);
  });
  const [choosing, setChoosing] = useState<File[] | null>(null);
  const uploadButton = useRef<HTMLSpanElement>(null);
  const pickFor = (p: Project) => {
    target.current = p.id;
    picker.open();
  };
  const onDropped = (files: File[]) => {
    if (project) uploads.start(files, project.id, uploadFolder);
    else setChoosing(files);
  };
  const upload = () => {
    if (project) picker.open();
    else uploadButton.current?.querySelector("button")?.click();
  };

  // ⌘⇧U: Upload, come il bottone.
  const uploadRef = useRef(upload);
  uploadRef.current = upload;
  useEffect(() => {
    if (!canUpload || !uploadsAllowed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !hasModKey(e) || !e.shiftKey || e.key.toLowerCase() !== "u") return;
      e.preventDefault();
      uploadRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canUpload, uploadsAllowed]);

  const openers = useDriveOpeners();
  const toast = useToast();
  const setHidden = useSetDriveHidden();
  const syncFolder = useSyncFolder();
  const unlinkFolder = useUnlinkFolder();
  const [adding, setAdding] = useState(false);
  // «Link a Google folder» sta in un piccolo store: lo apre anche ⌘K, da qualunque pagina.
  const linkingFor = useLinkFolderFor();
  // Lasciando il Drive del progetto, il dialogo rimasto aperto per lui si chiude.
  const mountedCode = project?.code;
  useEffect(() => (mountedCode ? driveMountedFor(mountedCode) : undefined), [mountedCode]);
  const [unlinking, setUnlinking] = useState<FolderLinkView | null>(null);

  // Il «⋯» di una cartella collegata: apri (avviso), sincronizza e scollega (chi gestisce), copia.
  const compact = useCompact();
  const folderMenu = (link: FolderLinkView) => (
    <MenuButton
      menuLabel={t("drive.google.folderActions", { name: link.name })}
      ariaLabel={t("drive.google.folderActions", { name: link.name })}
      title={t("drive.google.folderActions", { name: link.name })}
      align="right"
      portal={compact}
      className={`${ghostButton} justify-center px-0 ${compact ? "size-11" : "w-7 opacity-70 group-hover/folder:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"}`}
      label={<MoreIcon />}
    >
      {(close) => {
        const item = (label: string, run: () => void) => (
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={itemClass}
            onClick={() => {
              close();
              run();
            }}
          >
            {label}
          </button>
        );
        const manage = project ? can(viewer, "drive.manage", project.id) : false;
        return (
          <>
            {item(t("drive.google.open"), () =>
              // Build app: la cartella su Google (review F5b, 5); nel prototipo nessun browser si apre.
              isAppBuild()
                ? openOnGoogle(folderUrl(link.googleFolderId))
                : toast.show(t("drive.google.folderOpened", { name: link.name })),
            )}
            {manage &&
              link.status === "ok" &&
              item(t("drive.google.syncNow"), () =>
                syncFolder.mutate(link.id, {
                  onSuccess: (view) =>
                    toast.show(
                      view.status === "expired"
                        ? t("drive.google.syncExpired", { name: view.name })
                        : // Build app: la sincronizzazione la fa il worker, dopo (review F5b, 4).
                          view.syncing
                          ? t("drive.google.syncRequested", { name: view.name })
                          : t("drive.google.synced", { name: view.name }),
                    ),
                  onError: () => toast.error(t("drive.google.failed")),
                }),
              )}
            {item(t("drive.google.copyFolderLink"), () => {
              void navigator.clipboard?.writeText(folderUrl(link.googleFolderId)).catch(() => {});
              toast.show(t("drive.google.folderLinkCopied"));
            })}
            {manage && item(t("drive.google.unlink"), () => setUnlinking(link))}
          </>
        );
      }}
    </MenuButton>
  );
  // Le cartelle native: crea, rinomina, sposta, elimina; e «Move…» di un file.
  const createFolder = useCreateDriveFolder();
  const updateFolder = useUpdateDriveFolder();
  const deleteFolder = useDeleteDriveFolder();
  const moveFile = useMoveDriveFile();
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [renamingFolder, setRenamingFolder] = useState<DriveFolderView | null>(null);
  const [movingFolder, setMovingFolder] = useState<DriveFolderView | null>(null);
  const [deletingFolder, setDeletingFolder] = useState<DriveFolderView | null>(null);
  const [movingFile, setMovingFile] = useState<DriveFileRow | null>(null);
  // `setSearchRef` (sotto `setSearch`) legge sempre l'indirizzo corrente.
  const openFolder = useCallback((id: string | null) => setSearchRef.current({ dir: id ?? undefined }), []);
  const folderActions = useMemo<FolderActions>(
    () => ({
      onOpen: (f) => openFolder(f.id),
      onRename: setRenamingFolder,
      onMove: setMovingFolder,
      onDelete: setDeletingFolder,
    }),
    [openFolder],
  );
  /** Dove sta una cartella, in parole (il percorso; «Drive» alla radice). */
  const placeName = (path: string | null) => path ?? t("drive.folders.root");

  const actions = useMemo<RowActions>(
    () => ({
      onMove: (row) => setMovingFile(row),
      onOpen: (row) =>
        void navigate({
          to: ".",
          search: (prev: Record<string, unknown>) => ({ ...prev, file: row.code }),
        } as never),
      onPrimary: (row, view) => {
        if (row.source === "google") {
          if (row.unavailable === null) openers.google(row);
          // Non disponibile: lo dice, invece di non fare nulla.
          else toast.show(t(`drive.row.cantOpen.${row.unavailable}`, { code: row.code }));
          return;
        }
        if (previewKind(row)) {
          openers.preview(
            row,
            (view ?? [row]).filter((r) => previewKind(r)),
          );
          return;
        }
        // Senza anteprima: il dettaglio, dove l'azione primaria è «Download».
        void navigate({
          to: ".",
          search: (prev: Record<string, unknown>) => ({ ...prev, file: row.code }),
        } as never);
      },
      onDownload: (row) => openers.download(row),
      // Nascondere dal «⋯» della riga: come dal dettaglio, nessuna conferma e «Undo» per 5 s.
      onHide: (row) =>
        setHidden.mutate(
          { id: row.id, hidden: true },
          {
            onSuccess: () =>
              toast.show(t("drive.detail.hidden", { code: row.code }), {
                action: {
                  label: t("drive.detail.undo"),
                  run: () => setHidden.mutate({ id: row.id, hidden: false }),
                },
              }),
            onError: () => toast.error(t("drive.detail.failed")),
          },
        ),
      onShowAgain: (row) =>
        setHidden.mutate(
          { id: row.id, hidden: false },
          {
            onSuccess: () => toast.show(t("drive.hidden.shown", { code: row.code })),
            onError: () => toast.error(t("drive.detail.failed")),
          },
        ),
    }),
    [navigate, openers, toast, t, setHidden],
  );
  const stillThere = useDriveFileStillThere();
  const openDriveFile = useOpenDriveFile();
  const searchActions = useMemo<SearchActions>(
    () => ({
      // Sparito fra la ricerca e il clic (tolto, nascosto, permesso perso) o
      // diventato non disponibile: l'avviso, e si resta sui risultati. Niente
      // apertura, niente conteggio. Come da ⌘K e da una citazione: si decide
      // sul file riletto (`useOpenDriveFile`), non sulla riga dei risultati.
      open: (row, view) => openDriveFile(row.id, { view, details: actions.onOpen }),
      details: (row) =>
        void stillThere(row.id).then((ok) =>
          ok ? actions.onOpen(row) : toast.error(t("drive.search.gone")),
        ),
    }),
    [actions, stillThere, openDriveFile, toast, t],
  );
  const onMoveOpen = useCallback(
    (row: DriveFileRow) =>
      void navigate({
        to: ".",
        search: (prev: Record<string, unknown>) => ({ ...prev, file: row.code }),
        replace: true,
      } as never),
    [navigate],
  );

  const total = allQuery.data?.length;
  const title = t("drive.title");
  const scopeName = project?.name ?? "";

  let body: ReactNode;
  if (searching) {
    body = (
      <DriveSearchResults
        query={query}
        result={enabled ? driveSearch.data : undefined}
        pending={driveSearch.isPending}
        error={driveSearch.isError}
        onRetry={() => void driveSearch.refetch()}
        stale={driveSearch.isPlaceholderData}
        global={global}
        projectNames={projectNames}
        openCode={search.file}
        actions={searchActions}
        hasFilters={hasDriveFilter({ ...search, hidden: undefined })}
        onClearFilters={clearFilters}
        listRef={resultsRef}
        onBackToField={() => searchInput.current?.focus()}
      />
    );
  } else if (
    folderMode &&
    dir !== null &&
    contents.isError &&
    contents.error instanceof Error &&
    contents.error.message === "not_found"
  ) {
    // Una cartella che non c'è (eliminata da un altro, di un altro progetto,
    // un indirizzo storto): lo si dice, con la strada per la radice, non «Retry».
    body = (
      <PageEmpty
        title={t("drive.folders.notFoundTitle")}
        body={t("drive.folders.notFoundBody")}
        action={
          <a
            href="#"
            role="link"
            className="text-md font-medium text-ink underline underline-offset-2"
            onClick={(e) => {
              e.preventDefault();
              openFolder(null);
            }}
          >
            {t("drive.folders.toRoot")}
          </a>
        }
      />
    );
  } else if (folderMode && (filesQuery.isError || allQuery.isError || contents.isError)) {
    body = (
      <PageError
        message={t("drive.states.error")}
        onRetry={() => {
          void filesQuery.refetch();
          void allQuery.refetch();
          void contents.refetch();
        }}
      />
    );
  } else if (folderMode && (!contents.data || !rows || !project)) {
    // Finché il contenuto non c'è, il caricamento: mai l'elenco piatto, che
    // mostrerebbe per un attimo i file delle cartelle (review della fetta 1).
    body = <DriveSkeleton />;
  } else if (
    folderMode &&
    rows &&
    project &&
    contents.data &&
    // Un Drive vuoto alla radice (niente cartelle, caricati o Google): gli stati vuoti di sempre, sotto.
    (dir !== null || contents.data.folders.length > 0 || contents.data.files.length > 0 || rows.length > 0)
  ) {
    // I caricati vengono dal CONTENUTO della cartella, non dall'elenco piatto
    // che il server tronca ai primi 200 per uso (review della fetta 1): una
    // cartella di file poco usati sembrerebbe vuota. Alla radice i Google
    // (nei loro gruppi) restano dall'elenco del progetto.
    const here = sortDriveRows(
      [...contents.data.files, ...(dir === null ? rows.filter((r) => r.source === "google") : [])],
      filters.sort,
    );
    const subfolders = contents.data.folders;
    body = (
      <>
        <DriveList
          rows={here}
          global={false}
          showPath={false}
          label={t("drive.list", { name: scopeName })}
          folders={dir === null ? folders : []}
          folderMenu={dir === null ? folderMenu : undefined}
          driveFolders={
            subfolders.length > 0
              ? subfolders.map((f) => <DriveFolderRow key={f.id} folder={f} actions={folderActions} />)
              : undefined
          }
          sort={filters.sort}
          onSort={(sort) => setSearch({ sort: sort === "most_used" ? undefined : sort }, true)}
          openCode={search.file}
          personId={viewer.personId}
          storageScope={project.id}
          peopleNames={peopleNames}
          projectNames={projectNames}
          arrived={arrived}
          actions={actions}
          onMoveOpen={onMoveOpen}
          top={<UploadingGroup uploads={uploads} />}
        />
        {contents.data.truncated && (
          <p role="note" className="px-4 py-3 text-sm text-ink-muted">
            {t("drive.folders.truncated", { count: DRIVE_FOLDER_FILES_MAX })}
          </p>
        )}
        {dir !== null && here.length === 0 && subfolders.length === 0 && (
          <div className="flex max-w-[60ch] flex-col gap-1 px-4 py-8">
            <p className="text-md text-ink">{t("drive.folders.empty")}</p>
            {canUpload && <p className="text-sm text-ink-muted">{t("drive.folders.emptyCan")}</p>}
          </div>
        )}
      </>
    );
  } else if (filesQuery.isError || allQuery.isError) {
    body = (
      <PageError
        message={t("drive.states.error")}
        onRetry={() => {
          void filesQuery.refetch();
          void allQuery.refetch();
        }}
      />
    );
  } else if (!rows || (projectCode && !project)) {
    body = <DriveSkeleton />;
  } else if (rows.length === 0 && hiddenView) {
    body = (
      <PageEmpty
        title={t("drive.hidden.emptyTitle")}
        body={t("drive.hidden.emptyBody")}
        action={
          <button type="button" className={secondaryButton} onClick={clearFilters}>
            {t("drive.filters.clear")}
          </button>
        }
      />
    );
  } else if (rows.length === 0 && (total ?? 0) > 0) {
    body = (
      <>
        <UploadingGroup uploads={uploads} />
        <PageEmpty
          title={t("drive.states.noMatchTitle")}
          action={
            <button type="button" className={secondaryButton} onClick={clearFilters}>
              {t("drive.filters.clear")}
            </button>
          }
        />
      </>
    );
  } else if (rows.length === 0) {
    body = (
      <>
        <UploadingGroup uploads={uploads} />
        {global ? (
          <PageEmpty title={t("drive.states.emptyAllTitle")} body={t("drive.states.emptyAll")} />
        ) : canUpload ? (
          <div className="flex max-w-[60ch] flex-col items-start gap-2 px-4 py-10">
            <h2 className="text-lg font-semibold text-ink">
              {t("drive.states.emptyTitle", { code: project?.code })}
            </h2>
            <p className="text-md text-ink-muted">{t("drive.states.emptyCan")}</p>
            <div className="mt-2 flex items-center gap-2">
              {/* Il primario resta «Upload» in testata: qui il secondario, una sola azione piena. */}
              <button
                type="button"
                className={`${secondaryButton} disabled:cursor-not-allowed disabled:opacity-40`}
                disabled={!uploadsAllowed}
                onClick={upload}
              >
                {t("drive.states.uploadFirst")}
              </button>
              {canAddGoogle && (
                <button type="button" className={quietButton} onClick={() => setAdding(true)}>
                  {t("drive.google.addFrom")}
                </button>
              )}
              {canManage && google && (
                <button
                  type="button"
                  className={quietButton}
                  onClick={() => project && openLinkFolder(project.code)}
                >
                  {t("drive.google.linkFolder")}
                </button>
              )}
            </div>
            <p className="text-sm text-ink-faint">{t("drive.states.emptyDrop")}</p>
          </div>
        ) : (
          <PageEmpty
            title={t("drive.states.emptyTitle", { code: project?.code })}
            body={t("drive.states.emptyCant")}
          />
        )}
      </>
    );
  } else {
    body = (
      <DriveList
        rows={rows}
        global={global}
        // Vista piatta (filtri, destinazione): il percorso della cartella nativa sulla riga.
        showPath
        label={global ? t("drive.listAll") : t("drive.list", { name: scopeName })}
        folders={hiddenView ? [] : folders}
        folderMenu={hiddenView ? undefined : folderMenu}
        sort={filters.sort}
        onSort={(sort) => setSearch({ sort: sort === "most_used" ? undefined : sort }, true)}
        openCode={search.file}
        personId={viewer.personId}
        storageScope={project?.id ?? "all"}
        peopleNames={peopleNames}
        projectNames={projectNames}
        arrived={arrived}
        actions={actions}
        onMoveOpen={onMoveOpen}
        top={<UploadingGroup uploads={uploads} />}
      />
    );
  }

  return (
    <DropZone
      enabled={canUpload && uploadsAllowed}
      label={project ? t("drive.uploads.drop", { code: project.code }) : t("drive.uploads.dropAny")}
      onFiles={onDropped}
    >
      <section className="flex h-full min-h-0 flex-col" data-drive-page={project?.code ?? "all"}>
        <header className="page-header flex shrink-0 flex-col gap-3 pb-3 pl-8 [--page-header-pr:32px] [--page-header-pt:32px] compact:pl-4 compact:[--page-header-pr:16px] compact:[--page-header-pt:16px]">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-2">
            <h1 className="text-2xl font-semibold text-ink">{title}</h1>
            {total !== undefined && (
              <span className="num text-lg text-ink-faint">
                <span aria-hidden="true">{total}</span>
                <span className="sr-only">{t("drive.count", { count: total })}</span>
              </span>
            )}
            <div className="ml-auto flex items-center gap-2 self-center compact:ml-0 compact:w-full compact:flex-wrap compact:[&>button]:h-11 compact:[&>span>button]:h-11">
              {canAddGoogle && (
                <button type="button" className={secondaryButton} onClick={() => setAdding(true)}>
                  <GoogleDriveGlyph />
                  {t("drive.google.addFrom")}
                </button>
              )}
              {folderMode && canMakeFolder && (
                <button type="button" className={secondaryButton} onClick={() => setCreatingFolder(true)}>
                  {t("drive.folders.newFolder")}
                </button>
              )}
              {canUpload && (project || !uploadsAllowed) && (
                <button
                  type="button"
                  className={`${primaryButton} disabled:cursor-not-allowed disabled:opacity-40`}
                  disabled={!uploadsAllowed}
                  onClick={upload}
                  aria-keyshortcuts="Meta+Shift+U"
                >
                  <UploadGlyph />
                  {t("drive.upload")}
                </button>
              )}
              {canUpload && !project && uploadsAllowed && (
                <span ref={uploadButton} className="inline-flex">
                  <MenuButton
                    menuLabel={t("drive.uploadWhere")}
                    align="right"
                    className={primaryButton}
                    label={
                      <>
                        <UploadGlyph />
                        {t("drive.upload")}
                      </>
                    }
                  >
                    {(close) => (
                      <MenuGroup label={t("drive.uploadWhere")}>
                        {uploadTargets.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            role="menuitem"
                            tabIndex={-1}
                            className={itemClass}
                            onClick={() => {
                              close();
                              pickFor(p);
                            }}
                          >
                            <span className="num w-10 shrink-0 text-xs font-semibold tracking-[0.02em]">
                              {p.code}
                            </span>
                            <span className="min-w-0 truncate text-ink-muted">{p.name}</span>
                          </button>
                        ))}
                      </MenuGroup>
                    )}
                  </MenuButton>
                </span>
              )}
              {project && canManage && google && (
                <MenuButton
                  menuLabel={t("drive.google.more")}
                  ariaLabel={t("drive.google.more")}
                  title={t("drive.google.more")}
                  align="right"
                  className={`${ghostButton} h-8 w-8 justify-center px-0`}
                  label={<MoreIcon />}
                >
                  {(close) => (
                    <button
                      type="button"
                      role="menuitem"
                      tabIndex={-1}
                      className={itemClass}
                      onClick={() => {
                        close();
                        openLinkFolder(project.code);
                      }}
                    >
                      {t("drive.google.linkFolder")}
                    </button>
                  )}
                </MenuButton>
              )}
            </div>
          </div>
          {project && <ExpiredLinkBanners project={project} folders={folders} />}
          {folderMode && dir !== null && contents.data && (
            <DriveBreadcrumbs path={contents.data.path} onGo={openFolder} />
          )}
          {/* Sopra la barra, la frase dei caricamenti spenti (shape instance-effects §3). */}
          {uploadsOff && <UploadsOffLine />}
          <DriveToolbar
            search={search}
            sort={filters.sort}
            setSearch={setSearch}
            clearFilters={clearFilters}
            global={global}
            allRows={allQuery.data}
            peopleNames={peopleNames}
            projects={projects}
            me={viewer.personId}
            hiddenCount={canManage ? hiddenQuery.data?.length : undefined}
            searching={searching}
            searchField={
              <DriveSearchField
                query={ownQ ?? ""}
                onQuery={setQuery}
                inputRef={searchInput}
                onEnterResults={() =>
                  // I risultati arrivano dopo l'attesa: il primo appena c'è.
                  window.requestAnimationFrame(() =>
                    resultsRef.current?.querySelector<HTMLElement>("[data-drive-result]")?.focus(),
                  )
                }
              />
            }
          />
        </header>
        <div
          ref={bodyRef}
          data-drive-body
          className="min-h-0 flex-1 overflow-auto border-t border-rule"
        >
          {body}
        </div>
        {picker.element}
        <UploadAnnouncer uploads={uploads} />
        {project && canManage && linkingFor === project.code && (
          <LinkFolderDialog project={project} onClose={closeLinkFolder} />
        )}
        {project && creatingFolder && (
          <DriveFolderDialog
            title={t("drive.folders.newFolderTitle")}
            submitLabel={t("drive.folders.create")}
            onSubmit={(name) => createFolder.mutateAsync({ projectId: project.id, parentId: dir, name })}
            onClose={() => setCreatingFolder(false)}
          />
        )}
        {renamingFolder && (
          <DriveFolderDialog
            title={t("drive.folders.renameTitle", { name: renamingFolder.name })}
            submitLabel={t("drive.folders.save")}
            initialName={renamingFolder.name}
            onSubmit={(name) => updateFolder.mutateAsync({ id: renamingFolder.id, name })}
            onClose={() => setRenamingFolder(null)}
          />
        )}
        {project && movingFolder && (
          <MoveToFolderDialog
            projectId={project.id}
            name={movingFolder.name}
            current={movingFolder.parentId}
            excludeFolderId={movingFolder.id}
            onMove={(parentId) => updateFolder.mutateAsync({ id: movingFolder.id, parentId })}
            onClose={() => setMovingFolder(null)}
          />
        )}
        {movingFile && (
          <MoveToFolderDialog
            projectId={movingFile.projectId}
            name={movingFile.name}
            current={movingFile.driveFolderId}
            onMove={async (folderId) => {
              const out = await moveFile.mutateAsync({ id: movingFile.id, folderId });
              const place = placeName(out.file.driveFolderPath);
              toast.show(
                out.keptBoth
                  ? t("drive.folders.movedKeptBoth", { place, name: out.file.name })
                  : t("drive.folders.moved", { place }),
              );
            }}
            onClose={() => setMovingFile(null)}
          />
        )}
        {deletingFolder && (
          <Dialog
            title={t("drive.folders.deleteTitle", { name: deletingFolder.name })}
            description={t("drive.folders.deleteBody")}
            onClose={() => setDeletingFolder(null)}
            width={440}
            footer={
              <>
                <button type="button" className={secondaryButton} onClick={() => setDeletingFolder(null)}>
                  {t("drive.folders.cancel")}
                </button>
                <button
                  type="button"
                  data-autofocus
                  className={dangerSolidButton}
                  disabled={deleteFolder.isPending}
                  onClick={() => {
                    const folder = deletingFolder;
                    deleteFolder.mutate(folder.id, {
                      onSuccess: () => {
                        setDeletingFolder(null);
                        toast.show(t("drive.folders.deleted", { name: folder.name }));
                      },
                      onError: (e) => {
                        setDeletingFolder(null);
                        toast.error(
                          e instanceof Error && e.message === "invalid: folder_not_empty"
                            ? t("drive.folders.notEmpty", { name: folder.name })
                            : e instanceof Error && e.message === "forbidden"
                              ? t("drive.folders.forbidden")
                              : t("drive.folders.failed"),
                        );
                      },
                    });
                  }}
                >
                  {t("drive.folders.delete")}
                </button>
              </>
            }
          >
            {null}
          </Dialog>
        )}
        {project && adding && (
          <AddFromGoogleDialog project={project} onClose={() => setAdding(false)} />
        )}
        {project && unlinking && (
          <Dialog
            title={t("drive.unlink.title", { folder: unlinking.name, code: project.code })}
            description={t("drive.unlink.body", { count: unlinking.fileCount, code: project.code })}
            onClose={() => setUnlinking(null)}
            width={480}
            footer={
              <>
                <button
                  type="button"
                  className={secondaryButton}
                  onClick={() => setUnlinking(null)}
                >
                  {t("drive.unlink.cancel")}
                </button>
                <button
                  type="button"
                  data-autofocus
                  className={dangerSolidButton}
                  disabled={unlinkFolder.isPending}
                  onClick={() => {
                    const link = unlinking;
                    unlinkFolder.mutate(link.id, {
                      onSuccess: () => {
                        setUnlinking(null);
                        toast.show(t("drive.unlink.done", { name: link.name, code: project.code }));
                      },
                      onError: () => toast.error(t("drive.google.failed")),
                    });
                  }}
                >
                  {t("drive.unlink.confirm")}
                </button>
              </>
            }
          >
            {null}
          </Dialog>
        )}
        {choosing && (
          <Dialog
            title={t("drive.uploads.chooseTitle")}
            description={t("drive.uploads.chooseBody", { count: choosing.length })}
            onClose={() => setChoosing(null)}
            width={440}
            footer={
              <button type="button" className={secondaryButton} onClick={() => setChoosing(null)}>
                {t("drive.uploads.cancelChoice")}
              </button>
            }
          >
            <ul className="flex max-h-80 flex-col gap-px overflow-y-auto">
              {uploadTargets.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    className={itemClass}
                    onClick={() => {
                      const files = choosing;
                      setChoosing(null);
                      uploads.start(files, p.id);
                    }}
                  >
                    <span className="num w-10 shrink-0 text-xs font-semibold tracking-[0.02em]">
                      {p.code}
                    </span>
                    <span className="min-w-0 truncate text-ink-muted">{p.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          </Dialog>
        )}
      </section>
    </DropZone>
  );
}

/**
 * La barra del Drive: «Sort: Most used ▾» e i filtri a gettone (Type,
 * Source, Added by e, nella destinazione, Project), «Clear filters» quando
 * ce n'è uno. Tutto nell'indirizzo: indietro torna alla vista di prima.
 */
function DriveToolbar({
  search,
  sort,
  setSearch,
  clearFilters,
  global,
  allRows,
  peopleNames,
  projects,
  me,
  hiddenCount,
  searching,
  searchField,
}: {
  search: DriveSearch;
  sort: DriveSort;
  setSearch: (patch: Partial<DriveSearch>, replace?: boolean) => void;
  clearFilters: () => void;
  global: boolean;
  allRows: DriveFileRow[] | undefined;
  peopleNames: ReadonlyMap<string, string>;
  projects: Project[] | undefined;
  me: string;
  /** I nascosti (solo chi gestisce: per gli altri il filtro non c'è). */
  hiddenCount: number | undefined;
  /** Si sta cercando: l'ordine è la pertinenza, il menu dell'ordinamento sparisce. */
  searching: boolean;
  /** Il campo «Search files», in testa alla barra. */
  searchField: ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<"type" | "source" | "addedBy" | "prj" | null>(null);
  const set = (patch: Partial<DriveSearch>) => {
    setOpen(null);
    setSearch(patch, true);
  };
  // Chi ha aggiunto file, e i progetti che ne hanno: le scelte vengono dall'elenco intero.
  const adders = useMemo(() => {
    // R.1414 (scelta A di 46): un segnaposto non è una scelta, il filtro vuole l'id vero.
    const ids = [...new Set((allRows ?? []).map((r) => r.addedById))].filter(
      (id) => !isHiddenId(id),
    );
    return ids
      .map((id) => ({ id, name: peopleNames.get(id) ?? t("drive.row.someone") }))
      .sort((a, b) => (a.id === me ? -1 : b.id === me ? 1 : a.name.localeCompare(b.name)));
  }, [allRows, peopleNames, me, t]);
  const withFiles = useMemo(() => {
    const ids = new Set((allRows ?? []).map((r) => r.projectId));
    return (projects ?? []).filter((p) => ids.has(p.id));
  }, [allRows, projects]);

  const chip = (
    key: "type" | "source" | "addedBy" | "prj",
    name: string,
    summary: string | null,
    items: { value: string; label: ReactNode }[],
  ) => (
    <Chip
      name={name}
      summary={summary}
      open={open === key}
      onOpenChange={(o) => setOpen(o ? key : null)}
      onRemove={() => set({ [key]: undefined })}
    >
      <MenuGroup>
        {items.map((it) => (
          <RadioItem
            key={it.value}
            checked={search[key] === it.value}
            onSelect={() => set({ [key]: search[key] === it.value ? undefined : it.value })}
          >
            {it.label}
          </RadioItem>
        ))}
      </MenuGroup>
    </Chip>
  );

  const typeSummary =
    search.type && (DRIVE_TYPES as readonly string[]).includes(search.type)
      ? t(`drive.types.${search.type}`)
      : null;
  const sourceSummary =
    search.source && (DRIVE_SOURCES as readonly string[]).includes(search.source)
      ? t(`drive.sources.${search.source}`)
      : null;
  // Mai un id grezzo: una persona che non conosco è «someone».
  const adderSummary = search.addedBy
    ? (peopleNames.get(search.addedBy) ?? t("drive.row.someone"))
    : null;

  return (
    // Due righe decise, non lasciate al caso: sotto i 900 px della zona
    // dell'elenco (pannello agganciato, finestra stretta, lingua lunga) la
    // ricerca e l'ordinamento stanno sopra, i filtri sotto, sullo stesso bordo.
    <div role="toolbar" aria-label={t("drive.commands")} className="@container">
      <div className="flex items-center gap-2 @max-[900px]:flex-col @max-[900px]:items-start">
        <div className="flex min-w-0 items-center gap-2 compact:w-full">
          {searchField}
          {!searching && (
            <MenuButton
              menuLabel={t("drive.sort.label")}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm whitespace-nowrap text-ink-muted compact:h-11 transition-colors duration-[var(--duration-fast)] ease-out hover:bg-ink/6 hover:text-ink aria-expanded:bg-ink/8"
              label={
                <>
                  <span>{t("drive.sort.label")}:</span>
                  <span className="font-medium text-ink">{t(`drive.sort.${sort}`)}</span>
                  <Chevron />
                </>
              }
            >
              {(close) => (
                <MenuGroup>
                  {DRIVE_SORTS.map((s) => (
                    <RadioItem
                      key={s}
                      checked={s === sort}
                      onSelect={() => {
                        close();
                        setSearch({ sort: s === "most_used" ? undefined : s }, true);
                      }}
                    >
                      {t(`drive.sort.${s}`)}
                    </RadioItem>
                  ))}
                </MenuGroup>
              )}
            </MenuButton>
          )}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span aria-hidden="true" className="mx-1 h-5 w-px bg-rule @max-[900px]:hidden" />
          {global &&
            chip(
              "prj",
              t("drive.filters.project"),
              search.prj ?? null,
              withFiles.map((p) => ({
                value: p.code,
                label: (
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span className="num text-xs font-semibold">{p.code}</span>
                    <span className="truncate text-ink-muted">{p.name}</span>
                  </span>
                ),
              })),
            )}
          {chip(
            "type",
            t("drive.filters.type"),
            typeSummary,
            DRIVE_TYPES.map((v) => ({ value: v, label: t(`drive.types.${v}`) })),
          )}
          {/* La fonte (caricato o Google) solo dove c'è Google (area 6). */}
          {featureIntegrated("google") &&
            chip(
              "source",
              t("drive.filters.source"),
              sourceSummary,
              DRIVE_SOURCES.map((v) => ({ value: v, label: t(`drive.sources.${v}`) })),
            )}
          {chip(
            "addedBy",
            t("drive.filters.addedBy"),
            adderSummary,
            adders.map((p) => ({ value: p.id, label: p.name })),
          )}
          {hiddenCount !== undefined && (hiddenCount > 0 || search.hidden === "1") && (
            <button
              type="button"
              aria-pressed={search.hidden === "1" && !searching}
              aria-label={t("drive.hidden.chipLabel", { count: hiddenCount })}
              onClick={() =>
                setSearch(
                  search.hidden === "1" ? { hidden: undefined } : { hidden: "1", q: undefined },
                  true,
                )
              }
              className="inline-flex h-7 items-center gap-1.5 rounded-full border border-rule-strong px-2.5 text-sm text-ink-muted compact:h-11 transition-colors duration-[var(--duration-fast)] ease-out hover:bg-ink/6 hover:text-ink aria-pressed:border-ink/50 aria-pressed:bg-ink/10 aria-pressed:text-ink"
            >
              <HiddenGlyph />
              {t("drive.hidden.chip")}
              <span className="num text-ink-faint">{hiddenCount}</span>
            </button>
          )}
          {hasDriveFilter(
            hiddenCount === undefined ? { ...search, hidden: undefined } : search,
          ) && (
            <button type="button" className={quietButton} onClick={clearFilters}>
              {t("drive.filters.clear")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

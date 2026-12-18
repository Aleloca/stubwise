import { memo, useRef, type KeyboardEvent, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import type { DriveFileRow } from "../../data/types";
import { useCompact } from "../../layout/compact";
import { RowMoreMenu, type RowMenuItem } from "../../layout/compact/RowMoreMenu";
import { itemClass } from "../../tasks-ui/Menu";
import { PersonChip } from "../../tasks-ui/PersonChip";
import { MoreIcon } from "../task/parts";
import { MenuButton } from "../tasks/controls";
import { middleEllipsis, previewKind } from "./driveFilters";
import { formatDate } from "../../notifications/time";
import { modifiedLabel } from "./format";
import {
  DownloadGlyph,
  ErrorGlyph,
  ExternalGlyph,
  GoogleDriveGlyph,
  HiddenGlyph,
  OpenGlyph,
  Spinner,
  TypeGlyph,
  UnavailableGlyph,
} from "./glyphs";

// Una riga del Drive (shape drive.md §3): due linee, 56 px. Linea 1: codice,
// glifo del tipo, nome (ellissi a metà: l'estensione resta), il Drive di
// Google con la freccia d'uscita per un file Google. Linea 2: la prima riga
// del riassunto, o lo stato del contenuto quando non è pronto. A destra: chi
// l'ha aggiunto, la modifica (al passaggio le azioni rapide), le aperture
// degli ultimi 90 giorni. Nella destinazione `#/drive` anche il progetto, e
// la cartella sta sulla seconda linea. Nessuna striscia di reparto: non è
// una task.

export interface RowActions {
  /** Seleziona e apre il dettaglio (clic, Enter). */
  onOpen: (row: DriveFileRow) => void;
  /**
   * L'anteprima intera (Space) o «Open in Google Drive»: conta un'apertura.
   * `view` sono i file nell'ordine della vista (l'anteprima li scorre).
   */
  onPrimary: (row: DriveFileRow, view?: DriveFileRow[]) => void;
  onDownload: (row: DriveFileRow) => void;
  /** «Show again» su un nascosto (filtro «Hidden», solo chi gestisce). */
  onShowAgain?: (row: DriveFileRow) => void;
  /** «Hide from project» dal «⋯» della riga (file di cartella, solo chi gestisce). */
  onHide?: (row: DriveFileRow) => void;
  /** «Move…» in un'altra cartella nativa (4 dic 2026), se la riga lo permette (`permissions.move`). */
  onMove?: (row: DriveFileRow) => void;
}

/** La seconda linea: riassunto o stato del contenuto, in parole (mai solo colore). */
/**
 * Sviluppo prodotti, fetta 5 (S7): un file di una sottocartella del modello di
 * una cartella creata dal service account si legge «Analysis / nome file».
 */
function SubfolderPrefix({ row }: { row: DriveFileRow }) {
  const subfolder = row.folder?.subfolder;
  if (!subfolder) return null;
  return (
    <span data-drive-subfolder className="mr-1 shrink-0 text-ink-muted">
      {subfolder} /
    </span>
  );
}

function SecondLine({
  row,
  showFolder,
  showPath,
  hiddenByName,
}: {
  row: DriveFileRow;
  showFolder: boolean;
  /** La cartella nativa (4 dic 2026), nelle viste piatte (filtri, destinazione). */
  showPath: boolean;
  hiddenByName?: string;
}) {
  const { t, i18n } = useTranslation();
  const folder =
    showPath && row.driveFolderPath ? (
      <span title={row.driveFolderPath} className="mr-1 min-w-0 shrink truncate">
        {t("drive.folders.in", { path: row.driveFolderPath })} ·
      </span>
    ) : showFolder && row.folder ? (
      <span className="mr-1 shrink-0">{t("drive.folder.in", { name: row.folder.name })} ·</span>
    ) : null;
  let body;
  if (row.hidden && row.hiddenBy) {
    body = (
      <span className="flex min-w-0 items-center gap-1.5 text-ink-faint">
        <HiddenGlyph />
        <span className="num truncate">
          {t("drive.hidden.by", {
            name: hiddenByName ?? t("drive.row.someone"),
            date: formatDate(row.hiddenBy.at, i18n.language),
          })}
        </span>
      </span>
    );
  } else if (row.unavailable) {
    body = (
      <span className="flex min-w-0 items-center gap-1.5 text-ink-faint">
        <UnavailableGlyph />
        <span className="truncate">{t(`drive.unavailable.${row.unavailable}`)}</span>
      </span>
    );
  } else if (row.content === "processing") {
    body = (
      <span className="flex min-w-0 items-center gap-1.5 text-ink-muted">
        <Spinner />
        <span className="truncate">{t("drive.content.processing")}</span>
      </span>
    );
  } else if (row.content === "error") {
    body = (
      <span className="flex min-w-0 items-center gap-1.5 text-critical">
        <ErrorGlyph />
        <span className="truncate">{t("drive.content.error")}</span>
      </span>
    );
  } else if (row.content === "no_text" || row.content === "unsupported") {
    body = <span className="truncate text-ink-faint">{t(`drive.content.${row.content}`)}</span>;
  } else if (row.summaryLine) {
    body = (
      <span title={row.summaryLine} className="truncate">
        {row.summaryLine}
      </span>
    );
  } else {
    body = <span className="truncate text-ink-faint">{t("drive.content.noSummary")}</span>;
  }
  return (
    <span className="flex min-w-0 items-center text-sm text-ink-muted">
      {folder}
      {body}
    </span>
  );
}

/** Il numero delle aperture: tnum, «—» a zero; si dissolve dentro solo quando cambia. */
function Opens({ count }: { count: number }) {
  const { t } = useTranslation();
  const first = useRef(count);
  const changed = count !== first.current;
  const label = t("drive.opens.count", { count });
  return (
    <span title={label} className="block text-right">
      <span
        key={count}
        aria-hidden="true"
        data-opens={count}
        className={`num text-md ${count === 0 ? "text-ink-faint" : "font-semibold text-ink"} ${changed ? "drive-count-fade" : ""}`}
      >
        {count === 0 ? "—" : count}
      </span>
    </span>
  );
}

const quickButton =
  "grid size-7 place-items-center rounded-md text-ink-muted transition-colors duration-[var(--duration-fast)] ease-out hover:bg-ink/8 hover:text-ink";

export const DriveRow = memo(function DriveRow({
  row,
  global,
  projectName,
  personName,
  selected,
  current,
  focusable,
  arrived,
  actions,
  onKeyDown,
  onFocusRow,
  hiddenByName,
  showPath = global,
}: {
  row: DriveFileRow;
  /** Nella destinazione `#/drive`: colonna del progetto e cartella sulla seconda linea. */
  global: boolean;
  /** Il percorso della cartella nativa sulla seconda linea (vista piatta). */
  showPath?: boolean;
  projectName?: string;
  personName: string;
  selected: boolean;
  /** Aperto nel pannello di dettaglio. */
  current: boolean;
  /** Il posto nella tastiera della griglia (un solo `tabIndex=0`). */
  focusable: boolean;
  /** Appena caricato: prende il suo posto (200 ms). */
  arrived: boolean;
  actions: RowActions;
  onKeyDown: (e: KeyboardEvent<HTMLElement>, row: DriveFileRow) => void;
  onFocusRow: (row: DriveFileRow) => void;
  /** Chi l'ha nascosto (solo per un nascosto). */
  hiddenByName?: string;
}) {
  const { t, i18n } = useTranslation();
  const { head, tail } = middleEllipsis(row.name);
  const typeName =
    row.source === "google" ? t(`drive.googleTypes.${row.type}`) : t(`drive.types.${row.type}`);
  const opens = t("drive.opens.count", { count: row.opens90d });
  const label = global
    ? t("drive.row.labelProject", {
        code: row.code,
        project: projectName ?? row.projectCode,
        name: row.name,
        type: typeName,
        person: personName,
        opens,
      })
    : t("drive.row.label", { code: row.code, name: row.name, type: typeName, person: personName, opens });
  const kind = previewKind(row);
  const unavailable = row.unavailable !== null;
  const showAgain = row.hidden && row.permissions.hide ? actions.onShowAgain : undefined;
  const hide = !row.hidden && row.permissions.hide ? actions.onHide : undefined;
  const moveTo = row.permissions.move ? actions.onMove : undefined;
  const stop = (e: MouseEvent) => e.stopPropagation();
  const compact = useCompact();

  if (compact) {
    // Nel compatto (tappa 4): una scheda, il nome intero su due righe al
    // massimo, sotto la seconda linea di sempre e i dati (codice, progetto,
    // chi, aperture). Le azioni rapide del passaggio e il «⋯» di oggi stanno
    // in un solo «⋯» da 44 px, sempre visibile.
    const items: RowMenuItem[] = [];
    if (row.source === "google" && !unavailable) {
      items.push({ kind: "action", id: "google", label: t("drive.google.open"), onSelect: () => actions.onPrimary(row) });
    }
    if (row.source === "upload" && kind) {
      items.push({ kind: "action", id: "open", label: t("drive.detail.open"), onSelect: () => actions.onPrimary(row) });
    }
    if (row.source === "upload") {
      items.push({ kind: "action", id: "download", label: t("drive.detail.download"), onSelect: () => actions.onDownload(row) });
    }
    if (moveTo) items.push({ kind: "action", id: "move", label: t("drive.folders.move"), onSelect: () => moveTo(row) });
    if (hide) items.push({ kind: "action", id: "hide", label: t("drive.detail.hide"), onSelect: () => hide(row) });
    return (
      <div
        role="row"
        aria-label={label}
        aria-selected={selected}
        aria-current={current ? "true" : undefined}
        tabIndex={focusable ? 0 : -1}
        data-drive-row={row.code}
        data-compact-card=""
        onClick={() => actions.onOpen(row)}
        onKeyDown={(e) => onKeyDown(e, row)}
        onFocus={(e) => {
          if (e.target === e.currentTarget) onFocusRow(row);
        }}
        className={`relative flex items-start gap-2 border-b border-rule py-2.5 pr-1 pl-4 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus ${selected || current ? "bg-ink/10" : "active:bg-ink/6"} ${arrived ? "drive-arrive" : ""}`}
      >
        <span role="gridcell" className="flex min-w-0 flex-1 flex-col gap-1">
          <span className={`flex min-w-0 items-start gap-2 ${unavailable || row.hidden ? "text-ink-faint" : "text-ink"}`}>
            <span className="pt-0.5 text-ink-muted">
              <TypeGlyph type={row.type} />
            </span>
            <span data-drive-name className="line-clamp-2 min-w-0 text-md break-words">
              <SubfolderPrefix row={row} />
              {row.name}
            </span>
            {row.source === "google" && (
              <span title={t("drive.google.file")} className="flex shrink-0 items-center gap-0.5 pt-1 text-ink-muted">
                <GoogleDriveGlyph />
                <ExternalGlyph size={10} />
              </span>
            )}
          </span>
          <SecondLine row={row} showFolder={global} showPath={showPath} hiddenByName={hiddenByName} />
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted">
            <span className="num font-semibold tracking-[0.02em] text-ink">{row.code}</span>
            {global && <span className="num font-semibold tracking-[0.02em]">{row.projectCode}</span>}
            <PersonChip personId={row.addedById} />
            <span data-drive-modified className="num">{modifiedLabel(row.modifiedAt, t, i18n.language)}</span>
            <span className="num">{opens}</span>
          </span>
          {showAgain && (
            <button
              type="button"
              aria-label={t("drive.hidden.showAgainLabel", { code: row.code })}
              onClick={(e) => {
                stop(e);
                showAgain(row);
              }}
              className="inline-flex min-h-11 items-center self-start rounded-md border border-rule-strong bg-ground px-3 text-sm font-medium text-ink"
            >
              {t("drive.hidden.showAgain")}
            </button>
          )}
        </span>
        {items.length > 0 && (
          <span role="gridcell" onKeyDown={(e) => e.stopPropagation()}>
            <RowMoreMenu label={t("compact.rowActions", { name: row.code })} groups={[{ items }]} />
          </span>
        )}
      </div>
    );
  }

  return (
    <div
      role="row"
      aria-label={label}
      aria-selected={selected}
      aria-current={current ? "true" : undefined}
      tabIndex={focusable ? 0 : -1}
      data-drive-row={row.code}
      onClick={() => actions.onOpen(row)}
      onKeyDown={(e) => onKeyDown(e, row)}
      onFocus={(e) => {
        if (e.target === e.currentTarget) onFocusRow(row);
      }}
      className={`group/row @container relative flex h-14 cursor-default items-start gap-3 border-b border-rule pt-2 pr-3 pl-4 outline-none transition-colors duration-[var(--duration-fast)] ease-out [contain-intrinsic-size:auto_56px] [content-visibility:auto] has-[[aria-expanded=true]]:z-10 has-[[aria-expanded=true]]:[content-visibility:visible] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus ${selected || current ? "bg-ink/10" : "hover:bg-ink/6"} ${arrived ? "drive-arrive" : ""}`}
    >
      <span role="gridcell" className="num w-[72px] shrink-0 pt-[3px] text-xs font-semibold tracking-[0.02em] text-ink">
        {row.code}
      </span>
      {global && (
        <span role="gridcell" className="flex w-40 shrink-0 items-baseline gap-1.5 pt-px @max-[720px]:w-12">
          <span className="num text-xs font-semibold tracking-[0.02em] text-ink">{row.projectCode}</span>
          <span title={projectName} className="min-w-0 truncate text-sm text-ink-muted @max-[720px]:hidden">
            {projectName}
          </span>
        </span>
      )}
      <span role="gridcell" className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={`flex min-w-0 items-center gap-2 ${unavailable || row.hidden ? "text-ink-faint" : "text-ink"}`}>
          <span className="text-ink-muted">
            <TypeGlyph type={row.type} />
          </span>
          <span title={row.name} className="flex min-w-0 text-md">
            <SubfolderPrefix row={row} />
            <span className="truncate">{head}</span>
            {tail && <span className="shrink-0">{tail}</span>}
          </span>
          {row.source === "google" && (
            <span title={t("drive.google.file")} className="flex shrink-0 items-center gap-0.5 text-ink-muted">
              <GoogleDriveGlyph />
              <ExternalGlyph size={10} />
            </span>
          )}
        </span>
        <SecondLine row={row} showFolder={global} showPath={showPath} hiddenByName={hiddenByName} />
      </span>
      <span role="gridcell" className="relative -mt-px flex w-[140px] shrink-0 @max-[720px]:w-[22px]">
        <PersonChip personId={row.addedById} nameClassName="@max-[720px]:sr-only" />
      </span>
      <span role="gridcell" className="relative flex w-[76px] shrink-0 justify-end pt-[3px] @max-[720px]:hidden">
        <span
          title={modifiedLabel(row.modifiedAt, t, i18n.language)}
          className="num text-xs whitespace-nowrap text-ink-muted"
        >
          {modifiedLabel(row.modifiedAt, t, i18n.language)}
        </span>
      </span>
      <span role="gridcell" className="relative w-[124px] shrink-0">
        <Opens count={row.opens90d} />
        {/* Un nascosto: «Show again» sempre in vista (è l'azione della vista «Hidden»). */}
        {showAgain && (
          <span className="absolute top-1/2 right-9 -translate-y-1/2">
            <button
              type="button"
              aria-label={t("drive.hidden.showAgainLabel", { code: row.code })}
              onClick={(e) => {
                stop(e);
                showAgain(row);
              }}
              className="inline-flex h-7 items-center rounded-md border border-rule-strong bg-ground px-2 text-sm font-medium whitespace-nowrap text-ink transition-colors duration-[var(--duration-fast)] ease-out hover:bg-ink/6"
            >
              {t("drive.hidden.showAgain")}
            </button>
          </span>
        )}
        {/* Le azioni rapide al passaggio e col fuoco: nello spazio libero a sinistra del
            numero, nella colonna che resta sempre — mai in una che cade a 1024. */}
        <span className={`absolute top-1/2 right-9 hidden -translate-y-1/2 rounded-md bg-ground ${showAgain ? "" : "group-focus-within/row:flex group-hover/row:flex has-[[aria-expanded=true]]:flex"}`}>
          <span className={`flex items-center gap-0.5 rounded-md px-0.5 ${selected || current ? "bg-ink/10" : "bg-ink/6"}`}>
          {row.source === "google" && !unavailable && (
            <button
              type="button"
              tabIndex={-1}
              aria-label={t("drive.row.openGoogle", { code: row.code })}
              title={t("drive.google.open")}
              onClick={(e) => {
                stop(e);
                actions.onPrimary(row);
              }}
              className={quickButton}
            >
              <ExternalGlyph size={14} />
            </button>
          )}
          {row.source === "upload" && kind && (
            <button
              type="button"
              tabIndex={-1}
              aria-label={t("drive.row.open", { code: row.code })}
              title={t("drive.detail.open")}
              onClick={(e) => {
                stop(e);
                actions.onPrimary(row);
              }}
              className={quickButton}
            >
              <OpenGlyph />
            </button>
          )}
          {row.source === "upload" && (
            <button
              type="button"
              tabIndex={-1}
              aria-label={t("drive.row.download", { code: row.code })}
              title={t("drive.detail.download")}
              onClick={(e) => {
                stop(e);
                actions.onDownload(row);
              }}
              className={quickButton}
            >
              <DownloadGlyph />
            </button>
          )}
          {/* Il «⋯» della riga: «Move…» (cartelle native) e «Hide from project» (come nel dettaglio). */}
          {(hide || moveTo) && (
            <span onClick={stop} onKeyDown={(e) => e.stopPropagation()} className="inline-flex">
              <MenuButton
                menuLabel={t("drive.row.more", { code: row.code })}
                ariaLabel={t("drive.row.more", { code: row.code })}
                title={t("drive.row.more", { code: row.code })}
                align="right"
                // Fuori dal corpo che scorre del Drive: niente menu tagliati (PR #191).
                portal
                className={quickButton}
                label={<MoreIcon />}
              >
                {(close) => (
                  <>
                    {moveTo && (
                      <button
                        type="button"
                        role="menuitem"
                        tabIndex={-1}
                        className={itemClass}
                        onClick={() => {
                          close();
                          moveTo(row);
                        }}
                      >
                        {t("drive.folders.move")}
                      </button>
                    )}
                    {hide && (
                      <button
                        type="button"
                        role="menuitem"
                        tabIndex={-1}
                        className={itemClass}
                        onClick={() => {
                          close();
                          hide(row);
                        }}
                      >
                        {t("drive.detail.hide")}
                      </button>
                    )}
                  </>
                )}
              </MenuButton>
            </span>
          )}
          </span>
        </span>
      </span>
    </div>
  );
});

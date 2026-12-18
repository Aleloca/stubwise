import { useId, useMemo, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  useDriveReaderCount,
  useGoogleAccount,
  useGoogleFolders,
  useLinkFolder,
} from "../../data/queries";
import { onBeforePersonaChange } from "../../data/session";
import type { GoogleFolderChoice, Project } from "../../data/types";
import { hasModKey } from "../../platform/platform";
import { Dialog } from "../../tasks-ui/Dialog";
import { useToast } from "../../tasks-ui/Toast";
import { primaryButton, quietButton, secondaryButton } from "../tasks/controls";
import { ConnectGoogleStep } from "./GoogleAccountCard";
import { CheckGlyph, FolderGlyph } from "./glyphs";
import { PickerNote, PickerSearch, PickerSkeleton, optionClass, useListKeys } from "./Picker";

// «Link a Google folder» (shape drive-google.md §3, A2): un navigatore di
// cartelle simulato dentro Stubwise, con le briciole («My Drive › Clienti»)
// e la ricerca per nome. Doppio clic (o Enter) entra in una cartella che ne
// contiene altre, clic (o Enter) sceglie una cartella da collegare, ⌫ torna
// su. Le cartelle già collegate al progetto si leggono ma non si scelgono.
// Il momento focale: sotto la scelta, sempre visibile e legata al bottone
// (`aria-describedby`), la frase che dice chi leggerà cosa — tutti i membri
// del progetto, anche chi su Google non può aprirla — e con quale account.
// Senza account collegato il dialogo parte dal passo «Connect…».

const ROOT = ["My Drive"];

// Il dialogo è aperto per un progetto (il suo codice) o per nessuno: lo
// aprono il «⋯» della testata, lo stato vuoto e ⌘K («Link a Google folder
// to AUD», che prima porta al Drive del progetto). Lo mostra il Drive di
// quel progetto; un cambio di persona lo chiude.
let linkingFor: string | null = null;
const linkListeners = new Set<() => void>();
const emitLink = () => linkListeners.forEach((l) => l());

/** Apre «Link a Google folder» sul Drive del progetto `code`. */
export function openLinkFolder(code: string): void {
  linkingFor = code;
  emitLink();
}

/** Lo chiude (Cancel, Esc, collegata, cambio di persona, test). */
export function closeLinkFolder(): void {
  if (linkingFor === null) return;
  linkingFor = null;
  emitLink();
}

// Quanti Drive di ogni progetto sono montati: lasciato il Drive del progetto
// (nessuno più montato), il dialogo rimasto aperto per lui si chiude. Il
// controllo aspetta un microtask: StrictMode smonta e rimonta subito.
const mounted = new Map<string, number>();

/** Il Drive del progetto `code` si monta; la funzione restituita lo smonta. */
export function driveMountedFor(code: string): () => void {
  mounted.set(code, (mounted.get(code) ?? 0) + 1);
  return () => {
    mounted.set(code, (mounted.get(code) ?? 1) - 1);
    queueMicrotask(() => {
      if ((mounted.get(code) ?? 0) === 0 && linkingFor === code) closeLinkFolder();
    });
  };
}

onBeforePersonaChange(closeLinkFolder);

/** Il progetto per cui il dialogo è aperto, o `null`. */
export function useLinkFolderFor(): string | null {
  return useSyncExternalStore(
    (l) => {
      linkListeners.add(l);
      return () => linkListeners.delete(l);
    },
    () => linkingFor,
  );
}

/** Una riga del navigatore: una cartella da collegare o una che ne contiene altre. */
type Entry =
  | { kind: "folder"; folder: GoogleFolderChoice }
  | { kind: "dir"; name: string; path: string[]; folders: number };

const samePath = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((s, i) => s === b[i]);
const startsWith = (a: readonly string[], prefix: readonly string[]) =>
  prefix.every((s, i) => a[i] === s);

/** Cosa c'è dentro `path`: prima le cartelle che ne contengono altre, poi quelle da collegare. */
function entriesAt(folders: GoogleFolderChoice[], path: string[]): Entry[] {
  const dirs = new Map<string, number>();
  for (const f of folders) {
    if (f.path.length > path.length && startsWith(f.path, path)) {
      const name = f.path[path.length]!;
      dirs.set(name, (dirs.get(name) ?? 0) + 1);
    }
  }
  const own = folders.filter((f) => samePath(f.path, path));
  return [
    ...[...dirs.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, n]): Entry => ({ kind: "dir", name, path: [...path, name], folders: n })),
    ...own
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((folder): Entry => ({ kind: "folder", folder })),
  ];
}

export function LinkFolderDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const { t } = useTranslation();
  const account = useGoogleAccount();
  const connected = account.data?.status === "connected";
  return (
    <Dialog
      title={t("drive.link.title", { code: project.code })}
      onClose={onClose}
      width={560}
      footer={
        connected ? undefined : (
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t("drive.link.cancel")}
          </button>
        )
      }
    >
      {account.isPending ? (
        <PickerSkeleton />
      ) : connected ? (
        <FolderPicker project={project} email={account.data!.email} onClose={onClose} />
      ) : (
        <ConnectGoogleStep />
      )}
    </Dialog>
  );
}

function FolderPicker({
  project,
  email,
  onClose,
}: {
  project: Project;
  email: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const folders = useGoogleFolders(project.id);
  const link = useLinkFolder();
  const keys = useListKeys();
  const warningId = useId();
  const [path, setPath] = useState<string[]>(ROOT);
  const [q, setQ] = useState("");
  const [chosen, setChosen] = useState<GoogleFolderChoice | null>(null);
  // Chi leggerà: la regola di chi vede il Drive (membri e full admin), senza Claude.
  const readers = useDriveReaderCount(project.id).data;

  const needle = q.trim().toLowerCase();
  const entries: Entry[] = useMemo(() => {
    // Build app (F5b, review 1): Google non dà il percorso senza una chiamata per
    // cartella, e il server manda `path: []`: quelle cartelle stanno nella radice.
    const all = (folders.data ?? []).map((f) => (f.path.length > 0 ? f : { ...f, path: ROOT }));
    if (!needle) return entriesAt(all, path);
    return all
      .filter((f) => f.name.toLowerCase().includes(needle))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((folder) => ({ kind: "folder", folder }));
  }, [folders.data, path, needle]);

  const enter = (to: string[]) => {
    setPath(to);
    setQ("");
  };
  const pick = (folder: GoogleFolderChoice) => {
    if (!folder.alreadyLinked) setChosen(folder);
  };
  const confirm = () => {
    if (!chosen || link.isPending) return;
    link.mutate(
      { projectId: project.id, googleFolderId: chosen.googleFolderId },
      {
        onSuccess: (view) => {
          onClose();
          toast.show(
            // Build app: i file li legge il worker, dopo (review F5b, 4).
            view.syncing
              ? t("drive.link.requested", { name: view.name })
              : t("drive.link.linked", { name: view.name, count: view.fileCount }),
          );
        },
        // Sviluppo prodotti, fetta 5: una cartella del Drive di un altro progetto non si collega.
        onError: (error) => {
          if (error instanceof Error && error.message === "folder_in_use") toast.error(t("drive.link.inUse"));
        },
      },
    );
  };

  const onEntryKey = (e: KeyboardEvent<HTMLElement>, entry: Entry) => {
    if (e.key === "Enter" && !hasModKey(e)) {
      e.preventDefault();
      if (entry.kind === "dir") enter(entry.path);
      else pick(entry.folder);
    } else if (e.key === " " && entry.kind === "folder") {
      e.preventDefault();
      pick(entry.folder);
    } else if (e.key === "Backspace" && path.length > 1 && !needle) {
      e.preventDefault();
      enter(path.slice(0, -1));
    }
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Enter" && hasModKey(e)) {
      e.preventDefault();
      confirm();
    }
  };

  // Un solo posto nella tastiera, sempre: la scelta se è in vista, altrimenti la prima riga.
  const chosenAt = entries.findIndex(
    (e) => e.kind === "folder" && e.folder.googleFolderId === chosen?.googleFolderId,
  );
  const tabStop = chosenAt >= 0 ? chosenAt : 0;

  let list;
  if (folders.isError) {
    list = (
      <PickerNote
        action={
          <button type="button" className={quietButton} onClick={() => void folders.refetch()}>
            {t("drive.link.retry")}
          </button>
        }
      >
        {t("drive.link.error")}
      </PickerNote>
    );
  } else if (folders.isPending) {
    list = <PickerSkeleton />;
  } else if (entries.length === 0) {
    list = <PickerNote>{needle ? t("drive.link.noMatch", { q: q.trim() }) : t("drive.link.empty")}</PickerNote>;
  } else {
    list = (
      <div
        ref={keys.list}
        role="listbox"
        aria-label={t("drive.link.list")}
        onKeyDown={keys.onListKeyDown}
        className="-mx-1 flex h-[236px] flex-col gap-px overflow-y-auto px-1"
      >
        {entries.map((entry, i) => {
          const disabled = entry.kind === "folder" && entry.folder.alreadyLinked;
          const selected = entry.kind === "folder" && entry.folder.googleFolderId === chosen?.googleFolderId;
          // Build app (F5b): Google non dà né il percorso né il conteggio senza una
          // chiamata per cartella; quello che manca non si scrive.
          const files =
            entry.kind === "folder" && entry.folder.fileCount !== null
              ? t("drive.link.files", { count: entry.folder.fileCount })
              : "";
          const meta =
            entry.kind === "dir"
              ? t("drive.link.folders", { count: entry.folders })
              : entry.folder.alreadyLinked
                ? t("drive.link.already")
                : needle
                  ? [entry.folder.path.join(" › "), files].filter((x) => x !== "").join(" · ")
                  : files;
          return (
            <div
              key={entry.kind === "dir" ? `dir:${entry.name}` : entry.folder.googleFolderId}
              role="option"
              aria-selected={selected}
              aria-disabled={disabled || undefined}
              tabIndex={i === tabStop ? 0 : -1}
              onClick={() => (entry.kind === "folder" ? pick(entry.folder) : undefined)}
              onDoubleClick={() => (entry.kind === "dir" ? enter(entry.path) : undefined)}
              onKeyDown={(e) => onEntryKey(e, entry)}
              className={optionClass}
            >
              <span className={disabled ? "text-ink-faint" : "text-ink-muted"}>
                <FolderGlyph />
              </span>
              <span className="min-w-0 flex-1 truncate">
                {entry.kind === "dir" ? entry.name : entry.folder.name}
              </span>
              {selected && (
                <span className="text-ink">
                  <CheckGlyph />
                </span>
              )}
              <span className="num max-w-[50%] shrink-0 truncate text-sm text-ink-faint">{meta}</span>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3" onKeyDown={onKeyDown}>
      <div className="flex min-w-0 items-center gap-3">
        <nav aria-label={t("drive.link.crumbs")} className="min-w-0 flex-1">
          <ol className="flex min-w-0 items-center text-sm">
            {path.map((seg, i) => {
              const last = i === path.length - 1;
              return (
                <li key={`${i}:${seg}`} className="flex min-w-0 items-center">
                  {i > 0 && (
                    <span aria-hidden="true" className="px-1 text-ink-faint">
                      ›
                    </span>
                  )}
                  {last && !needle ? (
                    <span aria-current="location" className="truncate font-semibold text-ink">
                      {seg}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => enter(path.slice(0, i + 1))}
                      className="truncate rounded-sm px-0.5 text-ink-muted transition-colors duration-[var(--duration-fast)] ease-out hover:text-ink hover:underline"
                    >
                      {seg}
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
        </nav>
        <div className="w-52 shrink-0">
          <PickerSearch
            label={t("drive.link.search")}
            value={q}
            onChange={setQ}
            onKeyDown={keys.enterFromSearch}
          />
        </div>
      </div>
      <div className="border-y border-rule py-1">{list}</div>
      <p id={warningId} className={`min-h-[60px] text-md ${chosen ? "text-ink" : "text-ink-muted"}`}>
        {chosen && readers !== undefined
          ? t("drive.link.warning", {
              code: project.code,
              count: readers,
              folder: chosen.name,
              email,
            })
          : t("drive.link.pick")}
      </p>
      {/* QB1 = b *(M)*: la cartella si ricontrolla da sola ogni giorno (riga di 46, O). */}
      <p className="text-sm text-ink-muted">{t("drive.link.daily")}</p>
      {link.isError && (
        <p role="alert" className="text-sm text-critical">
          {t("drive.google.failed")}
        </p>
      )}
      <div className="-mx-5 -mb-5 flex items-center justify-end gap-2 border-t border-rule px-5 py-3">
        <p className="mr-auto hidden text-xs text-ink-faint sm:block">{t("drive.link.keys")}</p>
        <button type="button" className={secondaryButton} onClick={onClose}>
          {t("drive.link.cancel")}
        </button>
        <button
          type="button"
          className={`${primaryButton} disabled:opacity-40`}
          disabled={!chosen || readers === undefined || link.isPending}
          aria-describedby={warningId}
          aria-keyshortcuts="Meta+Enter"
          onClick={confirm}
        >
          {t("drive.link.confirm")}
        </button>
      </div>
    </div>
  );
}

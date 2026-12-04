import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDriveFolders } from "../../data/queries";
import type { DriveFolderView } from "../../data/types";
import { Dialog } from "../../tasks-ui/Dialog";
import { primaryButton, secondaryButton } from "../tasks/controls";
import { FolderGlyph } from "./glyphs";

// «Move…» (4 dic 2026): dove portare un file caricato o una cartella nativa,
// scegliendo nell'albero del progetto (la radice in testa, poi le cartelle in
// profondità, rientrate). Per una cartella l'albero non offre lei né le sue
// discendenti (un ciclo il server lo rifiuterebbe comunque: `invalid_move`).
// Il posto attuale è segnato e non si conferma.

interface Place {
  id: string | null;
  name: string;
  depth: number;
}

/** L'albero in profondità, per nome a ogni livello, senza `exclude` e i suoi discendenti. */
function placesOf(folders: DriveFolderView[], rootName: string, exclude: string | null): Place[] {
  const children = new Map<string | null, DriveFolderView[]>();
  for (const f of folders) {
    const list = children.get(f.parentId) ?? [];
    list.push(f);
    children.set(f.parentId, list);
  }
  const out: Place[] = [{ id: null, name: rootName, depth: 0 }];
  const walk = (parent: string | null, depth: number) => {
    for (const f of [...(children.get(parent) ?? [])].sort((a, b) => a.name.localeCompare(b.name))) {
      if (f.id === exclude) continue;
      out.push({ id: f.id, name: f.name, depth });
      walk(f.id, depth + 1);
    }
  };
  walk(null, 1);
  return out;
}

export function MoveToFolderDialog({
  projectId,
  name,
  current,
  excludeFolderId = null,
  onMove,
  onClose,
}: {
  projectId: string;
  /** Il nome di ciò che si sposta (il titolo). */
  name: string;
  /** Dove sta ora (null = la radice). */
  current: string | null;
  /** Spostando una cartella: lei, che non può andare dentro sé stessa. */
  excludeFolderId?: string | null;
  /** Sposta; rifiuta con l'errore del livello dati. */
  onMove: (folderId: string | null) => Promise<unknown>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const group = useId();
  const tree = useDriveFolders(projectId);
  const places = useMemo(
    () => placesOf(tree.data?.items ?? [], t("drive.folders.root"), excludeFolderId),
    [tree.data, t, excludeFolderId],
  );
  const [chosen, setChosen] = useState<string | null>(current);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function move() {
    setPending(true);
    setError(null);
    try {
      await onMove(chosen);
      onClose();
    } catch (e) {
      const message = e instanceof Error ? e.message : "";
      setError(
        message === "invalid: invalid_move"
          ? t("drive.folders.cantMoveInside")
          : message === "invalid: name_taken"
            ? t("drive.folders.nameTaken", { name })
            : message === "invalid: too_deep"
              ? t("drive.folders.tooDeep")
              : message === "forbidden"
              ? t("drive.folders.forbidden")
              : t("drive.folders.failed"),
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      title={t("drive.folders.moveTitle", { name })}
      onClose={onClose}
      width={440}
      footer={(dismiss) => (
        <>
          <button type="button" className={secondaryButton} onClick={dismiss}>
            {t("drive.folders.cancel")}
          </button>
          <button
            type="button"
            className={primaryButton}
            disabled={pending || chosen === current || !tree.data}
            onClick={() => void move()}
          >
            {t("drive.folders.moveHere")}
          </button>
        </>
      )}
    >
      <div role="radiogroup" aria-label={t("drive.folders.moveTitle", { name })} className="-mx-2 flex max-h-80 flex-col overflow-y-auto">
        {places.map((p) => {
          const here = p.id === current;
          return (
            <label
              key={p.id ?? "root"}
              style={{ paddingLeft: `${8 + p.depth * 16}px` }}
              className="flex min-h-9 cursor-pointer items-center gap-2 rounded-md pr-2 text-md text-ink transition-colors duration-[var(--duration-fast)] ease-out hover:bg-ink/6 has-[:checked]:bg-ink/8 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-focus"
            >
              <input
                type="radio"
                name={group}
                checked={chosen === p.id}
                onChange={() => setChosen(p.id)}
                className="sr-only"
              />
              <span className="text-ink-muted">
                <FolderGlyph />
              </span>
              <span className="min-w-0 truncate">{p.name}</span>
              {here && <span className="text-xs text-ink-faint">· {t("drive.folders.moveCurrent")}</span>}
            </label>
          );
        })}
      </div>
      {error && (
        <p role="alert" className="mt-3 text-sm text-critical">
          {error}
        </p>
      )}
    </Dialog>
  );
}

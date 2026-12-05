import { useTranslation } from "react-i18next";
import type { DriveFolderView } from "../../data/types";
import { itemClass } from "../../tasks-ui/Menu";
import { MoreIcon, ghostButton } from "../task/parts";
import { MenuButton } from "../tasks/controls";
import { FolderGlyph } from "./glyphs";

// Una cartella nativa del Drive nell'elenco (4 dic 2026): una riga della
// griglia, in testa, prima dei gruppi Google. Il nome apre la cartella
// (`?dir=`); il «⋯» ha «Rename», «Move…» e «Delete» secondo i permessi che dà
// il server. La riga della cartella radice di un cliente (fetta 2) porterà il
// segno «cliente»: per ora `clientId` non si mostra.

export interface FolderActions {
  onOpen: (folder: DriveFolderView) => void;
  onRename: (folder: DriveFolderView) => void;
  onMove: (folder: DriveFolderView) => void;
  onDelete: (folder: DriveFolderView) => void;
}

export function DriveFolderRow({ folder, actions }: { folder: DriveFolderView; actions: FolderActions }) {
  const { t } = useTranslation();
  const { rename, move, delete: remove } = folder.permissions;
  const item = (label: string, run: () => void, close: () => void) => (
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
  return (
    <div
      role="row"
      data-drive-folder-row={folder.id}
      className="group/dfolder flex h-11 items-center gap-2 border-b border-rule pr-3 pl-2"
    >
      <span role="gridcell" className="flex min-w-0 flex-1 items-center">
        <button
          type="button"
          aria-label={t("drive.folders.open", { name: folder.name })}
          onClick={() => actions.onOpen(folder)}
          className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left transition-colors duration-[var(--duration-fast)] ease-out hover:bg-ink/6 focus-visible:outline-2 focus-visible:outline-focus"
        >
          <span className="text-ink-muted">
            <FolderGlyph />
          </span>
          <span className="truncate text-md font-medium text-ink">{folder.name}</span>
        </button>
      </span>
      {(rename || move || remove) && (
        <span role="gridcell">
          <MenuButton
            menuLabel={t("drive.folders.actions", { name: folder.name })}
            ariaLabel={t("drive.folders.actions", { name: folder.name })}
            title={t("drive.folders.actions", { name: folder.name })}
            align="right"
            // Fuori dal corpo che scorre del Drive: niente menu tagliati (PR #191).
            portal
            className={`${ghostButton} w-7 justify-center px-0 opacity-70 group-hover/dfolder:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100`}
            label={<MoreIcon />}
          >
            {(close) => (
              <>
                {rename && item(t("drive.folders.rename"), () => actions.onRename(folder), close)}
                {move && item(t("drive.folders.move"), () => actions.onMove(folder), close)}
                {remove && item(t("drive.folders.delete"), () => actions.onDelete(folder), close)}
              </>
            )}
          </MenuButton>
        </span>
      )}
    </div>
  );
}

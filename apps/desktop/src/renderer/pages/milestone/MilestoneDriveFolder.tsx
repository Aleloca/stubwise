import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MilestoneFolderError } from "../../data/drive/milestoneFolders";
import {
  useCreateMilestoneFolder,
  useFolderLinks,
  useSetMilestoneFolder,
  useUnsetMilestoneFolder,
} from "../../data/queries";
import type { Milestone } from "../../data/types";
import { inputClass } from "../../tasks-ui/Dialog";
import { useToast } from "../../tasks-ui/Toast";
import { ExternalGlyph, FolderGlyph } from "../drive/glyphs";
import { ErrorLine } from "../entry/parts";
import { Section, ghostButton, smallPrimary, smallSecondary } from "../task/parts";

// La cartella Google del traguardo (sviluppo prodotti, fetta 5, D3, D10): una
// per traguardo. Con la cartella: nome e «Open on Google» per chi vede la
// pagina; «Move…» (a un altro traguardo del progetto) e «Unlink» per chi ha
// `drive.manage`. Senza: «Create Google folder» (la crea il service account
// dell'istanza nella madre del progetto, con le sottocartelle del modello) e
// «Link a project folder…» (una delle cartelle Google già collegate al
// progetto). `canManage` lo calcola il server: la pagina lo legge, non lo
// deduce. Slegare non tocca Google: la cartella resta collegata al progetto.

type Mode = "idle" | "link" | "move";

export function MilestoneDriveFolderSection({
  milestone,
  milestones,
  canManage,
}: {
  milestone: Milestone;
  /** I traguardi del progetto (la scelta di «Move…»). */
  milestones: readonly Milestone[];
  canManage: boolean;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const folder = milestone.driveFolder ?? null;
  const create = useCreateMilestoneFolder();
  const set = useSetMilestoneFolder();
  const unset = useUnsetMilestoneFolder();
  const [mode, setMode] = useState<Mode>("idle");
  const [error, setError] = useState<string | null>(null);
  const busy = create.isPending || set.isPending || unset.isPending;
  const errorText = (code: MilestoneFolderError) =>
    t(`overview.milestones.page.folder.errors.${code}`, { defaultValue: t("overview.milestones.page.folder.errors.failed") });

  /** Una scrittura: il rifiuto in parole sotto la scheda, il successo con un avviso. */
  async function run(call: () => Promise<{ ok: true } | { ok: false; error: MilestoneFolderError }>, done: string) {
    setError(null);
    const r = await call().catch(() => null);
    if (!r) return setError(errorText("failed"));
    if (!r.ok) return setError(errorText(r.error));
    setMode("idle");
    toast.show(done);
  }

  const projectId = milestone.projectId;
  return (
    <Section title={t("overview.milestones.page.folder.title")} level={2}>
      <div data-milestone-folder className="flex flex-col gap-2">
        {folder ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-ink-muted">
              <FolderGlyph />
            </span>
            <span className="min-w-0 truncate text-md font-medium text-ink">{folder.name}</span>
            <a
              href={folder.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-sm text-ink-muted underline-offset-4 hover:text-ink hover:underline compact:min-h-11"
            >
              {t("overview.milestones.page.folder.open")}
              <ExternalGlyph />
            </a>
            {canManage && mode === "idle" && (
              <span className="ml-auto flex gap-1">
                <button type="button" className={ghostButton} disabled={busy} onClick={() => setMode("move")}>
                  {t("overview.milestones.page.folder.move")}
                </button>
                <button
                  type="button"
                  className={ghostButton}
                  disabled={busy}
                  onClick={() =>
                    void run(() => unset.mutateAsync({ projectId, milestoneId: milestone.id }), t("overview.milestones.page.folder.unlinked", { name: folder.name }))
                  }
                >
                  {t("overview.milestones.page.folder.unlink")}
                </button>
              </span>
            )}
          </div>
        ) : (
          <p className="text-sm text-ink-muted">{t("overview.milestones.page.folder.none")}</p>
        )}
        {folder?.viaServiceAccount && <p className="text-xs text-ink-muted">{t("overview.milestones.page.folder.viaServiceAccount")}</p>}
        {!folder && canManage && mode === "idle" && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={smallPrimary}
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const r = await create.mutateAsync({ projectId, milestoneId: milestone.id });
                  return r.ok ? { ok: true as const } : r;
                }, t("overview.milestones.page.folder.created", { name: milestone.name }))
              }
            >
              {create.isPending ? t("overview.milestones.page.folder.creating") : t("overview.milestones.page.folder.create")}
            </button>
            <button type="button" className={smallSecondary} disabled={busy} onClick={() => setMode("link")}>
              {t("overview.milestones.page.folder.link")}
            </button>
          </div>
        )}
        {!folder && canManage && mode === "idle" && <p className="text-xs text-ink-muted">{t("overview.milestones.page.folder.createHint")}</p>}
        {mode === "link" && (
          <LinkPicker
            projectId={projectId}
            busy={busy}
            onCancel={() => setMode("idle")}
            onPick={(linkId, name) =>
              void run(async () => {
                const r = await set.mutateAsync({ projectId, milestoneId: milestone.id, folderLinkId: linkId });
                return r.ok ? { ok: true as const } : r;
              }, t("overview.milestones.page.folder.linked", { name }))
            }
          />
        )}
        {mode === "move" && folder && (
          <MovePicker
            current={milestone}
            milestones={milestones}
            busy={busy}
            onCancel={() => setMode("idle")}
            onPick={(target) =>
              void run(async () => {
                const r = await set.mutateAsync({ projectId, milestoneId: target.id, folderLinkId: folder.linkId });
                return r.ok ? { ok: true as const } : r;
              }, t("overview.milestones.page.folder.moved", { name: folder.name, milestone: target.name }))
            }
          />
        )}
        {error && <ErrorLine>{error}</ErrorLine>}
      </div>
    </Section>
  );
}

/** «Link a project folder…»: una delle cartelle Google già collegate al progetto. */
function LinkPicker({
  projectId,
  busy,
  onPick,
  onCancel,
}: {
  projectId: string;
  busy: boolean;
  onPick: (linkId: string, name: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const links = useFolderLinks(projectId);
  const [choice, setChoice] = useState("");
  const items = links.data ?? [];
  const picked = items.find((l) => l.id === choice);
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {t("overview.milestones.page.folder.linkLabel")}
      </label>
      {links.isPending && links.fetchStatus !== "idle" ? (
        <p className="text-sm text-ink-faint">{t("taskUi.states.loading")}</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-ink-muted">{t("overview.milestones.page.folder.noProjectFolders")}</p>
      ) : (
        <select id={id} value={choice} onChange={(e) => setChoice(e.target.value)} className={`${inputClass} max-w-[420px]`}>
          <option value="">{t("overview.milestones.page.folder.choose")}</option>
          {items.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      )}
      <div className="flex gap-2">
        <button type="button" className={smallPrimary} disabled={!picked || busy} onClick={() => picked && onPick(picked.id, picked.name)}>
          {t("overview.milestones.page.folder.linkSubmit")}
        </button>
        <button type="button" className={smallSecondary} onClick={onCancel}>
          {t("overview.milestones.page.folder.cancel")}
        </button>
      </div>
    </div>
  );
}

/** «Move…»: la cartella va a un altro traguardo del progetto (uno che non ne ha già una). */
function MovePicker({
  current,
  milestones,
  busy,
  onPick,
  onCancel,
}: {
  current: Milestone;
  milestones: readonly Milestone[];
  busy: boolean;
  onPick: (target: Milestone) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const others = milestones.filter((m) => m.projectId === current.projectId && m.id !== current.id);
  const [choice, setChoice] = useState("");
  const picked = others.find((m) => m.id === choice);
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {t("overview.milestones.page.folder.moveLabel")}
      </label>
      {others.length === 0 ? (
        <p className="text-sm text-ink-muted">{t("overview.milestones.page.folder.noOtherMilestones")}</p>
      ) : (
        <select id={id} value={choice} onChange={(e) => setChoice(e.target.value)} className={`${inputClass} max-w-[420px]`}>
          <option value="">{t("overview.milestones.page.folder.chooseMilestone")}</option>
          {others.map((m) => (
            <option key={m.id} value={m.id} disabled={!!m.driveFolder}>
              {m.driveFolder ? t("overview.milestones.page.folder.hasFolder", { name: m.name }) : m.name}
            </option>
          ))}
        </select>
      )}
      <div className="flex gap-2">
        <button type="button" className={smallPrimary} disabled={!picked || busy} onClick={() => picked && onPick(picked)}>
          {t("overview.milestones.page.folder.moveSubmit")}
        </button>
        <button type="button" className={smallSecondary} onClick={onCancel}>
          {t("overview.milestones.page.folder.cancel")}
        </button>
      </div>
    </div>
  );
}

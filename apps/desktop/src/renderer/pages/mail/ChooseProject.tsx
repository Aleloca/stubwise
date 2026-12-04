import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useProjects } from "../../data/queries";
import type { MailProposalView } from "../../data/types";
import { MenuGroup, itemClass } from "../../tasks-ui/Menu";
import { WorkingRing } from "../claude/conversation/parts";
import { MenuButton } from "../tasks/controls";

/**
 * «Which project is this about?»: una riga per candidato, «Another project…»
 * per gli altri progetti che chi guarda vede (posta, 4 dic 2026: il modello
 * sceglie solo fra i progetti dei destinatari, e quello giusto può mancare),
 * «Nothing to do» = Ignora. Il calendario sceglie solo fra i candidati.
 */
export function ChooseProject({
  view,
  chosen,
  busy,
  onChoose,
  onNone,
}: {
  view: MailProposalView;
  chosen: string | null;
  busy: boolean;
  onChoose: (projectId: string) => void;
  onNone: () => void;
}) {
  const { t } = useTranslation();
  const projects = useProjects().data;
  const action = view.proposal.actions.find((a) => a.fn === "chooseProject")!;
  const ids = (action.args.projectIds as string[] | undefined) ?? [];
  const others =
    view.proposal.source === "calendar" ? [] : (projects ?? []).filter((x) => !ids.includes(x.id));
  const row =
    "flex min-h-10 w-full items-center gap-2 rounded-md border border-rule px-3 text-left text-md text-ink transition-colors duration-[var(--duration-fast)] ease-out hover:bg-ink/6 disabled:opacity-40";
  if (chosen) {
    const p = projects?.find((x) => x.id === chosen);
    return (
      <p role="status" className="flex items-center gap-2 text-sm text-ink-muted">
        <WorkingRing size={10} />
        {t("mail.proposal.analysingFor", { code: p?.code ?? "" })}
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-1.5">
      {ids.map((id) => {
        const p = projects?.find((x) => x.id === id);
        if (!p) return null;
        return (
          <li key={id}>
            <button type="button" className={row} disabled={busy} onClick={() => onChoose(id)}>
              <span className="num w-9 shrink-0 text-xs font-semibold tracking-[0.02em]">{p.code}</span>
              <span className="min-w-0 truncate">{p.name}</span>
            </button>
          </li>
        );
      })}
      {others.length > 0 && (
        <li>
          <MenuButton
            menuLabel={t("mail.proposal.otherProject")}
            className={row}
            wrapperClassName="flex min-w-0"
            disabled={busy}
            label={t("mail.proposal.otherProject")}
            // In un portal: la Home e la Posta tengono la card in contenitori con overflow (5 dic 2026).
            portal
            initialFocus="input"
          >
            {(close) => <OtherProjects projects={others} onPick={(id) => { close(); onChoose(id); }} />}
          </MenuButton>
        </li>
      )}
      <li>
        <button type="button" className={`${row} text-ink-muted`} disabled={busy} onClick={onNone}>
          {t("mail.proposal.none")}
        </button>
      </li>
    </ul>
  );
}

/**
 * Gli altri progetti, con la ricerca in cima (il fuoco parte lì): filtra per
 * codice e nome, Invio sceglie il primo, ↓ scende alle voci.
 */
function OtherProjects({
  projects,
  onPick,
}: {
  projects: readonly { id: string; code: string; name: string }[];
  onPick: (projectId: string) => void;
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const shown = needle
    ? projects.filter((p) => `${p.code} ${p.name}`.toLowerCase().includes(needle))
    : projects;
  // Larghezza fissa: filtrando, il menu non si restringe sotto il cursore.
  return (
    <div className="flex w-72 flex-col">
      <input
        type="search"
        aria-label={t("mail.proposal.searchProjects")}
        placeholder={t("mail.proposal.searchProjects")}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          // Invio durante una composizione (IME) conferma il testo, non sceglie.
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          if (shown[0]) onPick(shown[0].id);
        }}
        // In cima anche scorrendo l'elenco.
        className="sticky top-0 z-10 mb-1 h-8 w-full shrink-0 rounded-md border border-rule bg-surface px-2 text-sm text-ink outline-none placeholder:text-ink-faint focus-visible:border-rule-strong"
      />
      {shown.length === 0 ? (
        <p className="px-2 py-1.5 text-xs text-ink-muted">{t("mail.proposal.noProjectsMatch")}</p>
      ) : (
        <MenuGroup>
          {shown.map((p) => (
            <button
              key={p.id}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className={itemClass}
              onClick={() => onPick(p.id)}
            >
              <span className="num w-9 shrink-0 text-xs font-semibold">{p.code}</span>
              <span className="min-w-0 truncate">{p.name}</span>
            </button>
          ))}
        </MenuGroup>
      )}
    </div>
  );
}

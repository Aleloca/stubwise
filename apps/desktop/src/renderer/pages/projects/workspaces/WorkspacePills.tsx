import { useLinkProps, useRouterState } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useProjects, useWorkspaces } from "../../../data/queries";
import { MenuGroup } from "../../../tasks-ui/Menu";
import { MenuButton } from "../../tasks/controls";
import { NewWorkspaceDialog } from "./dialogs";

function ScopePill({
  workspace,
  current,
  count,
  children,
}: {
  workspace: string | undefined;
  current: boolean;
  count?: number;
  children: ReactNode;
}) {
  const props = useLinkProps({ to: "/projects", search: (workspace ? { workspace } : {}) as never });
  return (
    <a
      {...props}
      aria-current={current ? "page" : undefined}
      data-workspace={workspace ?? "all"}
      className="flex min-h-11 items-center gap-2 rounded-full px-3.5 text-sm whitespace-nowrap text-ink-muted outline-none focus-visible:ring-2 focus-visible:ring-focus aria-[current=page]:bg-ink/10 aria-[current=page]:font-medium aria-[current=page]:text-ink"
    >
      {children}
      {count !== undefined && <span className="num text-xs text-ink-faint">{count}</span>}
    </a>
  );
}

/**
 * Le workspace nel formato compatto, sopra «All projects» (che resta intera,
 * con le sue schede): le stesse voci della colonna di oggi
 * (`ProjectsColumn`) come pillole che scorrono di lato dentro il loro
 * riquadro — All, una per workspace, No workspace — che scrivono
 * `?workspace=`. «New workspace» sta nel «⋯». Chi la monta controlla
 * `workspacesAvailable()`.
 */
export function WorkspacePills() {
  const { t } = useTranslation();
  const current = useRouterState({
    select: (s) => (s.location.search as { workspace?: string }).workspace,
  });
  const data = useWorkspaces().data;
  const projects = useProjects().data;
  const [creating, setCreating] = useState(false);
  if (!data || (data.workspaces.length === 0 && !data.canManage)) return null;
  return (
    <div data-workspace-pills className="flex items-center border-b border-rule">
      <nav
        aria-label={t("workspaces.column.label")}
        data-scroll-x
        className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none]"
      >
        <ul className="flex w-max gap-1.5 px-3 py-1">
          <li className="flex">
            <ScopePill workspace={undefined} current={!current} count={projects?.length}>
              {t("workspaces.column.all")}
            </ScopePill>
          </li>
          {data.workspaces.map((w) => (
            <li key={w.id} className="flex">
              <ScopePill workspace={w.slug} current={current === w.slug} count={w.projectCount}>
                {w.name}
              </ScopePill>
            </li>
          ))}
          {data.noWorkspaceCount > 0 && (
            <li className="flex">
              <ScopePill workspace="none" current={current === "none"} count={data.noWorkspaceCount}>
                {t("workspaces.none")}
              </ScopePill>
            </li>
          )}
        </ul>
      </nav>
      {data.canManage && (
        <MenuButton
          label={<span aria-hidden="true">⋯</span>}
          ariaLabel={t("workspaces.column.heading")}
          className="inline-flex size-11 shrink-0 items-center justify-center text-ink-muted"
          menuLabel={t("workspaces.column.heading")}
          align="right"
        >
          {(close) => (
            <MenuGroup>
              <button
                type="button"
                role="menuitem"
                className="min-h-11 w-full px-3 text-left text-sm hover:bg-ink/6"
                onClick={() => {
                  close();
                  setCreating(true);
                }}
              >
                {t("workspaces.new")}
              </button>
            </MenuGroup>
          )}
        </MenuButton>
      )}
      {creating && <NewWorkspaceDialog onClose={() => setCreating(false)} />}
    </div>
  );
}

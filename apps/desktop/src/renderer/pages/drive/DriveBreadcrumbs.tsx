import { Fragment } from "react";
import { useTranslation } from "react-i18next";

// Le briciole di una cartella nativa del Drive (4 dic 2026): «Drive › Contratti
// › 2026». Ogni tappa è un link alla sua cartella (`?dir=`), l'ultima è la
// pagina corrente. Alla radice non ci sono.

export function DriveBreadcrumbs({
  path,
  onGo,
}: {
  path: { id: string; name: string }[];
  /** Apre una cartella (null = la radice). */
  onGo: (folderId: string | null) => void;
}) {
  const { t } = useTranslation();
  if (path.length === 0) return null;
  const link =
    "rounded-sm text-sm text-ink-muted underline-offset-2 transition-colors duration-[var(--duration-fast)] ease-out hover:text-ink hover:underline";
  const go = (id: string | null) => (e: React.MouseEvent) => {
    e.preventDefault();
    onGo(id);
  };
  return (
    <nav aria-label={t("drive.folders.path")} className="min-w-0">
      <ol className="flex min-w-0 flex-wrap items-center gap-1.5">
        <li>
          <a href="#" role="link" className={link} onClick={go(null)}>
            {t("drive.folders.root")}
          </a>
        </li>
        {path.map((p, i) => (
          <Fragment key={p.id}>
            <li aria-hidden="true" className="text-sm text-ink-faint">
              ›
            </li>
            <li className="min-w-0">
              {i === path.length - 1 ? (
                <span aria-current="page" className="block truncate text-sm font-semibold text-ink">
                  {p.name}
                </span>
              ) : (
                <a href="#" role="link" className={`${link} block truncate`} onClick={go(p.id)}>
                  {p.name}
                </a>
              )}
            </li>
          </Fragment>
        ))}
      </ol>
    </nav>
  );
}

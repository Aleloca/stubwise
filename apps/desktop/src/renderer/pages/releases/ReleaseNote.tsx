import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type { ReleaseNoteView } from "../../data/releases";
import { Markdown } from "../../tasks-ui/Markdown";
import { pageLink } from "../docs/parts";

// La nota di un rilascio o dello storico (rilasci unici, 29 nov 2026):
// titolo, testo in Markdown (lo scrive il giro della notte dai commit, in
// sola lettura) e «Pages touched», le pagine dei Docs del repository che
// chi guarda legge. Una pagina è un link allo spazio Docs quando il livello
// dati ne dà la chiave (`docsSpace`); se no resta testo.

/** «Minor» in parola, col filetto: mai il solo colore. */
export function MinorNoteMark() {
  const { t } = useTranslation();
  return (
    <span className="shrink-0 rounded-sm border border-rule-strong px-1.5 text-xs text-ink-muted">
      {t("releases.note.minor")}
    </span>
  );
}

export function ReleaseNoteBody({
  note,
  projectCode,
}: {
  note: ReleaseNoteView;
  projectCode: string;
}) {
  const { t } = useTranslation();
  const chip =
    "inline-flex h-6 max-w-[320px] min-w-0 items-center gap-1.5 rounded-md border border-rule px-2 text-sm text-ink";
  return (
    <div className="flex flex-col gap-3">
      <p className="flex items-baseline gap-2 text-lg font-semibold text-ink [overflow-wrap:anywhere]">
        <span className="min-w-0">{note.title}</span>
        {!note.significant && <MinorNoteMark />}
      </p>
      <Markdown source={note.body} className="max-w-[72ch] text-md" />
      {note.pages.length > 0 && (
        <div
          data-pages-touched
          className="flex flex-wrap items-center gap-x-2 gap-y-1.5 pt-0.5"
        >
          <span className="text-xs text-ink-muted">{t("releases.note.pagesTouched")}</span>
          {note.pages.map((p) => {
            const label = (
              <>
                {p.code && (
                  <span className="num shrink-0 text-xs font-semibold text-ink-muted">{p.code}</span>
                )}
                <span className="truncate">{p.title}</span>
              </>
            );
            return note.docsSpace ? (
              <Link
                key={p.slug}
                {...pageLink(projectCode, note.docsSpace, p.slug)}
                className={`${chip} transition-colors duration-[var(--duration-fast)] ease-out hover:border-rule-strong hover:bg-ink/4`}
              >
                {label}
              </Link>
            ) : (
              <span key={p.slug} className={chip}>
                {label}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * La nota nel dettaglio di un rilascio: la sezione «Release note», o «Note
 * coming tonight» finché il giro della notte non l'ha scritta (e, per un
 * rilascio che sta ancora raccogliendo push, che li coprirà tutti).
 */
export function ReleaseNoteSection({
  note,
  open,
  projectCode,
}: {
  note: ReleaseNoteView | null;
  open: boolean;
  projectCode: string;
}) {
  const { t } = useTranslation();
  return (
    <section aria-labelledby="release-note" data-release-note className="flex flex-col">
      <h2 id="release-note" className="pb-2 text-xl font-semibold text-ink">
        {t("releases.note.heading")}
      </h2>
      <div className="border-t border-rule pt-3">
        {note ? (
          <ReleaseNoteBody note={note} projectCode={projectCode} />
        ) : (
          <p className="text-md text-ink-muted">
            {open ? t("releases.note.collecting") : t("releases.note.comingTonight")}
          </p>
        )}
      </div>
    </section>
  );
}

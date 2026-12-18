import { Link } from "@tanstack/react-router";
import { useId, useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { usd as money } from "../../i18n/money";
import type {
  AutomationRuleValue,
  ChangeDiff,
  ChangeEntryView,
  ChangeObjectLink,
  FieldValue,
  SettingValue,
} from "../../data/queries";
import { ClaudeMark } from "../../components/ClaudeMark";
import { capitalized, usePermissionWords } from "./parts";
import { actorName } from "../../domain/names";
import { DISPLAY_TIME_ZONE } from "../../data/dates";

// Una voce del registro delle modifiche (shape admin-audit.md, `ChangeEntry`).
// È un FATTO: la frase viene dal template i18n del tipo (`templateKey`), con
// chi ha agito in 600 e l'oggetto come link quando esiste ed è visibile; a
// destra il codice del progetto. Sotto, il prima/dopo riassunto su una riga
// e, per gli elenchi di permessi, «Show details» con le due colonne [AU 2].
// Nessuna azione: una voce non si modifica né si cancella. 9b e 9c aggiungono
// tipi e template senza toccare questo componente.
//
// Area 10a (shape claude-trace.md): una voce scritta da Claude per una persona
// (`via`) dice «Claude on behalf of <nome>» al posto del solo nome, con lo
// stesso template; sotto l'ora l'anello fermo [CT 3]. La voce di un «Annulla»
// (`undoneEntry`) aggiunge la riga «Undid: <frase della voce annullata> ·
// data», con la data che porta a quella voce [CT 4].

/** L'ora della voce in cifre tabellari («10:12»), nel fuso di chi guarda (`DISPLAY_TIME_ZONE`). */
function timeOf(iso: string, language: string): string {
  return new Intl.DateTimeFormat(language, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: DISPLAY_TIME_ZONE,
  }).format(new Date(iso));
}

/** Giorno e ora («Oct 22, 18:00», «22 ott, 18:00»), nel fuso di chi guarda (`DISPLAY_TIME_ZONE`). */
function dayTimeOf(iso: string, language: string): string {
  return new Intl.DateTimeFormat(language, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: DISPLAY_TIME_ZONE,
  }).format(new Date(iso));
}

const linkClass =
  "font-semibold text-ink underline-offset-2 decoration-rule-strong hover:underline focus-visible:underline";

/**
 * Il link dell'oggetto, un ramo per destinazione. Lo `switch` è esaustivo:
 * una destinazione nuova in `ChangeObjectLink` senza il suo ramo non compila
 * (prima l'ultimo ramo dava per scontato `server`, minore T1 del 9b).
 */
export function ObjectLink({ link, children }: { link: ChangeObjectLink; children?: ReactNode }) {
  switch (link.to) {
    case "person":
      return (
        <Link
          to="/admin/people/$personId"
          params={{ personId: link.personId }}
          className={linkClass}
        >
          {children}
        </Link>
      );
    case "role":
      return (
        <Link to="/admin/roles/$roleId" params={{ roleId: link.roleId }} className={linkClass}>
          {children}
        </Link>
      );
    case "invite":
      return (
        <Link
          to="/admin/people/invites/$inviteId"
          params={{ inviteId: link.inviteId }}
          className={linkClass}
        >
          {children}
        </Link>
      );
    case "department":
      return (
        <Link
          to="/admin/$section"
          params={{ section: "departments" }}
          search={{ department: link.departmentId }}
          className={linkClass}
        >
          {children}
        </Link>
      );
    case "member":
      return (
        <Link
          to="/p/$code/settings/$section"
          params={{ code: link.projectCode, section: "members" }}
          search={{ member: link.personId }}
          className={linkClass}
        >
          {children}
        </Link>
      );
    case "admin":
      // Un plugin ha la sua pagina (9b, Task 10); le altre voci d'istanza
      // aprono la voce dell'Amministrazione in cui sta l'oggetto.
      return link.section === "plugins" && link.id ? (
        <Link to="/admin/plugins/$pluginId" params={{ pluginId: link.id }} className={linkClass}>
          {children}
        </Link>
      ) : link.section === "webhooks" && link.id ? (
        // F3: un webhook ha la sua pagina.
        <Link to="/admin/webhooks/$webhookId" params={{ webhookId: link.id }} className={linkClass}>
          {children}
        </Link>
      ) : (
        <Link to="/admin/$section" params={{ section: link.section }} className={linkClass}>
          {children}
        </Link>
      );
    case "server":
      // Un server d'istanza: il suo dettaglio dentro Servers dell'Amministrazione (9b).
      return (
        <Link to="/admin/servers/$server" params={{ server: link.code }} className={linkClass}>
          {children}
        </Link>
      );
    case "projectSettings":
      // La sezione di Progetto → Settings in cui sta l'oggetto (area 9c);
      // con `repo`, la pagina del repository dentro Repositories.
      return (
        <Link
          to="/p/$code/settings/$section"
          params={{ code: link.code, section: link.section }}
          search={link.repo ? { repo: link.repo } : {}}
          className={linkClass}
        >
          {children}
        </Link>
      );
    case "archived":
      // Un progetto archiviato: la sua pagina (area 9c, Task 11).
      return (
        <Link to="/archived/$code" params={{ code: link.code }} className={linkClass}>
          {children}
        </Link>
      );
    default: {
      const unknown: never = link;
      return unknown;
    }
  }
}

/**
 * La variante della frase (il contesto di i18next, `<chiave>_<contesto>`),
 * letta dal dato della voce: un interruttore acceso o spento, un webhook non
 * riuscito, un progetto eliminato che chi legge non vedeva (la chiave
 * `changelog.values.hiddenProject` messa dal livello dati, R-G5), un
 * repository eliminato di cui chi legge sa il progetto d'origine.
 */
function contextOf(entry: ChangeEntryView): string | undefined {
  const after = entry.diff?.kind === "setting" ? entry.diff.after : null;
  switch (entry.kind) {
    case "project.switch_changed":
    case "project.docs_toggled":
      return after?.type === "switch" ? (after.on ? "on" : "off") : undefined;
    case "repository.webhook_configured":
      return after?.type === "webhook" && after.state === "failed" ? "failed" : undefined;
    case "project.deleted":
      return entry.objectLabelKey === "changelog.values.hiddenProject" ? "hidden" : undefined;
    case "repository.deleted":
      return entry.params.formerProject ? "from" : undefined;
    // Sviluppo prodotti, fetta 4b (review B2): una frase per impostazione di Claude del tipo.
    case "project.task_type_updated":
      return entry.params.setting === "claudeWork" || entry.params.setting === "claudeInstructions" || entry.params.setting === "reviewer"
        ? entry.params.setting
        : undefined;
    // Clienti di progetto: il tipo del contatto, mai il valore (`params.contactKind`).
    case "project.client_contact_added":
    case "project.client_contact_removed":
      return entry.params.contactKind === "domain"
        ? "domain"
        : entry.params.contactKind === "email"
          ? "email"
          : undefined;
    default:
      return undefined;
  }
}

/** Quante cose conta la frase (`project.deleted`, `env_file.imported`): sceglie la forma plurale. */
function countOf(entry: ChangeEntryView): { count: number } | Record<string, never> {
  if (entry.kind === "project.deleted")
    return { count: Number(entry.params.detachedRepositories ?? 0) };
  if (entry.kind === "env_file.imported") return { count: Number(entry.params.count ?? 0) };
  return {};
}

/** L'oggetto della frase: un link se esiste ed è visibile, il nome con «(deleted)» se non c'è più. */
function ObjectRef({ entry, children }: { entry: ChangeEntryView; children?: ReactNode }) {
  const { t } = useTranslation();
  const name = entry.objectLink ? (
    <ObjectLink link={entry.objectLink}>{children}</ObjectLink>
  ) : (
    <span className="font-semibold text-ink">{children}</span>
  );
  return (
    <>
      {name}
      {entry.objectDeleted && (
        <span className="text-ink-muted"> {t("changelog.entry.deleted")}</span>
      )}
    </>
  );
}

/** «$600», «$12.50». */
/** «opus» → «Opus»; un id preciso («claude-opus-5-5») resta com'è. */
const modelName = (m: string): string =>
  /^[a-z]+$/.test(m) ? `${m[0]!.toUpperCase()}${m.slice(1)}` : m;

/**
 * Un valore stabile di una voce d'impostazione del 9b (Ruling T3), nella
 * lingua di chi legge: la voce salva `on`, `default:sonnet`, `600`, `it`…,
 * le parole sono qui.
 */
function useSettingWords() {
  const { t, i18n } = useTranslation();
  const usd = (n: number) => money(n, i18n.language);
  const rule = (r: AutomationRuleValue): string => {
    const parts = [
      t(r.autoFix ? "changelog.values.autoFix" : "changelog.values.autoFixOff", {
        effort: r.maxEffort,
      }),
    ];
    if (r.planApprovalMinEffort !== null)
      parts.push(t("changelog.values.planApproval", { effort: r.planApprovalMinEffort }));
    if (r.maxCostUsd !== null) parts.push(t("changelog.values.cap", { amount: usd(r.maxCostUsd) }));
    return `${t(`taskDetail.types.${r.taskType}`)}: ${parts.join(", ")}`;
  };
  return (v: SettingValue | null): string => {
    if (v === null) return t("changelog.entry.none");
    switch (v.type) {
      case "switch":
        return t(v.on ? "changelog.values.on" : "changelog.values.off");
      case "model":
        return v.source === "set"
          ? modelName(v.model)
          : t(`changelog.values.model.${v.source}`, { model: modelName(v.model) });
      case "budget":
        return v.usd === null ? t("changelog.values.noBudget") : usd(v.usd);
      case "language":
        return t(`rail.languages.${v.locale}`);
      case "automation": {
        const parts = v.rules.map(rule);
        if (v.prReview)
          parts.push(
            !v.prReview.enabled
              ? t("changelog.values.reviewOff")
              : v.prReview.maxCostUsd === null
                ? t("changelog.values.reviewNoCap")
                : t("changelog.values.reviewCap", { amount: usd(v.prReview.maxCostUsd) }),
          );
        return parts.join(" · ");
      }
      case "fields":
        // Detto campo per campo da `useFieldsLine`, mai come valore unico.
        return "";
      case "queue":
        return v.pausedSince === null
          ? t("changelog.values.queueRunning")
          : t("changelog.values.queuePaused", { date: dayTimeOf(v.pausedSince, i18n.language) });
      case "ai_account": {
        if (v.providerId === null) return t("changelog.values.aiAutomatic");
        // Un account eliminato si dice col nome di allora, «(deleted)»; se
        // la voce non lo sa, «an account that was deleted» (Task 12).
        if (v.deleted && v.name)
          return t(v.exclusive ? "changelog.values.aiOnlyDeleted" : "changelog.values.aiDeleted", {
            name: v.name,
          });
        const name = v.name ?? t("changelog.values.aiDeletedAccount");
        return v.exclusive ? t("changelog.values.aiOnly", { name }) : name;
      }
      case "webhook":
        return t(`changelog.values.webhookState.${v.state}`);
      case "number":
        return String(v.value);
    }
  };
}

/**
 * La riga di una voce `fields` del 9b (Task 4): campo per campo, «Workspace:
 * audin → audin-srl», e per le liste ciò che entra ed esce («Events:
 * + Release failed, − Pull request opened by Claude»), separati da « · ». Il
 * nome del campo e le parole di Stubwise (on/off, il formato e gli eventi
 * del webhook, modo delle PR, pipeline, tipo d'ambiente) sono qui; i valori
 * dati da una persona restano com'erano.
 */
function useFieldsLine() {
  const { t } = useTranslation();
  const word = (field: string, v: string | boolean | null | undefined): string => {
    if (v === null || v === undefined || v === "") return t("changelog.entry.none");
    if (typeof v === "boolean") return t(v ? "changelog.values.on" : "changelog.values.off");
    // «Nome:famiglia» (`project.statuses_changed`): la famiglia si traduce qui.
    if (field === "statusFamilies") {
      const at = v.lastIndexOf(":");
      return `${v.slice(0, at)} (${t(`taskUi.families.${v.slice(at + 1)}`)})`;
    }
    // Modo delle PR, pipeline e tipo d'ambiente (8a): id stabili, le parole
    // sono quelle delle pagine che li cambiano.
    if (field === "prMode") return t(`settings.repositories.modes.${v}`);
    if (field === "pipeline")
      return v.startsWith("named:")
        ? `${t("settings.repositories.pipelineModes.named")} (${v.slice("named:".length).split(",").join(", ")})`
        : t("settings.repositories.pipelineModes.auto");
    if (field === "kind") return t(`releases.environments.kinds.${v}`);
    if (field === "format") return t(`changelog.values.webhookFormat.${v}`);
    // L'id ha dei punti (`job.pr_opened`), che i18next leggerebbe come livelli.
    if (field === "events") return t(`changelog.values.webhookEvents.${v.replace(/\./g, "_")}`);
    return v;
  };
  return (
    before: Record<string, FieldValue> | null,
    after: Record<string, FieldValue> | null,
  ): string | null => {
    const keys = [...new Set([...Object.keys(after ?? {}), ...Object.keys(before ?? {})])];
    const parts = keys.map((key) => {
      const label = t(`changelog.fields.${key}`);
      const b = before?.[key];
      const a = after?.[key];
      if (Array.isArray(a) || Array.isArray(b)) {
        const from = Array.isArray(b) ? b : [];
        const to = Array.isArray(a) ? a : [];
        const items = [
          ...to.filter((x) => !from.includes(x)).map((x) => `+ ${word(key, x)}`),
          ...from.filter((x) => !to.includes(x)).map((x) => `− ${word(key, x)}`),
        ];
        return `${label}: ${items.join(", ")}`;
      }
      // I due punti staccano il nome del campo dal valore: «Test command:
      // none → pnpm test», non «Test command none → …».
      return `${label}: ${word(key, b)} → ${word(key, a)}`;
    });
    return parts.join(" · ") || null;
  };
}

/** I ruoli di un'azienda nel registro (testo separato da virgole) in parole; un ruolo ignoto resta com'è. */
function rolesWords(t: (key: string, opts?: Record<string, unknown>) => string, csv: string): string {
  return csv
    .split(",")
    .filter(Boolean)
    .map((r) => t(`clients.roles.${r}`, { defaultValue: r }))
    .join(" · ");
}

/** La seconda riga, in parole: «Developer → Release manager», «+ a, + b · − c». */
function useDiffLine() {
  const { t } = useTranslation();
  const words = usePermissionWords();
  const setting = useSettingWords();
  const fieldsLine = useFieldsLine();
  return (diff: ChangeDiff, params: Record<string, string>): string | null => {
    const none = t("changelog.entry.none");
    switch (diff.kind) {
      case "values":
        return `${diff.before ?? none} → ${diff.after ?? none}`;
      case "setting": {
        if (diff.before?.type === "fields" || diff.after?.type === "fields")
          return fieldsLine(
            diff.before?.type === "fields" ? diff.before.fields : null,
            diff.after?.type === "fields" ? diff.after.fields : null,
          );
        const change = `${setting(diff.before)} → ${setting(diff.after)}`;
        // Un interruttore di progetto (9c) si nomina: «Weekly brief: On → Off».
        return params.switch
          ? `${t(`changelog.params.projectSwitch.${params.switch}`)}: ${change}`
          : change;
      }
      case "permissions": {
        if (diff.role) {
          const extra = [...diff.added, ...diff.removed].map(words).join(", ");
          return diff.added.length > 0
            ? `${diff.role} → ${diff.role} + ${extra}`
            : `${diff.role} + ${extra} → ${diff.role}`;
        }
        const plus = diff.added.map((p) => `+ ${words(p)}`).join(", ");
        const minus = diff.removed.map((p) => `− ${words(p)}`).join(", ");
        return [plus, minus].filter(Boolean).join(" · ") || null;
      }
      case "people": {
        const parts = [
          diff.added.map((n) => `+ ${n}`).join(", "),
          diff.removed.map((n) => `− ${n}`).join(", "),
        ];
        return parts.filter(Boolean).join(" · ") || null;
      }
    }
  };
}

/**
 * I valori della frase di una voce. Chi agisce è il nome, o «Claude on behalf
 * of <nome>» se la voce l'ha scritta Claude per lui (area 10a): il resto della
 * frase è quello di sempre, nessun template nuovo per tipo [CT 1].
 */
function useSentenceValues() {
  const { t } = useTranslation();
  const words = usePermissionWords();
  return (entry: ChangeEntryView) => {
    const permission = entry.params.permission ?? entry.after ?? entry.before ?? "";
    // API pubbliche, fetta 1: una voce scritta con una chiave dice «Key <nome>»
    // (lo dice il livello dati: la frase non legge l'elenco delle persone).
    const actor =
      entry.actorIsApiKey && entry.actorName
        ? actorName(t, { name: entry.actorName, isApiKey: true })
        : entry.actorName;
    // I parametri della voce (quelli del 9b: `kind`, `provider`, `ref`,
    // `check`, `scope`, vedi `instance/changeTypes.ts`) prima delle chiavi
    // calcolate, che vincono sempre.
    return {
      ...entry.params,
      // R.1414: chi non conosce la persona legge «Someone».
      actor:
        entry.via === "claude"
          ? t("changelog.via.actor", { name: actor ?? t("changelog.someone") })
          : entry.viaClaudeCode
            ? t("changelog.via.claudeCode", { name: actor ?? t("changelog.someone") })
            : entry.viaApp
              ? t("changelog.via.app", { name: actor ?? t("changelog.someone"), app: entry.viaApp.name })
              : (actor ?? t("changelog.someone")),
      // Il nome di un oggetto che è una parola di Stubwise (l'operazione di
      // `model.changed`) si traduce; un nome dato da una persona resta com'è.
      object: entry.objectLabelKey ? t(entry.objectLabelKey) : entry.object.label,
      project: entry.projectCode ?? entry.params.project ?? "",
      role: entry.params.role ?? entry.after ?? "",
      permission: words(permission),
      // Fetta 4b (B2): la strada di Claude e chi rivede, in parole.
      work: entry.params.work ? t(`changelog.values.claudeWork.${entry.params.work}`, entry.params.work) : "",
      reviewer: entry.params.reviewerRole
        ? t(`automations.roles.${entry.params.reviewerRole}`, entry.params.reviewerRole)
        : (entry.params.reviewerName ?? t("changelog.values.reviewerAssigner")),
      // `project.deleted` (area 9c, Task 11): quanti repository restano senza
      // progetto sceglie la frase («… 1 repository is now in no project.»).
      ...countOf(entry),
    };
  };
}

/**
 * La riga «Undid: <frase> · data» sotto la voce di un «Annulla» [CT 4]: la
 * frase della voce annullata (stesso template, letta come la legge chi
 * guarda) in testo semplice e senza il punto finale; la data porta alla voce.
 */
function UndidLine({
  undone,
  onReveal,
}: {
  undone: ChangeEntryView;
  onReveal?: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const valuesOf = useSentenceValues();
  const sentence = t(undone.templateKey, { ...valuesOf(undone), context: contextOf(undone) })
    .replace(/<\/?[a-z]+>/g, "")
    .replace(/\.$/, "");
  const when = dayTimeOf(undone.at, i18n.language);
  return (
    <p data-undid className="mt-1 text-sm text-pretty text-ink-muted">
      {t("changelog.via.undid", { sentence })}
      {" · "}
      {onReveal ? (
        <button
          type="button"
          onClick={() => onReveal(undone.id)}
          className="num rounded-sm whitespace-nowrap text-ink-muted underline decoration-rule-strong underline-offset-2 hover:text-ink hover:decoration-ink"
        >
          {when}
        </button>
      ) : (
        <span className="num whitespace-nowrap">{when}</span>
      )}
    </p>
  );
}

export function ChangeEntry({
  entry,
  showProject = true,
  highlighted = false,
  onReveal,
}: {
  entry: ChangeEntryView;
  /** Il codice del progetto a destra (nel registro di un progetto è sempre lo stesso: no). */
  showProject?: boolean;
  /** Area 10a: la voce a cui ha portato la data di un «Undid:», per 1,5 s. */
  highlighted?: boolean;
  /** Area 10a: porta alla voce annullata (la data della riga «Undid:»). */
  onReveal?: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const words = usePermissionWords();
  const diffLine = useDiffLine();
  const valuesOf = useSentenceValues();
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const values = valuesOf(entry);
  // I ruoli di un'azienda (Sviluppo prodotti, fetta 3, review della #221, D7): «Client → Client · Supplier», coi ruoli tradotti.
  const rolesLine =
    entry.params.rolesBefore !== undefined && entry.params.rolesAfter !== undefined
      ? `${rolesWords(t, entry.params.rolesBefore)} → ${rolesWords(t, entry.params.rolesAfter)}`
      : null;
  const line = [entry.diff ? diffLine(entry.diff, entry.params) : null, rolesLine].filter(Boolean).join(" · ") || null;
  const details =
    entry.diff?.kind === "permissions" && entry.diff.before && entry.diff.after
      ? { before: entry.diff.before, after: entry.diff.after }
      : null;
  const code = showProject && entry.projectCode ? entry.projectCode : null;

  return (
    <article
      data-change-entry={entry.kind}
      data-change-id={entry.id}
      data-highlighted={highlighted ? "true" : undefined}
      tabIndex={-1}
      className={`@container grid grid-cols-[48px_minmax(0,1fr)] gap-x-3 py-3 outline-none transition-colors duration-[var(--duration-slow)] ease-out ${highlighted ? "bg-ink/6" : ""}`}
    >
      <div className="flex flex-col items-start gap-1.5">
        <time dateTime={entry.at} className="num pt-px text-xs leading-5 text-ink-faint">
          {timeOf(entry.at, i18n.language)}
        </time>
        {entry.via === "claude" && <ClaudeMark label={t("changelog.via.mark")} />}
      </div>
      <div className="min-w-0">
        <div className="flex flex-col gap-0.5 @[760px]:flex-row @[760px]:items-baseline @[760px]:gap-4">
          <p className="min-w-0 flex-1 text-md text-pretty text-ink">
            <Trans
              i18nKey={entry.templateKey}
              context={contextOf(entry)}
              values={values}
              components={{
                actor: <span className="font-semibold" />,
                object: <ObjectRef entry={entry} />,
                strong: <strong className="font-semibold" />,
                // `project.deleted`: «1 repository is now in no project» porta
                // ad Amministrazione → Repositories, per chi la vede (Task 12).
                repos: entry.objectLink ? <ObjectLink link={entry.objectLink} /> : <span />,
              }}
            />
          </p>
          {code && (
            <span
              title={t("changelog.entry.projectLabel", { code })}
              className="num shrink-0 text-xs font-semibold text-ink-muted @[760px]:text-sm"
            >
              {code}
            </span>
          )}
        </div>
        {line && <p className="mt-0.5 text-sm text-pretty text-ink-muted">{line}</p>}
        {entry.undoneEntry && <UndidLine undone={entry.undoneEntry} onReveal={onReveal} />}
        {details && (
          <>
            <button
              type="button"
              aria-expanded={open}
              aria-controls={detailsId}
              onClick={() => setOpen((o) => !o)}
              className="mt-1 rounded-sm compact:min-h-11 text-sm font-medium text-ink-muted underline-offset-2 hover:text-ink hover:underline"
            >
              {open ? t("changelog.entry.hideDetails") : t("changelog.entry.showDetails")}
            </button>
            <div
              id={detailsId}
              hidden={!open}
              className="details-expand mt-2 grid grid-cols-1 gap-3 border-l border-rule pl-3 @[760px]:grid-cols-2"
            >
              {(["before", "after"] as const).map((side) => (
                <div key={side} className="min-w-0">
                  <h3 className="heading-group pb-1">{t(`changelog.entry.${side}`)}</h3>
                  {details[side].length === 0 ? (
                    <p className="text-sm text-ink-muted">{t("changelog.entry.nothing")}</p>
                  ) : (
                    <ul className="flex flex-col gap-0.5 text-sm text-ink">
                      {details[side].map((p) => {
                        const changed =
                          side === "before"
                            ? !details.after.includes(p)
                            : !details.before.includes(p);
                        return (
                          <li
                            key={p}
                            title={p}
                            className={changed ? "font-semibold" : "text-ink-muted"}
                          >
                            {changed && (side === "before" ? "− " : "+ ")}
                            {capitalized(words(p), i18n.language)}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </article>
  );
}

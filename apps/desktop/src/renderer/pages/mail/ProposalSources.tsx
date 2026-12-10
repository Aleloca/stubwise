import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { featureIntegrated } from "../../data/integration";
import type { MailProposal, MailProposalSourceRef } from "../../data/types";
import { formatDateTime } from "../../notifications/time";

// DATE E FONTI di una proposta della posta (10 dic 2026): «Creata il … ·
// aggiornata il …» sotto il titolo, e il blocco «Fonti» con le mail e i
// rilasci da cui è nata o che l'hanno cambiata, in ordine. Le regole le
// applica il server (`mail-proposal-sources.ts`): qui non si deduce chi vede
// cosa. Una fonte senza mittente né oggetto è una mail di un altro thread su
// cui chi guarda non era («Una mail»); senza `threadId` non si apre.

const linkClass = "rounded-sm font-medium text-ink underline decoration-ink/30 underline-offset-2 hover:decoration-ink";

/** «Creata il <data, ora>», con «· aggiornata il <data, ora>» se è cambiata. Ora locale. */
export function ProposalDates({ proposal }: { proposal: MailProposal }) {
  const { t, i18n } = useTranslation();
  // «Creata» è la catena delle superate, se c'è; `createdAt` è la riga (ordina l'elenco).
  const created = formatDateTime(proposal.chainCreatedAt ?? proposal.createdAt, i18n.language);
  const updated = proposal.updatedAt ? formatDateTime(proposal.updatedAt, i18n.language) : null;
  return (
    <p data-proposal-dates className="text-xs text-ink-muted">
      {updated ? t("mail.proposal.sources.createdUpdated", { created, updated }) : t("mail.proposal.sources.created", { created })}
    </p>
  );
}

/** Il blocco «Fonti»: una riga per fonte, ruolo · azioni · cosa (col link, se si apre) · quando. */
export function ProposalSources({ proposal, code }: { proposal: MailProposal; code: string | undefined }) {
  const { t } = useTranslation();
  const sources = proposal.sources ?? [];
  if (sources.length === 0) return null;
  return (
    <div data-proposal-sources className="flex flex-col gap-1">
      <p className="text-xs font-semibold text-ink-muted">{t("mail.proposal.sources.title")}</p>
      <ul className="flex flex-col gap-0.5">
        {sources.map((s, i) => (
          <SourceRow key={`${s.role}-${s.messageId ?? s.releaseCode ?? ""}-${s.at ?? ""}-${i}`} source={s} code={code} />
        ))}
      </ul>
    </div>
  );
}

function SourceRow({ source: s, code }: { source: MailProposalSourceRef; code: string | undefined }) {
  const { t, i18n } = useTranslation();
  const role = t(`mail.proposal.sources.role.${s.role}`);
  // Le azioni contate da 1, come le righe della card.
  const actions =
    s.actionIndices.length > 0
      ? t("mail.proposal.sources.actions", { count: s.actionIndices.length, list: s.actionIndices.map((i) => i + 1).join(", ") })
      : null;
  const label =
    s.kind === "release"
      ? t("mail.proposal.sources.release", { code: s.releaseCode ?? "" })
      : s.from || s.subject
        ? [s.from, s.subject].filter(Boolean).join(" · ")
        : t("mail.proposal.sources.hiddenMail");
  const what =
    s.kind === "email" && s.threadId ? (
      <Link to="/mail/$threadId" params={{ threadId: s.threadId }} search={(s.messageId ? { message: s.messageId } : {}) as never} className={linkClass}>
        {label}
      </Link>
    ) : s.kind === "release" && code && s.releaseCode && featureIntegrated("releases") ? (
      <Link to="/p/$code/releases/$release" params={{ code, release: s.releaseCode }} className={linkClass}>
        {label}
      </Link>
    ) : (
      <span className="text-ink">{label}</span>
    );
  return (
    <li data-proposal-source={s.role} data-source-kind={s.kind} className="min-w-0 text-xs text-ink-muted [overflow-wrap:anywhere]">
      <span>{role}</span>
      {actions && <span> · {actions}</span>}
      <span> · </span>
      {what}
      {s.at && <span className="num"> · {formatDateTime(s.at, i18n.language)}</span>}
    </li>
  );
}

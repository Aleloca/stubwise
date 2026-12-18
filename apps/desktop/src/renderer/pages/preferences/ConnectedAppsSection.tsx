import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMyOAuthGrants, useRevokeOAuthGrant, type OAuthGrantView } from "../../data/queries";
import { useToast } from "../../tasks-ui/Toast";
import { ArmedButton, PrefsPage, ReadError, RowsSkeleton, WriteError, useDateLabel, useDayWord } from "./parts";

// Preferenze → Connected apps («Accedi con Stubwise», sviluppo prodotti,
// fetta 6): le app esterne a cui ho dato il consenso, coi progetti in cui
// possono agire per me (solo quelli che vedo). «Disconnect» è una conferma a
// due tempi in posto: l'app smette subito, e per tornare chiede di nuovo il
// consenso.

export function ConnectedAppsSection() {
  const { t } = useTranslation();
  const grants = useMyOAuthGrants();

  let body;
  if (grants.isError && !grants.data) {
    body = <ReadError message={t("prefs.connectedApps.loadError")} onRetry={() => void grants.refetch()} />;
  } else if (grants.isPending) {
    body = <RowsSkeleton parts={1} />;
  } else if (grants.data.length === 0) {
    body = <p className="mt-6 border-t border-rule pt-5 text-md text-ink-muted">{t("prefs.connectedApps.empty")}</p>;
  } else {
    body = (
      <ul aria-label={t("prefs.sections.connected-apps")} className="mt-6 border-t border-rule">
        {grants.data.map((g) => (
          <GrantRow key={g.app.id} grant={g} />
        ))}
      </ul>
    );
  }

  return (
    <PrefsPage title={t("prefs.sections.connected-apps")} intro={t("prefs.connectedApps.intro")}>
      {body}
    </PrefsPage>
  );
}

function GrantRow({ grant }: { grant: OAuthGrantView }) {
  const { t } = useTranslation();
  const toast = useToast();
  const date = useDateLabel();
  const day = useDayWord();
  const revoke = useRevokeOAuthGrant();
  const [failed, setFailed] = useState(false);
  const name = grant.app.name;

  const doRevoke = () => {
    setFailed(false);
    revoke.mutate(grant.app.id, {
      onSuccess: (r) => {
        if (!r.ok) return setFailed(true);
        toast.show(t("prefs.connectedApps.disconnected", { name }));
      },
      onError: () => setFailed(true),
    });
  };

  return (
    <li aria-label={name} className="border-b border-rule py-3 last:border-b-0">
      <div className="flex items-start gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-md font-semibold text-ink">{name}</span>
          <span className="text-sm text-ink">
            {grant.projects.length > 0
              ? t("prefs.connectedApps.projects", { projects: grant.projects.map((p) => p.name).join(", ") })
              : t("prefs.connectedApps.noProjects")}
          </span>
          <span className="text-xs text-ink-muted">
            {[
              t("prefs.connectedApps.since", { date: date(grant.createdAt) }),
              grant.lastUsedAt ? t("prefs.connectedApps.lastUsed", { when: day(grant.lastUsedAt) }) : t("prefs.connectedApps.neverUsed"),
            ].join(" · ")}
          </span>
        </div>
        <ArmedButton
          label={t("prefs.connectedApps.disconnect")}
          sureLabel={t("prefs.connectedApps.disconnectSure")}
          ariaLabel={t("prefs.connectedApps.disconnectFor", { name })}
          disabled={revoke.isPending}
          onConfirm={doRevoke}
        />
      </div>
      {failed && (
        <div className="pt-2">
          <WriteError message={t("prefs.connectedApps.disconnectFailed")} onRetry={doRevoke} />
        </div>
      )}
    </li>
  );
}

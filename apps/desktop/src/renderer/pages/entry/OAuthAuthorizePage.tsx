import { oauthAuthorizeParamsSchema } from "@stubwise/shared";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDecideOAuthAuthorize, useEntryGate, useOAuthAuthorizeInfo, type OAuthAuthorizeParams } from "../../data/queries";
import { ReauthHost } from "../../layout/ReauthDialog";
import { useReauth } from "../../layout/useReauth";
import { primaryButton, secondaryButton } from "../tasks/controls";
import { LoginSteps } from "./LoginPage";
import { BusyLabel, EntryColumn, EntryHeading, ErrorLine } from "./parts";

/**
 * `/#/oauth/authorize?client_id&redirect_uri&response_type=code&code_challenge&code_challenge_method=S256&state`
 * («Accedi con Stubwise», sviluppo prodotti, fetta 6): una persona fa entrare
 * un'app esterna col suo account. Senza una sessione completa, prima il login
 * web (secondo fattore compreso). Poi:
 *
 * - un `client_id` ignoto, un indirizzo di ritorno non registrato o un'app
 *   disattivata: l'errore QUI, mai un rimando all'app;
 * - il consenso già dato (e che copre tutto): si torna subito all'app, senza
 *   schermata né riconferma (decisione del maintainer, 17 dic 2026);
 * - altrimenti la domanda: i progetti in cui l'app potrà agire (solo quelli che
 *   la persona vede; i nuovi evidenziati), cosa potrà e cosa no, dove si torna.
 *   «Allow» chiede la riconferma; «Cancel» torna all'app con `access_denied`.
 */
export type OAuthAuthorizeSearch = Partial<Record<keyof OAuthAuthorizeParams, string>>;

function parsed(search: OAuthAuthorizeSearch): OAuthAuthorizeParams | null {
  const r = oauthAuthorizeParamsSchema.safeParse(search);
  return r.success ? r.data : null;
}

export function OAuthAuthorizePage(search: OAuthAuthorizeSearch) {
  const { t } = useTranslation();
  const { stage } = useEntryGate();
  const [finishing, setFinishing] = useState(false);
  const params = parsed(search);
  return (
    <EntryColumn>
      {!params ? (
        <EntryHeading title={t("entry.oauth.invalid.title")} lead={t("entry.oauth.invalid.lead")} />
      ) : stage !== "in" || finishing ? (
        <>
          <p className="mb-4 text-sm text-ink-muted">{t("entry.oauth.signInFirst")}</p>
          <LoginSteps onFinishing={setFinishing} onDone={() => setFinishing(false)} />
        </>
      ) : (
        <Consent params={params} />
      )}
      <ReauthHost />
    </EntryColumn>
  );
}

function Consent({ params }: { params: OAuthAuthorizeParams }) {
  const { t } = useTranslation();
  const info = useOAuthAuthorizeInfo(params);
  const decide = useDecideOAuthAuthorize();
  const run = useReauth();
  const [outcome, setOutcome] = useState<"idle" | "leaving" | "failed" | "nothing_changed">("idle");
  const auto = useRef(false);

  async function go(decision: "allow" | "deny") {
    if (decide.isPending) return;
    setOutcome("idle");
    const r = await run(() => decide.mutateAsync({ ...params, decision }), {
      action: t("entry.oauth.reauthAction", { app: info.data?.ok ? info.data.info.app.name : "" }),
    });
    if (r.ok) {
      setOutcome("leaving");
      window.location.assign(r.redirectTo);
      return;
    }
    setOutcome(r.error === "reauth_cancelled" ? "nothing_changed" : "failed");
  }

  // Il consenso già dato: si torna all'app subito, una volta.
  const consented = info.data?.ok === true && info.data.info.consented;
  useEffect(() => {
    if (consented && !auto.current) {
      auto.current = true;
      void go("allow");
    }
  });

  if (info.isPending || consented || outcome === "leaving") {
    return <EntryHeading title={t("entry.oauth.leaving.title")} lead={t("entry.oauth.leaving.lead")} />;
  }
  if (info.isError || !info.data) {
    return <EntryHeading title={t("entry.oauth.failed.title")} lead={t("entry.oauth.failed.lead")} />;
  }
  if (!info.data.ok) {
    return <EntryHeading title={t("entry.oauth.rejected.title")} lead={t(`entry.oauth.rejected.${info.data.error}`)} />;
  }
  const { app, projects, newProjectIds, redirectHost } = info.data.info;
  return (
    <>
      <EntryHeading title={t("entry.oauth.consent.title", { app: app.name })} lead={t("entry.oauth.consent.lead")} />
      <div className="flex flex-col gap-4">
        <div>
          <p className="text-sm font-medium text-ink">{newProjectIds.length > 0 ? t("entry.oauth.consent.newProjects") : t("entry.oauth.consent.projects")}</p>
          {projects.length === 0 ? (
            <p className="text-sm text-ink-muted">{t("entry.oauth.consent.noProjects")}</p>
          ) : (
            <ul aria-label={t("entry.oauth.consent.projects")} className="mt-1 flex flex-col gap-0.5">
              {projects.map((p) => (
                <li key={p.id} className="text-md text-ink">
                  <span className="font-mono text-sm text-ink-muted">{p.code}</span> {p.name}
                  {newProjectIds.includes(p.id) && <span className="ml-2 text-xs text-accent">{t("entry.oauth.consent.new")}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
        <p className="text-sm text-pretty text-ink">{t("entry.oauth.consent.can")}</p>
        <p className="text-sm text-pretty text-ink-muted">{t("entry.oauth.consent.cannot")}</p>
        <p className="text-sm text-ink-muted">{t("entry.oauth.consent.returnsTo", { host: redirectHost })}</p>
        {outcome === "failed" && <ErrorLine>{t("entry.oauth.consent.failed")}</ErrorLine>}
        {outcome === "nothing_changed" && <ErrorLine>{t("entry.oauth.consent.nothingChanged")}</ErrorLine>}
        <div className="flex items-center justify-end gap-3">
          <button type="button" className={secondaryButton} disabled={decide.isPending} onClick={() => void go("deny")}>
            {t("entry.oauth.consent.cancel")}
          </button>
          <button type="button" className={primaryButton} aria-busy={decide.isPending} onClick={() => void go("allow")}>
            <BusyLabel busy={decide.isPending} idle={t("entry.oauth.consent.allow")} pending={t("entry.oauth.consent.allowing")} />
          </button>
        </div>
      </div>
    </>
  );
}

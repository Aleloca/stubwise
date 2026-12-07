import { useTranslation } from "react-i18next";
import { SecretOnce } from "../../preferences/SecretOnce";

// Il segreto di una chiave API (API pubbliche, fetta 1, Task 9): si vede UNA
// volta, appena creata o rigenerata, nello stato del pannello che la mostra.
// «Done» lo dimentica; chiuso il pannello non torna (il risultato della
// scrittura non resta nella cache: `secret` di `useWrite`).

export function ApiKeySecret({ token, onDone }: { token: string; onDone: () => void }) {
  const { t } = useTranslation();
  return (
    <SecretOnce title={t("apiKeys.secret.title")} value={token} onDone={onDone}>
      <p className="text-sm font-medium text-ink">{t("apiKeys.secret.note")}</p>
      <p className="text-sm text-pretty text-ink-muted">{t("apiKeys.secret.usage")}</p>
    </SecretOnce>
  );
}

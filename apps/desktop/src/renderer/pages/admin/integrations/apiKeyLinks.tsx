import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";

// Dove stanno le pagine di una chiave e dei suoi webhook (API pubbliche,
// fetta 3, Task 10): sotto l'Amministrazione per chi ha `api_keys.manage`,
// sotto Progetto → Settings per chi gestisce le impostazioni del progetto (un
// Project Lead non entra nell'Amministrazione). La stessa pagina, due rotte:
// questi link scelgono quella giusta.

export type KeyBase = { kind: "admin" } | { kind: "project"; code: string };

type LinkProps = { className?: string; children: ReactNode };

/** L'elenco delle chiavi. */
export function KeysLink({ base, className, children }: LinkProps & { base: KeyBase }) {
  return base.kind === "admin" ? (
    <Link to="/admin/$section" params={{ section: "api-keys" }} className={className}>
      {children}
    </Link>
  ) : (
    <Link to="/p/$code/settings/$section" params={{ code: base.code, section: "api-keys" }} className={className}>
      {children}
    </Link>
  );
}

/** La pagina di una chiave. */
export function KeyLink({ base, keyId, className, children }: LinkProps & { base: KeyBase; keyId: string }) {
  return base.kind === "admin" ? (
    <Link to="/admin/api-keys/$keyId" params={{ keyId }} className={className}>
      {children}
    </Link>
  ) : (
    <Link to="/p/$code/settings/api-keys/$keyId" params={{ code: base.code, keyId }} className={className}>
      {children}
    </Link>
  );
}

/** La pagina di un webhook di una chiave. */
export function WebhookLink({
  base,
  keyId,
  webhookId,
  className,
  children,
}: LinkProps & { base: KeyBase; keyId: string; webhookId: string }) {
  return base.kind === "admin" ? (
    <Link to="/admin/api-keys/$keyId/webhooks/$webhookId" params={{ keyId, webhookId }} className={className}>
      {children}
    </Link>
  ) : (
    <Link
      to="/p/$code/settings/api-keys/$keyId/webhooks/$webhookId"
      params={{ code: base.code, keyId, webhookId }}
      className={className}
    >
      {children}
    </Link>
  );
}

/** Torna alla pagina della chiave (dopo aver eliminato un webhook). */
export function useGoToKey() {
  const navigate = useNavigate();
  return (base: KeyBase, keyId: string) =>
    base.kind === "admin"
      ? navigate({ to: "/admin/api-keys/$keyId", params: { keyId } })
      : navigate({ to: "/p/$code/settings/api-keys/$keyId", params: { code: base.code, keyId } });
}

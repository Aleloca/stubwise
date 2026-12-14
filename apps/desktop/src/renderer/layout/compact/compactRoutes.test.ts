import { describe, expect, it } from "vitest";
import { COMPACT_TABS, compactParentOf, tabOf } from "./compactRoutes";

describe("tabOf — la voce attiva della barra in basso", () => {
  it.each([
    ["/", "home"],
    ["/home", "home"],
    ["/mail", "mail"],
    ["/mail/thr-1", "mail"],
    ["/chat", "chat"],
    ["/chat/ch-1", "chat"],
    ["/projects", "projects"],
    ["/p/STW", "projects"],
    ["/p/STW/tasks", "projects"],
    // La Chat di un progetto sta dentro il progetto.
    ["/p/STW/chat/ch-1", "projects"],
    ["/archived/OLD", "projects"],
    ["/more", "more"],
    ["/calendar", "more"],
    ["/claude/s-1", "more"],
    ["/preferences/look", "more"],
    ["/admin/people", "more"],
    ["/vault", "more"],
  ] as const)("%s → %s", (path, tab) => {
    expect(tabOf(path)).toBe(tab);
  });

  it("le cinque voci, in ordine, con le loro radici", () => {
    expect(COMPACT_TABS.map((t) => [t.id, t.to])).toEqual([
      ["home", "/home"],
      ["mail", "/mail"],
      ["chat", "/chat"],
      ["projects", "/projects"],
      ["more", "/more"],
    ]);
  });
});

describe("compactParentOf — il livello sopra (il ‹ della testata)", () => {
  it.each([
    ["/", null],
    ["/home", null],
    ["/mail", null],
    ["/chat", null],
    ["/projects", null],
    ["/more", null],
    ["/p/STW", "/projects"],
    ["/p/STW/tasks", "/projects"],
    // Tappa 5: le sezioni di Settings tornano al loro elenco, l'elenco ai progetti.
    ["/p/STW/settings/members", "/p/STW/settings"],
    ["/p/STW/settings", "/projects"],
    // Review della #212: le figlie di una sezione tornano alla sezione, come in Admin.
    ["/p/AUD/settings/api-keys/k-1", "/p/AUD/settings/api-keys"],
    ["/p/AUD/settings/api-keys/k-1/webhooks/w-1", "/p/AUD/settings/api-keys/k-1"],
    ["/archived/OLD", "/projects"],
    ["/calendar", "/more"],
    ["/drive", "/more"],
    ["/claude", "/more"],
    ["/automations", "/more"],
    ["/filters", "/more"],
    ["/planning", "/more"],
    ["/vault", "/more"],
    // Tappa 5: le sezioni tornano al loro elenco, l'elenco ad Altro.
    ["/preferences/look", "/preferences"],
    ["/admin/people", "/admin"],
    ["/preferences", "/more"],
    ["/admin", "/more"],
    ["/mail/thr-1", "/mail"],
    ["/chat/ch-1", "/chat"],
    ["/claude/s-1", "/claude"],
    ["/filters/f-1", "/filters"],
    ["/automations/AUT-1", "/automations"],
    ["/automations/sources", "/automations"],
    ["/automations/AUT-1/edit", "/automations/AUT-1"],
    ["/automations/AUT-1/runs/3", "/automations/AUT-1"],
    ["/admin/people/p-1", "/admin/people"],
    ["/admin/people/invites/i-1", "/admin/people"],
    ["/admin/api-keys/k-1/webhooks/w-1", "/admin/api-keys/k-1"],
  ] as const)("%s → %s", (path, parent) => {
    expect(compactParentOf(path)).toBe(parent);
  });
});

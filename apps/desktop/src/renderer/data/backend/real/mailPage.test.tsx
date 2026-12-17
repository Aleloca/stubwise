import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderRoute } from "../../../test/renderRoute";
import { setAppClientForTests } from "./client";
import { installFakeServer, me, ME_ID, PROJECT_ID, serverProject, type SeenRequest } from "./fakeServer";

// La Posta nella build app (area 6, fetta 1), davanti a un server finto: la
// posta TRATTATA per conversazione, la lettura col corpo originale, le
// proposte della casella accanto al messaggio d'origine, letto/non letto con
// Gmail. Nascosti: scrivere (F3), l'importanza (F2), modificare i campi di
// una proposta (F2). Un allegato si apre da Gmail.
vi.mock("@backend/api", async () => await import("./index"));

const ACC = "aaaaaaaa-1111-4111-8111-111111111111";
const M1 = "dddddddd-1111-4111-8111-111111111111";
const P1 = "cccccccc-1111-4111-8111-111111111111";
const KEY = `${ACC}_t-1`;
const KEY2 = `${ACC}_t-2`;
const M2 = "dddddddd-2222-4222-8222-222222222222";

const account = {
  id: ACC,
  email: "ada@acme.test",
  workspaceId: "11111111-1111-4111-8111-111111111111",
  workspaceName: "Acme",
  scopes: [],
  proposalsEnabled: true,
  connectedAt: "2026-10-01T09:00:00.000Z",
  lastSyncAt: new Date().toISOString(),
  disabledAt: null,
  disabledReason: null,
  missingScopes: [],
  syncRequestedAt: null,
};

const thread = {
  threadId: "t-1",
  accountId: ACC,
  accountEmail: "ada@acme.test",
  subject: "Preventivo Rossi",
  lastFrom: "Bob Rossi <bob@client.test>",
  lastReceivedAt: "2026-10-23T09:00:00.000Z",
  messageCount: 1,
  openProposals: 1,
  projectNames: ["Audin AI"],
  unread: false,
};

const detail = {
  threadId: "t-1",
  accountId: ACC,
  accountEmail: "ada@acme.test",
  subject: "Preventivo Rossi",
  url: "https://mail.google.com/mail/#all/t-1",
  messages: [
    {
      id: M1,
      from: "Bob Rossi <bob@client.test>",
      to: ["ada@acme.test"],
      receivedAt: "2026-10-23T09:00:00.000Z",
      textExcerpt: "Ecco il preventivo per la consegna.",
      admitted: true,
      proposalIds: [P1],
      reproposals: [],
      proposalOutcomes: [],
      unread: false,
    },
  ],
};

/** La conversazione che il server finto risponde (un test può cambiarla). */
let threadDetail: unknown = detail;
/** L'originale di M1 (un test che ne vuole un altro reinstalla il server con il suo). */
const ORIGINAL_M1 = { subject: "Preventivo Rossi", from: "Bob Rossi <bob@client.test>", to: [], cc: [], bodyText: null as string | null, bodyHtml: null as string | null, attachments: [{ filename: "preventivo.pdf", mimeType: "application/pdf" }] };

/** La proposta condivisa del messaggio (`/api/me/mail/proposals`, area 6 F2). */
const proposal = {
  id: P1,
  messageId: M1,
  projectId: PROJECT_ID,
  status: "open",
  createdAt: "2026-10-23T09:05:00.000Z",
  excerpt: "Ecco il preventivo per la consegna.",
  actions: [
    { type: "create_backlog_item", args: { title: "Preventivo Rossi", description: "" }, label: "Create the request «Preventivo Rossi»" },
    { type: "create_milestone", args: { name: "Consegna", dueDate: "2026-11-20" }, label: "Add a milestone «Consegna»" },
  ],
  canConfirm: true,
  canHand: false,
  canReassign: false,
  editable: true,
  origin: { threadId: "t-1", accountId: ACC, from: "Bob Rossi <bob@client.test>", subject: "Preventivo Rossi" },
};

let seen: SeenRequest[] = [];
let threads: unknown[] = [];
let proposals: unknown[] = [];
let confirmAnswer: { status?: number; body: unknown } = { body: {} };
/** Come risponde Gmail (via server) a «letto / non letto». */
let readAnswer: { status?: number; body: unknown } = { body: detail };

/** Le rotte del server finto di questo file (un test ne sovrascrive una reinstallandolo). */
const routes = (): Parameters<typeof installFakeServer>[0] => ({
  "GET /api/auth/me": { body: me() },
  "GET /api/projects": { body: [serverProject({ memberIds: [ME_ID] })] },
  "GET /api/me/follows": { body: { projectIds: [PROJECT_ID] } },
  "GET /api/people": { body: [{ id: ME_ID, name: "Ada", initials: "AD", departmentIds: [], email: "ada@example.com" }] },
  "GET /api/departments": { body: [] },
  "GET /api/inbox": { body: { items: [], nextCursor: null } },
  "GET /api/me/mail/proposals": () => ({ body: { items: proposals } }),
  [`POST /api/me/mail/proposals/${P1}/choose-project`]: { body: { status: "moved", projectId: PROJECT_ID } },
  [`POST /api/me/mail/proposals/${P1}/confirm`]: () => confirmAnswer,
  "GET /api/me/google/accounts": { body: [account] },
  "GET /api/me/mail/threads": () => ({ body: { items: threads, nextCursor: null } }),
  "GET /api/me/mail/threads/t-1": () => ({ body: threadDetail }),
  [`GET /api/me/mail/email_triage/${M1}/original`]: { body: ORIGINAL_M1 },
  "POST /api/me/mail/threads/t-1/read": () => readAnswer,
  "GET /api/me/mail/threads/t-2": { body: { ...detail, threadId: "t-2", messages: [{ ...detail.messages[0], id: M2, unread: true }] } },
  [`GET /api/me/mail/email_triage/${M2}/original`]: { status: 404, body: { code: "not_found", message: "x" } },
  "POST /api/me/mail/threads/t-2/read": () => readAnswer,
  "GET /api/me/google/workspaces": { body: [] },
});

beforeEach(() => {
  threads = [thread];
  proposals = [proposal];
  confirmAnswer = { body: { status: "confirmed", results: [{ kind: "request", id: "r", code: "AUD-R9" }] } };
  readAnswer = { body: detail };
  threadDetail = detail;
  setAppClientForTests(null);
  vi.stubEnv("VITE_STUBWISE_BUILD", "app");
  seen = installFakeServer(routes()).seen;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  setAppClientForTests(null);
});

describe("la Posta nella build app", () => {
  it("l'elenco per conversazione; «Nuova email» dalla F3", async () => {
    renderRoute("/mail");
    expect(await screen.findByText("Preventivo Rossi")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /New email/ })).toBeInTheDocument();
  });

  it("F2: «Importanti», il filtro per importanza e l'importanza sulla riga", async () => {
    threads = [{ ...thread, importance: "high", unread: true }];
    renderRoute("/mail");
    expect(await screen.findByText("Preventivo Rossi")).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: /^Important/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Importance/ })).toBeInTheDocument();
    expect(screen.getAllByTitle("High importance").length).toBeGreaterThan(0);
  });

  it("una conversazione: il messaggio, la proposta della casella accanto, «Rispondi»; «Apri in Gmail» apre Gmail", async () => {
    const open = vi.fn();
    window.open = open as never;
    renderRoute(`/mail/${KEY}`);
    expect(await screen.findByText("Ecco il preventivo per la consegna.")).toBeInTheDocument();
    expect(await screen.findByText(/Create request in AUD: “Preventivo Rossi”/)).toBeInTheDocument();
    expect(screen.getByText(/Create milestone in AUD: “Consegna”/)).toBeInTheDocument();
    // Dalla F3 si risponde e si inoltra (`mailCompose.test.tsx`).
    expect(screen.getByRole("button", { name: "Reply" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Open in Gmail" }));
    expect(open).toHaveBeenCalledWith("https://mail.google.com/mail/#all/t-1", "_blank", "noopener");
  });

  it("1° dic 2026: la mail a cui si risponde è compressa dietro «···» (testo e originale), e si apre", async () => {
    // Fixture anonima nella forma di una risposta di Gmail (testo e HTML già sanificato),
    // solo per questo test: il server finto si reinstalla con questo originale.
    seen = installFakeServer({
      ...routes(),
      [`GET /api/me/mail/email_triage/${M1}/original`]: {
        body: {
          ...ORIGINAL_M1,
          bodyText: "Confermo la consegna.\n\nIl giorno lun 3 nov 2026 Mario Rossi <mario@example.test> ha scritto:\n> Possiamo spostare la consegna?",
          bodyHtml: "<div>Confermo la consegna.</div><br><div><div>Il giorno lun 3 nov 2026 Mario Rossi ha scritto:<br></div><blockquote><div>Possiamo spostare la consegna?</div></blockquote></div>",
        },
      },
    }).seen;
    renderRoute(`/mail/${KEY}`);
    expect(await screen.findByText("Confermo la consegna.")).toBeInTheDocument();
    expect(screen.queryByText(/Possiamo spostare/)).toBeNull();
    const show = screen.getByRole("button", { name: "Show quoted text" });
    expect(show).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(show);
    expect(await screen.findByText(/Possiamo spostare/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hide quoted text" })).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("button", { name: "Hide quoted text" }));
    // L'originale: senza la citazione finché non la si apre.
    fireEvent.click(screen.getAllByRole("button", { name: "Show original" }).at(-1)!);
    const frame = await waitFor(() => {
      const f = document.querySelector("iframe");
      if (!f) throw new Error("no frame yet");
      return f;
    });
    await waitFor(() => expect(frame.getAttribute("srcdoc") ?? "").toContain("Confermo la consegna."));
    expect(frame.getAttribute("srcdoc")).not.toContain("Possiamo spostare");
    fireEvent.click(screen.getByRole("button", { name: "Show quoted text" }));
    await waitFor(() => expect(document.querySelector("iframe")!.getAttribute("srcdoc")).toContain("Possiamo spostare"));
  });

  // 1° dic 2026: «Open Gmail» in fondo all'elenco apre Gmail; l'avviso del
  // prototipo («The prototype stays in Stubwise») non c'è.
  it("«Open Gmail» in fondo all'elenco apre Gmail, senza l'avviso del prototipo", async () => {
    const open = vi.fn();
    window.open = open as never;
    renderRoute("/mail");
    expect(await screen.findByText("Preventivo Rossi")).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Open Gmail" }));
    expect(open).toHaveBeenCalledWith("https://mail.google.com/mail/", "_blank", "noopener");
    expect(screen.queryByText(/The prototype stays in Stubwise/)).toBeNull();
  });

  it("«Conferma» decide la proposta sul server, con tutte le sue azioni", async () => {
    renderRoute(`/mail/${KEY}`);
    await screen.findByText(/Create request in AUD: “Preventivo Rossi”/);
    fireEvent.click(screen.getByRole("button", { name: /^Confirm/ }));
    await waitFor(() =>
      expect(seen.find((r) => r.method === "POST" && r.path === `/api/me/mail/proposals/${P1}/confirm`)?.body).toEqual({}),
    );
  });

  it("F2: un campo cambiato prima di confermare va al server con la conferma", async () => {
    renderRoute(`/mail/${KEY}`);
    await screen.findByText(/Create request in AUD: “Preventivo Rossi”/);
    fireEvent.click(screen.getByRole("button", { name: "Edit line 1" }));
    const title = await screen.findByLabelText("Title");
    fireEvent.change(title, { target: { value: "Preventivo Rossi v2" } });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm/ }));
    await waitFor(() =>
      // La riga modificata manda i suoi campi; quello cambiato col valore nuovo.
      expect(seen.find((r) => r.method === "POST" && r.path === `/api/me/mail/proposals/${P1}/confirm`)?.body).toMatchObject({
        edits: { 0: { title: "Preventivo Rossi v2" } },
      }),
    );
  });

  it("F2: una decisione da registrare senza titolo dice la frase del server", async () => {
    proposals = [{ ...proposal, actions: [{ type: "record_decision", args: {}, label: "Record the decision on the quote" }] }];
    renderRoute(`/mail/${KEY}`);
    expect(await screen.findByText(/Record the decision on the quote/)).toBeInTheDocument();
    expect(screen.queryByText(/undefined/)).toBeNull();
  });

  it("«Segna come non letta» scrive su Gmail", async () => {
    renderRoute(`/mail/${KEY}`);
    await screen.findByText("Ecco il preventivo per la consegna.");
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Mark as unread/ }));
    await waitFor(() =>
      expect(seen.find((r) => r.path === "/api/me/mail/threads/t-1/read")?.body).toEqual({ account: ACC, read: false }),
    );
  });

  it("un allegato si apre da Gmail; niente «Salva nel Drive»", async () => {
    const open = vi.fn();
    window.open = open as never;
    renderRoute(`/mail/${KEY}`);
    const attachment = await screen.findByRole("button", { name: /preventivo\.pdf/ });
    expect(screen.queryByRole("button", { name: /Save to Drive/ })).toBeNull();
    fireEvent.click(attachment);
    expect(open).toHaveBeenCalledWith("https://mail.google.com/mail/#all/t-1", "_blank", "noopener");
    expect(within(document.body).queryByText(/The prototype stays in Stubwise|opens from Gmail/)).toBeNull();
  });

  it("«Segna come non letta» senza il permesso nuovo: lo dice, con «Ricollega» che apre il cassetto", async () => {
    readAnswer = { status: 409, body: { code: "google_scope_missing", message: "x", missing: ["https://www.googleapis.com/auth/gmail.modify"] } };
    renderRoute(`/mail/${KEY}`);
    await screen.findByText("Ecco il preventivo per la consegna.");
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Mark as unread/ }));
    const alert = await screen.findByText("Reconnect your Google account to keep read and unread in step with Gmail.");
    fireEvent.click(within(alert.closest("[role=alert]") as HTMLElement).getByRole("button", { name: "Reconnect" }));
    expect(await screen.findByRole("dialog", { name: "Google account" })).toBeInTheDocument();
  });

  it("Gmail occupato: «riprova fra poco»", async () => {
    readAnswer = { status: 503, body: { code: "google_rate_limited", message: "x" } };
    renderRoute(`/mail/${KEY}`);
    await screen.findByText("Ecco il preventivo per la consegna.");
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Mark as unread/ }));
    expect(await screen.findByText("Gmail is busy. Try again in a moment.")).toBeInTheDocument();
  });

  it("la lettura automatica che non riesce lo dice UNA volta per casella, non a ogni apertura", async () => {
    readAnswer = { status: 409, body: { code: "google_scope_missing", message: "x" } };
    const router = renderRoute(`/mail/${KEY2}`);
    expect(await screen.findByText("Reconnect your Google account to keep read and unread in step with Gmail.", {}, { timeout: 3000 })).toBeInTheDocument();
    await waitFor(() => expect(seen.filter((r) => r.path === "/api/me/mail/threads/t-2/read")).toHaveLength(1));
    await router.navigate({ to: "/mail" } as never);
    await router.navigate({ to: `/mail/${KEY2}` } as never);
    await waitFor(() => expect(seen.filter((r) => r.path === "/api/me/mail/threads/t-2/read")).toHaveLength(2), { timeout: 3000 });
    expect(screen.getAllByText("Reconnect your Google account to keep read and unread in step with Gmail.")).toHaveLength(1);
  });

  it("F2: «Quale progetto?» propone i progetti incerti; sceglierne uno lo dice al server", async () => {
    proposals = [
      {
        ...proposal,
        actions: [{ type: "choose_project", args: { projectIds: [PROJECT_ID] }, label: "Which project is this about?" }],
        canConfirm: false,
        canHand: false,
        canReassign: false,
      },
    ];
    renderRoute(`/mail/${KEY}`);
    expect(await screen.findByText("Which project is this about?")).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: /Audin AI/ }));
    await waitFor(() =>
      expect(seen.find((r) => r.method === "POST" && r.path === `/api/me/mail/proposals/${P1}/choose-project`)?.body).toEqual({
        projectId: PROJECT_ID,
      }),
    );
  });

  it("5 dic 2026: nella ricerca di «Another project…» Invio sceglie il PRIMO filtrato (quale progetto lo dice il server), mai durante una composizione IME", async () => {
    const VLS = "33333333-3333-4333-8333-333333333333";
    const STW = "44444444-4444-4444-8444-444444444444";
    const PAY = "55555555-5555-4555-8555-555555555555";
    proposals = [
      {
        ...proposal,
        actions: [{ type: "choose_project", args: { projectIds: [PROJECT_ID] }, label: "Which project is this about?" }],
        canConfirm: false,
        canHand: false,
        canReassign: false,
      },
    ];
    seen = installFakeServer({
      ...routes(),
      "GET /api/projects": {
        body: [
          serverProject({ memberIds: [ME_ID] }),
          serverProject({ id: VLS, name: "Studio Valsecchi", slug: "studio-valsecchi", code: "VLS", memberIds: [ME_ID] }),
          serverProject({ id: STW, name: "Stubwise", slug: "stubwise", code: "STW", memberIds: [ME_ID] }),
          serverProject({ id: PAY, name: "Paylink", slug: "paylink", code: "PAY", memberIds: [ME_ID] }),
        ],
      },
    }).seen;
    renderRoute(`/mail/${KEY}`);
    fireEvent.click(await screen.findByRole("button", { name: "Another project…" }));
    const menu = await screen.findByRole("menu", { name: "Another project…" });
    const search = within(menu).getByRole("searchbox", { name: "Search projects" });
    fireEvent.change(search, { target: { value: "stu" } });
    const first = within(menu).getAllByRole("menuitem")[0]!.textContent;
    expect(within(menu).getAllByRole("menuitem")).toHaveLength(2);
    const chosen = () => seen.find((r) => r.method === "POST" && r.path === `/api/me/mail/proposals/${P1}/choose-project`);
    // Durante una composizione (IME) Invio conferma il testo, non sceglie.
    fireEvent.keyDown(search, { key: "Enter", isComposing: true });
    expect(screen.getByRole("menu", { name: "Another project…" })).toBeInTheDocument();
    expect(chosen()).toBeUndefined();
    fireEvent.keyDown(search, { key: "Enter" });
    await waitFor(() => expect(chosen()?.body).toEqual({ projectId: first === "VLSStudio Valsecchi" ? VLS : STW }));
    expect(first).toBe("VLSStudio Valsecchi");
  });

  it("4 dic 2026: «Another project…» manda al server un progetto fuori dai candidati; un server di prima (invalid_target) lo dice sulla scheda", async () => {
    const OTHER = "33333333-3333-4333-8333-333333333333";
    proposals = [
      {
        ...proposal,
        actions: [{ type: "choose_project", args: { projectIds: [PROJECT_ID] }, label: "Which project is this about?" }],
        canConfirm: false,
        canHand: false,
        canReassign: false,
      },
    ];
    seen = installFakeServer({
      ...routes(),
      "GET /api/projects": {
        body: [
          serverProject({ memberIds: [ME_ID] }),
          serverProject({ id: OTHER, name: "Studio Valsecchi", slug: "studio-valsecchi", code: "VLS", memberIds: [ME_ID] }),
        ],
      },
      [`POST /api/me/mail/proposals/${P1}/choose-project`]: { status: 400, body: { code: "invalid_target", message: "x" } },
    }).seen;
    renderRoute(`/mail/${KEY}`);
    expect(await screen.findByRole("button", { name: "Nothing to do" })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Another project…" }));
    const menu = await screen.findByRole("menu", { name: "Another project…" });
    // I candidati stanno già sopra: il menu offre solo gli altri.
    expect(within(menu).queryByRole("menuitem", { name: /Audin AI/ })).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Valsecchi/ }));
    await waitFor(() =>
      expect(seen.find((r) => r.method === "POST" && r.path === `/api/me/mail/proposals/${P1}/choose-project`)?.body).toEqual({
        projectId: OTHER,
      }),
    );
    expect(await screen.findByText("This project can't be chosen for this email yet.")).toBeInTheDocument();
    // La scelta torna disponibile.
    expect(screen.getByRole("button", { name: /Audin AI/ })).toBeEnabled();
  });

  it("4 dic 2026: `already_in_project` (la mail ha già una proposta lì) lo dice sulla scheda, e la scelta resta usabile", async () => {
    const OTHER = "33333333-3333-4333-8333-333333333333";
    proposals = [
      {
        ...proposal,
        actions: [{ type: "choose_project", args: { projectIds: [PROJECT_ID] }, label: "Which project is this about?" }],
        canConfirm: false,
        canHand: false,
        canReassign: false,
      },
    ];
    seen = installFakeServer({
      ...routes(),
      "GET /api/projects": {
        body: [
          serverProject({ memberIds: [ME_ID] }),
          serverProject({ id: OTHER, name: "Studio Valsecchi", slug: "studio-valsecchi", code: "VLS", memberIds: [ME_ID] }),
        ],
      },
      [`POST /api/me/mail/proposals/${P1}/choose-project`]: { status: 400, body: { code: "already_in_project", message: "x" } },
    }).seen;
    renderRoute(`/mail/${KEY}`);
    fireEvent.click(await screen.findByRole("button", { name: "Another project…" }));
    const menu = await screen.findByRole("menu", { name: "Another project…" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Valsecchi/ }));
    expect(await screen.findByText("This email already has a proposal for that project.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Audin AI/ })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Another project…" })).toBeEnabled();
  });

  it("4 dic 2026: `invalid_target` su un CANDIDATO (permessi persi) è l'errore generico, non «can't be chosen… yet»", async () => {
    proposals = [
      {
        ...proposal,
        actions: [{ type: "choose_project", args: { projectIds: [PROJECT_ID] }, label: "Which project is this about?" }],
        canConfirm: false,
        canHand: false,
        canReassign: false,
      },
    ];
    seen = installFakeServer({
      ...routes(),
      [`POST /api/me/mail/proposals/${P1}/choose-project`]: { status: 400, body: { code: "invalid_target", message: "x" } },
    }).seen;
    renderRoute(`/mail/${KEY}`);
    fireEvent.click(await screen.findByRole("button", { name: /Audin AI/ }));
    expect(await screen.findByText("Couldn't do that. Try again.")).toBeInTheDocument();
    expect(screen.queryByText("This project can't be chosen for this email yet.")).toBeNull();
  });

  it("su una proposta modificabile, `invalid_edits` è un campo non valido: l'errore della scheda, non «non si può modificare»", async () => {
    confirmAnswer = { status: 400, body: { code: "invalid_edits", message: "x" } };
    renderRoute(`/mail/${KEY}`);
    await screen.findByText(/Create request in AUD: “Preventivo Rossi”/);
    fireEvent.click(screen.getByRole("button", { name: "Edit line 1" }));
    fireEvent.change(await screen.findByLabelText("Title"), { target: { value: "Altro" } });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm/ }));
    expect(await screen.findByText("Couldn't do that. Try again.")).toBeInTheDocument();
    expect(screen.queryByText("This proposal can't be edited. Confirm it as it is.")).toBeNull();
  });

  it("una proposta che il server dice non modificabile (`editable: false`): niente «Edit»", async () => {
    proposals = [{ ...proposal, editable: false }];
    renderRoute(`/mail/${KEY}`);
    await screen.findByText(/Create request in AUD: “Preventivo Rossi”/);
    expect(screen.queryByRole("button", { name: /^Edit line/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^Confirm/ })).toBeInTheDocument();
  });

  it("la proposta sta sotto il messaggio che la elenca (`proposalIds`), anche se ne cita un altro", async () => {
    proposals = [{ ...proposal, messageId: "dddddddd-9999-4999-8999-999999999999" }];
    renderRoute(`/mail/${KEY}`);
    expect(await screen.findByText(/Create request in AUD: “Preventivo Rossi”/)).toBeInTheDocument();
  });

  it("la conversazione chiede le proposte dei suoi messaggi, non l'elenco intero", async () => {
    renderRoute(`/mail/${KEY}`);
    await screen.findByText(/Create request in AUD: “Preventivo Rossi”/);
    const reads = seen.filter((r) => r.path.startsWith("/api/me/mail/proposals?") && r.path.includes("thread="));
    expect(reads.length).toBeGreaterThan(0);
    expect(new URLSearchParams(reads[0]!.path.split("?")[1]).get("account")).toBe(ACC);
  });
});


// Review F5a (8): nella build app, il riassunto pronto senza il link del Doc
// non offre «Open the transcript» (l'avviso è del prototipo); col link lo apre.
describe("F5a: la riunione registrata nella conversazione", () => {
  const NOTE = "99999999-8888-4888-8888-888888888888";
  const transcript = (docUrl: string | null) => ({
    ...detail,
    messages: [
      {
        ...detail.messages[0],
        kind: "transcript",
        meeting: { noteId: NOTE, docTitle: "Notes: Review", doc: "ready", docReason: null, visible: true, summary: "Si parte lunedì.", docUrl, event: null },
      },
    ],
  });

  it("senza il link: niente «Open the transcript»", async () => {
    threadDetail = transcript(null);
    renderRoute(`/mail/${KEY}`);
    expect(await screen.findByText("Si parte lunedì.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open the transcript" })).toBeNull();
  });

  it("col link: apre il Google Doc", async () => {
    const open = vi.fn();
    window.open = open as never;
    threadDetail = transcript("https://docs.google.com/document/d/abc");
    renderRoute(`/mail/${KEY}`);
    fireEvent.click(await screen.findByRole("button", { name: "Open the transcript" }));
    expect(open).toHaveBeenCalledWith("https://docs.google.com/document/d/abc", "_blank", "noopener");
  });
});

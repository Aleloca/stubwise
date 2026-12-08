import { describe, expect, it } from "vitest";
import {
  isAutomationEvent,
  isProductDocEvent,
  formatNotification,
  formatNotificationText,
  isReviewFailedEvent,
  reviewOutcomeOf,
  sampleEvents,
  type NotificationEvent,
  type NotificationFormat,
  type ReviewCompletedEvent,
} from "./format.js";

/**
 * Test della formattazione PURA (`./format.ts`): è la singola fonte di verità
 * su come un evento diventa il body del webhook.
 *
 * QUI NON C'È PIÙ LA GUARDIA DI PUREZZA. Fino a `cee1748` questo file conteneva
 * un `describe("indipendenza dal DB")` che cercava `@stubwise/db` e `drizzle-orm`
 * fra le righe di import di `format.ts`. Vedeva solo gli import DIRETTI di UN
 * file: un modulo pulito che ne importa uno sporco gli passava sotto il naso.
 * L'ha sostituita `pure.test.ts`, che ricostruisce il grafo VERO dell'entry
 * client (transitivo, workspace attraversati). Se stai cercando dove si difende
 * la purezza per estenderla, è là: non rimettere un grep qui.
 */

const TICKET_CREATED: NotificationEvent = {
  kind: "ticket.created",
  ticketNumber: 42,
  ticketTitle: "Crash al login",
  projectName: "webapp",
  source: "sdk_error",
  ticketUrl: "https://app.example.com/tickets/t1",
};

const PR_OPENED: NotificationEvent = {
  kind: "job.pr_opened",
  ticketNumber: 42,
  ticketTitle: "Crash al login",
  projectName: "webapp",
  prUrl: "https://github.com/o/r/pull/7",
  ticketUrl: "https://app.example.com/tickets/t1",
  costUsd: 0.42,
};

const JOB_HELD: NotificationEvent = {
  kind: "job.held",
  ticketNumber: 42,
  ticketTitle: "Crash al login",
  projectName: "webapp",
  type: "bug",
  effort: 4,
  ticketUrl: "https://app.example.com/tickets/t1",
};

const JOB_FAILED: NotificationEvent = {
  kind: "job.failed",
  ticketNumber: 42,
  ticketTitle: "Crash al login",
  projectName: "webapp",
  error: "timeout del fix",
  ticketUrl: "https://app.example.com/tickets/t1",
};

const PR_CLOSED: NotificationEvent = {
  kind: "job.pr_closed",
  ticketNumber: 42,
  ticketTitle: "Crash al login",
  projectName: "webapp",
  prUrl: "https://github.com/o/r/pull/7",
  ticketUrl: "https://app.example.com/tickets/t1",
};

const JOB_PLAN_REVIEW: NotificationEvent = {
  kind: "job.plan_review",
  ticketNumber: 42,
  ticketTitle: "Crash al login",
  projectName: "webapp",
  ticketUrl: "https://app.example.com/tickets/42",
};

const JOB_AWAITING_INPUT: NotificationEvent = {
  kind: "job.awaiting_input",
  ticketNumber: 42,
  ticketTitle: "Crash al login",
  projectName: "webapp",
  ticketUrl: "https://app.example.com/tickets/42",
  questionId: "3f6b1d5e-1111-4222-8333-444455556666",
  round: 1,
  question: "Il logout deve invalidare tutte le sessioni o solo quella corrente?",
  options: [
    { label: "Tutte le sessioni", consequence: "Chi ha altri dispositivi viene disconnesso." },
    { label: "Solo quella corrente" },
  ],
  recommendedIndex: 0,
  allowFreeText: true,
};

const BUDGET_HELD_TICKET: NotificationEvent = {
  kind: "job.budget_held",
  ticketNumber: 42,
  ticketTitle: "Crash al login",
  projectName: "webapp",
  scope: "ticket",
  limitUsd: 2,
  spentUsd: 2.34,
  ticketUrl: "https://app.example.com/tickets/42",
};

const REVIEW_COMPLETED: NotificationEvent = {
  kind: "review.completed",
  ticketNumber: 42,
  ticketTitle: "Review PR #7 — fix checkout",
  projectName: "webapp",
  prUrl: "https://github.com/o/r/pull/7",
  ticketUrl: "https://app.example.com/tickets/42",
  verdict: "approve",
};

const DOCS_LIMIT_PAUSED: NotificationEvent = {
  kind: "docs.limit_paused",
  projectName: "webapp",
  repositoryName: "webapp-api",
  docsUrl: "https://app.example.com/docs/repo-1",
  // Frase STORICA del limite (evento pubblicato prima dei codici, F2b): resta
  // apposta, è il caso delle card già in inbox.
  reason: "limite di rate/usage del provider AI",
};

/** Pausa per la SOGLIA di riserva dello sfondo, col codice stabile (F2b). */
const DOCS_THRESHOLD_PAUSED: NotificationEvent = {
  ...DOCS_LIMIT_PAUSED,
  reason: "background_threshold",
};

const BUDGET_HELD_MONTHLY: NotificationEvent = {
  kind: "job.budget_held",
  ticketNumber: 42,
  ticketTitle: "Crash al login",
  projectName: "webapp",
  scope: "monthly",
  limitUsd: 50,
  spentUsd: 51.7,
  ticketUrl: "https://app.example.com/tickets/42",
};

const MONITOR_ALERT: NotificationEvent = {
  kind: "monitor.alert",
  serverName: "web-prod-1",
  condition: "disk",
  detail: "disco al 93% (soglia 90%)",
  url: "https://app.example.com/monitor/servers/s1",
};

const MONITOR_RECOVERED: NotificationEvent = {
  kind: "monitor.recovered",
  serverName: "web-prod-1",
  condition: "disk",
  detail: "disco rientrato al 72%",
  url: "https://app.example.com/monitor/servers/s1",
};

const MONITOR_CHECK_DOWN: NotificationEvent = {
  kind: "monitor.alert",
  serverName: "web-prod-1",
  condition: "check_down",
  detail: "check api-health down: timeout",
  url: "https://app.example.com/monitor/servers/s1",
};

const PROJECT_PULSE: NotificationEvent = {
  kind: "project.pulse",
  pulseId: "1c9e4f70-5555-4666-8777-888899990000",
  projectName: "webapp",
  projectUrl: "https://app.example.com/projects/p1/backlog",
  idleDays: 4,
  question: "Nessun lavoro in corso su webapp da 4 giorni. Da quale proposta partiamo?",
  options: [
    { label: "Export CSV degli ordini", consequence: "urgenza alta · effort 2" },
    { label: "Filtro per stato nella lista", consequence: "urgenza media · effort 1" },
  ],
  recommendedIndex: 0,
  allowFreeText: false,
  proposals: [
    {
      backlogItemId: "aa11bb22-1111-4222-8333-444455556666",
      title: "Export CSV degli ordini",
      urgency: "high",
      effort: 2,
    },
    {
      backlogItemId: "cc33dd44-1111-4222-8333-444455556666",
      title: "Filtro per stato nella lista",
      urgency: "medium",
      effort: 1,
    },
  ],
};

/**
 * Brief settimanale (fase 5): evento SENZA ticket, ancorato al progetto, il cui
 * link porta alla roadmap. `headline` è la prima frase di "dove siamo",
 * scritta dall'AI su input non fidato: su Slack va escapata.
 */
const PROJECT_BRIEF: NotificationEvent = {
  kind: "project.brief",
  briefId: "7f3e1a20-2222-4333-8444-555566667777",
  projectName: "webapp",
  projectUrl: "https://app.example.com/projects/p1/roadmap",
  periodStart: "2026-08-31",
  periodEnd: "2026-09-06",
  headline: "Settimana di consolidamento: nessuna funzione nuova, due bug chiusi.",
};

/**
 * Proposta dalla posta (fase 6): evento SENZA ticket, il cui link porta ALLA
 * FONTE. `from` e `subject` li scrive chi ha mandato la email, ed entrano nella
 * frase: qui sono scritti apposta con i caratteri che su Slack farebbero markup.
 */
const GOOGLE_PROPOSAL: NotificationEvent = {
  kind: "google.proposal",
  proposalId: "0f5c9d31-6666-4777-8888-999900001111",
  source: "email",
  messageUrl: "https://mail.google.com/mail/u/laura%40acme.test/#all/18f3a9c0d1e2f345",
  projectId: "aa11bb22-1111-4222-8333-444455556666",
  projectName: "webapp",
  signal: "request",
  from: "<https://evil.test|Direzione> & C.",
  subject: "Export <ordini> & fatture",
  receivedAt: "2026-09-07T08:14:00.000Z",
  question: "Come diamo seguito?",
  options: [
    { label: "Apri una voce di backlog: Export CSV", consequence: "Entra nel backlog." },
    { label: "Non fare nulla", consequence: "La email resta com'è." },
  ],
  actions: [
    {
      type: "create_backlog_item",
      projectId: "aa11bb22-1111-4222-8333-444455556666",
      title: "Export CSV",
    },
    { type: "ignore" },
  ],
  recommendedIndex: 0,
  allowFreeText: false,
};

describe("formatNotification — contratto", () => {
  it("ogni formato dichiara content-type application/json", () => {
    for (const format of ["slack", "discord", "generic"] as NotificationFormat[]) {
      expect(formatNotification(TICKET_CREATED, format).contentType).toBe("application/json");
    }
  });
});

describe("formatNotification — slack (lingua default en)", () => {
  it("ticket.created → text mrkdwn con numero, titolo, progetto, source e link", () => {
    const { body } = formatNotification(TICKET_CREATED, "slack");
    const text = (body as { text: string }).text;
    expect(text).toContain("*#42*");
    expect(text).toContain("New ticket");
    expect(text).toContain("Crash al login");
    expect(text).toContain("webapp");
    expect(text).toContain("sdk_error");
    expect(text).toContain("<https://app.example.com/tickets/t1|Open>");
  });

  it("pr_opened → link PR e ticket, con il costo se presente", () => {
    const text = (formatNotification(PR_OPENED, "slack").body as { text: string }).text;
    expect(text).toContain("<https://github.com/o/r/pull/7|View PR>");
    expect(text).toContain("<https://app.example.com/tickets/t1|Ticket>");
    expect(text).toContain("0.42");
    expect(text).toContain("cost $0.42");
  });

  it("pr_opened senza costo → nessun riferimento al costo", () => {
    const text = (
      formatNotification({ ...PR_OPENED, costUsd: null }, "slack").body as { text: string }
    ).text;
    expect(text.toLowerCase()).not.toContain("cost");
  });

  it("job.held → tipo, effort N/5 e link", () => {
    const text = (formatNotification(JOB_HELD, "slack").body as { text: string }).text;
    expect(text).toContain("bug");
    expect(text).toContain("4/5");
    expect(text).toContain("<https://app.example.com/tickets/t1|Open>");
  });

  it("job.failed → messaggio d'errore", () => {
    const text = (formatNotification(JOB_FAILED, "slack").body as { text: string }).text;
    expect(text).toContain("timeout del fix");
  });

  it("pr_closed → PR closed without merging, link PR e ticket", () => {
    const text = (formatNotification(PR_CLOSED, "slack").body as { text: string }).text;
    expect(text).toContain("*#42*");
    expect(text).toContain("PR closed without merging");
    expect(text).toContain("<https://github.com/o/r/pull/7|View PR>");
    expect(text).toContain("<https://app.example.com/tickets/t1|Ticket>");
  });

  it("job.plan_review → plan awaiting approval, con link al ticket", () => {
    const text = (formatNotification(JOB_PLAN_REVIEW, "slack").body as { text: string }).text;
    expect(text).toContain("*#42*");
    expect(text).toContain("Plan awaiting approval");
    expect(text).toContain("<https://app.example.com/tickets/42|Review>");
  });

  it("job.awaiting_input → domanda dell'AI col testo della domanda e link al ticket", () => {
    const text = (formatNotification(JOB_AWAITING_INPUT, "slack").body as { text: string }).text;
    expect(text.startsWith("❓ ")).toBe(true);
    expect(text).toContain("*#42*");
    expect(text).toContain("AI has a question");
    expect(text).toContain("Il logout deve invalidare tutte le sessioni");
    expect(text).toContain("<https://app.example.com/tickets/42|Open>");
  });

  it("la domanda dell'AGENTE è escapata: non può iniettare markup nel messaggio Slack", () => {
    const event: NotificationEvent = {
      ...(JOB_AWAITING_INPUT as Extract<NotificationEvent, { kind: "job.awaiting_input" }>),
      question: "Uso <https://evil.test|questo link> per A & B?",
    };
    const text = (formatNotification(event, "slack").body as { text: string }).text;
    // Il link dell'agente è neutralizzato...
    expect(text).not.toContain("<https://evil.test|");
    expect(text).toContain("&lt;https://evil.test|questo link&gt; per A &amp; B");
    // ...mentre il markup NOSTRO (riferimento e link al ticket) resta vivo.
    expect(text).toContain("*#42*");
    expect(text).toContain("<https://app.example.com/tickets/42|Open>");
    // Escape UNA sola volta: nessuna entità doppia.
    expect(text).not.toContain("&amp;amp;");
    expect(text).not.toContain("&amp;lt;");
  });

  it("l'escape è SOLO di Slack: testo piano, generic e Discord restano leggibili", () => {
    const event: NotificationEvent = {
      ...(JOB_AWAITING_INPUT as Extract<NotificationEvent, { kind: "job.awaiting_input" }>),
      question: "A & B <c>?",
    };
    expect(formatNotificationText(event)).toContain("A & B <c>?");
    const generic = formatNotification(event, "generic").body as Record<string, unknown>;
    expect(generic.question).toBe("A & B <c>?");
    expect(generic.message as string).toContain("A & B <c>?");
    expect((formatNotification(event, "discord").body as { content: string }).content).toContain(
      "A & B <c>?",
    );
  });

  it("job.budget_held (ticket) → budget exceeded, scope, importi a 2 decimali, link", () => {
    const text = (formatNotification(BUDGET_HELD_TICKET, "slack").body as { text: string }).text;
    expect(text).toContain("💸");
    expect(text).toContain("*#42*");
    expect(text).toContain("Budget exceeded (ticket)");
    expect(text).toContain("spent $2.34 of $2.00 limit");
    expect(text).toContain("<https://app.example.com/tickets/42|Open>");
  });

  it("job.budget_held (monthly) → scope monthly e importi a 2 decimali", () => {
    const text = (formatNotification(BUDGET_HELD_MONTHLY, "slack").body as { text: string }).text;
    expect(text).toContain("Budget exceeded (monthly)");
    expect(text).toContain("spent $51.70 of $50.00 limit");
  });

  it("review.completed (approve) → verdetto umano, link PR e ticket", () => {
    const text = (formatNotification(REVIEW_COMPLETED, "slack").body as { text: string }).text;
    expect(text).toContain("🔎");
    expect(text).toContain("*#42*");
    expect(text).toContain("PR review completed");
    expect(text).toContain("approval suggested");
    expect(text).toContain("<https://github.com/o/r/pull/7|View PR>");
    expect(text).toContain("<https://app.example.com/tickets/42|Ticket>");
  });

  it("review.completed (request_changes) → verdetto 'changes requested'", () => {
    const text = (
      formatNotification({ ...REVIEW_COMPLETED, verdict: "request_changes" }, "slack")
        .body as { text: string }
    ).text;
    expect(text).toContain("changes requested");
    expect(text).not.toContain("approval suggested");
  });

  it("docs.limit_paused → repository, progetto, link Docs; nessun riferimento #n", () => {
    const text = (formatNotification(DOCS_LIMIT_PAUSED, "slack").body as { text: string }).text;
    expect(text).toContain("⏸️");
    expect(text).toContain("Docs generation paused for webapp-api (webapp)");
    expect(text).toContain("provider usage limit reached");
    expect(text).toContain("It will resume automatically");
    expect(text).toContain("<https://app.example.com/docs/repo-1|Docs>");
    // Non c'è un ticket: nessun residuo di {ref} né riferimenti #n.
    expect(text).not.toContain("#");
    expect(text).not.toContain("{ref}");
  });

  it("docs.limit_paused per la SOGLIA → la frase della soglia, non quella del limite (en/it)", () => {
    const en = (formatNotification(DOCS_THRESHOLD_PAUSED, "slack").body as { text: string }).text;
    expect(en).toContain("Docs generation paused for webapp-api (webapp)");
    expect(en).toContain("above the reserve threshold for background work");
    expect(en).not.toContain("usage limit reached");
    const it_ = (formatNotification(DOCS_THRESHOLD_PAUSED, "slack", "it").body as { text: string })
      .text;
    expect(it_).toContain("sopra la soglia di riserva per i lavori di sfondo");
    expect(it_).not.toContain("limite di utilizzo del provider raggiunto");
    // Il codice non finisce MAI nella prosa.
    expect(en).not.toContain("background_threshold");
  });

  it("docs.limit_paused: la reason si legge col codice, le frasi storiche della soglia valgono la soglia", () => {
    const legacy = {
      ...DOCS_LIMIT_PAUSED,
      reason:
        "soglia del limite settimanale (lavoro di sfondo) superata su tutti gli account AI: riprende al reset settimanale o, dopo DOCS_BACKGROUND_PAUSE_MAX_HOURS, come lavoro interattivo",
    } as NotificationEvent;
    const text = formatNotificationText(legacy, "it");
    expect(text).toContain("sopra la soglia di riserva per i lavori di sfondo");
    // La frase salvata non è ciò che si mostra: il testo si DERIVA dal codice.
    expect(text).not.toContain("DOCS_BACKGROUND_PAUSE_MAX_HOURS");
    // Il codice del limite e una reason ignota → la frase del LIMITE.
    for (const reason of ["provider_limit", "boh"]) {
      expect(formatNotificationText({ ...DOCS_LIMIT_PAUSED, reason } as NotificationEvent, "it")).toContain(
        "limite di utilizzo del provider raggiunto",
      );
    }
  });

  it("monitor.alert → nome server, condizione, dettaglio e link; nessun riferimento #n", () => {
    const text = (formatNotification(MONITOR_ALERT, "slack").body as { text: string }).text;
    expect(text).toContain("🔴");
    expect(text).toContain("web-prod-1");
    expect(text).toContain("(disk)");
    expect(text).toContain("disco al 93% (soglia 90%)");
    expect(text).toContain("<https://app.example.com/monitor/servers/s1|Server>");
    // Non c'è un ticket: nessun residuo di {ref} né riferimenti #n.
    expect(text).not.toContain("#");
    expect(text).not.toContain("{ref}");
  });

  it("monitor.alert (check_down) → etichetta condizione 'check down'", () => {
    const text = (formatNotification(MONITOR_CHECK_DOWN, "slack").body as { text: string }).text;
    expect(text).toContain("(check down)");
    expect(text).toContain("check api-health down: timeout");
  });

  it("monitor.recovered → server rientrato, condizione, dettaglio e link", () => {
    const text = (formatNotification(MONITOR_RECOVERED, "slack").body as { text: string }).text;
    expect(text).toContain("🟢");
    expect(text).toContain("web-prod-1");
    expect(text).toContain("recovered");
    expect(text).toContain("(disk)");
    expect(text).toContain("disco rientrato al 72%");
    expect(text).toContain("<https://app.example.com/monitor/servers/s1|Server>");
  });

  it("project.pulse → progetto, giorni di fermo e link al backlog; nessun riferimento #n", () => {
    const text = (formatNotification(PROJECT_PULSE, "slack").body as { text: string }).text;
    expect(text.startsWith("📣 ")).toBe(true);
    expect(text).toContain("webapp");
    // Forma `etichetta: N`: corretta a 0, 1 e N senza regole di plurale.
    expect(text).toContain("days idle: 4");
    expect(text).toContain("<https://app.example.com/projects/p1/backlog|Backlog>");
    // Non c'è un ticket: nessun residuo di {ref} né riferimenti #n.
    expect(text).not.toContain("#");
    expect(text).not.toContain("{ref}");
  });

  it("project.pulse → la frase regge 0, 1 e N giorni senza plurali sbagliati", () => {
    // Il catalogo non ha regole di plurale: "da 1 giorni" / "for 1 days" è il
    // motivo per cui i giorni di fermo sono resi in forma `etichetta: N`. Lo
    // `0` non è teorico — è il fallback quando l'ultimo segnale di attività non
    // si riesce a datare.
    for (const [idleDays, atteso] of [
      [0, "days idle: 0"],
      [1, "days idle: 1"],
      [7, "days idle: 7"],
    ] as const) {
      const en = (
        formatNotification({ ...PROJECT_PULSE, idleDays }, "slack").body as { text: string }
      ).text;
      expect(en).toContain(atteso);
      expect(en).not.toContain("1 days");
      const it = (
        formatNotification({ ...PROJECT_PULSE, idleDays }, "slack", "it").body as { text: string }
      ).text;
      expect(it).toContain(`giorni di fermo: ${idleDays}`);
      expect(it).not.toContain("1 giorni");
    }
  });

  it("project.pulse → i TITOLI delle proposte non entrano nella frase (li rendono i blocchi)", () => {
    const text = (formatNotification(PROJECT_PULSE, "slack").body as { text: string }).text;
    expect(text).not.toContain("Export CSV degli ordini");
    expect(text).not.toContain("Filtro per stato nella lista");
  });

  it("project.brief → progetto, periodo, headline e link alla roadmap; nessun #n", () => {
    const text = (formatNotification(PROJECT_BRIEF, "slack").body as { text: string }).text;
    expect(text.startsWith("🗞️ ")).toBe(true);
    expect(text).toContain("webapp");
    expect(text).toContain("2026-08-31");
    expect(text).toContain("2026-09-06");
    expect(text).toContain("Settimana di consolidamento");
    expect(text).toContain("<https://app.example.com/projects/p1/roadmap|Roadmap>");
    expect(text).not.toContain("#");
    expect(text).not.toContain("{ref}");
  });

  it("project.brief → la headline (testo AI su input non fidato) è escapata per Slack", () => {
    const text = (
      formatNotification(
        { ...PROJECT_BRIEF, headline: "<https://evil.example|Fidati> & co" },
        "slack",
      ).body as { text: string }
    ).text;
    expect(text).toContain("&lt;https://evil.example|Fidati&gt; &amp; co");
    expect(text).not.toContain("<https://evil.example|Fidati>");
  });
});

describe("formatNotification — slack (lingua it)", () => {
  it("ticket.created → testi italiani, link con label localizzata", () => {
    const text = (formatNotification(TICKET_CREATED, "slack", "it").body as { text: string }).text;
    expect(text).toContain("🐛 Nuovo ticket *#42* — Crash al login (webapp, sdk_error). ");
    expect(text).toContain("<https://app.example.com/tickets/t1|Apri>");
  });

  it("pr_opened → costo localizzato e label PR/Ticket", () => {
    const text = (formatNotification(PR_OPENED, "slack", "it").body as { text: string }).text;
    expect(text).toContain("PR aperta per *#42*");
    expect(text).toContain("(costo $0.42)");
    expect(text).toContain("<https://github.com/o/r/pull/7|Vedi PR>");
    expect(text).toContain("<https://app.example.com/tickets/t1|Ticket>");
  });

  it("pr_closed → PR chiusa senza merge", () => {
    const text = (formatNotification(PR_CLOSED, "slack", "it").body as { text: string }).text;
    expect(text).toContain("PR chiusa senza merge");
    expect(text).toContain("<https://github.com/o/r/pull/7|Vedi PR>");
  });

  it("job.plan_review → piano in attesa di approvazione, link Rivedi", () => {
    const text = (formatNotification(JOB_PLAN_REVIEW, "slack", "it").body as { text: string }).text;
    expect(text).toContain("Piano in attesa di approvazione — *#42*");
    expect(text).toContain("<https://app.example.com/tickets/42|Rivedi>");
  });

  it("job.awaiting_input → domanda dell'AI in italiano, link Apri", () => {
    const text = (formatNotification(JOB_AWAITING_INPUT, "slack", "it").body as { text: string })
      .text;
    expect(text).toContain("L'AI ha una domanda su *#42*");
    expect(text).toContain("<https://app.example.com/tickets/42|Apri>");
  });

  it("job.budget_held (ticket) → testo italiano, scope localizzato, importi a 2 decimali", () => {
    const text = (formatNotification(BUDGET_HELD_TICKET, "slack", "it").body as { text: string })
      .text;
    expect(text).toContain("💸 Budget superato (ticket) — *#42*");
    expect(text).toContain("spesi $2.34 sul limite di $2.00");
    expect(text).toContain("<https://app.example.com/tickets/42|Apri>");
  });

  it("job.budget_held (monthly) → scope 'mensile' in italiano", () => {
    const text = (formatNotification(BUDGET_HELD_MONTHLY, "slack", "it").body as { text: string })
      .text;
    expect(text).toContain("Budget superato (mensile)");
    expect(text).toContain("spesi $51.70 sul limite di $50.00");
  });

  it("review.completed → testo e verdetto italiani, label PR/Ticket localizzate", () => {
    const text = (formatNotification(REVIEW_COMPLETED, "slack", "it").body as { text: string })
      .text;
    expect(text).toContain("Review della PR completata");
    expect(text).toContain("approvazione suggerita");
    expect(text).toContain("<https://github.com/o/r/pull/7|Vedi PR>");
    expect(text).toContain("<https://app.example.com/tickets/42|Ticket>");
  });

  it("review.completed (request_changes) it → 'modifiche richieste'", () => {
    const text = (
      formatNotification({ ...REVIEW_COMPLETED, verdict: "request_changes" }, "slack", "it")
        .body as { text: string }
    ).text;
    expect(text).toContain("modifiche richieste");
  });

  it("docs.limit_paused it → testo italiano e label Docs", () => {
    const text = (formatNotification(DOCS_LIMIT_PAUSED, "slack", "it").body as { text: string })
      .text;
    expect(text).toContain("Generazione Docs in pausa per webapp-api (webapp)");
    expect(text).toContain("limite di utilizzo del provider raggiunto");
    expect(text).toContain("Riprenderà da sola");
    expect(text).toContain("<https://app.example.com/docs/repo-1|Docs>");
  });

  it("monitor.alert it (mem) → testo italiano con etichetta 'memoria' e label Server", () => {
    const text = (
      formatNotification({ ...MONITOR_ALERT, condition: "mem" }, "slack", "it").body as {
        text: string;
      }
    ).text;
    expect(text).toContain("Alert sul server web-prod-1 (memoria)");
    expect(text).toContain("disco al 93% (soglia 90%)");
    expect(text).toContain("<https://app.example.com/monitor/servers/s1|Server>");
  });

  it("monitor.recovered it → 'tornato su' con etichetta condizione italiana", () => {
    const text = (formatNotification(MONITOR_RECOVERED, "slack", "it").body as { text: string })
      .text;
    expect(text).toContain("web-prod-1 tornato su (disco)");
    expect(text).toContain("disco rientrato al 72%");
    expect(text).toContain("<https://app.example.com/monitor/servers/s1|Server>");
  });

  it("project.pulse it → progetto fermo da N giorni e label Backlog", () => {
    const text = (formatNotification(PROJECT_PULSE, "slack", "it").body as { text: string }).text;
    expect(text).toContain("📣 Nessun lavoro in corso su webapp (giorni di fermo: 4)");
    expect(text).toContain("ci sono proposte nel backlog");
    expect(text).toContain("<https://app.example.com/projects/p1/backlog|Backlog>");
  });

  it("project.brief it → brief settimanale del progetto e label Roadmap", () => {
    const text = (formatNotification(PROJECT_BRIEF, "slack", "it").body as { text: string }).text;
    expect(text).toContain("Brief settimanale di webapp");
    expect(text).toContain("2026-08-31");
    expect(text).toContain("<https://app.example.com/projects/p1/roadmap|Roadmap>");
  });
});

describe("formatNotification — discord", () => {
  it("usa content con link in stile markdown [label](url) (en)", () => {
    const content = (formatNotification(TICKET_CREATED, "discord").body as { content: string })
      .content;
    expect(content).toContain("**#42**");
    expect(content).toContain("New ticket");
    expect(content).toContain("[Open](https://app.example.com/tickets/t1)");
  });

  it("pr_opened: link PR e ticket in stile markdown (en)", () => {
    const content = (formatNotification(PR_OPENED, "discord").body as { content: string }).content;
    expect(content).toContain("[View PR](https://github.com/o/r/pull/7)");
    expect(content).toContain("[Ticket](https://app.example.com/tickets/t1)");
  });

  it("pr_closed: PR closed without merging, link in stile markdown (en)", () => {
    const content = (formatNotification(PR_CLOSED, "discord").body as { content: string }).content;
    expect(content).toContain("PR closed without merging");
    expect(content).toContain("[View PR](https://github.com/o/r/pull/7)");
    expect(content).toContain("[Ticket](https://app.example.com/tickets/t1)");
  });

  it("job.plan_review: plan awaiting approval, link in stile markdown (en)", () => {
    const content = (formatNotification(JOB_PLAN_REVIEW, "discord").body as { content: string })
      .content;
    expect(content).toContain("Plan awaiting approval");
    expect(content).toContain("[Review](https://app.example.com/tickets/42)");
  });

  it("it → testi italiani e label localizzate", () => {
    const content = (formatNotification(TICKET_CREATED, "discord", "it").body as { content: string })
      .content;
    expect(content).toContain("🐛 Nuovo ticket **#42** — Crash al login (webapp, sdk_error). ");
    expect(content).toContain("[Apri](https://app.example.com/tickets/t1)");
  });

  it("it pr_opened → costo e label PR/Ticket in italiano", () => {
    const content = (formatNotification(PR_OPENED, "discord", "it").body as { content: string })
      .content;
    expect(content).toContain("(costo $0.42)");
    expect(content).toContain("[Vedi PR](https://github.com/o/r/pull/7)");
    expect(content).toContain("[Ticket](https://app.example.com/tickets/t1)");
  });

  it("job.budget_held: budget exceeded, link in stile markdown (en)", () => {
    const content = (formatNotification(BUDGET_HELD_TICKET, "discord").body as { content: string })
      .content;
    expect(content).toContain("**#42**");
    expect(content).toContain("Budget exceeded (ticket)");
    expect(content).toContain("spent $2.34 of $2.00 limit");
    expect(content).toContain("[Open](https://app.example.com/tickets/42)");
  });

  it("job.budget_held it (monthly): scope 'mensile' e link Apri", () => {
    const content = (
      formatNotification(BUDGET_HELD_MONTHLY, "discord", "it").body as { content: string }
    ).content;
    expect(content).toContain("Budget superato (mensile)");
    expect(content).toContain("[Apri](https://app.example.com/tickets/42)");
  });

  it("review.completed: verdetto nel testo e link PR in stile markdown (en)", () => {
    const content = (formatNotification(REVIEW_COMPLETED, "discord").body as { content: string })
      .content;
    expect(content).toContain("PR review completed");
    expect(content).toContain("approval suggested");
    expect(content).toContain("[View PR](https://github.com/o/r/pull/7)");
    expect(content).toContain("[Ticket](https://app.example.com/tickets/42)");
  });

  it("docs.limit_paused: link Docs in stile markdown, nessun riferimento #n (en)", () => {
    const content = (formatNotification(DOCS_LIMIT_PAUSED, "discord").body as { content: string })
      .content;
    expect(content).toContain("Docs generation paused for webapp-api (webapp)");
    expect(content).toContain("[Docs](https://app.example.com/docs/repo-1)");
    expect(content).not.toContain("#");
  });

  it("monitor.alert: link Server in stile markdown, nessun riferimento #n (en)", () => {
    const content = (formatNotification(MONITOR_ALERT, "discord").body as { content: string })
      .content;
    expect(content).toContain("🔴");
    expect(content).toContain("web-prod-1");
    expect(content).toContain("(disk)");
    expect(content).toContain("[Server](https://app.example.com/monitor/servers/s1)");
    expect(content).not.toContain("#");
  });

  it("monitor.recovered: server rientrato, link Server in stile markdown (en)", () => {
    const content = (formatNotification(MONITOR_RECOVERED, "discord").body as { content: string })
      .content;
    expect(content).toContain("recovered");
    expect(content).toContain("[Server](https://app.example.com/monitor/servers/s1)");
  });
});

describe("formatNotification — generic", () => {
  it("ticket.created → payload piatto con source", () => {
    const body = formatNotification(TICKET_CREATED, "generic").body as Record<string, unknown>;
    expect(body.event).toBe("ticket.created");
    expect(body.ticketNumber).toBe(42);
    expect(body.title).toBe("Crash al login");
    expect(body.projectName).toBe("webapp");
    expect(body.source).toBe("sdk_error");
    expect(body.ticketUrl).toBe("https://app.example.com/tickets/t1");
    expect(typeof body.message).toBe("string");
  });

  it("pr_opened → include prUrl e costUsd", () => {
    const body = formatNotification(PR_OPENED, "generic").body as Record<string, unknown>;
    expect(body.event).toBe("job.pr_opened");
    expect(body.prUrl).toBe("https://github.com/o/r/pull/7");
    expect(body.costUsd).toBe(0.42);
  });

  it("pr_opened senza costo → costUsd null", () => {
    const body = formatNotification({ ...PR_OPENED, costUsd: null }, "generic").body as Record<
      string,
      unknown
    >;
    expect(body.costUsd).toBeNull();
  });

  it("job.held → include type ed effort", () => {
    const body = formatNotification(JOB_HELD, "generic").body as Record<string, unknown>;
    expect(body.event).toBe("job.held");
    expect(body.type).toBe("bug");
    expect(body.effort).toBe(4);
  });

  it("job.failed → include error", () => {
    const body = formatNotification(JOB_FAILED, "generic").body as Record<string, unknown>;
    expect(body.event).toBe("job.failed");
    expect(body.error).toBe("timeout del fix");
  });

  it("pr_closed → include prUrl", () => {
    const body = formatNotification(PR_CLOSED, "generic").body as Record<string, unknown>;
    expect(body.event).toBe("job.pr_closed");
    expect(body.prUrl).toBe("https://github.com/o/r/pull/7");
    expect(typeof body.message).toBe("string");
    expect(body.message as string).toContain("PR closed without merging");
  });

  it("job.plan_review → payload piatto con messaggio di piano in attesa (en)", () => {
    const body = formatNotification(JOB_PLAN_REVIEW, "generic").body as Record<string, unknown>;
    expect(body.event).toBe("job.plan_review");
    expect(body.ticketNumber).toBe(42);
    expect(body.title).toBe("Crash al login");
    expect(body.projectName).toBe("webapp");
    expect(body.ticketUrl).toBe("https://app.example.com/tickets/42");
    expect(body.message as string).toContain("Plan awaiting approval");
  });

  it("job.plan_review → il riassunto in breve nel payload webhook", () => {
    const body = formatNotification(
      { ...JOB_PLAN_REVIEW, summary: "Il conto delle somme torna corretto." },
      "generic",
    ).body as Record<string, unknown>;
    expect(body.summary).toBe("Il conto delle somme torna corretto.");
  });

  it("job.plan_review senza riassunto → campo presente e null (payload di forma stabile)", () => {
    const body = formatNotification(JOB_PLAN_REVIEW, "generic").body as Record<string, unknown>;
    expect(body.summary).toBeNull();
  });

  it("job.pr_opened e review.completed portano anch'essi il riassunto", () => {
    const opened = formatNotification(
      { ...PR_OPENED, summary: "La PR sistema il login." },
      "generic",
    ).body as Record<string, unknown>;
    expect(opened.summary).toBe("La PR sistema il login.");

    const reviewed = formatNotification(
      { ...REVIEW_COMPLETED, summary: "La review chiede una correzione." },
      "generic",
    ).body as Record<string, unknown>;
    expect(reviewed.summary).toBe("La review chiede una correzione.");
  });

  it("job.awaiting_input → payload con la domanda intera (autosufficiente)", () => {
    const body = formatNotification(JOB_AWAITING_INPUT, "generic").body as Record<string, unknown>;
    expect(body.event).toBe("job.awaiting_input");
    expect(body.ticketNumber).toBe(42);
    expect(body.ticketUrl).toBe("https://app.example.com/tickets/42");
    expect(body.questionId).toBe("3f6b1d5e-1111-4222-8333-444455556666");
    expect(body.round).toBe(1);
    expect(body.question).toBe(
      "Il logout deve invalidare tutte le sessioni o solo quella corrente?",
    );
    expect(body.options).toEqual([
      { label: "Tutte le sessioni", consequence: "Chi ha altri dispositivi viene disconnesso." },
      { label: "Solo quella corrente" },
    ]);
    expect(body.recommendedIndex).toBe(0);
    expect(body.allowFreeText).toBe(true);
    expect(body.message as string).toContain("AI has a question");
  });

  it("job.budget_held → payload piatto con scope e importi numerici (en)", () => {
    const body = formatNotification(BUDGET_HELD_TICKET, "generic").body as Record<string, unknown>;
    expect(body.event).toBe("job.budget_held");
    expect(body.ticketNumber).toBe(42);
    expect(body.scope).toBe("ticket");
    expect(body.limitUsd).toBe(2);
    expect(body.spentUsd).toBe(2.34);
    expect(body.message as string).toContain("Budget exceeded (ticket)");
    expect(body.message as string).toContain("spent $2.34 of $2.00 limit");
  });

  it("job.budget_held (monthly) → scope mensile e message italiano senza markup", () => {
    const body = formatNotification(BUDGET_HELD_MONTHLY, "generic", "it").body as Record<
      string,
      unknown
    >;
    expect(body.scope).toBe("monthly");
    const message = body.message as string;
    expect(message).toContain("Budget superato (mensile)");
    expect(message).toContain("spesi $51.70 sul limite di $50.00");
    expect(message).not.toContain("💸");
    expect(message).not.toContain("[");
    expect(message.endsWith(".")).toBe(true);
  });

  it("review.completed → payload piatto con prUrl e verdict machine-readable", () => {
    const body = formatNotification(REVIEW_COMPLETED, "generic").body as Record<string, unknown>;
    expect(body.event).toBe("review.completed");
    expect(body.ticketNumber).toBe(42);
    expect(body.prUrl).toBe("https://github.com/o/r/pull/7");
    expect(body.verdict).toBe("approve");
    expect(body.ticketUrl).toBe("https://app.example.com/tickets/42");
    expect(body.message as string).toContain("PR review completed");
    expect(body.message as string).toContain("approval suggested");
    expect(body.message as string).not.toContain("✅");
    expect(body.message as string).not.toContain("🔎");
  });

  it("review.completed (request_changes) → verdict grezzo nel payload", () => {
    const body = formatNotification(
      { ...REVIEW_COMPLETED, verdict: "request_changes" },
      "generic",
    ).body as Record<string, unknown>;
    expect(body.verdict).toBe("request_changes");
    expect(body.message as string).toContain("changes requested");
  });

  it("docs.limit_paused → payload piatto con repositoryName/docsUrl/reason, senza campi ticket", () => {
    const body = formatNotification(DOCS_LIMIT_PAUSED, "generic").body as Record<string, unknown>;
    expect(body.event).toBe("docs.limit_paused");
    expect(body.projectName).toBe("webapp");
    expect(body.repositoryName).toBe("webapp-api");
    expect(body.docsUrl).toBe("https://app.example.com/docs/repo-1");
    // Il payload machine-readable porta il CODICE stabile, anche per un evento
    // storico che nel jsonb aveva la frase.
    expect(body.reason).toBe("provider_limit");
    // Nessun campo di ticket: è il primo evento della union senza ticket.
    expect(body).not.toHaveProperty("ticketNumber");
    expect(body).not.toHaveProperty("title");
    expect(body).not.toHaveProperty("ticketUrl");
    const message = body.message as string;
    expect(message).toBe(
      "Docs generation paused for webapp-api (webapp): provider usage limit reached. It will resume automatically when the limit resets.",
    );
  });

  it("docs.limit_paused it → message italiano senza markup", () => {
    const body = formatNotification(DOCS_LIMIT_PAUSED, "generic", "it").body as Record<
      string,
      unknown
    >;
    expect(body.message as string).toBe(
      "Generazione Docs in pausa per webapp-api (webapp): limite di utilizzo del provider raggiunto. Riprenderà da sola al reset del limite.",
    );
  });

  it("docs.limit_paused per la soglia → generic col codice e la frase della soglia", () => {
    const body = formatNotification(DOCS_THRESHOLD_PAUSED, "generic", "it").body as Record<
      string,
      unknown
    >;
    expect(body.reason).toBe("background_threshold");
    expect(body.message as string).toBe(
      "Generazione Docs in pausa per webapp-api (webapp): tutti gli account AI sono sopra la soglia di riserva per i lavori di sfondo. Riprenderà da sola, al reset settimanale o, dopo qualche ora, come lavoro interattivo.",
    );
  });

  it("monitor.alert → payload piatto con serverName/condition/detail/serverUrl, senza campi ticket", () => {
    const body = formatNotification(MONITOR_ALERT, "generic").body as Record<string, unknown>;
    expect(body.event).toBe("monitor.alert");
    expect(body.serverName).toBe("web-prod-1");
    // La condizione grezza (machine-readable) resta l'enum, non l'etichetta.
    expect(body.condition).toBe("disk");
    expect(body.detail).toBe("disco al 93% (soglia 90%)");
    // `serverUrl`, uniforme a ticketUrl/docsUrl degli altri eventi.
    expect(body.serverUrl).toBe("https://app.example.com/monitor/servers/s1");
    expect(body).not.toHaveProperty("url");
    expect(body).not.toHaveProperty("ticketNumber");
    expect(body).not.toHaveProperty("title");
    expect(body).not.toHaveProperty("ticketUrl");
    const message = body.message as string;
    expect(message).toContain("web-prod-1");
    expect(message).toContain("(disk)");
    expect(message).toContain("disco al 93% (soglia 90%)");
    // Payload machine-readable: niente emoji né markup.
    expect(message).not.toContain("🔴");
    expect(message).not.toContain("[");
  });

  it("monitor.recovered → event grezzo e message di ripristino", () => {
    const body = formatNotification(MONITOR_RECOVERED, "generic").body as Record<string, unknown>;
    expect(body.event).toBe("monitor.recovered");
    expect(body.condition).toBe("disk");
    expect(body.message as string).toContain("recovered");
  });

  it("project.brief → payload col periodo, la headline e l'url della roadmap, senza campi ticket", () => {
    const body = formatNotification(PROJECT_BRIEF, "generic").body as Record<string, unknown>;
    expect(body.event).toBe("project.brief");
    expect(body.briefId).toBe("7f3e1a20-2222-4333-8444-555566667777");
    expect(body.projectName).toBe("webapp");
    expect(body.periodStart).toBe("2026-08-31");
    expect(body.periodEnd).toBe("2026-09-06");
    expect(body.headline).toContain("Settimana di consolidamento");
    expect(body.projectUrl).toBe("https://app.example.com/projects/p1/roadmap");
    expect(body.ticketNumber).toBeUndefined();
    expect(body.ticketUrl).toBeUndefined();
  });

  it("project.brief → il markdown intero viaggia come `summary` quando c'è", () => {
    const body = formatNotification(
      { ...PROJECT_BRIEF, summary: "## Dove siamo\n\nTutto bene." } as NotificationEvent,
      "generic",
    ).body as Record<string, unknown>;
    expect(body.summary).toBe("## Dove siamo\n\nTutto bene.");
  });

  it("project.brief → senza brief testuale il campo `summary` è ASSENTE, non null", () => {
    const body = formatNotification(PROJECT_BRIEF, "generic").body as Record<string, unknown>;
    expect("summary" in body).toBe(false);
  });

  it("project.pulse → payload autosufficiente: domanda, opzioni e proposte, senza campi ticket", () => {
    const body = formatNotification(PROJECT_PULSE, "generic").body as Record<string, unknown>;
    expect(body.event).toBe("project.pulse");
    expect(body.pulseId).toBe("1c9e4f70-5555-4666-8777-888899990000");
    expect(body.projectName).toBe("webapp");
    expect(body.idleDays).toBe(4);
    // `projectUrl`, uniforme a ticketUrl/docsUrl/serverUrl degli altri eventi.
    expect(body.projectUrl).toBe("https://app.example.com/projects/p1/backlog");
    expect(body.question).toBe(
      "Nessun lavoro in corso su webapp da 4 giorni. Da quale proposta partiamo?",
    );
    expect(body.options).toEqual([
      { label: "Export CSV degli ordini", consequence: "urgenza alta · effort 2" },
      { label: "Filtro per stato nella lista", consequence: "urgenza media · effort 1" },
    ]);
    expect(body.recommendedIndex).toBe(0);
    expect(body.allowFreeText).toBe(false);
    // Le proposte portano l'ancora alla voce di backlog: chi consuma il webhook
    // sa QUALI voci sono state proposte, non solo come si chiamano.
    expect(body.proposals).toEqual(PROJECT_PULSE.proposals);
    expect(body).not.toHaveProperty("ticketNumber");
    expect(body).not.toHaveProperty("title");
    expect(body).not.toHaveProperty("ticketUrl");
    expect(body.message as string).toBe(
      "No work in progress on webapp (days idle: 4): there are proposals in the backlog.",
    );
  });

  it("message → frase senza markup né link, niente emoji né spazio finale (en)", () => {
    const body = formatNotification(TICKET_CREATED, "generic").body as Record<string, unknown>;
    const message = body.message as string;
    expect(message).toBe(
      "New ticket #42 — Crash al login (webapp, sdk_error).",
    );
    // niente residui di emoji/markup/link
    expect(message).not.toContain("🐛");
    expect(message).not.toContain("*");
    expect(message).not.toContain("<");
    expect(message).not.toContain("[");
  });

  it("message → frase italiana quando lang='it'", () => {
    const body = formatNotification(TICKET_CREATED, "generic", "it").body as Record<
      string,
      unknown
    >;
    expect(body.message as string).toBe(
      "Nuovo ticket #42 — Crash al login (webapp, sdk_error).",
    );
  });

  it("pr_opened it → message col suffisso costo italiano", () => {
    const body = formatNotification(PR_OPENED, "generic", "it").body as Record<string, unknown>;
    expect(body.message as string).toBe(
      "PR aperta per #42 — Crash al login (costo $0.42).",
    );
  });
});

describe("google.proposal", () => {
  it("slack: mittente e oggetto sono ESCAPATI, il link porta alla fonte", () => {
    // Il vettore vero: senza escape, un mittente che si chiama
    // `<https://evil.test|Direzione>` diventerebbe un LINK dentro la nostra
    // frase, indistinguibile da uno nostro. `&` e `<` diventano entità, gli
    // unici delimitatori con cui Slack costruisce markup.
    const { body } = formatNotification(GOOGLE_PROPOSAL, "slack");
    const text = (body as { text: string }).text;
    expect(text).toContain("&lt;https://evil.test|Direzione&gt; &amp; C.");
    expect(text).toContain("Export &lt;ordini&gt; &amp; fatture");
    // L'unico `<…|…>` rimasto è il NOSTRO link, quello alla fonte.
    expect(text).toContain(`<${GOOGLE_PROPOSAL.messageUrl}|`);
  });

  it("generic: payload autosufficiente, ma SENZA le azioni eseguibili", () => {
    const body = formatNotification(GOOGLE_PROPOSAL, "generic", "en").body as Record<
      string,
      unknown
    >;
    expect(body.event).toBe("google.proposal");
    expect(body.proposalId).toBe("0f5c9d31-6666-4777-8888-999900001111");
    expect(body.source).toBe("email");
    expect(body.signal).toBe("request");
    expect(body.receivedAt).toBe("2026-09-07T08:14:00.000Z");
    expect(body.projectId).toBe("aa11bb22-1111-4222-8333-444455556666");
    expect(body.projectName).toBe("webapp");
    expect(body.options).toHaveLength(2);
    expect(body.recommendedIndex).toBe(0);
    // ⚠️ Le azioni NON escono dal webhook: una proposta si conferma dall'inbox,
    // dove il server rilegge il payload persistito. Se un giorno comparissero
    // qui, un consumatore potrebbe rimandarcele modificate.
    expect(body.actions).toBeUndefined();
  });

  it("il testo piano non contiene markup (è quello dell'inbox e della push)", () => {
    const text = formatNotificationText(GOOGLE_PROPOSAL, "en");
    expect(text).toContain(GOOGLE_PROPOSAL.from);
    expect(text).toContain(GOOGLE_PROPOSAL.subject);
    // Nessuna entità HTML: l'escape è SOLO di Slack, e applicarlo qui
    // renderebbe illeggibile la card web.
    expect(text).not.toContain("&amp;");
  });

  it("un evento SENZA `projectId`/`projectName` continua a parsare (card storiche, fase 6b)", () => {
    // Ogni card scritta prima della fase 6b (fan-out per progetto) non ha
    // questi due campi: `format.ts` deve continuare a produrre un body valido
    // in ogni formato, senza lanciare e senza inventarsi un progetto.
    const legacy: NotificationEvent = { ...GOOGLE_PROPOSAL };
    delete (legacy as { projectId?: string }).projectId;
    delete (legacy as { projectName?: string }).projectName;

    for (const format of ["slack", "discord", "generic"] as NotificationFormat[]) {
      expect(() => formatNotification(legacy, format)).not.toThrow();
    }
    expect(() => formatNotificationText(legacy, "en")).not.toThrow();

    const body = formatNotification(legacy, "generic", "en").body as Record<string, unknown>;
    expect(body.projectId).toBeUndefined();
    expect(body.projectName).toBeUndefined();
  });
});

describe("docs.nightly_attention", () => {
  const BASE = {
    kind: "docs.nightly_attention" as const,
    repositoryId: "r1",
    repositoryName: "webapp-api",
    projectId: "p1",
    projectName: "webapp",
    night: "2026-10-16",
    docsUrl: "https://app.example.com/docs/r1",
  };
  const OVERSIZED: NotificationEvent = {
    ...BASE,
    reason: "plan_oversized",
    counts: { commits: 120, candidates: 40, newAreas: 9 },
    runs: 60,
    threshold: 50,
  };
  const FAILING: NotificationEvent = {
    ...BASE,
    reason: "item_failing",
    phase: "page_update",
    key: "page-1@abc123",
    lastError: "timeout <b>&</b>",
  };

  it("plan_oversized it: template con tutti i numeri", () => {
    expect(formatNotificationText(OVERSIZED, "it")).toBe(
      "Il giro notturno di webapp-api (webapp) ha pianificato 60 run (soglia 50): 120 commit, 40 pagine da aggiornare, 9 pagine nuove. Si esegue comunque.",
    );
  });

  it("plan_oversized en", () => {
    const text = formatNotificationText(OVERSIZED, "en");
    expect(text).toContain("planned 60 runs (threshold 50)");
    expect(text).toContain("120 commits, 40 pages to update, 9 new pages");
  });

  it("item_failing it: fase, chiave, repository e ultimo errore", () => {
    const text = formatNotificationText(FAILING, "it");
    expect(text).toContain("page_update page-1@abc123 fallisce da 3 notti in webapp-api");
    expect(text).toContain("non si riprova più da solo");
    expect(text).toContain("Ultimo errore: timeout");
  });

  it("slack: link Docs, nessun #n, e l'errore è escapato", () => {
    const text = (formatNotification(FAILING, "slack").body as { text: string }).text;
    expect(text).toContain("<https://app.example.com/docs/r1|Docs>");
    expect(text).toContain("&lt;b&gt;&amp;&lt;/b&gt;");
    expect(text).not.toContain("#");
  });

  it("payload generico: campi piatti, docsUrl e numeri", () => {
    const body = formatNotification(OVERSIZED, "generic").body as Record<string, unknown>;
    expect(body.event).toBe("docs.nightly_attention");
    expect(body.reason).toBe("plan_oversized");
    expect(body.docsUrl).toBe("https://app.example.com/docs/r1");
    expect(body.counts).toEqual({ commits: 120, candidates: 40, newAreas: 9 });
    expect(body.ticketUrl).toBeUndefined();
  });

  it("un evento senza i campi opzionali non lancia", () => {
    expect(() => formatNotificationText({ ...BASE, reason: "plan_oversized" }, "it")).not.toThrow();
  });
});

describe("request.created", () => {
  const BASE = {
    kind: "request.created" as const,
    projectId: "p1",
    projectName: "Apollo",
    title: "Il carrello <b>si svuota</b>",
    requesterEmail: "laura@cliente.test",
    merged: false,
    url: "https://app.example.com/tickets/t1",
  };
  const BUG: NotificationEvent = {
    ...BASE,
    requestKind: "bug",
    ticketId: "t1",
    ticketNumber: 7,
  };
  const VOCE: NotificationEvent = {
    ...BASE,
    requestKind: "backlog",
    backlogItemId: "b1",
    url: "https://app.example.com/backlog/b1",
  };

  it("bug it: «ha segnalato un bug su»", () => {
    expect(formatNotificationText(BUG, "it")).toBe(
      "laura@cliente.test ha segnalato un bug su Apollo: Il carrello <b>si svuota</b>.",
    );
  });

  it("richiesta (voce di backlog) it: «ha chiesto su»", () => {
    expect(formatNotificationText(VOCE, "it")).toBe(
      "laura@cliente.test ha chiesto su Apollo: Il carrello <b>si svuota</b>.",
    );
  });

  it("merged cambia il testo: «unita a una richiesta simile già aperta»", () => {
    const text = formatNotificationText({ ...VOCE, merged: true }, "it");
    expect(text).toContain("ha chiesto su Apollo");
    expect(text).toContain("unita a una richiesta simile già aperta");
    expect(formatNotificationText({ ...VOCE, merged: true }, "en")).toContain("merged into");
  });

  it("slack: link «Apri» alla pagina dell'evento, email e titolo escapati", () => {
    const text = (formatNotification(VOCE, "slack").body as { text: string }).text;
    expect(text).toContain("<https://app.example.com/backlog/b1|");
    expect(text).toContain("&lt;b&gt;si svuota&lt;/b&gt;");
    expect(text).not.toContain("<b>");
  });

  it("payload generico: campi piatti con url e requestKind", () => {
    const body = formatNotification(BUG, "generic").body as Record<string, unknown>;
    expect(body.event).toBe("request.created");
    expect(body.requestKind).toBe("bug");
    expect(body.requesterEmail).toBe("laura@cliente.test");
    expect(body.url).toBe("https://app.example.com/tickets/t1");
    expect(body.ticketUrl).toBeUndefined();
  });
});

describe("security.alert", () => {
  const SUBJECTS = [
    "second_factor_reset",
    "password_reset_link",
    "passkey_added",
    "backup_codes_regenerated",
    "locked",
    "vault_key_created",
    "vault_recovery_used",
    "vault_recovery_key_rotated",
  ] as const;

  it.each(SUBJECTS)("%s: frase propria in it e en, con e senza attore", (subject) => {
    for (const lang of ["it", "en"] as const) {
      const withActor = formatNotificationText({ kind: "security.alert", subject, actorEmail: "a@b.test" }, lang);
      const without = formatNotificationText({ kind: "security.alert", subject, actorEmail: null }, lang);
      // `t()` restituisce la chiave quando manca: nessuna delle due frasi la è.
      expect(withActor).not.toMatch(/^notify\./);
      expect(without).not.toMatch(/^notify\./);
      expect(withActor).toContain("a@b.test");
      expect(without).not.toMatch(/\{\w+\}/);
      expect(without).not.toBe(withActor);
    }
  });

  it("nomina chi ha azzerato il 2FA: «azzerato da» / «reset by»", () => {
    const event: NotificationEvent = { kind: "security.alert", subject: "second_factor_reset", actorEmail: "admin@acme.test" };
    expect(formatNotificationText(event, "it")).toContain("azzerato da admin@acme.test");
    expect(formatNotificationText(event, "en")).toContain("reset by admin@acme.test");
  });

  it("i soggetti hanno frasi diverse fra loro", () => {
    const texts = SUBJECTS.map((subject) =>
      formatNotificationText({ kind: "security.alert", subject, actorEmail: null }, "it"),
    );
    expect(new Set(texts).size).toBe(SUBJECTS.length);
  });

  it("slack: niente link, attore escapato", () => {
    const text = (
      formatNotification({ kind: "security.alert", subject: "passkey_added", actorEmail: "<x>@b.test" }, "slack")
        .body as { text: string }
    ).text;
    expect(text).toContain("&lt;x&gt;@b.test");
    expect(text).not.toContain("<http");
  });
});

describe("decisioni e attività della task", () => {
  const byKind = (kind: string) => sampleEvents("https://x.test").find((e) => e.kind === kind)!;

  it("nominano il codice della task e il dato, nelle due lingue", () => {
    expect(formatNotificationText(byKind("decision.requested"), "en")).toBe(
      "NEG-57: you are asked to decide — Teniamo il carrello per 30 o per 90 giorni?",
    );
    expect(formatNotificationText(byKind("decision.answered"), "it")).toBe(
      "NEG-57: la tua domanda ha una risposta — Teniamo il carrello per 30 o per 90 giorni? → 90 giorni",
    );
    expect(formatNotificationText(byKind("ticket.activity"), "it")).toBe("NEG-57: stato cambiato in In review");
  });

  it("la frase dell'attività la sceglie il tipo di cambio", () => {
    const base = byKind("ticket.activity") as Extract<NotificationEvent, { kind: "ticket.activity" }>;
    expect(formatNotificationText({ ...base, change: "assignee", summary: "Laura" }, "en")).toBe(
      "NEG-57: now assigned to Laura",
    );
    // Il commento: nel jsonb solo `commentId`; il testo è derivato a lettura dall'inbox.
    expect(formatNotificationText({ ...base, change: "comment", summary: "", commentId: "c1" }, "en")).toBe(
      "New comment on NEG-57",
    );
    expect(
      formatNotificationText({ ...base, change: "comment", summary: "", commentId: "c1", commentText: "Fatto?" }, "en"),
    ).toBe("NEG-57: new comment — Fatto?");
    expect(
      formatNotificationText({ ...base, change: "comment", summary: "", commentId: "c1", commentDeleted: true }, "it"),
    ).toBe("NEG-57: commento eliminato");
    // Una decisione: solo cosa è successo, mai la domanda.
    expect(formatNotificationText({ ...base, change: "decision", summary: "requested" }, "en")).toBe(
      "NEG-57: a decision was asked",
    );
    expect(formatNotificationText({ ...base, change: "decision", summary: "answered" }, "it")).toBe(
      "NEG-57: una decisione ha avuto risposta",
    );
    // Un `summary` scritto per sbaglio su un commento non esce mai.
    expect(formatNotificationText({ ...base, change: "comment", summary: "testo" }, "en")).toBe("New comment on NEG-57");
  });
});

describe("pianificazione e assegnazione", () => {
  const byKind = (kind: string) => sampleEvents("https://x.test").find((e) => e.kind === kind)!;

  it("task.assigned dice che la task ora è tua", () => {
    expect(formatNotificationText(byKind("task.assigned"), "en")).toBe("NEG-57: assigned to you");
    expect(formatNotificationText(byKind("task.assigned"), "it")).toBe("NEG-57: ti è stata assegnata");
  });

  it("planning.changed: la frase la sceglie cosa è cambiato per chi l'aveva", () => {
    const base = byKind("planning.changed") as Extract<NotificationEvent, { kind: "planning.changed" }>;
    // Ancora tua, spostata di settimana.
    expect(formatNotificationText(base, "en")).toBe("NEG-57: your task was moved to 2026-W47");
    expect(formatNotificationText(base, "it")).toBe("NEG-57: la tua task è stata spostata a 2026-W47");
    // Ancora tua, tolta dalla settimana.
    expect(formatNotificationText({ ...base, toWeek: null }, "en")).toBe("NEG-57: your task was taken out of the plan");
    // Data a un'altra persona.
    expect(
      formatNotificationText({ ...base, toAssigneeId: "u-2", toAssigneeName: "Laura" }, "it"),
    ).toBe("NEG-57: la tua task ora è pianificata per Laura");
    // Tolta a tutti.
    expect(formatNotificationText({ ...base, toAssigneeId: null, toAssigneeName: null }, "en")).toBe(
      "NEG-57: your task is no longer assigned to you",
    );
  });
});

describe("sampleEvents", () => {
  it("produce un esempio per ciascun kind, con link sotto baseUrl", () => {
    const events = sampleEvents("https://app.example.com/");
    const kinds = events.map((e) => e.kind);
    expect(kinds).toEqual([
      "ticket.created",
      "job.pr_opened",
      "job.pr_closed",
      "job.held",
      "job.plan_review",
      "job.budget_held",
      "job.failed",
      "review.completed",
      "docs.limit_paused",
      "docs.nightly_attention",
      "monitor.alert",
      "monitor.recovered",
      "release.failed",
      "release.merged",
      "release.succeeded",
      "pr.opened",
      "pr.analysis_issues",
      "pr.corrected",
      "docs.release_note",
      "support.request",
      "server.diagnosis_ready",
      "job.awaiting_input",
      "project.pulse",
      "project.brief",
      "google.proposal",
      "google.proposal_handed",
      "request.created",
      "security.alert",
      "decision.requested",
      "decision.answered",
      "ticket.activity",
      "planning.changed",
      "task.assigned",
      "member.added",
      "closure.applied",
      "product_doc.mention",
      "product_doc.updated",
      "product_doc.question",
      "chat.mention",
      "chat.question",
      "automation.approval",
      "automation.failed",
      "automation.notify",
      "automation.paused",
      "api_key.webhook_disabled",
    ]);
    for (const event of events) {
      // Eventi senza ticket: il link non è un ticketUrl ma la superficie propria.
      if (event.kind === "docs.limit_paused" || event.kind === "docs.nightly_attention") {
        expect(event.docsUrl.startsWith("https://app.example.com/#/p/")).toBe(true);
      } else if (event.kind === "monitor.alert" || event.kind === "monitor.recovered") {
        expect(event.url.startsWith("https://app.example.com/#/p/")).toBe(true);
      } else if (
        event.kind === "release.failed" ||
        event.kind === "release.merged" ||
        event.kind === "release.succeeded" ||
        event.kind === "pr.opened" ||
        event.kind === "pr.analysis_issues" ||
        event.kind === "pr.corrected" ||
        event.kind === "docs.release_note" ||
        event.kind === "support.request" ||
        event.kind === "server.diagnosis_ready"
      ) {
        // Area 8: la pagina nell'app (rilascio, pannello della PR, Docs, Support, la task del server).
        expect(event.url.startsWith("https://app.example.com/#/")).toBe(true);
      } else if (
        event.kind === "project.pulse" ||
        event.kind === "project.brief" ||
        event.kind === "google.proposal_handed"
      ) {
        expect(event.projectUrl.startsWith("https://app.example.com/#/p/")).toBe(true);
      } else if (event.kind === "request.created") {
        expect(event.url.startsWith("https://app.example.com/")).toBe(true);
      } else if (event.kind === "google.proposal") {
        // Unico evento la cui superficie NON sta su Stubwise: la fonte è il
        // thread Gmail (o l'evento di calendario), fuori dal `baseUrl`.
        expect(event.messageUrl.startsWith("https://mail.google.com/")).toBe(true);
      } else if (
        event.kind === "security.alert" ||
        event.kind === "decision.requested" ||
        event.kind === "decision.answered" ||
        event.kind === "ticket.activity" ||
        event.kind === "planning.changed" ||
        event.kind === "task.assigned" ||
        event.kind === "member.added" ||
        event.kind === "closure.applied" ||
        isProductDocEvent(event) ||
        event.kind === "chat.mention" ||
        event.kind === "chat.question" ||
        isAutomationEvent(event) ||
        event.kind === "api_key.webhook_disabled"
      ) {
        // Nessun link nell'evento: si legge in inbox (o «Apri» lo deriva).
        expect(Object.values(event).some((v) => typeof v === "string" && v.startsWith("http"))).toBe(false);
      } else {
        expect(event.ticketUrl.startsWith("https://app.example.com/#/p/NEG/tasks?task=NEG-")).toBe(true);
      }
    }
  });

  it("la proposta d'esempio ha le azioni ALLINEATE alle opzioni", () => {
    // L'invariante `actions[i] ↔ options[i]` si rompe in silenzio: un
    // disallineamento non dà nessun errore, fa ESEGUIRE l'azione sbagliata su
    // una conferma data in buona fede. L'esempio è anche il modello che chi
    // costruisce un evento copia, quindi qui l'invariante va vista.
    const event = sampleEvents("https://app.example.com").find(
      (candidate) => candidate.kind === "google.proposal",
    );
    if (event?.kind !== "google.proposal") throw new Error("esempio google.proposal assente");
    expect(event.actions).toHaveLength(event.options.length);
    // L'ultima opzione è SEMPRE «non fare nulla», e ha la sua azione.
    expect(event.actions.at(-1)).toEqual({ type: "ignore" });
    expect(event.allowFreeText).toBe(false);
    expect(event.recommendedIndex).toBeLessThan(event.options.length);
    // Un evento nuovo porta SEMPRE `projectId` accanto a `projectName`.
    expect(event.projectId).toBeTruthy();
    expect(event.projectName).toBeTruthy();
  });

  it("ogni esempio si formatta in tutti i formati senza errori", () => {
    for (const event of sampleEvents("https://app.example.com")) {
      for (const format of ["slack", "discord", "generic"] as NotificationFormat[]) {
        expect(() => formatNotification(event, format)).not.toThrow();
      }
    }
  });
});

/**
 * Ciclo di correzione post-PR: "fermo al tetto" NON è un kind nuovo (un valore
 * nuovo di `notification_kind` è la trappola del 500 su `/api/inbox` al
 * rollback, fasi 2/5/6). Riusa `review.completed` con un campo ADDITIVO,
 * `cycle`, e un evento pubblicato prima — senza il campo — deve rendersi
 * esattamente come sempre.
 */
describe("review.completed: il ciclo di correzione", () => {
  const FERMO: ReviewCompletedEvent = {
    kind: "review.completed",
    ticketNumber: 42,
    ticketTitle: "Fix checkout",
    projectName: "webapp",
    prUrl: "https://github.com/o/r/pull/7",
    ticketUrl: "https://app.example.com/tickets/42",
    verdict: "request_changes",
    cycle: { round: 3, max: 3, stopped: true },
  };

  it("fermo al tetto → il verdetto dice dopo quante correzioni automatiche (en)", () => {
    const text = formatNotificationText(FERMO, "en");
    expect(text).toContain("changes still requested (automatic corrections: 3)");
    expect(text).not.toContain(": changes requested.");
  });

  it("tetto a 1 → niente plurale sbagliato (forma `etichetta: N`)", () => {
    const text = formatNotificationText({ ...FERMO, cycle: { round: 1, max: 1, stopped: true } }, "en");
    expect(text).toContain("(automatic corrections: 1)");
    expect(text).not.toContain("1 automatic corrections");
  });

  it("fermo al tetto → it", () => {
    const text = formatNotificationText(FERMO, "it");
    expect(text).toContain("modifiche ancora richieste (correzioni automatiche: 3)");
  });

  it("ciclo non fermo → il verdetto di sempre", () => {
    const text = formatNotificationText({ ...FERMO, cycle: { round: 1, max: 3, stopped: false } }, "en");
    expect(text).toContain("changes requested");
    expect(text).not.toContain("automatic corrections");
  });

  it("evento SENZA `cycle` (pubblicato prima di questa funzione) → testo invariato", () => {
    const vecchio: ReviewCompletedEvent = { ...FERMO };
    delete vecchio.cycle; // ASSENTE, non `undefined`: la forma di un evento vecchio
    const text = formatNotificationText(vecchio, "en");
    expect(text).toContain("changes requested");
    expect(text).not.toContain("automatic corrections");
  });

  it("generic: `cycle` sempre presente nel payload, null se l'evento non lo porta", () => {
    const conCiclo = formatNotification(FERMO, "generic").body as Record<string, unknown>;
    expect(conCiclo.cycle).toEqual({ round: 3, max: 3, stopped: true });
    const vecchio: ReviewCompletedEvent = { ...FERMO };
    delete vecchio.cycle;
    const senza = formatNotification(vecchio, "generic").body as Record<string, unknown>;
    expect(senza.cycle).toBeNull();
  });

  // C10b: dentro una serie automatica la review è FALLITA. Stesso kind, verdetto
  // nullo, `stoppedReason: "review_failed"`: una frase SUA (`notify.reviewStopped`),
  // né «review completed» né un verdetto («changes requested») mai dato.
  const FALLITA: ReviewCompletedEvent = {
    ...FERMO,
    verdict: null,
    cycle: { round: 2, max: 3, stopped: true, stoppedReason: "review_failed" },
  };

  it("review fallita dentro una serie → la frase delle correzioni ferme (en)", () => {
    const text = formatNotificationText(FALLITA, "en");
    expect(text).toBe(
      "Automatic PR corrections stopped for #42 — Fix checkout (webapp): the review did not succeed (automatic corrections: 2).",
    );
  });

  it("review fallita dentro una serie → it", () => {
    const text = formatNotificationText(FALLITA, "it");
    expect(text).toBe(
      "Correzioni automatiche della PR ferme per #42 — Fix checkout (webapp): la review non è riuscita (correzioni automatiche: 2).",
    );
  });

  it("evento vecchio (senza `cycle`, verdetto valorizzato) → la frase di sempre", () => {
    const vecchio: ReviewCompletedEvent = { ...FERMO };
    delete vecchio.cycle;
    expect(formatNotificationText(vecchio, "en")).toBe(
      "PR review completed for #42 — Fix checkout (webapp): changes requested.",
    );
  });

  it("stop al tetto con `stoppedReason: \"cap\"` → la frase del tetto", () => {
    const text = formatNotificationText({ ...FERMO, cycle: { round: 3, max: 3, stopped: true, stoppedReason: "cap" } }, "en");
    expect(text).toContain("PR review completed for #42");
    expect(text).toContain("changes still requested (automatic corrections: 3)");
  });

  it("`stoppedReason: \"review_failed\"` basta anche col verdetto valorizzato", () => {
    const text = formatNotificationText({ ...FALLITA, verdict: "request_changes" }, "en");
    expect(text).toContain("Automatic PR corrections stopped for #42");
    expect(text).not.toContain("PR review completed");
  });

  it("verdetto nullo senza `cycle` (jsonb anomalo) → frase delle correzioni ferme, non lancia", () => {
    const anomalo: ReviewCompletedEvent = { ...FERMO, verdict: null };
    delete anomalo.cycle;
    const text = formatNotificationText(anomalo, "en");
    expect(text).toContain("Automatic PR corrections stopped for #42");
    expect(text).toContain("(automatic corrections: 0)");
  });

  it("isReviewFailedEvent: vero per verdetto nullo o motivo review_failed, falso altrimenti", () => {
    expect(isReviewFailedEvent(FALLITA)).toBe(true);
    expect(isReviewFailedEvent({ ...FALLITA, verdict: "request_changes" })).toBe(true);
    expect(isReviewFailedEvent({ ...FERMO, verdict: null, cycle: undefined })).toBe(true);
    expect(isReviewFailedEvent(FERMO)).toBe(false);
    expect(isReviewFailedEvent({ ...FERMO, cycle: { round: 3, max: 3, stopped: true, stoppedReason: "cap" } })).toBe(false);
  });

  it("reviewOutcomeOf: l'esito per il tono della card, con la precedenza della frase", () => {
    expect(reviewOutcomeOf(FALLITA)).toBe("review_failed");
    // Il motivo vince sul verdetto, come nella frase.
    expect(reviewOutcomeOf({ ...FALLITA, verdict: "request_changes" })).toBe("review_failed");
    expect(reviewOutcomeOf({ ...FERMO, cycle: { round: 3, max: 3, stopped: true, stoppedReason: "cap" } })).toBe(
      "stopped_at_cap",
    );
    // `stopped` senza motivo: evento pubblicato prima di `stoppedReason`.
    expect(reviewOutcomeOf(FERMO)).toBe("stopped_at_cap");
    expect(reviewOutcomeOf({ ...FERMO, cycle: { round: 1, max: 3, stopped: false } })).toBe("changes_requested");
    expect(reviewOutcomeOf({ ...FERMO, verdict: "approve", cycle: { round: 1, max: 3, stopped: false } })).toBe(
      "approved",
    );
  });

  it("reviewOutcomeOf su un evento VECCHIO senza `cycle`: decide il verdetto", () => {
    const vecchio: ReviewCompletedEvent = { ...FERMO };
    delete vecchio.cycle;
    expect("cycle" in vecchio).toBe(false);
    expect(reviewOutcomeOf(vecchio)).toBe("changes_requested");
    expect(reviewOutcomeOf({ ...vecchio, verdict: "approve" })).toBe("approved");
  });

  it("reviewOutcomeOf: un verdetto illeggibile o un altro kind → null, non indovina", () => {
    const anomalo = { ...FERMO, cycle: undefined, verdict: "boh" } as unknown as ReviewCompletedEvent;
    expect(reviewOutcomeOf(anomalo)).toBeNull();
    for (const event of sampleEvents("https://app.example.com")) {
      if (event.kind !== "review.completed") expect(reviewOutcomeOf(event)).toBeNull();
    }
  });

  it("Slack e Discord: la review fallita usa la stessa frase, coi link", () => {
    for (const format of ["slack", "discord"] as const) {
      const out = JSON.stringify(formatNotification(FALLITA, format).body);
      expect(out).toContain("Automatic PR corrections stopped for");
      expect(out).toContain("the review did not succeed");
      expect(out).not.toContain("PR review completed");
    }
  });

  it("generic: verdetto null, `cycle` col motivo dello stop e la frase nuova in `message`", () => {
    const body = formatNotification(FALLITA, "generic").body as Record<string, unknown>;
    expect(body.verdict).toBeNull();
    expect(body.cycle).toEqual({ round: 2, max: 3, stopped: true, stoppedReason: "review_failed" });
    expect(String(body.message)).toContain("Automatic PR corrections stopped");
  });
});

describe("gli avvisi di Support (area 8, F3)", () => {
  const P = "3d2a9c1b-7777-4888-8999-aaaabbbbcccc";
  it("support.request: codice, titolo e cliente; senza nome «Anonymous visitor»", () => {
    const named = formatNotificationText({ kind: "support.request", projectId: P, requestCode: "NEG-R14", title: "Export PDF", customerName: "Mario", url: "https://x/#/p/NEG/requests" }, "en");
    expect(named).toContain("Mario");
    expect(named).toContain("NEG-R14");
    const anon = formatNotificationText({ kind: "support.request", projectId: P, requestCode: "NEG-R14", title: "Export PDF", customerName: null, url: "https://x/#/p/NEG/requests" }, "it");
    expect(anon).toContain("Visitatore anonimo");
  });
});

describe("area 11, F2: gli eventi della doc di prodotto", () => {
  const mention = sampleEvents("https://app.example.com").find((e) => e.kind === "product_doc.mention")!;

  it("la frase della menzione nomina chi ha scritto e il codice della pagina, nelle due lingue", () => {
    expect(formatNotificationText(mention, "it")).toContain("Ada Lovelace ti ha menzionato in un commento su NEG-D12");
    expect(formatNotificationText(mention, "en")).toContain("Ada Lovelace mentioned you in a comment on NEG-D12");
  });

  it("nel jsonb solo id, codici e il nome di chi ha scritto: mai il testo della pagina o del commento", () => {
    expect(Object.keys(mention).sort()).toEqual(["authorName", "authorUserId", "commentId", "kind", "pageCode", "pageId", "projectCode", "projectId"]);
    for (const kind of ["product_doc.updated", "product_doc.question"] as const) {
      const e = sampleEvents("https://app.example.com").find((x) => x.kind === kind)!;
      expect(Object.keys(e).filter((k) => /title|body|text|quote|excerpt/i.test(k)), kind).toEqual([]);
    }
  });

  it("senza il nome di chi ha scritto (chi legge non lo vede) la frase non nomina nessuno", () => {
    const event = { ...mention, authorName: "" } as NotificationEvent;
    expect(formatNotificationText(event, "it")).toContain("Ti hanno menzionato in un commento su NEG-D12");
    expect(formatNotificationText(event, "en")).toContain("You were mentioned in a comment on NEG-D12");
  });

  it("su Slack il nome di chi ha scritto è escapato (lo sceglie una persona)", () => {
    const event = { ...mention, authorName: "A & <b>" } as NotificationEvent;
    const { body } = formatNotification(event, "slack");
    expect(JSON.stringify(body)).toContain("A &amp; &lt;b&gt;");
  });
});

describe("chiusure automatiche: closure.applied (design §5)", () => {
  const applied = sampleEvents("https://app.example.com").find((e) => e.kind === "closure.applied")!;

  it("la frase dice cosa si è chiuso e perché, nelle due lingue, da template", () => {
    expect(formatNotificationText(applied, "it")).toContain("Chiusa da sola: NEG-57 Spostare il posizionamento di DB Hotel a Verona, una mail del thread dice che è fatta");
    expect(formatNotificationText(applied, "en")).toContain("Closed automatically: NEG-57 Spostare il posizionamento di DB Hotel a Verona, an email in the thread says it's done");
  });

  it("da un rilascio la frase nomina il rilascio", () => {
    const event = { ...applied, source: "release", releaseCode: "NEG-V12" } as NotificationEvent;
    expect(formatNotificationText(event, "it")).toContain("il rilascio NEG-V12 dice che è fatta");
  });

  it("nel jsonb codice, titolo e id: mai il testo della mail né un link", () => {
    expect(Object.keys(applied).filter((k) => /body|text|excerpt|subject|from|url/i.test(k))).toEqual([]);
  });

  it("su Slack il titolo è escapato (lo scrive una persona, o nasce da una mail)", () => {
    const event = { ...applied, targetTitle: "A & <b>" } as NotificationEvent;
    const { body } = formatNotification(event, "slack");
    expect(JSON.stringify(body)).toContain("A &amp; &lt;b&gt;");
  });
});

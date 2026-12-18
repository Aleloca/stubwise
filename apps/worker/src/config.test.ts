import { DEFAULT_PUSH_RELAY_URL } from "@stubwise/notifications";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { effectiveModelDefaults, loadWorkerConfig, MODEL_ENV_OPERATIONS, modelEnvOperations, WORKER_ENV_NAMES } from "./config.js";
import { DEFAULT_AGENT_QUESTION_MAX_ROUNDS } from "./pipeline/ask-user.js";

const VALID = {
  DATABASE_URL: "postgres://user:pass@localhost:5432/stubwise",
  ENCRYPTION_KEY: randomBytes(32).toString("base64"),
};

describe("loadWorkerConfig", () => {
  it("carica una configurazione valida con i default", () => {
    const config = loadWorkerConfig(VALID);
    expect(config.databaseUrl).toBe(VALID.DATABASE_URL);
    expect(config.encryptionKey).toBeInstanceOf(Buffer);
    expect(config.encryptionKey.toString("base64")).toBe(VALID.ENCRYPTION_KEY);
    expect(config.mirrorsDir).toBe("/var/stubwise/mirrors");
    expect(config.concurrency).toBe(2);
    // Pool di connessioni Postgres: default 10.
    expect(config.databasePoolMax).toBe(10);
    expect(config.staleAfterMinutes).toBe(150);
    // Fix in due fasi: default opus/sonnet, attivo, plan timeout 10'.
    expect(config.fixPlanModel).toBe("opus");
    expect(config.fixExecuteModel).toBe("sonnet");
    expect(config.fixTwoPhase).toBe(true);
    expect(config.fixPlanTimeoutMs).toBe(600_000);
    // Domande dell'agente in pianificazione: 5 round per job.
    expect(config.agentQuestionMaxRounds).toBe(5);
    // Self-repair: default 2 RE-tentativi, timeout test 5'.
    expect(config.selfRepairMaxAttempts).toBe(2);
    expect(config.selfRepairTestTimeoutMs).toBe(300_000);
    // Install delle dipendenze nel worktree: timeout default 10'.
    expect(config.installTimeoutMs).toBe(600_000);
    // PUBLIC_URL non impostato: default stringa vuota (il link al ticket nelle
    // notifiche è il solo path).
    expect(config.publicUrl).toBe("");
    // Poller dell'usage residuo: default 5 minuti.
    expect(config.usagePollMinutes).toBe(5);
    // Tester delle credenziali: default 5 secondi.
    expect(config.credentialTestPollSeconds).toBe(5);
    // Timeout per-chiamata della generazione Docs: default 8'.
    expect(config.docAgentTimeoutMs).toBe(480_000);
    // Fase product (Fase B): default 12 pagine product per generazione.
    expect(config.docProductMaxPages).toBe(12);
    // Poller PR Review: default 60 secondi, sonnet, 50 turni, timeout 15'.
    expect(config.prReviewPollSeconds).toBe(60);
    expect(config.prReviewModel).toBe("sonnet");
    expect(config.prReviewMaxTurns).toBe(50);
    expect(config.prReviewTimeoutMs).toBe(900_000);
    // Resume poller dei limiti: default 5', soglia 95%, cooldown 60'.
    expect(config.limitResumePollMinutes).toBe(5);
    expect(config.limitResumeHeadroomPercent).toBe(95);
    expect(config.limitResumeCooldownMs).toBe(3_600_000);
    // Poller monitor: rollup ogni 5', valutazione alert ogni 1'.
    expect(config.monitorRollupIntervalMinutes).toBe(5);
    expect(config.monitorAlertIntervalMinutes).toBe(1);
    // Daily activity report: poller ogni 15', max 25 autori/progetto, retention 90 giorni.
    expect(config.dailyReportPollMinutes).toBe(15);
    expect(config.dailyReportMaxAuthorsPerProject).toBe(25);
    expect(config.dailyReportRetentionDays).toBe(90);
    // Backlog di discovery: soglie 0.90/0.78, poll 20", modello sonnet, timeout 15'.
    expect(config.backlogMergeThreshold).toBe(0.9);
    expect(config.backlogSimilarThreshold).toBe(0.78);
    expect(config.backlogPollSeconds).toBe(20);
    expect(config.backlogModel).toBe("sonnet");
    expect(config.backlogAgentTimeoutMs).toBe(900_000);
    // Turno di refinement: 15 turni dell'agente, nessun avviso di config.
    expect(config.backlogRefineMaxTurns).toBe(15);
    expect(config.configWarnings).toEqual([]);
    // Knowledge graph (graphify): volume /graphs, labeling on, binario
    // `graphify` in PATH, timeout di una invocazione 20'.
    expect(config.graphsDir).toBe("/graphs");
    expect(config.graphLabelEnabled).toBe(true);
    expect(config.graphifyBin).toBe("graphify");
    expect(config.graphBuildTimeoutMs).toBe(1_200_000);
    expect(config.graphPollSeconds).toBe(20);
    expect(config.driveContentPollSeconds).toBe(10);
    // Outbox delle notifiche: default 5".
    expect(config.notifyPollSeconds).toBe(5);
    // Pulse proattivo: poller ogni 15', finestra alle 9 UTC, solo feriali.
    expect(config.pulsePollMinutes).toBe(15);
    expect(config.pulseTimezone).toBe("UTC");
    expect(config.pulseSendHour).toBe(9);
    expect(config.pulseWeekdaysOnly).toBe(true);
  });

  it("rispetta gli override del pulse e 0 = poller disabilitato", () => {
    const config = loadWorkerConfig({
      ...VALID,
      PULSE_POLL_MINUTES: "0",
      PULSE_TIMEZONE: "Europe/Rome",
      PULSE_SEND_HOUR: "0",
      PULSE_WEEKDAYS_ONLY: "false",
    });
    expect(config.pulsePollMinutes).toBe(0);
    expect(config.pulseTimezone).toBe("Europe/Rome");
    // Mezzanotte è un'ora legittima: il range è 0..23, non 1..23.
    expect(config.pulseSendHour).toBe(0);
    expect(config.pulseWeekdaysOnly).toBe(false);
  });

  it("rifiuta un PULSE_TIMEZONE che non è un fuso IANA, invece di degradare su UTC", () => {
    // Un fuso sbagliato manderebbe i pulse all'ora sbagliata per sempre, in
    // silenzio: meglio non partire.
    expect(() => loadWorkerConfig({ ...VALID, PULSE_TIMEZONE: "Europa/Roma" })).toThrow(
      /PULSE_TIMEZONE/,
    );
    expect(() => loadWorkerConfig({ ...VALID, PULSE_TIMEZONE: "UTC+2" })).toThrow(/PULSE_TIMEZONE/);
    // Gli alias storici restano validi (non sono nella lista canonica di
    // `Intl.supportedValuesOf`, ma i sistemi li conoscono ancora).
    expect(loadWorkerConfig({ ...VALID, PULSE_TIMEZONE: "Asia/Calcutta" }).pulseTimezone).toBe(
      "Asia/Calcutta",
    );
  });

  it("rifiuta un PULSE_SEND_HOUR fuori da 0..23", () => {
    expect(() => loadWorkerConfig({ ...VALID, PULSE_SEND_HOUR: "24" })).toThrow(/PULSE_SEND_HOUR/);
    expect(() => loadWorkerConfig({ ...VALID, PULSE_SEND_HOUR: "-1" })).toThrow(/PULSE_SEND_HOUR/);
  });

  it("rispetta gli override del knowledge graph e rifiuta i valori assurdi", () => {
    const config = loadWorkerConfig({
      ...VALID,
      GRAPHS_DIR: "/srv/graphs",
      GRAPH_LABEL_ENABLED: "false",
      GRAPHIFY_BIN: "/opt/graphify/bin/graphify",
      GRAPH_BUILD_TIMEOUT_MINUTES: "45",
      GRAPH_POLL_SECONDS: "45",
      DRIVE_CONTENT_POLL_SECONDS: "0",
    });
    expect(config.graphPollSeconds).toBe(45);
    expect(config.driveContentPollSeconds).toBe(0);
    expect(config.graphsDir).toBe("/srv/graphs");
    expect(config.graphLabelEnabled).toBe(false);
    expect(config.graphifyBin).toBe("/opt/graphify/bin/graphify");
    // Minuti → ms.
    expect(config.graphBuildTimeoutMs).toBe(2_700_000);
    // Vuote (da .env.example) → default.
    const defaults = loadWorkerConfig({
      ...VALID,
      GRAPHS_DIR: "",
      GRAPH_LABEL_ENABLED: "",
      GRAPHIFY_BIN: "",
      GRAPH_BUILD_TIMEOUT_MINUTES: "",
      GRAPH_POLL_SECONDS: "",
    });
    expect(defaults.graphPollSeconds).toBe(20);
    expect(defaults.graphsDir).toBe("/graphs");
    expect(defaults.graphLabelEnabled).toBe(true);
    expect(defaults.graphifyBin).toBe("graphify");
    expect(defaults.graphBuildTimeoutMs).toBe(1_200_000);
    // Timeout < 1 minuto rifiutato; un booleano non riconosciuto pure.
    expect(() => loadWorkerConfig({ ...VALID, GRAPH_BUILD_TIMEOUT_MINUTES: "0" })).toThrow(
      /GRAPH_BUILD_TIMEOUT_MINUTES/,
    );
    expect(() => loadWorkerConfig({ ...VALID, GRAPH_LABEL_ENABLED: "si" })).toThrow(
      /GRAPH_LABEL_ENABLED/,
    );
    // 0 = poller disattivato (valore ammesso); negativo rifiutato.
    expect(loadWorkerConfig({ ...VALID, GRAPH_POLL_SECONDS: "0" }).graphPollSeconds).toBe(0);
    expect(() => loadWorkerConfig({ ...VALID, GRAPH_POLL_SECONDS: "-1" })).toThrow(
      /GRAPH_POLL_SECONDS/,
    );
  });

  it("BACKLOG_REFINE_MAX_TURNS: nome nuovo, ripiego sul vecchio con avviso", () => {
    // Nome nuovo: vale lui, nessun avviso.
    const fresh = loadWorkerConfig({ ...VALID, BACKLOG_REFINE_MAX_TURNS: "8" });
    expect(fresh.backlogRefineMaxTurns).toBe(8);
    expect(fresh.configWarnings).toEqual([]);
    // Solo il nome vecchio (un .env non aggiornato): letto come ripiego, con avviso.
    const legacy = loadWorkerConfig({ ...VALID, BACKLOG_CHAT_TURN_MAX_TURNS: "9" });
    expect(legacy.backlogRefineMaxTurns).toBe(9);
    expect(legacy.configWarnings).toEqual([expect.stringContaining("BACKLOG_CHAT_TURN_MAX_TURNS")]);
    // Entrambi: vince il nuovo, e l'avviso dice che il vecchio è ignorato.
    const both = loadWorkerConfig({
      ...VALID,
      BACKLOG_REFINE_MAX_TURNS: "7",
      BACKLOG_CHAT_TURN_MAX_TURNS: "9",
    });
    expect(both.backlogRefineMaxTurns).toBe(7);
    expect(both.configWarnings).toEqual([expect.stringContaining("ignorata")]);
    // Vuote (da .env.example / compose con `${VAR:-}`) → default, nessun avviso.
    const empty = loadWorkerConfig({
      ...VALID,
      BACKLOG_REFINE_MAX_TURNS: "",
      BACKLOG_CHAT_TURN_MAX_TURNS: "",
    });
    expect(empty.backlogRefineMaxTurns).toBe(15);
    expect(empty.configWarnings).toEqual([]);
    // < 1 rifiutato, su entrambi i nomi.
    expect(() => loadWorkerConfig({ ...VALID, BACKLOG_REFINE_MAX_TURNS: "0" })).toThrow(
      /BACKLOG_REFINE_MAX_TURNS/,
    );
    expect(() => loadWorkerConfig({ ...VALID, BACKLOG_CHAT_TURN_MAX_TURNS: "0" })).toThrow(
      /BACKLOG_CHAT_TURN_MAX_TURNS/,
    );
  });

  it("rispetta le soglie del backlog e le rifiuta fuori 0–1", () => {
    const config = loadWorkerConfig({
      ...VALID,
      BACKLOG_MERGE_THRESHOLD: "0.95",
      BACKLOG_SIMILAR_THRESHOLD: "0.8",
    });
    expect(config.backlogMergeThreshold).toBe(0.95);
    expect(config.backlogSimilarThreshold).toBe(0.8);
    // Vuote (es. da .env.example) usano i default.
    const defaults = loadWorkerConfig({
      ...VALID,
      BACKLOG_MERGE_THRESHOLD: "",
      BACKLOG_SIMILAR_THRESHOLD: "",
    });
    expect(defaults.backlogMergeThreshold).toBe(0.9);
    expect(defaults.backlogSimilarThreshold).toBe(0.78);
    expect(() => loadWorkerConfig({ ...VALID, BACKLOG_MERGE_THRESHOLD: "1.5" })).toThrow(
      /BACKLOG_MERGE_THRESHOLD/,
    );
    expect(() => loadWorkerConfig({ ...VALID, BACKLOG_SIMILAR_THRESHOLD: "-0.1" })).toThrow(
      /BACKLOG_SIMILAR_THRESHOLD/,
    );
  });

  it("rifiuta similar > merge con un errore chiaro", () => {
    expect(() =>
      loadWorkerConfig({
        ...VALID,
        BACKLOG_MERGE_THRESHOLD: "0.7",
        BACKLOG_SIMILAR_THRESHOLD: "0.8",
      }),
    ).toThrow(/BACKLOG_SIMILAR_THRESHOLD.*≤.*BACKLOG_MERGE_THRESHOLD/s);
  });

  it("rispetta BACKLOG_POLL_SECONDS, BACKLOG_MODEL e BACKLOG_AGENT_TIMEOUT_MS", () => {
    const config = loadWorkerConfig({
      ...VALID,
      BACKLOG_POLL_SECONDS: "30",
      BACKLOG_MODEL: "haiku",
      BACKLOG_AGENT_TIMEOUT_MS: "120000",
    });
    expect(config.backlogPollSeconds).toBe(30);
    expect(config.backlogModel).toBe("haiku");
    expect(config.backlogAgentTimeoutMs).toBe(120_000);
    // 0 = poller disabilitato.
    expect(loadWorkerConfig({ ...VALID, BACKLOG_POLL_SECONDS: "0" }).backlogPollSeconds).toBe(0);
    // Vuoti (es. da .env.example) usano i default.
    const defaults = loadWorkerConfig({
      ...VALID,
      BACKLOG_POLL_SECONDS: "",
      BACKLOG_MODEL: "",
      BACKLOG_AGENT_TIMEOUT_MS: "",
    });
    expect(defaults.backlogPollSeconds).toBe(20);
    expect(defaults.backlogModel).toBe("sonnet");
    expect(defaults.backlogAgentTimeoutMs).toBe(900_000);
    expect(() => loadWorkerConfig({ ...VALID, BACKLOG_POLL_SECONDS: "-1" })).toThrow(
      /BACKLOG_POLL_SECONDS/,
    );
    expect(() => loadWorkerConfig({ ...VALID, BACKLOG_AGENT_TIMEOUT_MS: "0" })).toThrow(
      /BACKLOG_AGENT_TIMEOUT_MS/,
    );
  });

  it("rispetta DAILY_REPORT_POLL_MINUTES esplicito, 0 = disabilitato e rifiuta i non validi", () => {
    expect(
      loadWorkerConfig({ ...VALID, DAILY_REPORT_POLL_MINUTES: "30" }).dailyReportPollMinutes,
    ).toBe(30);
    expect(
      loadWorkerConfig({ ...VALID, DAILY_REPORT_POLL_MINUTES: "0" }).dailyReportPollMinutes,
    ).toBe(0);
    // Vuoto (es. da .env.example) usa il default 15.
    expect(loadWorkerConfig({ ...VALID, DAILY_REPORT_POLL_MINUTES: "" }).dailyReportPollMinutes).toBe(
      15,
    );
    expect(() => loadWorkerConfig({ ...VALID, DAILY_REPORT_POLL_MINUTES: "-1" })).toThrow(
      /DAILY_REPORT_POLL_MINUTES/,
    );
    expect(() => loadWorkerConfig({ ...VALID, DAILY_REPORT_POLL_MINUTES: "abc" })).toThrow(
      /DAILY_REPORT_POLL_MINUTES/,
    );
  });

  it("DAILY_REPORT_MODEL: default haiku (un run per commit: il modello economico), override esplicito, vuoto = default", () => {
    expect(loadWorkerConfig({ ...VALID }).dailyReportModel).toBe("haiku");
    expect(loadWorkerConfig({ ...VALID, DAILY_REPORT_MODEL: "" }).dailyReportModel).toBe("haiku");
    expect(loadWorkerConfig({ ...VALID, DAILY_REPORT_MODEL: "sonnet" }).dailyReportModel).toBe("sonnet");
    // Non segue più PR_REVIEW_MODEL: cambiare il modello della review non tocca il report.
    expect(loadWorkerConfig({ ...VALID, PR_REVIEW_MODEL: "opus" }).dailyReportModel).toBe("haiku");
  });

  it("COMMIT_SUMMARY_MODEL e COMMIT_DIFF_MAX_CHARS: default, override, vuoto = default, rifiuta < 1000", () => {
    expect(loadWorkerConfig({ ...VALID }).commitSummaryModel).toBe("haiku");
    expect(loadWorkerConfig({ ...VALID, COMMIT_SUMMARY_MODEL: "" }).commitSummaryModel).toBe("haiku");
    expect(loadWorkerConfig({ ...VALID, COMMIT_SUMMARY_MODEL: "sonnet" }).commitSummaryModel).toBe("sonnet");
    expect(loadWorkerConfig({ ...VALID }).commitDiffMaxChars).toBe(20000);
    expect(loadWorkerConfig({ ...VALID, COMMIT_DIFF_MAX_CHARS: "" }).commitDiffMaxChars).toBe(20000);
    expect(loadWorkerConfig({ ...VALID, COMMIT_DIFF_MAX_CHARS: "5000" }).commitDiffMaxChars).toBe(5000);
    expect(() => loadWorkerConfig({ ...VALID, COMMIT_DIFF_MAX_CHARS: "999" })).toThrow(/COMMIT_DIFF_MAX_CHARS/);
  });

  it("RELEASE_NOTES_MODEL: default sonnet, override, vuoto = default", () => {
    expect(loadWorkerConfig({ ...VALID }).releaseNotesModel).toBe("sonnet");
    expect(loadWorkerConfig({ ...VALID, RELEASE_NOTES_MODEL: "" }).releaseNotesModel).toBe("sonnet");
    expect(loadWorkerConfig({ ...VALID, RELEASE_NOTES_MODEL: "opus" }).releaseNotesModel).toBe("opus");
  });

  it("NIGHTLY_START: default 02:00, accetta H:MM e HH:MM fra 00:00 e 23:59, rifiuta «25:00» e «1pm»", () => {
    expect(loadWorkerConfig({ ...VALID }).nightlyStart).toBe("02:00");
    expect(loadWorkerConfig({ ...VALID, NIGHTLY_START: "" }).nightlyStart).toBe("02:00");
    for (const ok of ["2:00", "02:00", "00:00", "23:59", "9:05"]) {
      expect(loadWorkerConfig({ ...VALID, NIGHTLY_START: ok }).nightlyStart).toBe(ok);
    }
    for (const bad of ["25:00", "1pm", "24:00", "2:60", "2", "02:00:00", "002:00"]) {
      expect(() => loadWorkerConfig({ ...VALID, NIGHTLY_START: bad }), bad).toThrow(/NIGHTLY_START/);
    }
  });

  it("NIGHTLY_ALERT_RUNS e COMMIT_SUMMARY_WINDOW_DAYS: interi ≥ 1, default 50 e 30", () => {
    expect(loadWorkerConfig({ ...VALID }).nightlyAlertRuns).toBe(50);
    expect(loadWorkerConfig({ ...VALID, NIGHTLY_ALERT_RUNS: "" }).nightlyAlertRuns).toBe(50);
    expect(loadWorkerConfig({ ...VALID, NIGHTLY_ALERT_RUNS: "7" }).nightlyAlertRuns).toBe(7);
    expect(() => loadWorkerConfig({ ...VALID, NIGHTLY_ALERT_RUNS: "0" })).toThrow(/NIGHTLY_ALERT_RUNS/);
    expect(() => loadWorkerConfig({ ...VALID, NIGHTLY_ALERT_RUNS: "1.5" })).toThrow(/NIGHTLY_ALERT_RUNS/);
    expect(loadWorkerConfig({ ...VALID }).commitSummaryWindowDays).toBe(30);
    expect(loadWorkerConfig({ ...VALID, COMMIT_SUMMARY_WINDOW_DAYS: "" }).commitSummaryWindowDays).toBe(30);
    expect(loadWorkerConfig({ ...VALID, COMMIT_SUMMARY_WINDOW_DAYS: "45" }).commitSummaryWindowDays).toBe(45);
    expect(() => loadWorkerConfig({ ...VALID, COMMIT_SUMMARY_WINDOW_DAYS: "0" })).toThrow(/COMMIT_SUMMARY_WINDOW_DAYS/);
  });

  it("DOCS_NIGHTLY_MODEL: default sonnet, override, vuoto = default", () => {
    expect(loadWorkerConfig({ ...VALID }).docsNightlyModel).toBe("sonnet");
    expect(loadWorkerConfig({ ...VALID, DOCS_NIGHTLY_MODEL: "" }).docsNightlyModel).toBe("sonnet");
    expect(loadWorkerConfig({ ...VALID, DOCS_NIGHTLY_MODEL: "opus" }).docsNightlyModel).toBe("opus");
  });

  it("le env del giro notturno arrivano al worker dal compose e compaiono in .env.example", () => {
    const compose = readFileSync(fileURLToPath(new URL("../../../docker-compose.yml", import.meta.url)), "utf8");
    const example = readFileSync(fileURLToPath(new URL("../../../.env.example", import.meta.url)), "utf8");
    for (const [name, def] of [
      ["NIGHTLY_START", "02:00"],
      ["NIGHTLY_ALERT_RUNS", "50"],
      ["COMMIT_SUMMARY_WINDOW_DAYS", "30"],
      ["COMMIT_DIFF_MAX_CHARS", "20000"],
      ["COMMIT_SUMMARY_MODEL", "haiku"],
      ["RELEASE_NOTES_MODEL", "sonnet"],
      ["DOCS_NIGHTLY_MODEL", "sonnet"],
    ]) {
      expect(compose, name).toContain(`- ${name}=\${${name}:-${def}}`);
      expect(example.split("\n").filter((line) => line === `${name}=`), name).toHaveLength(1);
    }
  });

  it("rispetta DAILY_REPORT_MAX_AUTHORS_PER_PROJECT esplicito e rifiuta < 1", () => {
    expect(
      loadWorkerConfig({ ...VALID, DAILY_REPORT_MAX_AUTHORS_PER_PROJECT: "10" })
        .dailyReportMaxAuthorsPerProject,
    ).toBe(10);
    // Vuoto (es. da .env.example) usa il default 25.
    expect(
      loadWorkerConfig({ ...VALID, DAILY_REPORT_MAX_AUTHORS_PER_PROJECT: "" })
        .dailyReportMaxAuthorsPerProject,
    ).toBe(25);
    expect(() =>
      loadWorkerConfig({ ...VALID, DAILY_REPORT_MAX_AUTHORS_PER_PROJECT: "0" }),
    ).toThrow(/DAILY_REPORT_MAX_AUTHORS_PER_PROJECT/);
  });

  it("rispetta DAILY_REPORT_RETENTION_DAYS esplicito e rifiuta < 1", () => {
    expect(
      loadWorkerConfig({ ...VALID, DAILY_REPORT_RETENTION_DAYS: "30" }).dailyReportRetentionDays,
    ).toBe(30);
    // Vuoto (es. da .env.example) usa il default 90.
    expect(
      loadWorkerConfig({ ...VALID, DAILY_REPORT_RETENTION_DAYS: "" }).dailyReportRetentionDays,
    ).toBe(90);
    expect(() => loadWorkerConfig({ ...VALID, DAILY_REPORT_RETENTION_DAYS: "0" })).toThrow(
      /DAILY_REPORT_RETENTION_DAYS/,
    );
  });

  it("rispetta MONITOR_ROLLUP_INTERVAL_MINUTES esplicito, 0 = disabilitato e rifiuta i fuori range", () => {
    expect(
      loadWorkerConfig({ ...VALID, MONITOR_ROLLUP_INTERVAL_MINUTES: "15" })
        .monitorRollupIntervalMinutes,
    ).toBe(15);
    expect(
      loadWorkerConfig({ ...VALID, MONITOR_ROLLUP_INTERVAL_MINUTES: "0" })
        .monitorRollupIntervalMinutes,
    ).toBe(0);
    // Vuoto (es. da .env.example) usa il default 5.
    expect(
      loadWorkerConfig({ ...VALID, MONITOR_ROLLUP_INTERVAL_MINUTES: "" })
        .monitorRollupIntervalMinutes,
    ).toBe(5);
    expect(() => loadWorkerConfig({ ...VALID, MONITOR_ROLLUP_INTERVAL_MINUTES: "abc" })).toThrow(
      /MONITOR_ROLLUP_INTERVAL_MINUTES/,
    );
    expect(() => loadWorkerConfig({ ...VALID, MONITOR_ROLLUP_INTERVAL_MINUTES: "-1" })).toThrow(
      /MONITOR_ROLLUP_INTERVAL_MINUTES/,
    );
    expect(() => loadWorkerConfig({ ...VALID, MONITOR_ROLLUP_INTERVAL_MINUTES: "1441" })).toThrow(
      /MONITOR_ROLLUP_INTERVAL_MINUTES/,
    );
  });

  it("rispetta MONITOR_ALERT_INTERVAL_MINUTES esplicito, 0 = disabilitato e rifiuta i fuori range", () => {
    expect(
      loadWorkerConfig({ ...VALID, MONITOR_ALERT_INTERVAL_MINUTES: "5" })
        .monitorAlertIntervalMinutes,
    ).toBe(5);
    expect(
      loadWorkerConfig({ ...VALID, MONITOR_ALERT_INTERVAL_MINUTES: "0" })
        .monitorAlertIntervalMinutes,
    ).toBe(0);
    // Vuoto (es. da .env.example) usa il default 1.
    expect(
      loadWorkerConfig({ ...VALID, MONITOR_ALERT_INTERVAL_MINUTES: "" })
        .monitorAlertIntervalMinutes,
    ).toBe(1);
    expect(() => loadWorkerConfig({ ...VALID, MONITOR_ALERT_INTERVAL_MINUTES: "abc" })).toThrow(
      /MONITOR_ALERT_INTERVAL_MINUTES/,
    );
    expect(() => loadWorkerConfig({ ...VALID, MONITOR_ALERT_INTERVAL_MINUTES: "-1" })).toThrow(
      /MONITOR_ALERT_INTERVAL_MINUTES/,
    );
    expect(() => loadWorkerConfig({ ...VALID, MONITOR_ALERT_INTERVAL_MINUTES: "61" })).toThrow(
      /MONITOR_ALERT_INTERVAL_MINUTES/,
    );
  });

  it("rispetta LIMIT_RESUME_POLL_MINUTES esplicito e 0 = disabilitato", () => {
    expect(
      loadWorkerConfig({ ...VALID, LIMIT_RESUME_POLL_MINUTES: "10" }).limitResumePollMinutes,
    ).toBe(10);
    expect(
      loadWorkerConfig({ ...VALID, LIMIT_RESUME_POLL_MINUTES: "0" }).limitResumePollMinutes,
    ).toBe(0);
    // Vuoto (es. da .env.example) usa il default 5.
    expect(
      loadWorkerConfig({ ...VALID, LIMIT_RESUME_POLL_MINUTES: "" }).limitResumePollMinutes,
    ).toBe(5);
    expect(() => loadWorkerConfig({ ...VALID, LIMIT_RESUME_POLL_MINUTES: "-1" })).toThrow(
      /LIMIT_RESUME_POLL_MINUTES/,
    );
  });

  it("DOCS_BACKGROUND_PAUSE_MAX_HOURS: default 6 (in ms), override, vuoto = default, 0 e non intero rifiutati", () => {
    const HOUR = 60 * 60_000;
    expect(loadWorkerConfig(VALID).docsBackgroundPauseMaxMs).toBe(6 * HOUR);
    expect(
      loadWorkerConfig({ ...VALID, DOCS_BACKGROUND_PAUSE_MAX_HOURS: "12" }).docsBackgroundPauseMaxMs,
    ).toBe(12 * HOUR);
    expect(
      loadWorkerConfig({ ...VALID, DOCS_BACKGROUND_PAUSE_MAX_HOURS: "" }).docsBackgroundPauseMaxMs,
    ).toBe(6 * HOUR);
    expect(() => loadWorkerConfig({ ...VALID, DOCS_BACKGROUND_PAUSE_MAX_HOURS: "0" })).toThrow(
      /DOCS_BACKGROUND_PAUSE_MAX_HOURS/,
    );
    expect(() => loadWorkerConfig({ ...VALID, DOCS_BACKGROUND_PAUSE_MAX_HOURS: "1.5" })).toThrow(
      /DOCS_BACKGROUND_PAUSE_MAX_HOURS/,
    );
  });

  it("BACKGROUND_WEEKLY_THRESHOLD: default 90, override, vuoto = default, 0 e 101 rifiutati", () => {
    expect(loadWorkerConfig(VALID).backgroundWeeklyThreshold).toBe(90);
    expect(
      loadWorkerConfig({ ...VALID, BACKGROUND_WEEKLY_THRESHOLD: "75" }).backgroundWeeklyThreshold,
    ).toBe(75);
    expect(
      loadWorkerConfig({ ...VALID, BACKGROUND_WEEKLY_THRESHOLD: "" }).backgroundWeeklyThreshold,
    ).toBe(90);
    expect(() => loadWorkerConfig({ ...VALID, BACKGROUND_WEEKLY_THRESHOLD: "0" })).toThrow(
      /BACKGROUND_WEEKLY_THRESHOLD/,
    );
    expect(() => loadWorkerConfig({ ...VALID, BACKGROUND_WEEKLY_THRESHOLD: "101" })).toThrow(
      /BACKGROUND_WEEKLY_THRESHOLD/,
    );
  });

  it("rispetta headroom e cooldown del resume poller (minuti → ms) e rifiuta i fuori range", () => {
    const config = loadWorkerConfig({
      ...VALID,
      LIMIT_RESUME_HEADROOM_PERCENT: "80",
      LIMIT_RESUME_API_KEY_COOLDOWN_MINUTES: "30",
    });
    expect(config.limitResumeHeadroomPercent).toBe(80);
    expect(config.limitResumeCooldownMs).toBe(1_800_000);
    // Vuoti (es. da .env.example) usano i default.
    const defaults = loadWorkerConfig({
      ...VALID,
      LIMIT_RESUME_HEADROOM_PERCENT: "",
      LIMIT_RESUME_API_KEY_COOLDOWN_MINUTES: "",
    });
    expect(defaults.limitResumeHeadroomPercent).toBe(95);
    expect(defaults.limitResumeCooldownMs).toBe(3_600_000);
    expect(() => loadWorkerConfig({ ...VALID, LIMIT_RESUME_HEADROOM_PERCENT: "0" })).toThrow(
      /LIMIT_RESUME_HEADROOM_PERCENT/,
    );
    expect(() => loadWorkerConfig({ ...VALID, LIMIT_RESUME_HEADROOM_PERCENT: "101" })).toThrow(
      /LIMIT_RESUME_HEADROOM_PERCENT/,
    );
    expect(() =>
      loadWorkerConfig({ ...VALID, LIMIT_RESUME_API_KEY_COOLDOWN_MINUTES: "0" }),
    ).toThrow(/LIMIT_RESUME_API_KEY_COOLDOWN_MINUTES/);
  });

  it("rispetta PR_REVIEW_POLL_SECONDS esplicito e 0 = disabilitato", () => {
    expect(loadWorkerConfig({ ...VALID, PR_REVIEW_POLL_SECONDS: "30" }).prReviewPollSeconds).toBe(
      30,
    );
    expect(loadWorkerConfig({ ...VALID, PR_REVIEW_POLL_SECONDS: "0" }).prReviewPollSeconds).toBe(0);
    // Vuoto (es. da .env.example) usa il default 60.
    expect(loadWorkerConfig({ ...VALID, PR_REVIEW_POLL_SECONDS: "" }).prReviewPollSeconds).toBe(60);
  });

  it("rispetta modello, turni e timeout della PR Review (minuti → ms)", () => {
    const config = loadWorkerConfig({
      ...VALID,
      PR_REVIEW_MODEL: "haiku",
      PR_REVIEW_MAX_TURNS: "20",
      PR_REVIEW_TIMEOUT_MINUTES: "10",
    });
    expect(config.prReviewModel).toBe("haiku");
    expect(config.prReviewMaxTurns).toBe(20);
    expect(config.prReviewTimeoutMs).toBe(600_000);
    // Vuoti (es. da .env.example) usano i default.
    const defaults = loadWorkerConfig({
      ...VALID,
      PR_REVIEW_MODEL: "",
      PR_REVIEW_MAX_TURNS: "",
      PR_REVIEW_TIMEOUT_MINUTES: "",
    });
    expect(defaults.prReviewModel).toBe("sonnet");
    expect(defaults.prReviewMaxTurns).toBe(50);
    expect(defaults.prReviewTimeoutMs).toBe(900_000);
  });

  it("riassunti in breve: accesi di default, sul modello della PR review", () => {
    const config = loadWorkerConfig(VALID);
    expect(config.summariesEnabled).toBe(true);
    expect(config.summaryModel).toBe("sonnet");
  });

  it("SUMMARIES_ENABLED=false spegne i riassunti e SUMMARY_MODEL sceglie il modello", () => {
    const config = loadWorkerConfig({
      ...VALID,
      SUMMARIES_ENABLED: "false",
      SUMMARY_MODEL: "haiku",
    });
    expect(config.summariesEnabled).toBe(false);
    expect(config.summaryModel).toBe("haiku");
  });

  it("SUMMARY_MODEL vuoto ricade sul modello della PR review, anche se personalizzato", () => {
    const config = loadWorkerConfig({
      ...VALID,
      SUMMARY_MODEL: "",
      PR_REVIEW_MODEL: "opus",
    });
    expect(config.summaryModel).toBe("opus");
  });

  it("rifiuta PR_REVIEW_MAX_TURNS e PR_REVIEW_TIMEOUT_MINUTES fuori range", () => {
    expect(() => loadWorkerConfig({ ...VALID, PR_REVIEW_MAX_TURNS: "0" })).toThrow(
      /PR_REVIEW_MAX_TURNS/,
    );
    expect(() => loadWorkerConfig({ ...VALID, PR_REVIEW_TIMEOUT_MINUTES: "0" })).toThrow(
      /PR_REVIEW_TIMEOUT_MINUTES/,
    );
    expect(() => loadWorkerConfig({ ...VALID, PR_REVIEW_POLL_SECONDS: "-1" })).toThrow(
      /PR_REVIEW_POLL_SECONDS/,
    );
  });

  it("rispetta DOC_PRODUCT_MAX_PAGES esplicito e 0 = fase product disattivata", () => {
    expect(loadWorkerConfig({ ...VALID, DOC_PRODUCT_MAX_PAGES: "6" }).docProductMaxPages).toBe(6);
    // 0 = fase product spenta (retrocompatibilità totale).
    expect(loadWorkerConfig({ ...VALID, DOC_PRODUCT_MAX_PAGES: "0" }).docProductMaxPages).toBe(0);
    // Vuoto (es. da .env.example) usa il default 12.
    expect(loadWorkerConfig({ ...VALID, DOC_PRODUCT_MAX_PAGES: "" }).docProductMaxPages).toBe(12);
  });

  it("rispetta DOC_AGENT_TIMEOUT_MS esplicito e rifiuta valori non positivi", () => {
    expect(loadWorkerConfig({ ...VALID, DOC_AGENT_TIMEOUT_MS: "120000" }).docAgentTimeoutMs).toBe(
      120_000,
    );
    // Vuoto (es. da .env.example) usa il default 8'.
    expect(loadWorkerConfig({ ...VALID, DOC_AGENT_TIMEOUT_MS: "" }).docAgentTimeoutMs).toBe(480_000);
    expect(() => loadWorkerConfig({ ...VALID, DOC_AGENT_TIMEOUT_MS: "0" })).toThrow(
      /DOC_AGENT_TIMEOUT_MS/,
    );
    expect(() => loadWorkerConfig({ ...VALID, DOC_AGENT_TIMEOUT_MS: "-1" })).toThrow(
      /DOC_AGENT_TIMEOUT_MS/,
    );
  });

  it("rispetta USAGE_POLL_MINUTES esplicito e 0 = disabilitato", () => {
    expect(loadWorkerConfig({ ...VALID, USAGE_POLL_MINUTES: "15" }).usagePollMinutes).toBe(15);
    expect(loadWorkerConfig({ ...VALID, USAGE_POLL_MINUTES: "0" }).usagePollMinutes).toBe(0);
    // Vuoto (es. da .env.example) usa il default 5.
    expect(loadWorkerConfig({ ...VALID, USAGE_POLL_MINUTES: "" }).usagePollMinutes).toBe(5);
  });

  it("USAGE_PROBE_IDLE_MINUTES: default 30, esplicito, 0 e non interi rifiutati", () => {
    expect(loadWorkerConfig({ ...VALID }).usageProbeIdleMinutes).toBe(30);
    expect(loadWorkerConfig({ ...VALID, USAGE_PROBE_IDLE_MINUTES: "" }).usageProbeIdleMinutes).toBe(30);
    expect(loadWorkerConfig({ ...VALID, USAGE_PROBE_IDLE_MINUTES: "10" }).usageProbeIdleMinutes).toBe(10);
    expect(() => loadWorkerConfig({ ...VALID, USAGE_PROBE_IDLE_MINUTES: "0" })).toThrow(/USAGE_PROBE_IDLE_MINUTES/);
    expect(() => loadWorkerConfig({ ...VALID, USAGE_PROBE_IDLE_MINUTES: "1.5" })).toThrow(/USAGE_PROBE_IDLE_MINUTES/);
  });

  it("rispetta CREDENTIAL_TEST_POLL_SECONDS esplicito e 0 = disabilitato", () => {
    expect(
      loadWorkerConfig({ ...VALID, CREDENTIAL_TEST_POLL_SECONDS: "10" }).credentialTestPollSeconds,
    ).toBe(10);
    expect(
      loadWorkerConfig({ ...VALID, CREDENTIAL_TEST_POLL_SECONDS: "0" }).credentialTestPollSeconds,
    ).toBe(0);
    // Vuoto (es. da .env.example) usa il default 5.
    expect(
      loadWorkerConfig({ ...VALID, CREDENTIAL_TEST_POLL_SECONDS: "" }).credentialTestPollSeconds,
    ).toBe(5);
  });

  it("rispetta PUBLIC_URL e ne rimuove gli slash finali", () => {
    expect(loadWorkerConfig({ ...VALID, PUBLIC_URL: "https://stubwise.example.com" }).publicUrl).toBe(
      "https://stubwise.example.com",
    );
    expect(loadWorkerConfig({ ...VALID, PUBLIC_URL: "https://stubwise.example.com/" }).publicUrl).toBe(
      "https://stubwise.example.com",
    );
    // Vuoto (es. da .env.example) resta vuoto.
    expect(loadWorkerConfig({ ...VALID, PUBLIC_URL: "" }).publicUrl).toBe("");
  });

  it("rispetta MIRRORS_DIR, WORKER_CONCURRENCY e WORKER_STALE_MINUTES espliciti", () => {
    const config = loadWorkerConfig({
      ...VALID,
      MIRRORS_DIR: "/data/mirrors",
      WORKER_CONCURRENCY: "4",
      WORKER_STALE_MINUTES: "75",
    });
    expect(config.mirrorsDir).toBe("/data/mirrors");
    expect(config.concurrency).toBe(4);
    expect(config.staleAfterMinutes).toBe(75);
  });

  it("rispetta DATABASE_POOL_MAX esplicito e rifiuta valori fuori range", () => {
    expect(loadWorkerConfig({ ...VALID, DATABASE_POOL_MAX: "20" }).databasePoolMax).toBe(20);
    // Vuoto (es. da .env.example) usa il default 10.
    expect(loadWorkerConfig({ ...VALID, DATABASE_POOL_MAX: "" }).databasePoolMax).toBe(10);
    expect(() => loadWorkerConfig({ ...VALID, DATABASE_POOL_MAX: "0" })).toThrow(/DATABASE_POOL_MAX/);
    expect(() => loadWorkerConfig({ ...VALID, DATABASE_POOL_MAX: "101" })).toThrow(
      /DATABASE_POOL_MAX/,
    );
  });

  it("rispetta le variabili del fix in due fasi (modelli, flag, timeout)", () => {
    const config = loadWorkerConfig({
      ...VALID,
      FIX_PLAN_MODEL: "opus-4-8",
      FIX_EXECUTE_MODEL: "haiku",
      FIX_TWO_PHASE: "false",
      FIX_PLAN_TIMEOUT_MS: "300000",
    });
    expect(config.fixPlanModel).toBe("opus-4-8");
    expect(config.fixExecuteModel).toBe("haiku");
    expect(config.fixTwoPhase).toBe(false);
    expect(config.fixPlanTimeoutMs).toBe(300_000);
  });

  it("AGENT_STREAMING: default true (anche vuota), false è il rollback, altro è rifiutato", () => {
    expect(loadWorkerConfig(VALID).agentStreaming).toBe(true);
    expect(loadWorkerConfig({ ...VALID, AGENT_STREAMING: "" }).agentStreaming).toBe(true);
    expect(loadWorkerConfig({ ...VALID, AGENT_STREAMING: "false" }).agentStreaming).toBe(false);
    expect(loadWorkerConfig({ ...VALID, AGENT_STREAMING: "true" }).agentStreaming).toBe(true);
    expect(() => loadWorkerConfig({ ...VALID, AGENT_STREAMING: "no" })).toThrow(/AGENT_STREAMING/);
  });

  /**
   * Il compose elenca le env del worker UNA per una (preflight H1): senza la
   * riga, `AGENT_STREAMING=false` in `.env` non arriverebbe mai al worker e il
   * rollback innocuo sarebbe inerte. `:-` è giusto qui: vuota = default true,
   * come nel codice.
   */
  it("AGENT_STREAMING arriva al worker dal compose e compare in .env.example", () => {
    const compose = readFileSync(
      fileURLToPath(new URL("../../../docker-compose.yml", import.meta.url)),
      "utf8",
    );
    expect(compose).toContain("- AGENT_STREAMING=${AGENT_STREAMING:-true}");
    const example = readFileSync(
      fileURLToPath(new URL("../../../.env.example", import.meta.url)),
      "utf8",
    );
    expect(example.split("\n").filter((line) => /^AGENT_STREAMING=$/.test(line))).toHaveLength(1);
  });

  it("CLOSURES_AUTO: default true (anche vuota), false/0 spengono le chiusure automatiche, altro è rifiutato", () => {
    expect(loadWorkerConfig(VALID).closuresAuto).toBe(true);
    expect(loadWorkerConfig({ ...VALID, CLOSURES_AUTO: "" }).closuresAuto).toBe(true);
    expect(loadWorkerConfig({ ...VALID, CLOSURES_AUTO: "true" }).closuresAuto).toBe(true);
    expect(loadWorkerConfig({ ...VALID, CLOSURES_AUTO: "1" }).closuresAuto).toBe(true);
    expect(loadWorkerConfig({ ...VALID, CLOSURES_AUTO: "false" }).closuresAuto).toBe(false);
    expect(loadWorkerConfig({ ...VALID, CLOSURES_AUTO: "0" }).closuresAuto).toBe(false);
    expect(() => loadWorkerConfig({ ...VALID, CLOSURES_AUTO: "forse" })).toThrow(/CLOSURES_AUTO/);
  });

  /** Senza la riga nel compose, `CLOSURES_AUTO=false` in `.env` non arriverebbe al worker: l'interruttore del rollback sarebbe inerte. */
  it("CLOSURES_AUTO arriva al worker dal compose", () => {
    const compose = readFileSync(
      fileURLToPath(new URL("../../../docker-compose.yml", import.meta.url)),
      "utf8",
    );
    expect(compose).toContain("- CLOSURES_AUTO=${CLOSURES_AUTO:-true}");
  });

  it("rispetta AGENT_QUESTION_MAX_ROUNDS e rifiuta i valori sotto 1", () => {
    const config = loadWorkerConfig({ ...VALID, AGENT_QUESTION_MAX_ROUNDS: "2" });
    expect(config.agentQuestionMaxRounds).toBe(2);
    // Vuota (da .env.example) → default.
    const defaults = loadWorkerConfig({ ...VALID, AGENT_QUESTION_MAX_ROUNDS: "" });
    expect(defaults.agentQuestionMaxRounds).toBe(5);
    // 0 NON è "domande disattivate": il tetto è il numero di domande AMMESSE e
    // sotto 1 non avrebbe significato (il server MCP degraderebbe sul suo
    // default, cioè l'opposto di quel che si è chiesto).
    expect(() => loadWorkerConfig({ ...VALID, AGENT_QUESTION_MAX_ROUNDS: "0" })).toThrow(
      /AGENT_QUESTION_MAX_ROUNDS/,
    );
    expect(() => loadWorkerConfig({ ...VALID, AGENT_QUESTION_MAX_ROUNDS: "due" })).toThrow(
      /AGENT_QUESTION_MAX_ROUNDS/,
    );
  });

  it("il default della env COINCIDE con il fallback di pipeline/ask-user.ts", () => {
    // Invariante meccanizzata invece che solo dichiarata nei commenti: in
    // esercizio il tetto arriva sempre dalla env, ma i chiamanti che non lo
    // iniettano (i test del fix) cadono su DEFAULT_AGENT_QUESTION_MAX_ROUNDS.
    // Se i due numeri divergessero, gli stessi test proverebbero un tetto
    // DIVERSO da quello che gira in produzione — e nessuno se ne accorgerebbe.
    expect(DEFAULT_AGENT_QUESTION_MAX_ROUNDS).toBe(loadWorkerConfig(VALID).agentQuestionMaxRounds);
  });

  it("rispetta le variabili del self-repair (max attempts, timeout test); 0 = disattivato", () => {
    const config = loadWorkerConfig({
      ...VALID,
      SELF_REPAIR_MAX_ATTEMPTS: "0",
      SELF_REPAIR_TEST_TIMEOUT_MS: "120000",
    });
    expect(config.selfRepairMaxAttempts).toBe(0);
    expect(config.selfRepairTestTimeoutMs).toBe(120_000);
  });

  it("rispetta INSTALL_TIMEOUT_MS esplicito", () => {
    const config = loadWorkerConfig({ ...VALID, INSTALL_TIMEOUT_MS: "120000" });
    expect(config.installTimeoutMs).toBe(120_000);
  });

  it("rifiuta SELF_REPAIR_MAX_ATTEMPTS negativa e SELF_REPAIR_TEST_TIMEOUT_MS < 1", () => {
    expect(() => loadWorkerConfig({ ...VALID, SELF_REPAIR_MAX_ATTEMPTS: "-1" })).toThrow(
      /SELF_REPAIR_MAX_ATTEMPTS/,
    );
    expect(() => loadWorkerConfig({ ...VALID, SELF_REPAIR_TEST_TIMEOUT_MS: "0" })).toThrow(
      /SELF_REPAIR_TEST_TIMEOUT_MS/,
    );
  });

  it("variabili vuote (es. copiate da .env.example) usano il default", () => {
    const config = loadWorkerConfig({
      ...VALID,
      MIRRORS_DIR: "",
      WORKER_CONCURRENCY: "",
      WORKER_STALE_MINUTES: "",
      FIX_PLAN_MODEL: "",
      FIX_EXECUTE_MODEL: "",
      FIX_TWO_PHASE: "",
      FIX_PLAN_TIMEOUT_MS: "",
      PULSE_POLL_MINUTES: "",
      PULSE_TIMEZONE: "",
      PULSE_SEND_HOUR: "",
      PULSE_WEEKDAYS_ONLY: "",
    });
    expect(config.pulsePollMinutes).toBe(15);
    expect(config.pulseTimezone).toBe("UTC");
    expect(config.pulseSendHour).toBe(9);
    expect(config.pulseWeekdaysOnly).toBe(true);
    expect(config.mirrorsDir).toBe("/var/stubwise/mirrors");
    expect(config.concurrency).toBe(2);
    expect(config.staleAfterMinutes).toBe(150);
    expect(config.fixPlanModel).toBe("opus");
    expect(config.fixExecuteModel).toBe("sonnet");
    expect(config.fixTwoPhase).toBe(true);
    expect(config.fixPlanTimeoutMs).toBe(600_000);
    expect(config.selfRepairMaxAttempts).toBe(2);
    expect(config.selfRepairTestTimeoutMs).toBe(300_000);
  });

  it("rifiuta una WORKER_STALE_MINUTES non numerica o < 1", () => {
    expect(() => loadWorkerConfig({ ...VALID, WORKER_STALE_MINUTES: "tanto" })).toThrow(
      /WORKER_STALE_MINUTES/,
    );
    expect(() => loadWorkerConfig({ ...VALID, WORKER_STALE_MINUTES: "0" })).toThrow(
      /WORKER_STALE_MINUTES/,
    );
  });

  it("elenca tutte le variabili mancanti o non valide in un solo errore", () => {
    expect(() => loadWorkerConfig({})).toThrow(/DATABASE_URL[\s\S]*ENCRYPTION_KEY/);
  });

  it("rifiuta una ENCRYPTION_KEY che non è 32 byte in base64", () => {
    expect(() => loadWorkerConfig({ ...VALID, ENCRYPTION_KEY: "corta" })).toThrow(/ENCRYPTION_KEY/);
    expect(() =>
      loadWorkerConfig({ ...VALID, ENCRYPTION_KEY: randomBytes(16).toString("base64") }),
    ).toThrow(/ENCRYPTION_KEY/);
  });

  it("rifiuta una WORKER_CONCURRENCY non numerica o fuori range", () => {
    expect(() => loadWorkerConfig({ ...VALID, WORKER_CONCURRENCY: "zero" })).toThrow(
      /WORKER_CONCURRENCY/,
    );
    expect(() => loadWorkerConfig({ ...VALID, WORKER_CONCURRENCY: "0" })).toThrow(
      /WORKER_CONCURRENCY/,
    );
  });
});

describe("configurazione push", () => {
  it("senza PUSH_RELAY_URL usa il relay pubblico; vuota = push spente", () => {
    expect(loadWorkerConfig(VALID).push).toEqual({ relayUrl: DEFAULT_PUSH_RELAY_URL });
    expect(loadWorkerConfig({ ...VALID, PUSH_RELAY_URL: "" }).push).toBeNull();
    expect(loadWorkerConfig({ ...VALID, PUSH_RELAY_URL: "https://push.example" }).push).toEqual({
      relayUrl: "https://push.example",
    });
  });

  it("un relay inutilizzabile fa FALLIRE l'avvio del worker", () => {
    expect(() => loadWorkerConfig({ ...VALID, PUSH_RELAY_URL: "http://relay.example" })).toThrow(
      /PUSH_RELAY_URL/,
    );
  });

  /**
   * IL DEFAULT DELL'URL VIVE IN DUE POSTI e nessun test lo terrebbe allineato
   * da solo: dentro Docker il default del CODICE è morto — il compose passa
   * SEMPRE la variabile — quindi chi cambia la costante e non il compose (o
   * viceversa) non se ne accorgerebbe da nessuna parte. Stessa famiglia di
   * `WORKER_STALE_MINUTES`, che il repo tiene allineato in tre punti.
   */
  it("il default del compose coincide con DEFAULT_PUSH_RELAY_URL", () => {
    const compose = readFileSync(
      fileURLToPath(new URL("../../../docker-compose.yml", import.meta.url)),
      "utf8",
    );
    const match = compose.match(/PUSH_RELAY_URL=\$\{PUSH_RELAY_URL(:?-)([^}]*)\}/);
    expect(match, "PUSH_RELAY_URL non è nell'env del worker in docker-compose.yml").not.toBeNull();
    expect(match![2]).toBe(DEFAULT_PUSH_RELAY_URL);
    // ⚠️ `${VAR-default}` col TRATTINO NUDO, non `${VAR:-default}`: con i due
    // punti una stringa vuota in `.env` verrebbe rimpiazzata dal default, e
    // l'interruttore documentato per spegnere le push non spegnerebbe niente.
    expect(match![1]).toBe("-");
  });

  /**
   * ⚠️ In `.env.example` OGNI variabile è scritta vuota e vuota significa «usa
   * il default». Per questa sola variabile vuoto significa l'OPPOSTO — push
   * spente — quindi una riga `PUSH_RELAY_URL=` non commentata trasformerebbe il
   * gesto più normale del self-hosting (copiare `.env.example` in `.env`) nello
   * spegnimento silenzioso delle push. Deve restare commentata.
   */
  it(".env.example non contiene una PUSH_RELAY_URL vuota non commentata", () => {
    const example = readFileSync(
      fileURLToPath(new URL("../../../.env.example", import.meta.url)),
      "utf8",
    );
    expect(example).toContain("PUSH_RELAY_URL");
    expect(example.split("\n").filter((line) => /^\s*PUSH_RELAY_URL=/.test(line))).toEqual([]);
  });
});

describe("sessioni di refinement del backlog", () => {
  it("sessioni di refinement: default e limiti", () => {
    const d = loadWorkerConfig({ ...VALID });
    expect([d.backlogRefineMaxConcurrent, d.backlogRefineIdleMinutes, d.backlogRefineTurnTimeoutMs]).toEqual([2, 30, 900_000]);
    const empty = loadWorkerConfig({
      ...VALID,
      BACKLOG_REFINE_MAX_CONCURRENT: "",
      BACKLOG_REFINE_IDLE_MINUTES: "",
      BACKLOG_REFINE_TURN_TIMEOUT_MS: "",
    });
    expect([empty.backlogRefineMaxConcurrent, empty.backlogRefineIdleMinutes, empty.backlogRefineTurnTimeoutMs]).toEqual([
      2, 30, 900_000,
    ]);
    const o = loadWorkerConfig({
      ...VALID,
      BACKLOG_REFINE_MAX_CONCURRENT: "4",
      BACKLOG_REFINE_IDLE_MINUTES: "10",
      BACKLOG_REFINE_TURN_TIMEOUT_MS: "120000",
    });
    expect([o.backlogRefineMaxConcurrent, o.backlogRefineIdleMinutes, o.backlogRefineTurnTimeoutMs]).toEqual([4, 10, 120_000]);
    expect(() => loadWorkerConfig({ ...VALID, BACKLOG_REFINE_MAX_CONCURRENT: "0" })).toThrow(/BACKLOG_REFINE_MAX_CONCURRENT/);
    expect(() => loadWorkerConfig({ ...VALID, BACKLOG_REFINE_IDLE_MINUTES: "0" })).toThrow(/BACKLOG_REFINE_IDLE_MINUTES/);
    expect(() => loadWorkerConfig({ ...VALID, BACKLOG_REFINE_TURN_TIMEOUT_MS: "1000" })).toThrow(/BACKLOG_REFINE_TURN_TIMEOUT_MS/);
  });
});

describe("chat con Claude", () => {
  it("default e limiti", () => {
    const d = loadWorkerConfig({ ...VALID });
    expect([d.chatServerUrl, d.chatMaxConcurrent, d.chatTurnTimeoutMs, d.chatMaxTurns]).toEqual([
      "http://server:3000",
      2,
      300_000,
      15,
    ]);
    const o = loadWorkerConfig({
      ...VALID,
      CHAT_SERVER_URL: "http://api.internal:8080",
      CHAT_MAX_CONCURRENT: "3",
      CHAT_TURN_TIMEOUT_MS: "120000",
      CHAT_MAX_TURNS: "8",
    });
    expect([o.chatServerUrl, o.chatMaxConcurrent, o.chatTurnTimeoutMs, o.chatMaxTurns]).toEqual([
      "http://api.internal:8080",
      3,
      120_000,
      8,
    ]);
    expect(() => loadWorkerConfig({ ...VALID, CHAT_SERVER_URL: "non un url" })).toThrow(/CHAT_SERVER_URL/);
    expect(() => loadWorkerConfig({ ...VALID, CHAT_TURN_TIMEOUT_MS: "1000" })).toThrow(/CHAT_TURN_TIMEOUT_MS/);
  });
});

describe("modelEnvOperations (area 9, F3: la fonte `env` dei modelli)", () => {
  it("per ogni variabile, le operazioni che dichiara sono ESATTAMENTE quelle che cambiano in effectiveModelDefaults", () => {
    const base = effectiveModelDefaults(loadWorkerConfig({ ...VALID }));
    for (const name of Object.keys(MODEL_ENV_OPERATIONS)) {
      const probe = effectiveModelDefaults(loadWorkerConfig({ ...VALID, [name]: "probe-model" }));
      const moved = Object.keys(probe).filter((op) => probe[op as keyof typeof probe] !== base[op as keyof typeof base]).sort();
      expect(modelEnvOperations({ [name]: "probe-model" }), name).toEqual(moved);
    }
  });

  it("nessuna env (o vuota): nessuna operazione; SUMMARY_MODEL impostato non si porta dietro la PR review", () => {
    expect(modelEnvOperations({})).toEqual([]);
    expect(modelEnvOperations({ FIX_PLAN_MODEL: "  " })).toEqual([]);
    expect(modelEnvOperations({ SUMMARY_MODEL: "haiku" })).toEqual(["summary", "weekly_brief"]);
  });
});

describe("effectiveModelDefaults", () => {
  it("mappa ogni operazione sul modello di env o sul default nel codice", () => {
    const config = loadWorkerConfig({ ...VALID, PR_REVIEW_MODEL: "claude-sonnet-5-5", GMAIL_MODEL: "sonnet" });
    const defaults = effectiveModelDefaults(config);
    expect(defaults).toEqual({
      triage: "haiku",
      fix_plan: "opus",
      fix_execute: "sonnet",
      pr_review: "claude-sonnet-5-5",
      // SUMMARY_MODEL assente → ricade su PR_REVIEW_MODEL, e il brief lo segue.
      summary: "claude-sonnet-5-5",
      backlog_intake: config.backlogModel,
      backlog_refine: config.backlogModel,
      commit_summary: config.commitSummaryModel,
      release_notes: config.releaseNotesModel,
      docs_nightly: config.docsNightlyModel,
      docs_generation: config.docGenerationModel,
      // Il riassunto di un file del Drive (fetta 3): Haiku, nessuna env.
      drive_summary: "haiku",
      daily_report: config.dailyReportModel,
      weekly_brief: "claude-sonnet-5-5",
      mail_classify: "sonnet",
      mail_reread: "sonnet",
      // La bozza di Claude nella Posta (area 6, F3): Sonnet, nessuna env.
      mail_draft: "sonnet",
      meeting_summary: "sonnet",
      automation_step: "sonnet",
      // Support (area 8, F3): il giudizio con Haiku (G-1), la bozza con Sonnet.
      support_triage_check: "haiku",
      server_analysis: "sonnet",
      server_fix_plan: "sonnet",
      mail_reply_judgment: "haiku",
      product_doc_update: "sonnet",
      task_analysis: "sonnet",
      closures_backfill: "sonnet",
      chat: "claude-opus-4-8",
      claude_chat: config.backlogModel,
      backlog_merge: "claude-opus-4-8",
      plugin_smoke: "haiku",
      credential_test: "haiku",
      usage_probe: "haiku",
    });
  });
});

/*
 * Il compose NON usa `env_file`: una env che manca dall'`environment` del
 * servizio non arriva al container, e regolarla in `/opt/stubwise/.env` non ha
 * effetto (26 nov 2026: ne mancavano 27 al worker, fra cui le cinque nuove
 * dei poller e della sonda d'uso). Questi test leggono il compose vero.
 */

/** Le voci dell'`environment` di un servizio del compose, nome → valore grezzo. */
function composeEnvironment(service: string): Map<string, string> {
  const text = readFileSync(fileURLToPath(new URL("../../../docker-compose.yml", import.meta.url)), "utf8");
  const out = new Map<string, string>();
  let inService = false;
  let inEnv = false;
  for (const line of text.split("\n")) {
    if (/^ {2}[a-z][\w-]*:\s*$/.test(line)) {
      inService = line.trim() === `${service}:`;
      inEnv = false;
      continue;
    }
    if (!inService) continue;
    if (/^ {4}environment:\s*$/.test(line)) {
      inEnv = true;
      continue;
    }
    if (/^ {4}\S/.test(line)) inEnv = false;
    if (!inEnv) continue;
    const m = /^\s+-\s*([A-Z][A-Z0-9_]*)=(.*)$/.exec(line) ?? /^\s+([A-Z][A-Z0-9_]*):\s*(.*)$/.exec(line);
    if (m) out.set(m[1]!, m[2]!.trim().replace(/^"(.*)"$/, "$1"));
  }
  return out;
}

/**
 * Ciò che il container riceve quando `.env` NON nomina la variabile (né le
 * altre a cui il default rimanda): la sostituzione di compose con un ambiente
 * vuoto. `${A:-x}` e `${A-x}` → x, `${A}` → stringa vuota.
 */
function composeDefault(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== "$" || raw[i + 1] !== "{") {
      out += raw[i];
      continue;
    }
    let depth = 0;
    let j = i + 1;
    for (; j < raw.length; j++) {
      if (raw[j] === "{") depth++;
      else if (raw[j] === "}" && --depth === 0) break;
    }
    const inner = raw.slice(i + 2, j);
    const m = /^[A-Z][A-Z0-9_]*(:?-)([\s\S]*)$/.exec(inner);
    out += m ? composeDefault(m[2]!) : "";
    i = j;
  }
  return out;
}

/** La forma `${NOME:-…}`/`${NOME-…}` di una voce che rimanda a sé stessa, o null (valore fisso). */
function selfReference(name: string, raw: string): ":-" | "-" | "" | null {
  const m = new RegExp(`^\\$\\{${name}(:?-)?`).exec(raw);
  if (!m) return null;
  return (m[1] ?? "") as ":-" | "-" | "";
}

/**
 * Come una env regolabile deve stare in `.env.example`: `NOME=` una volta
 * sola; ma con `${NOME-…}` (la stringa vuota ha un significato suo, di solito
 * «spento») COMMENTATA, `#NOME=`: una riga vuota copiata in `.env` spegnerebbe
 * la funzione. Restituisce il problema, o null.
 */
function exampleProblem(example: string[], name: string, form: ":-" | "-" | ""): string | null {
  const plain = example.filter((line) => line.startsWith(`${name}=`)).length;
  const commented = example.filter((line) => line.startsWith(`#${name}=`)).length;
  if (form === "-") return plain === 0 && commented === 1 ? null : `${name}: serve una sola riga #${name}= e nessuna ${name}=`;
  return plain === 1 ? null : `${name}: serve una sola riga ${name}= (ne ha ${plain})`;
}

describe("docker-compose: le env del worker", () => {
  const env = composeEnvironment("worker");
  const example = readFileSync(fileURLToPath(new URL("../../../.env.example", import.meta.url)), "utf8").split("\n");

  it("(a) ogni env dello schema arriva al worker dal compose", () => {
    expect(env.size).toBeGreaterThan(50);
    expect(WORKER_ENV_NAMES.filter((name) => !env.has(name))).toEqual([]);
  });

  it("(b) il default del compose dà la config del default del codice; `:-` solo dove vuota = assente", () => {
    const base = loadWorkerConfig(VALID);
    let checked = 0;
    for (const [name, raw] of env) {
      if (!WORKER_ENV_NAMES.includes(name) || name in VALID) continue;
      const form = selfReference(name, raw);
      // Un valore fisso (un percorso dell'immagine) non è regolabile da `.env`.
      if (form === null) continue;
      checked++;
      expect(loadWorkerConfig({ ...VALID, [name]: composeDefault(raw) }), `${name} = ${raw}`).toEqual(base);
      // `${NOME:-…}` passa il default anche per una riga VUOTA in `.env`: va
      // bene solo se lo schema tratta la vuota come assente. Se no, `${NOME-…}`.
      if (form === ":-") expect(loadWorkerConfig({ ...VALID, [name]: "" }), `${name}: vuota ≠ assente, serve \${${name}-…}`).toEqual(base);
    }
    expect(checked).toBeGreaterThan(50);
  });

  it("(c) ogni env regolabile dello schema compare in .env.example, nella forma giusta", () => {
    const problems = WORKER_ENV_NAMES.flatMap((name) => {
      const form = selfReference(name, env.get(name) ?? "");
      return form === null ? [] : [exampleProblem(example, name, form)].filter((p) => p !== null);
    });
    expect(problems).toEqual([]);
  });
});

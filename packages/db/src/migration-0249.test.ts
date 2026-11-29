import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "./client.js";

/**
 * Migrazione 0249 (la posta solo con la classificazione nuova, primo
 * rilascio): le proposte DI PRIMA ancora aperte si chiudono scadute, con le
 * loro card e le copie passate; lo smistamento di prima pure. Catena fino alla
 * 0248 con righe vere di ogni tipo, poi la 0249 sullo stesso DB: chiude SOLO
 * ciò che deve.
 */

const DRIZZLE_DIR = path.join(fileURLToPath(new URL("..", import.meta.url)), "drizzle");
const IDX = 249;
const EXPIRED = { type: "expired", reason: "legacy_classification_retired" };

type Journal = { entries: { idx: number; when: number; tag: string }[] };

async function migrationsFolderUpTo(stopBeforeIdx: number): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "sw-mig249-"));
  await cp(DRIZZLE_DIR, dir, { recursive: true });
  const journalPath = path.join(dir, "meta", "_journal.json");
  const journal = JSON.parse(await readFile(journalPath, "utf8")) as Journal;
  const dropped = journal.entries.filter((e) => e.idx >= stopBeforeIdx);
  journal.entries = journal.entries.filter((e) => e.idx < stopBeforeIdx);
  await writeFile(journalPath, JSON.stringify(journal, null, 2));
  await Promise.all(dropped.map((e) => rm(path.join(dir, `${e.tag}.sql`), { force: true })));
  return dir;
}

describe("migrazione 0249: le proposte di prima si chiudono scadute, con le loro card", () => {
  let container: StartedPostgreSqlContainer;
  let db: Db;
  let client: { end: () => Promise<unknown> };
  const ids: Record<string, string> = {};

  const one = async <T extends Record<string, unknown>>(q: ReturnType<typeof sql>) => (await db.execute<T>(q))[0]!;
  const card = async (userId: string, kind: string, status = "open", event: Record<string, unknown> = {}) =>
    (
      await one<{ id: string }>(sql`
        insert into "notifications" ("user_id", "kind", "event", "status", "snoozed_until")
        values (${userId}, ${kind}::notification_kind, ${JSON.stringify({ kind, ...event })}::jsonb, ${status},
                ${status === "snoozed" ? sql`now() + interval '1 day'` : sql`null`})
        returning "id"`)
    ).id;
  const message = async (accountId: string, extra: { status?: string; classification?: Record<string, unknown>; card?: string } = {}) =>
    (
      await one<{ id: string }>(sql`
        insert into "email_messages" ("account_id", "gmail_message_id", "thread_id", "from_address", "received_at", "status", "classification", "proposal_notification_id")
        values (${accountId}, ${`g-${randomUUID()}`}, ${`t-${randomUUID()}`}, 'cliente@cliente.com', now(), ${extra.status ?? "classified"},
                ${extra.classification ? JSON.stringify(extra.classification) : null}::jsonb, ${extra.card ?? null})
        returning "id"`)
    ).id;
  const proposal = async (messageId: string, projectId: string, audience: string, status: string, cardId: string | null) =>
    (
      await one<{ id: string }>(sql`
        insert into "email_proposals" ("email_message_id", "project_id", "audience", "status", "classification", "proposal_notification_id", "rfc_message_id")
        values (${messageId}, ${projectId}, ${audience}, ${status}, '{"summary":"x"}'::jsonb, ${cardId},
                ${audience === "mailbox_owner" ? null : `<${randomUUID()}@x>`})
        returning "id"`)
    ).id;

  beforeAll(async () => {
    container = await new PostgreSqlContainer("pgvector/pgvector:pg17").withEnvironment({ POSTGRES_INITDB_ARGS: "--locale=C" }).start();
    const handle = createDb(container.getConnectionUri());
    db = handle.db;
    client = handle.client;
    await migrate(db, { migrationsFolder: await migrationsFolderUpTo(IDX) });

    const userId = (await one<{ id: string }>(sql`insert into "users" ("email", "password_hash") values (${`u-${randomUUID()}@acme.com`}, 'x') returning "id"`)).id;
    const lead = (await one<{ id: string }>(sql`insert into "users" ("email", "password_hash") values (${`l-${randomUUID()}@acme.com`}, 'x') returning "id"`)).id;
    const projectId = (await one<{ id: string }>(sql`insert into "projects" ("name", "slug", "ingestion_key") values ('Shop', ${`shop-${randomUUID().slice(0, 6)}`}, ${randomUUID()}) returning "id"`)).id;
    const ws = (await one<{ id: string }>(sql`insert into "google_workspaces" ("name", "domains", "client_id", "client_secret_encrypted") values ('A', array['acme.com'], 'c', 's') returning "id"`)).id;
    const accountId = (
      await one<{ id: string }>(sql`
        insert into "google_accounts" ("user_id", "workspace_id", "email", "google_sub", "refresh_token_encrypted")
        values (${userId}, ${ws}, ${`box-${randomUUID()}@acme.com`}, ${randomUUID()}, 'r') returning "id"`)
    ).id;

    // Di prima, pubblicata: la sua card aperta, e la copia PASSATA al lead (rinviata).
    ids.openCard = await card(userId, "google.proposal");
    ids.open = await proposal(await message(accountId), projectId, "mailbox_owner", "proposed", ids.openCard);
    ids.handedCard = await card(lead, "google.proposal_handed", "snoozed", { proposalId: ids.open });
    // Di prima, classificata e mai pubblicata.
    ids.unpublished = await proposal(await message(accountId), projectId, "mailbox_owner", "classified", null);
    // Di prima, GIÀ decisa: resta com'è, con la sua card già chiusa.
    ids.decided = await proposal(await message(accountId), projectId, "mailbox_owner", "actioned", null);
    // Condivisa (la classificazione nuova): non si tocca.
    ids.sharedCard = await card(userId, "google.proposal");
    ids.shared = await proposal(await message(accountId), projectId, "mail_recipients", "proposed", null);
    // Lo smistamento di prima, con la sua card.
    ids.triageCard = await card(userId, "google.proposal");
    ids.triage = await message(accountId, { status: "proposed", classification: { triage: true, signal: "request", summary: "x", suggestedProjectIds: [] }, card: ids.triageCard });
    // Un messaggio classificato qualsiasi (non smistamento): non si tocca.
    ids.plain = await message(accountId, { status: "classified", classification: { signal: "request" } });
    // Una card del calendario per casella (una serie): non sta in `email_proposals`, non si tocca.
    ids.calendarCard = await card(userId, "google.proposal", "open", { source: "calendar" });

    await migrate(db, { migrationsFolder: DRIZZLE_DIR });
  }, 180_000);

  afterAll(async () => {
    await client?.end();
    await container?.stop();
  });

  const proposalRow = (id: string) => one<{ status: string; outcome: unknown }>(sql`select "status", "outcome" from "email_proposals" where "id" = ${id}`);
  const cardRow = (id: string) => one<{ status: string; handled_at: Date | null; snoozed_until: Date | null }>(sql`select "status", "handled_at", "snoozed_until" from "notifications" where "id" = ${id}`);

  it("le proposte di prima aperte (pubblicate o no) si chiudono scadute", async () => {
    expect(await proposalRow(ids.open!)).toEqual({ status: "ignored", outcome: EXPIRED });
    expect(await proposalRow(ids.unpublished!)).toEqual({ status: "ignored", outcome: EXPIRED });
  });

  it("la sua card e la copia passata (anche rinviata) si chiudono", async () => {
    expect(await cardRow(ids.openCard!)).toMatchObject({ status: "handled", snoozed_until: null });
    expect((await cardRow(ids.openCard!)).handled_at).not.toBeNull();
    expect(await cardRow(ids.handedCard!)).toMatchObject({ status: "handled", snoozed_until: null });
  });

  it("lo smistamento di prima si chiude scaduto, con la sua card", async () => {
    expect(await one(sql`select "status", "outcome" from "email_messages" where "id" = ${ids.triage}`)).toEqual({ status: "ignored", outcome: EXPIRED });
    expect((await cardRow(ids.triageCard!)).status).toBe("handled");
  });

  it("non tocca: le decise, le condivise, i messaggi qualsiasi, le card del calendario", async () => {
    expect(await proposalRow(ids.decided!)).toEqual({ status: "actioned", outcome: null });
    expect(await proposalRow(ids.shared!)).toEqual({ status: "proposed", outcome: null });
    expect((await cardRow(ids.sharedCard!)).status).toBe("open");
    expect(await one(sql`select "status", "outcome" from "email_messages" where "id" = ${ids.plain}`)).toEqual({ status: "classified", outcome: null });
    expect((await cardRow(ids.calendarCard!)).status).toBe("open");
  });
});

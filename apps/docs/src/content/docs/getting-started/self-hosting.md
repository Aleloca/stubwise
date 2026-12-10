---
title: Self-hosting with Docker Compose
description: Install Stubwise on your own server in a few minutes with Docker Compose, from the secrets to the first login.
---

Stubwise self-hosts with Docker Compose. The stack runs in **six
containers**:

- **`postgres`** — the database, PostgreSQL with pgvector (tasks, projects,
  users, docs, embeddings, job queues);
- **`ollama`** — the local embedding model (`bge-m3`) behind an
  OpenAI-compatible API, used by vector search and the RAG chats;
- **`server`** — the Fastify API; it **applies the database migrations on
  startup**;
- **`worker`** — the AI pipeline (requires `git` and the `claude` CLI); it
  starts only after the server is healthy;
- **`graphify`** — the MCP server over the code knowledge graphs, on the
  internal network only (see [Code graph](/docs/documentation/code-graph/));
- **`caddy`** — serves the app and this guide, and acts as a reverse proxy to
  the server, with automatic HTTPS.

There is no separate web service: the app is built into the Caddy image.

:::note[The AI is optional]
If you don't authenticate the `claude` CLI in the worker, the issue tracker
works all the same: errors, feedback, tasks, requests and comments stay fully
operational. Only the AI jobs stay queued or fail, without affecting the rest.
See [Worker auth](/docs/getting-started/claude-setup/).
:::

## Prerequisites

- **Docker** with **Docker Compose v2** (the `docker compose` command).
- A **domain** pointing at the host, if you want automatic HTTPS via Let's
  Encrypt. To try it locally, `localhost` or `:80` are enough.

## 1. Configure the environment

Clone the repository and copy the example file:

```bash
git clone https://github.com/Aleloca/stubwise.git
cd stubwise
cp .env.example .env
```

Generate the secrets once:

```bash
openssl rand -hex 32      # -> SESSION_SECRET (min. 32 characters)
openssl rand -base64 32   # -> ENCRYPTION_KEY (32 bytes in base64)
openssl rand -hex 24      # -> POSTGRES_PASSWORD (any strong password)
```

In `.env`, fill in at least these values from the **DEPLOY** section:

| Variable            | Value                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------- |
| `POSTGRES_PASSWORD` | The database password (required for the deploy).                                                        |
| `DATABASE_URL`      | Must point at the compose `postgres` service and match the user/password/db (see below).                |
| `SESSION_SECRET`    | The secret generated above with `openssl rand -hex 32`.                                                 |
| `ENCRYPTION_KEY`    | The key generated above with `openssl rand -base64 32`.                                                 |
| `DOMAIN`            | The public domain (e.g. `stubwise.example.com`), or `localhost` / `:80` to try it locally.              |
| `PUBLIC_URL`        | The public URL **consistent with `DOMAIN`**, e.g. `https://stubwise.example.com`.                       |

Example `DATABASE_URL` for the deploy (host = `postgres`, **not**
`localhost`, because it points at the compose service):

```bash
DATABASE_URL=postgres://stubwise:YOUR_PASSWORD@postgres:5432/stubwise
```

:::caution[`PUBLIC_URL` must match `DOMAIN`]
`PUBLIC_URL` is the URL Stubwise uses to build the links in comments and the
webhook URLs it delivers to the git provider. If it doesn't match `DOMAIN`, the
PR links and the webhook endpoints come out broken. In production use
`https://<DOMAIN>`.
:::

The complete list of variables, server and worker, is in the
[configuration reference](/docs/reference/configuration/).

## 2. Start

```bash
docker compose up -d --build
```

The server applies the database migrations on startup; the worker and Caddy
wait for it to be healthy. Once it's up, open `https://DOMAIN` in the browser.

Then download the embedding model **once** (the `ollama` volume persists it
across restarts):

```bash
docker compose exec ollama ollama pull bge-m3
```

:::note[Until the model is present]
Embedding calls fail and docs generation errors out; everything else keeps
working.
:::

## 3. Initial setup from the app

1. On first open, **Set up Stubwise** creates the **admin** account: the first
   account is the instance's full admin. Right after, you set up two-step
   verification (see [Two-step verification](/docs/app/two-factor/)).
2. Add at least one AI account in **Administration → AI → Providers** (see
   [Worker auth](/docs/getting-started/claude-setup/)).
3. Create a **project** from **All projects → New project**. Then, in the
   project's **Settings**:
   - **Repositories** connects the git repositories the worker clones and opens
     pull requests on (see [Repositories](/docs/projects/repositories/));
   - **Integration** has the **DSN** and the SDK snippet for your app (see
     [SDK installation](/docs/sdk/installation/)) and the git webhooks.

The app is served at the root of your domain, `https://DOMAIN/`; see
[The app](/docs/getting-started/the-app/) for a tour.

### What Caddy serves

| Path | What |
| --- | --- |
| `/` | the app (addresses like `https://DOMAIN/#/home`) |
| `/vault/` | the vault's own page (see [Vault](/docs/app/vault/)) |
| `/guide/` | this guide |
| `/api/*`, `/ingest/*`, `/webhooks/*`, `/widget/*` | proxied to the server |
| `/widget.js` | the embeddable [widget](/docs/integrations/widget/) |
| `/app`, `/app/*` | a permanent redirect to the root, for older links and desktop apps |

Paths of the previous web interface (`/tickets/…`, `/projects/…`,
`/settings/…`, `/inbox` and similar) are redirected to the matching page of the
app.

## Operational notes

A few useful details for those running Stubwise in production.

### The server is single-replica

The server applies the migrations on startup **without an advisory lock**: don't
scale it to multiple replicas, otherwise two processes would try to apply the
migrations at the same time. A single replica is enough for a self-hosted
deploy.

### Outgoing email (optional)

Stubwise sends a single kind of email: the confirmation link when someone
changes their sign-in email (plus a notice to the old address). To enable it,
set `SMTP_URL` and `MAIL_FROM` in `.env`. Without them, sign-in emails are
changed by an administrator. Invites and password reset links are never
emailed: the app shows the link, and you send it yourself.

### Worker resource limits

An agent fix can last up to ~30 minutes and clone/build large repositories. The
compose imposes **conservative and adjustable** caps on the worker container:

```yaml
mem_limit: 4g
cpus: 2
```

Without caps, a runaway run would starve `postgres` and `caddy` on the same
host. Raise or lower these values based on the machine and on
`WORKER_CONCURRENCY` (see [pipeline configuration](/docs/ai-pipeline/configuration/)).

### Log rotation

The containers use the `json-file` driver with rotation already configured (`max-size:
10m`, `max-file: 3`, so ~30 MB per service): without it, the logs would grow
until they fill the host's disk.

## Backup

The persistent data lives in the Docker volumes:

- **`pgdata`** — the database (tasks, projects, users, docs, embeddings, job
  queues): it's the unrecoverable data, it goes in the backup.
- **`mirrors`** — the git mirrors of the project repositories: rebuildable from
  scratch, but the backup avoids a full re-clone.
- **`graphs`** — the generated code knowledge graphs: rebuildable.
- **`ollama`** — the downloaded embedding model: re-downloadable.
- **`claude-config`** — the `claude` CLI configuration of the worker.
- **`claude-plugins`** — the plugins of the instance registry: rebuildable.
- **`caddy-data`**, **`caddy-config`** — Caddy's certificates and state.

Database dump:

```bash
docker compose exec postgres pg_dump -U stubwise stubwise > backup.sql
```

## Updates

```bash
git pull
docker compose up -d --build
```

New migrations are applied by the server on startup.

After upgrading to a version that adds webhook events (for example the PR
correction loop, see [Automation](/docs/ai-pipeline/automation/)), re-register
the webhooks once, from inside the server container — dry run first:

```bash
docker compose exec server node dist/scripts/resync-webhooks.js --dry-run
docker compose exec server node dist/scripts/resync-webhooks.js
```

The script only realigns repositories whose webhook was **already configured**;
repositories never configured are left out unless you pass
`--include-unconfigured` explicitly, because creating a webhook starts the
events that trigger reviews and corrections. It is idempotent: running it twice
does no harm.

Optionally, after that, align the pull requests that were closed before the
upgrade and are still shown as open (in **Releases**, with **Request changes**
still available):

```bash
docker compose exec server node dist/scripts/backfill-pr-states.js --dry-run
docker compose exec server node dist/scripts/backfill-pr-states.js
```

It asks the provider about each PR and writes only what it can verify: a PR it
can't check (an error, a timeout, missing credentials) is left untouched and
reported as unverified.

### Check the items already open

[Automatic closures](/docs/app/closures/) only look at mail that arrives
after the upgrade. To check the tasks, requests and mail proposals that were
**already open**, run the **open items check** once, from inside the worker
container. Try it first with `--dry`, which calls the model (and costs what
it costs) but writes nothing, and prints for each item what it would do:

```bash
docker compose exec worker node dist/closures/backfill.js --dry
docker compose exec worker node dist/closures/backfill.js --project <CODE>
```

- It reads, for each open item, the emails of its conversations, the release
  notes and the commit summaries of the project, and asks the model which
  items are done, in batches (`--batch`, default 25 items per run).
- It **closes on its own** only what the email rules allow (an email of the
  same conversation and mailbox, or one you sent in another conversation of
  the project, surely saying it's done); everything else it finds becomes a
  **Looks done: close it?** card, or **Seems done · email** on a proposal.
  It sends no notifications. With `CLOSURES_AUTO=false` it only suggests.
- Items that already had a card, a closure, a **Keep open** or a **Reopen**
  are skipped without asking the model.
- `--max-usd` (default 5) stops it before the first run if the estimate is
  higher, and between batches if the real cost goes over. Its runs count as
  background work: AI accounts past the weekly threshold are left alone.
- `--project <CODE>` limits it to one project; without it, it goes through
  them all. Take a database backup first.

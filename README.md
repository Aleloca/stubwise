# Stubwise

Connect your repos. Stubwise **documents**, **plans**, **fixes** and
**watches** them.

Stubwise is a self-hosted, open-source platform built around your
repositories, with an AI worker (powered by the
[Claude Code](https://claude.com/claude-code) CLI) that works for your team in
the background:

- **documents** — Confluence-like docs and dated release notes generated from
  your code, refreshed every night, with vector search and a RAG chat
  grounded by per-repository knowledge graphs;
- **plans** — requests distilled into a deduplicated backlog, refined with
  Claude, planned week by week, and reachable from Claude Code via MCP;
- **fixes** — a complete task tracker where errors captured by the SDKs
  become tasks, and the worker proposes the fix as a pull request a human
  reviews and merges;
- **watches** — daily AI activity reports from your commits, server monitoring
  with a push agent, and notifications on the events you care about.

All on **your** infrastructure, with **your** data. Every capability is an
opt-in toggle per project or repository — and without authenticating the AI,
Stubwise still works as a complete self-hosted issue tracker.

> Status: young project. The core (ingestion, ticketing, AI pipeline,
> self-hosting) is complete and tested; issues and contributions are welcome.

**📖 Documentation: <https://aleloca.github.io/stubwise/>**

## Features

### Work — one app for the team

- **One app, in the browser and on the Mac**: served at the root of every
  instance, and as a macOS desktop app (signed and notarized), with the same
  screens.
- **Home and Decide**: everything waiting for *your* decision in one block —
  Claude's questions and plans, decision requests, mail proposals,
  automation approvals, tasks that look done — answered on the spot; then
  your week and the blocks you or your department chose.
- **Mail and Calendar**: your Gmail and Google Calendar inside Stubwise. Every
  email you receive is read by the AI, which proposes tasks, requests,
  comments, decisions and milestones for the right project; a proposal is
  shared by everyone on the email and decided once (**Confirm**, **Already
  done**, **Hand to the project**, **Ignore**).
- **Work that closes itself**: when an email in the conversation says a task
  or a request is done, Stubwise closes it (within strict limits) or asks
  first; releases suggest what they solve. Everything can be reopened.
- **Automations**: rules that start from an event, a schedule or an incoming
  webhook and run steps — create, notify, send an email, wait, ask Claude —
  with approvals where you want them.
- **Chat, Drive and Vault**: channels and direct messages, files shared with
  the team and with Claude, and an end-to-end encrypted credential vault.

### Document — living docs

- **AI-generated documentation** for each connected repository: a
  Confluence-like "Docs" section with technical, functional and product pages,
  kept up to date incrementally every night — plus release notes collected
  into a dated changelog.
- **Vector search and RAG chat** over your docs and code, powered by pgvector
  and local embeddings (Ollama, `bge-m3`) — nothing leaves your
  infrastructure.
- **Knowledge graphs** (optional, per repository): the worker builds a code
  knowledge graph that enriches chat answers with the relevant subgraph and
  code snippets.

### Plan — backlog & Claude Code

- **Requests**: feedback and feature requests are distilled into
  deduplicated requests (embedding-based merge), refined in a refinement
  session with a Claude Code agent that reads the project's repositories
  read-only and writes the design, the plan and the estimates straight into
  the request — and turned into tasks.
- **Planning**: tasks planned by week, per-person load in sizes, slipped work
  tracked, saved filters and per-project statuses.
- **Claude Code integration**: the `stubwise` Claude Code plugin — the
  [`@stubwise/mcp`](https://www.npmjs.com/package/@stubwise/mcp) MCP server plus
  the `/stubwise:*` commands and skill. Anything you do in the app you can ask
  Claude Code to do, with your own permissions — approving a plan and merging
  a PR included; only vault passwords and identity re-confirmations stay in
  the app.

### Fix — ticketing & intake

- **Error capture SDKs** for browser and Node.js, with automatic breadcrumbs,
  release and environment tagging. The SDK also collects explicit **user
  feedback** (`captureFeedback`) and creates **structured tickets**
  programmatically (`createTicket`).
- **Fingerprint deduplication**: similar errors collapse into a single group and
  a single ticket — no noise.
- **Full task tracking**: list, board and timeline, comments, decisions,
  links, activity, and statuses you define per project.
- **Attachments** on tasks, stored on an S3-compatible bucket.
- **Milestones**: group a project's tasks into milestones with a due date and
  completion progress.
- **Inbound channels beyond the SDK**: tasks created in the app, by Claude,
  from mail, and through an inbound webhook.
- **Customer-service widget**: an embeddable chat widget (`/widget.js`) that
  answers from your docs via RAG and can open tickets from user reports.
  Multiple widgets per project, per-widget keys, path filters and daily caps.

### Fix — AI pipeline

- **Automatic triage** of incoming tickets, and — when it makes sense — a pull
  request with a proposed fix, opened on your git provider.
- **Two-phase fix** to keep costs down: a strong model plans in read-only mode,
  a cheaper model executes the plan. **Self-repair**: the worker runs the
  repository's tests itself and loops the failure output back to the agent
  before committing.
- **Human-in-the-loop controls**: automation gates, plan approval, per-ticket
  and monthly cost budgets, held jobs.
- **Automatic PR review**: opened/updated pull requests get an AI review with a
  verdict, comments and notifications (off by default).
- **Usage-limit aware**: when the AI provider hits its usage limit, running work
  is paused and resumed automatically instead of failing.
- **Provider chain**: configure multiple AI credentials (API keys or
  subscription accounts) with ordered failover, testable from the UI and
  pinnable per project.
- **Usage dashboard**: AI consumption broken down by day, model, project and
  provider.

### Watch — reports, monitoring & alerts

- **Daily activity reports**: an AI-written description for every commit of the
  day, rolled up into per-project and per-developer summaries.
- **Server monitoring**: a lightweight agent container
  (`alelocadev/stubwise-agent`) runs on each of your hosts and **pushes** host
  metrics, Docker/PM2 service discovery and explicit checks to Stubwise — no
  third-party service, no inbound ports on the monitored hosts. The Monitor
  section shows per-server charts, services, disks and checks, with alert
  thresholds wired into your notification channels.
- **Notifications**: in the app and as phone push, per project and per kind;
  plus outgoing webhooks (Slack, Discord or generic JSON) on the key events —
  new task, PR opened/closed, held job, plan to approve, failed fix, and
  more.

### Platform

- **Team management**: invites, departments, roles built from permissions and
  assigned per project, two-step verification (authenticator app or passkey), and
  per-member linking of git identities (used by activity reports).
- **Releases**: one list per project — pull requests, releases and
  environments; the only release action is merging a PR that is already
  open. Stubwise never deploys.
- **Pluggable git providers**: GitHub and Bitbucket Cloud included; merged-PR
  webhooks close the task.
- **Fully self-hostable**: one Docker Compose stack, automatic HTTPS via Caddy,
  no data leaving your infrastructure.
- **i18n**: English and Italian UI.
- **Open source (MIT)**, end-to-end TypeScript monorepo.

## Screenshots

<!-- TODO: add screenshots of the board and ticket detail in docs/assets/
     and link them here, e.g.: ![Kanban board](docs/assets/board.png) -->

_Screenshots coming soon. For now, the UI is explorable by starting the stack
(see below)._

## Architecture

```text
   your users' app          your team                 your hosts
        │ errors/feedback       │ browser                 │ metrics
        ▼                       ▼                         ▼
  ┌───────────────┐   ┌──────────────────┐   ┌─────────────────────┐
  │ @stubwise/sdk │   │  app + /guide +  │   │  @stubwise/agent    │
  │ + widget.js   │   │  /widget.js      │   │  (per-host container)│
  └───────┬───────┘   └────────┬─────────┘   └──────────┬──────────┘
          │                    │                        │
          ▼                    ▼                        ▼
        ┌─────────────────────────────────────────────────┐
        │                     Caddy                       │
        │        (HTTPS, static assets, reverse proxy)    │
        └───────────────────────┬─────────────────────────┘
                                ▼
                        ┌───────────────┐     ┌────────────────────┐
                        │    server     │────▶│ Postgres (pgvector)│
                        │ (Fastify API, │ SQL │ tickets, docs,     │
                        │  migrations)  │◀────│ embeddings, queues │
                        └───┬───────┬───┘     └─────────┬──────────┘
                            │       │                   │ queue polling
              MCP (graphs)  │       │ embeddings        ▼
                            ▼       ▼           ┌──────────────────┐
                     ┌──────────┐ ┌────────┐    │      worker      │
                     │ graphify │ │ ollama │◀───│ (AI pipeline:    │
                     └──────────┘ └────────┘    │  triage, fix,    │
                                                │  docs, reports…  │
                                                │  via claude CLI) │
                                                └────────┬─────────┘
                                                         │ clone / push / PR
                                                         ▼
                                              GitHub / Bitbucket (repos)
```

The production stack runs six containers:

- `postgres` — PostgreSQL 17 with pgvector (tickets, docs, embeddings, durable
  job queues).
- `ollama` — local embedding model (`bge-m3`) behind an OpenAI-compatible API.
- `server` — Fastify API; applies database migrations on startup.
- `worker` — the AI pipeline (triage, fixes, docs generation, backlog intake,
  activity reports, knowledge-graph builds); needs git and the `claude` CLI.
- `graphify` — MCP server over the knowledge graphs (internal network only).
- `caddy` — serves the app at the root (`/app` redirects there, for older
  links), the documentation site (`/guide`) and the widget bundle
  (`/widget.js`), and reverse-proxies the API with automatic HTTPS.

The monorepo (pnpm, Node 22):

- `apps/server` — Fastify API: auth, ticketing, ingestion, docs, backlog,
  monitoring, OpenAPI.
- `apps/desktop` — the Stubwise app (React): the desktop app (Electron) and
  the web app served at the root of every instance.
- `apps/worker` — AI pipeline on top of the `claude` CLI.
- `apps/docs` — documentation site (Astro Starlight), served at `/guide`.
- `packages/sdk` — browser/Node SDK (published to npm).
- `packages/shared` — domain Zod schemas and types (published to npm).
- `packages/mcp` — [`@stubwise/mcp`](https://www.npmjs.com/package/@stubwise/mcp),
  the MCP server for Claude Code (published to npm).
- `packages/widget` — embeddable customer-service widget (IIFE bundle).
- `packages/agent` — the monitoring agent that runs on your hosts.
- `packages/db` — Drizzle schema and migrations (Postgres + pgvector).
- `packages/docs-engine` — the docs-generation engine.
- `packages/embeddings` — embedding client (OpenAI-compatible APIs).
- `packages/git` — `GitProvider` abstraction (GitHub, Bitbucket).
- `packages/notifications` — outgoing webhook formats and dispatch.
- `packages/i18n` — translation catalog (English, Italian).

## Quick start (self-hosting with Docker Compose)

### Prerequisites

- Docker with Docker Compose v2 (`docker compose`).
- A domain pointing at the host, if you want automatic HTTPS.

### 1. Configure the environment

```bash
git clone https://github.com/Aleloca/stubwise.git
cd stubwise
cp .env.example .env
```

Generate the secrets and fill them into `.env` (the `DEPLOY` section):

```bash
openssl rand -hex 32       # -> SESSION_SECRET
openssl rand -base64 32    # -> ENCRYPTION_KEY
openssl rand -hex 24       # -> POSTGRES_PASSWORD (a strong password)
```

- `POSTGRES_PASSWORD`: the database password.
- `DATABASE_URL`: must point at the compose `postgres` service and match
  user/password/db, e.g. `postgres://stubwise:THE_PASSWORD@postgres:5432/stubwise`.
- `SESSION_SECRET` and `ENCRYPTION_KEY`: the two secrets generated above.
- `DOMAIN`: the public domain (e.g. `stubwise.example.com`). For local testing
  use `localhost` (self-signed TLS) or `:80` (plain HTTP).
- `PUBLIC_URL`: the public URL matching `DOMAIN`, e.g.
  `https://stubwise.example.com`.

### 2. Start the stack

```bash
docker compose up -d --build
```

The server applies database migrations on startup; the worker only starts once
the server is healthy. Then open `https://DOMAIN` in your browser.

### 3. Pull the embedding model (once)

Vector search, the RAG chats and the widget need the embedding model. Download
it once after the first `up` (the `ollama` volume persists it across restarts):

```bash
docker compose exec ollama ollama pull bge-m3
```

Until the model is present, embedding calls fail and docs generation errors
out; everything else keeps working.

### 4. Initial setup from the UI

1. On first open, **Set up Stubwise** creates the **admin** account (the
   first account is the instance's full admin), then asks you to set up
   two-step verification.
2. Add at least one AI account in **Administration → AI → Providers**: an
   Anthropic API key, or a Claude subscription token from `claude
   setup-token`. Accounts form an ordered chain with failover; see
   [Worker auth](https://aleloca.github.io/stubwise/getting-started/claude-setup/).
   Without one, everything but the AI work keeps working.
3. Create a **project** from **All projects → New project**. In its
   **Settings**:
   - **Repositories** connects the git repositories the worker clones and
     opens pull requests on (credentials encrypted with `ENCRYPTION_KEY`);
   - **Integration** has the **DSN** for the SDK (see below) and the git
     webhooks, so merged PRs close the task.

Several features are opt-in per project or per repository from the app: docs
generation, requests, daily activity reports, PR review, knowledge graphs,
the customer-service widget. Mail and Calendar need a Google app registered
in **Administration → Google Workspace**.

### Backups

Persistent data lives in the Docker volumes:

- `pgdata`: the database (tickets, projects, users, docs, embeddings, job
  queues).
- `mirrors`: the git mirrors of the projects' repositories (rebuildable, but a
  backup avoids a full re-clone).
- `graphs`: the generated knowledge graphs (rebuildable).
- `ollama`: the downloaded embedding model (re-downloadable).

Example database dump:

```bash
docker compose exec postgres pg_dump -U stubwise stubwise > backup.sql
```

### Updates

```bash
git pull
docker compose up -d --build
```

New migrations are applied by the server on startup. Some releases need a
manual step after the upgrade (re-registering webhooks, the one-off check of
the items already open): the
[self-hosting guide](https://aleloca.github.io/stubwise/getting-started/self-hosting/#updates)
lists them.

## Quick start (SDK)

Install the SDK in your application and initialize it with the DSN from the
project's settings. From then on, unhandled errors become tasks on your
instance, deduplicated by fingerprint.

Browser:

```js
import { init, captureError } from "@stubwise/sdk/browser";

init({
  dsn: "https://INGESTION_KEY@host/p/slug",
  release: "1.4.2",          // optional: attached to every event
  environment: "production", // optional
});

// global errors + breadcrumbs are captured automatically; or manually:
try {
  doSomethingRisky();
} catch (err) {
  captureError(err);
}
```

Node.js:

```js
import { init } from "@stubwise/sdk/node";

init({
  dsn: "https://INGESTION_KEY@host/p/slug",
  release: "1.4.2",
  environment: "production",
});
// registers listeners on uncaughtException / unhandledRejection by default
```

Beyond error capture, the SDK exposes `captureFeedback` (explicit user
feedback, which can feed backlog discovery) and `createTicket` (structured
tickets created programmatically).

The DSN's ingestion key is designed to live in client-side code: it can only
*send* events, not read tickets. Details, options and Express/Fastify helpers
are in the SDK documentation.

## Claude Code integration (plugin)

Stubwise ships a **Claude Code plugin**, `stubwise`, that bundles the
[`@stubwise/mcp`](https://www.npmjs.com/package/@stubwise/mcp) server (your
backlog and tickets as MCP tools), the `/stubwise:init`, `/stubwise:start` and
`/stubwise:run` commands and the `stubwise` skill — installed and updated
together. Anything you do in the app, Claude Code can do for you with your
own permissions.

The simplest way in is **Preferences → Claude Code** in the app: it creates a
Personal Access Token and gives you one command that adds the marketplace,
installs the plugin, saves the token and turns on automatic updates. By hand:

```bash
claude plugin marketplace add Aleloca/stubwise --sparse .claude-plugin plugins
claude plugin install stubwise@stubwise
npx -y @stubwise/mcp@latest setup --url https://DOMAIN --token stw_pat_...
```

The MCP server tells you when a newer plugin is out. See the
[integration guide](https://aleloca.github.io/stubwise/integrations/claude-code-mcp/)
for the tool list and for moving from the old manual setup.

## Documentation

The documentation site (Astro Starlight) is published at
**<https://aleloca.github.io/stubwise/>** and covers self-hosting, the app
(Home, tasks, requests, mail and calendar, automations and the rest),
configuration, the SDK, the AI pipeline, the Docs section, monitoring,
notifications and the API reference. It lives in `apps/docs`; to read it
locally:

```bash
pnpm --filter @stubwise/docs dev
```

On a deployed stack it's served by Caddy under `/guide`.

Project documents: [designs and implementation plans](docs/plans/).

## Contributing

Development setup, conventions, how to add a new `GitProvider` and the release
process are in [CONTRIBUTING.md](CONTRIBUTING.md). For reports, use the
[issue templates](.github/ISSUE_TEMPLATE/).

## License

[MIT](LICENSE) © Stubwise contributors.

---
title: Worker auth (Claude)
description: Configure the Claude credentials for the AI pipeline from Administration → AI → Providers, with an ordered chain of accounts, failover and usage monitoring.
---

The AI pipeline is run by the **worker**, which invokes the `claude` CLI in
headless mode to triage and fix tickets. For it to work, the worker needs at
least one valid **Claude credential**. You configure these in the app, under
**Administration → AI → Providers** (`https://DOMAIN/#/admin/ai`), with the
`ai_providers.manage` permission.

:::note[The AI is optional]
Without a valid credential the rest of Stubwise still works: the issue tracker
(projects, tasks, requests, comments, error ingestion) is fully operational. Only
the AI jobs stay queued or fail — the pipeline is disabled, silently and with no
side effects on the tracker.
:::

## The credential chain

**Providers** holds an **ordered chain of AI accounts**. The worker tries them
**top to bottom**; the first one is the preferred account. Each entry is one of
two types:

- **API key** — a key created in the
  [Anthropic Console](https://console.anthropic.com/) (it starts with
  `sk-ant-…`). Injected into the CLI as `ANTHROPIC_API_KEY`.
- **Claude subscription** — a long-lived OAuth token tied to a Claude
  subscription (e.g. Claude Max). Injected into the CLI as
  `CLAUDE_CODE_OAUTH_TOKEN`.

To add one, click **Add account**, pick the type, give it a **Name** (e.g.
`Team Max 2`) and paste the token or key. It goes to the bottom of the chain,
turned on. Secrets are **write-only**: they're encrypted at rest and never
shown again; to change one, use **Replace token…** or **Replace key…** from the
account's menu (work already running finishes with the old one). You can
**reorder** accounts (drag, or **Move up** / **Move down**), turn them **On** or
**Off**, **Rename…**, **Delete…** them, and **Test** one to check that its
credentials work. Adding, replacing and deleting ask you to confirm it's you
(see [Two-step verification](/docs/app/two-factor/)).

### How to get each secret

- **API key**: in the [Anthropic Console](https://console.anthropic.com/), go to
  **API keys**, create a key and copy it. Paste it into an account of type
  **API key**.
- **Claude subscription**: on a machine **with a browser**, run:

  ```bash
  claude setup-token
  ```

  Complete the login in the browser; the command prints a long-lived OAuth
  token. Copy it and paste it into an account of type **Claude subscription**. You only run
  this on your own machine — the worker container does not need a browser.

## Failover and quota

The worker picks the account for **every** `claude` run. The order is:

1. The project's **account**, if one is chosen in **Project → Settings → AI**
   (otherwise **Automatic**).
2. The instance's enabled **subscriptions**, top to bottom.

If the project's account is not available, the worker moves on to the other
accounts. Turn on **Use only this account** in **Project → Settings → AI** to make it
the *only* one: the job then never uses another account and stays held if that
one is unavailable.

An **API key** is never used by the automatic fallback while at least one
account is enabled — not even when every account is at its limit: the job waits
for the reset instead of spending on pay-as-you-go. It is used when it is the
project's chosen provider, or when no account is enabled at all.

When an account **hits its usage limit**, it is marked as *at the limit until
reset*: no job picks it until the reset time (read from the limit message or
from the usage monitor, or one hour later if neither is known), and a fresh
usage reading with margin frees it earlier. If every account is at the limit,
the job is put in **`held`** (paused, not failed) and resumes automatically.

**Background work** — the full Docs generation, the weekly brief, the daily
report and (when enabled) the nightly run — does not use an account whose weekly usage is at or above a
threshold (default **90%**, `BACKGROUND_WEEKLY_THRESHOLD`), so it never eats the
quota interactive work needs. Everything else (fixes, reviews, chats) ignores
the threshold, and so does the final *product* phase of a Docs generation,
which uses accounts up to the real limit. A disabled or undecryptable credential is skipped without
blocking the others.

## Backward compatibility (env fallback)

If the credential chain is **empty**, the worker falls back to the **historic
environment-based behavior**: whatever auth the `claude` CLI already has in the
container is used. That means:

- an `ANTHROPIC_API_KEY` set in the worker's environment, or
- an OAuth/MAX login persisted in the `claude-config` Docker volume
  (`CLAUDE_CONFIG_DIR=/home/worker/.claude`), set up once with
  `docker compose exec worker claude login`.

So an existing deployment that authenticated via env keeps working unchanged:
the chain is an opt-in layer on top, and the env path is the fallback.

:::caution[Don't leave `ANTHROPIC_API_KEY` set to empty when relying on OAuth]
An `ANTHROPIC_API_KEY=""` that reaches the `claude` CLI can sabotage a valid
OAuth login. The compose **omits** the variable when it's not set (it uses
`${ANTHROPIC_API_KEY}` without a default), and the worker discards empty strings
from the environment passed to the CLI. To use the env-based OAuth login, just
leave the `ANTHROPIC_API_KEY=` line empty in `.env`.
:::

## Usage & costs

**Administration → AI** has two complementary views:

- **Usage** aggregates the **cost, runs and tokens** consumed by the AI work,
  per day and over a period you choose, so you can see how much the pipeline is
  spending. A project's own usage is in **Project → Settings → Usage**, for
  whoever has `project.usage.view`.
- For **Claude subscription** accounts, the worker also records the **remaining
  subscription usage** (the **weekly** window, and the 5-hour **session** window
  when the plan has one) from the rate-limit event the CLI emits on every run;
  accounts that are idle get a minimal probe run now and then. This is shown next
  to each account in **Providers** («5h … · week …», or **At the limit until …**).

Usage reading only informs the limit logic (it can lift an early
"at limit" mark or hold back background work near the weekly threshold); it
never decides by itself whether a job runs.

:::caution[Terms of Service: multiple accounts]
Chaining **two or more Claude subscriptions to get past usage limits is
discouraged by Anthropic** and may lead to **account suspension**. For
production automation Anthropic recommends an **API key**, which is the safer
choice for additional capacity. Using multiple subscriptions is ultimately the
administrator's decision and at their own risk; **Providers** shows a warning
when more than one subscription is configured.
:::

## What the subprocess sees (and doesn't see)

The worker does **not** pass the entire environment to the `claude` CLI: it
builds an explicit **allowlist**. Only these reach the subprocess:

- `PATH`, `HOME`, `USER`, `LOGNAME`, `LANG`, `LC_ALL`, `TMPDIR`;
- `CLAUDE_CONFIG_DIR`, `XDG_CONFIG_HOME`;
- all variables starting with `ANTHROPIC_` or `CLAUDE_`.

When the worker injects a credential from the chain it also avoids mixing auths:
for an **API key** it strips any inherited `CLAUDE_CODE_OAUTH_TOKEN`, and for a
**Claude subscription** it strips any inherited `ANTHROPIC_API_KEY`.

In particular, the master secrets **never** reach the CLI:
`ENCRYPTION_KEY`, `DATABASE_URL` and `SESSION_SECRET` are in a denylist that
takes absolute precedence. This is a defense against prompt injection: the
prompt contains untrusted ticket content and the agent can run commands (the
tests), so it must never be able to exfiltrate the keys that encrypt the git
credentials of all the projects. See
[Pipeline security](/docs/ai-pipeline/security/).

## Verify

After adding an account, **Test** it in **Providers**: the row says whether it
works. Then create a test task (from the app or via the SDK) on a project with
a connected repository, **Assign to Claude**, and follow the **Claude** section
of the task. If no account is usable, the work fails with an authentication
error; if every account is at its limit, it is held and starts again after the
reset.

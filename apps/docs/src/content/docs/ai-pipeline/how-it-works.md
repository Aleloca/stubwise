---
title: How the pipeline works
description: "From the created task to the pull request: triage, fix in an ephemeral worktree and closing on merge."
---

When a task enters Stubwise, the AI pipeline can try to resolve it on its own,
opening a pull request that a human reviews before merging. Here's the full
path.

## From task to job

1. A **task is created** — by hand, from the SDK (error or feedback) or via API.
2. For each new task an **AI job** is enqueued in the `queued` state in the
   queue on Postgres.
3. The **worker atomically claims** the oldest job (`FOR UPDATE SKIP LOCKED`:
   two workers never take the same job) and moves it to `triaging`.

Every step of the job is visible live in the task's **Claude** section and in
**Claude → Working now**: see [Agent sessions](/docs/ai-pipeline/agent-sessions/).

## Phase 1 — Triage

Triage is the **cheap** phase: it uses the **haiku** model and few turns, and
**doesn't touch the repository** (it runs in an empty directory). It decides
whether it's worth spending quota on the fix. It receives the task and the
list of the project's most recent tasks, and produces one of three decisions:

- **`fix`** — the task is an actionable bug or a small, well-defined feature,
  with enough context: the job advances to `fixing`.
- **`skip`** — the task is vague, not actionable or requires human judgment:
  the job closes with an `ai` comment explaining the reason.
- **`duplicate`** — same root cause as a recent task: the task is closed as
  a duplicate, with a comment annotating it.

If the model doesn't emit a valid decision, triage **retries once**; then the
job fails, with both outputs in the log.

:::note[Not every `fix` starts on its own]
On a `fix` decision, the fix advances automatically only if the per-type
rules allow it (auto-fix on and effort within the threshold). Otherwise the job
stays **held** and someone with `runs.start` starts it with **Start**, in the
task's **Claude** section. See
[AI automation](/docs/ai-pipeline/automation/).
:::

## Phase 2 — Fix

On a `fix` decision, the **expensive** phase begins. The agent works in an
**ephemeral worktree** created on a **local git mirror** of the repository, on
the `stubwise/ticket-<number>` branch.

Before the agent runs, the worker **installs the repo's dependencies** in the
worktree, once, so the repo's own tests don't fail with "command not found".
The command is the project's optional **"Install command"** field or, when
empty, **auto-detected** from the lockfile (`pnpm-lock.yaml` →
`pnpm install --frozen-lockfile`, `yarn.lock` → `yarn install --frozen-lockfile`,
`package-lock.json` → `npm ci`, otherwise → `npm install`); with no
`package.json` and no override it's skipped. See
[Install command](/docs/ai-pipeline/automation/#install-command).

The procedure the prompt asks the agent to follow:

1. explore the code and **locate the root cause**;
2. if the repo allows it (a test framework is present), **write a test** that
   demonstrates the bug;
3. apply the **minimal fix**, without unrelated refactoring;
4. **run the repo's existing tests**;
5. write a report in **`STUBWISE_REPORT.md`** at the root, with four fixed
   sections: *Investigation process*, *Root cause*, *Solution*,
   *Rationale*.

### Self-repair: the worker verifies the tests

Before committing, the **worker itself** (not the agent) runs the repo's tests
in the worktree and, if they fail, hands the failure back to the agent to fix —
up to a bounded number of attempts. Only **green tests** get a PR.

1. The worker **resolves the test command**. Either you set it per project (the
   project's optional **"Test command"** field) or it's **auto-detected**: a
   `test` script in `package.json` run with the package manager inferred from the
   lockfile present in the worktree (`pnpm-lock.yaml` → `pnpm test`, `yarn.lock`
   → `yarn test`, otherwise → `npm test`). If nothing resolves (no `test` script,
   a non-JS repo, or self-repair disabled) the loop is **skipped** and the PR is
   opened just as before.
2. The worker **runs the tests**. If they're **green**, it proceeds to commit and
   PR. If they're **red**, it **re-invokes the agent** with the test failure
   output, asking for the **minimal** fix, then runs the tests again.
3. This repeats up to `SELF_REPAIR_MAX_ATTEMPTS` repair attempts (default `2`;
   `0` disables the loop entirely).
4. If the tests still fail after the attempts, the fix ends in a **conservative
   failure**: **no PR is opened**, the job fails with the test output in the log
   and a `job.failed` notification fires. A PR that doesn't pass the project's
   tests is never preferable to no PR.

:::note[Worker knobs]
Self-repair is governed by worker env vars: `SELF_REPAIR_MAX_ATTEMPTS` (default
`2`, `0` = disabled) and `SELF_REPAIR_TEST_TIMEOUT_MS` (timeout of each test run,
default 5 minutes). Because the loop can add up to N extra agent runs plus their
test runs, `WORKER_STALE_MINUTES` must exceed the resulting invariant (with the
defaults, ~119 minutes; the default threshold of 150 satisfies it). See
[Configuration](/docs/ai-pipeline/configuration/).
:::

With green tests, the **worker** closes the loop:

- reads `STUBWISE_REPORT.md` as the PR body and **excludes it from the commit**;
- **commits** the changes with author `Stubwise AI <ai@stubwise>`;
- **pushes** the `stubwise/ticket-<number>` branch;
- **opens the pull request** with the report as the description;
- adds a comment by Claude to the task with the link to the PR and moves the
  task to its project's **in review** status.

:::note[The agent doesn't commit and doesn't push]
The prompt explicitly forbids the agent from committing or pushing: the worker
does it. The agent, in headless mode, can modify files but has Bash denied apart
from an allowlist of test commands. See
[Security](/docs/ai-pipeline/security/) and
[Configuration](/docs/ai-pipeline/configuration/).
:::

## Closing on merge

When a human **merges the PR**, the git provider sends a webhook to Stubwise
(if you configured it on the project). Stubwise **verifies its HMAC signature**
and automatically moves the task to its project's **done** status. If the
webhook isn't configured, you move the task yourself (see
[Tasks](/docs/app/tasks/)).

## Feedback loop

The pipeline isn't one-way: if a PR doesn't pan out, or if you want to guide the
AI, the task comes back into play without starting from scratch.

### Reopening on a rejected PR

When the PR opened by the pipeline is **closed without merge** (on GitHub: PR
*closed* not merged; on Bitbucket: `pullrequest:rejected`) and the task is in
in review, Stubwise **reopens** it: the task goes back to `triaged`, the AI
job moves to the `pr_closed` state and a **system comment** annotates *"PR closed
without merge: &lt;url&gt; — task reopened, relaunch the fix whenever you
want"*. If you have configured notifications, the
[`job.pr_closed`](/docs/notifications/) event fires.

The action is **idempotent**: it acts only if the task is in review, so a
webhook delivered twice does no harm. The webhook the pipeline registers on the
provider also includes the PR rejection event, alongside the merge one.

### Relaunch with instructions

In the task's **Claude** section, once Claude has worked on it, there's
**Relaunch with instructions**: write what Claude should do differently (what
to fix, where to look, what to avoid) and press **Relaunch**. This relaunch enqueues the job **skipping
triage**, straight to the fix.

More generally, **all fixes** — including the automatic ones — include in the
prompt the latest **user** comments on the task (roughly the last 10), in a
**"team guidance"** block. This block is treated as **untrusted** input: it
steers the agent but **does not override the security rules**
(see [Security](/docs/ai-pipeline/security/)).

:::note[Fixing an open PR]
Relaunching rebuilds the fix from the default branch: it isn't the way to
change a PR that's already open. For that, use the **Request changes** button under
the PR on the task, in Stubwise, or a *Request changes* review on the PR
itself, on Bitbucket or GitHub — see the [PR
correction loop](/docs/ai-pipeline/automation/#pr-correction-loop). A comment on
the task on its own doesn't start anything; the next correction reads it.
While a correction is on hold, **Start** and **Relaunch with
instructions** aren't offered: use **Resume correction** under the PR.
:::

:::note[Plan approval]
For the most demanding fixes you can insert a step of **human plan approval**:
the AI plans, stops and waits for your go-ahead before writing code. You
configure it per task type in
[AI automation](/docs/ai-pipeline/automation/).
:::

:::note[The AI can ask you a question]
While it plans, the AI can stop on a fork it shouldn't settle alone and **ask**:
a question with two to four options that reaches your notifications, the
task's **Claude** section and the session in **Claude → Working now**. The job waits for the answer and then picks planning back up.
See [Notifications](/docs/notifications/).
:::

## Deduplication

Identical errors do **not** generate a new task every time. The ingestion
computes a **fingerprint** of the error (type plus the first normalized stack
frames, or type plus the normalized message when the stack isn't usable):
errors with the same fingerprint in the same project collapse into a single
`ErrorGroup` tied to a single task, and each new occurrence **increments its
`occurrences` counter** without enqueuing a new job. This way the pipeline works
only once on a recurring bug.

## Per-project serialization

Jobs of **different projects** proceed in parallel (up to
`WORKER_CONCURRENCY`), but jobs of the **same project** are **serialized**: a
second concurrent fix on the same repo would wipe the not-yet-pushed refs of the
other during the mirror's `fetch --prune`. The worker queues the executions per
`projectId` in a chain of promises. (The deploy assumption is therefore a
**single worker**.)
